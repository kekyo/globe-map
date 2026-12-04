// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-times.h"
#include "allocation-observation.h"
#include <math.h>
#include <stddef.h>
#include <stdlib.h>

#define TIMES_SAFE UINT64_C(9007199254740991)
#define TIMES_DATE 8640000000000000.0

typedef struct TimesTree TimesTree;
typedef struct TimesPoint TimesPoint;
typedef struct TimesReceipt TimesReceipt;
struct TimesTree { TimesTree *left, *right; int height; double maximum; };
struct TimesReceipt {
    TimesTree tree;
    double event, positive_maximum, negative_maximum;
    uint64_t positive, negative;
};
struct TimesPoint {
    TimesTree tree;
    uint64_t generation, references;
    double time;
    TimesTree *receipts;
};
struct GmLiveTimes {
    TimesTree *root;
    GmLiveTimesEdit *top;
    uint64_t revision;
    uint32_t count, pending;
    int error, decision;
};
struct GmLiveTimesEdit {
    GmLiveTimes *owner;
    GmLiveTimesEdit *previous;
    TimesPoint *point;
    TimesReceipt *receipt;
    uint64_t revision;
    int delta, negative, new_point, new_receipt, detached_point, detached_receipt, published;
};
typedef union {
    struct { size_t bytes; unsigned temporary; } data;
    long double alignment;
    void *pointer_alignment;
} TimesAllocation;
typedef int (*TimesCompare)(const TimesTree *, const TimesTree *);
typedef void (*TimesRefresh)(TimesTree *);
static double times_memory[5], times_work[5];
static int times_observing;

static void *times_alloc(size_t bytes, unsigned temporary) {
    if (bytes > SIZE_MAX - sizeof(TimesAllocation)) return NULL;
    TimesAllocation *allocation = calloc(1, sizeof(*allocation) + bytes);
    if (!allocation) return NULL;
    allocation->data.bytes = sizeof(*allocation) + bytes; allocation->data.temporary = temporary;
    gm_allocation_add(GM_ALLOCATION_TIMES, allocation->data.bytes);
    times_memory[3 + temporary] += allocation->data.bytes; return allocation + 1;
}
static void times_category(void *pointer, unsigned temporary) {
    TimesAllocation *allocation = (TimesAllocation *)pointer - 1;
    if (allocation->data.temporary == temporary) return;
    times_memory[3 + allocation->data.temporary] -= allocation->data.bytes;
    times_memory[3 + temporary] += allocation->data.bytes; allocation->data.temporary = temporary;
}
static void times_free(void *pointer) {
    if (!pointer) return;
    TimesAllocation *allocation = (TimesAllocation *)pointer - 1;
    times_memory[3 + allocation->data.temporary] -= allocation->data.bytes;
    gm_allocation_remove(GM_ALLOCATION_TIMES, allocation->data.bytes); free(allocation);
}
static int times_height(const TimesTree *node) { return node ? node->height : 0; }
static double times_maximum(const TimesTree *node) { return node ? node->maximum : -INFINITY; }
static void times_refresh_height(TimesTree *node) {
    int a = times_height(node->left), b = times_height(node->right); node->height = 1 + (a > b ? a : b);
}
static void times_refresh_receipt(TimesTree *tree) {
    TimesReceipt *node = (TimesReceipt *)tree;
    const TimesReceipt *left = (const TimesReceipt *)tree->left, *right = (const TimesReceipt *)tree->right;
    times_refresh_height(tree);
    node->positive_maximum = fmax(node->positive ? node->event : -INFINITY,
        fmax(left ? left->positive_maximum : -INFINITY, right ? right->positive_maximum : -INFINITY));
    node->negative_maximum = fmax(node->negative ? node->event : -INFINITY,
        fmax(left ? left->negative_maximum : -INFINITY, right ? right->negative_maximum : -INFINITY));
    tree->maximum = fmax(node->positive_maximum, node->negative_maximum);
}
static void times_refresh_point(TimesTree *tree) {
    TimesPoint *node = (TimesPoint *)tree;
    times_refresh_height(tree);
    tree->maximum = fmax(times_maximum(node->receipts), fmax(times_maximum(tree->left), times_maximum(tree->right)));
}
static int times_compare_point(const TimesTree *a, const TimesTree *b) {
    if (times_observing) ++times_work[0];
    const TimesPoint *left = (const TimesPoint *)a, *right = (const TimesPoint *)b;
    if (left->generation != right->generation) return left->generation < right->generation ? -1 : 1;
    return left->time < right->time ? -1 : left->time > right->time;
}
static int times_compare_receipt(const TimesTree *a, const TimesTree *b) {
    if (times_observing) ++times_work[1];
    double left = ((const TimesReceipt *)a)->event, right = ((const TimesReceipt *)b)->event;
    return left < right ? -1 : left > right;
}
static TimesTree *times_rotate_left(TimesTree *node, TimesRefresh refresh) {
    TimesTree *next = node->right; node->right = next->left; next->left = node;
    refresh(node); refresh(next); return next;
}
static TimesTree *times_rotate_right(TimesTree *node, TimesRefresh refresh) {
    TimesTree *next = node->left; node->left = next->right; next->right = node;
    refresh(node); refresh(next); return next;
}
static TimesTree *times_balance(TimesTree *node, TimesRefresh refresh) {
    refresh(node);
    int balance = times_height(node->left) - times_height(node->right);
    if (balance > 1) {
        if (times_height(node->left->left) < times_height(node->left->right)) node->left = times_rotate_left(node->left, refresh);
        return times_rotate_right(node, refresh);
    }
    if (balance < -1) {
        if (times_height(node->right->right) < times_height(node->right->left)) node->right = times_rotate_right(node->right, refresh);
        return times_rotate_left(node, refresh);
    }
    return node;
}
static TimesTree *times_insert(TimesTree *root, TimesTree *node, TimesCompare compare, TimesRefresh refresh) {
    if (!root) { node->left = node->right = NULL; refresh(node); return node; }
    int order = compare(node, root);
    if (order < 0) root->left = times_insert(root->left, node, compare, refresh);
    else if (order > 0) root->right = times_insert(root->right, node, compare, refresh);
    return times_balance(root, refresh);
}
static TimesTree *times_remove(TimesTree *root, TimesTree *node, TimesCompare compare, TimesRefresh refresh) {
    int order = compare(node, root);
    if (order < 0) root->left = times_remove(root->left, node, compare, refresh);
    else if (order > 0) root->right = times_remove(root->right, node, compare, refresh);
    else {
        if (!root->left) return root->right;
        if (!root->right) return root->left;
        TimesTree *next = root->right;
        while (next->left) next = next->left;
        next->right = times_remove(root->right, next, compare, refresh); next->left = root->left; root = next;
    }
    return times_balance(root, refresh);
}
static TimesTree *times_find(TimesTree *root, const TimesTree *key, TimesCompare compare) {
    while (root) {
        int order = compare(key, root); if (!order) return root;
        root = order < 0 ? root->left : root->right;
    }
    return NULL;
}
static void times_free_receipt(TimesReceipt *node) { if (node) { --times_memory[2]; times_free(node); } }
static void times_free_point(TimesPoint *node) { if (node) { --times_memory[1]; times_free(node); } }
static void times_destroy_receipts(TimesTree *root) {
    if (!root) return;
    times_destroy_receipts(root->left); times_destroy_receipts(root->right); times_free_receipt((TimesReceipt *)root);
}
static void times_destroy_points(TimesTree *root) {
    if (!root) return;
    times_destroy_points(root->left); times_destroy_points(root->right);
    times_destroy_receipts(((TimesPoint *)root)->receipts); times_free_point((TimesPoint *)root);
}
GmLiveTimes *gm_live_times_create(void) {
    GmLiveTimes *index = times_alloc(sizeof(*index), 0); if (index) ++times_memory[0]; return index;
}
void gm_live_times_destroy(GmLiveTimes *index) {
    if (!index) return;
    if (index->pending) { index->error = 2; return; }
    times_destroy_points(index->root); --times_memory[0]; times_free(index);
}
int gm_live_times_error(const GmLiveTimes *index) { return index ? index->error : -1; }
static int times_utc(double time) { return isfinite(time) && fabs(time) <= TIMES_DATE && floor(time) == time; }
GmLiveTimesEdit *gm_live_times_prepare(GmLiveTimes *index, uint64_t generation,
    double time, double receipt_event, int delta) {
    if (!index) return NULL;
    index->error = -1;
    if (!generation || generation > TIMES_SAFE || !times_utc(time) || !times_utc(receipt_event) || (delta != -1 && delta != 1)) return NULL;
    if (index->decision || index->revision == UINT64_MAX || index->pending == UINT32_MAX) { index->error = 2; return NULL; }
    TimesPoint point_key = {.generation = generation, .time = time};
    TimesReceipt receipt_key = {.event = receipt_event};
    TimesPoint *point = (TimesPoint *)times_find(index->root, &point_key.tree, times_compare_point);
    TimesReceipt *receipt = point ? (TimesReceipt *)times_find(point->receipts, &receipt_key.tree, times_compare_receipt) : NULL;
    int negative = time == 0 && signbit(time);
    if (delta < 0 && (!receipt || !(negative ? receipt->negative : receipt->positive))) return NULL;
    if (delta > 0 && ((!point && index->count == UINT32_MAX) || (point && point->references == UINT64_MAX))) { index->error = 2; return NULL; }
    GmLiveTimesEdit *edit = times_alloc(sizeof(*edit), 1);
    if (!edit) { index->error = 1; return NULL; }
    edit->owner = index; edit->revision = index->revision; edit->delta = delta; edit->negative = negative;
    if (!point) {
        point = times_alloc(sizeof(*point), 1);
        if (!point) goto failure;
        ++times_memory[1]; edit->new_point = 1;
        point->generation = generation; point->time = time == 0 ? 0 : time;
    }
    edit->point = point;
    if (!receipt) {
        receipt = times_alloc(sizeof(*receipt), 1);
        if (!receipt) goto failure;
        ++times_memory[2]; edit->new_receipt = 1; receipt->event = receipt_event == 0 ? 0 : receipt_event;
    }
    edit->receipt = receipt; ++index->pending; index->error = 0;
    if (times_observing) ++times_work[4];
    return edit;
failure:
    if (edit->new_point) times_free_point(point);
    times_free(edit); index->error = 1; return NULL;
}
int gm_live_times_publish(GmLiveTimesEdit *edit) {
    if (!edit) return 2;
    GmLiveTimes *index = edit->owner;
    if (edit->published || index->decision || edit->revision != index->revision || index->revision == UINT64_MAX) return index->error = 2;
    TimesPoint *point = edit->point; TimesReceipt *receipt = edit->receipt;
    uint64_t *references = edit->negative ? &receipt->negative : &receipt->positive;
    if (edit->delta > 0) {
        ++*references; ++point->references;
        point->receipts = times_insert(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
        index->root = times_insert(index->root, &point->tree, times_compare_point, times_refresh_point);
        if (edit->new_point) { ++index->count; times_category(point, 0); }
        if (edit->new_receipt) times_category(receipt, 0);
    } else {
        --*references; --point->references;
        if (!receipt->positive && !receipt->negative) {
            point->receipts = times_remove(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
            edit->detached_receipt = 1; times_category(receipt, 1);
        } else point->receipts = times_insert(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
        if (!point->references) {
            index->root = times_remove(index->root, &point->tree, times_compare_point, times_refresh_point);
            --index->count; edit->detached_point = 1; times_category(point, 1);
        } else index->root = times_insert(index->root, &point->tree, times_compare_point, times_refresh_point);
    }
    edit->published = 1; edit->previous = index->top; index->top = edit; ++index->revision;
    return index->error = 0;
}
void gm_live_times_finish(GmLiveTimesEdit *edit, int commit) {
    if (!edit) return;
    GmLiveTimes *index = edit->owner;
    int decision = commit ? 1 : -1;
    if (edit->published && (index->top != edit || (index->decision && index->decision != decision))) { index->error = 2; return; }
    if (edit->published) {
        index->decision = decision;
        if (!commit) {
            TimesPoint *point = edit->point; TimesReceipt *receipt = edit->receipt;
            uint64_t *references = edit->negative ? &receipt->negative : &receipt->positive;
            if (edit->delta > 0) {
                --*references; --point->references;
                if (edit->new_receipt) point->receipts = times_remove(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
                else point->receipts = times_insert(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
                if (edit->new_point) { index->root = times_remove(index->root, &point->tree, times_compare_point, times_refresh_point); --index->count; }
                else index->root = times_insert(index->root, &point->tree, times_compare_point, times_refresh_point);
            } else {
                ++*references; ++point->references;
                point->receipts = times_insert(point->receipts, &receipt->tree, times_compare_receipt, times_refresh_receipt);
                index->root = times_insert(index->root, &point->tree, times_compare_point, times_refresh_point);
                if (edit->detached_point) { ++index->count; times_category(point, 0); }
                if (edit->detached_receipt) times_category(receipt, 0);
            }
            index->revision = edit->revision;
        }
        index->top = edit->previous;
        if (!index->top) index->decision = 0;
    }
    if (!edit->published || !commit) {
        if (edit->new_receipt) times_free_receipt(edit->receipt);
        if (edit->new_point) times_free_point(edit->point);
    } else {
        if (edit->detached_receipt) times_free_receipt(edit->receipt);
        if (edit->detached_point) times_free_point(edit->point);
    }
    --index->pending; times_free(edit); index->error = 0;
}
static const TimesPoint *times_endpoint(const TimesTree *tree, uint64_t generation,
    double receipt_floor, double time_floor, int last) {
    if (!tree) return NULL;
    if (times_observing) ++times_work[2];
    if (tree->maximum < receipt_floor) return NULL;
    const TimesPoint *node = (const TimesPoint *)tree;
    if (node->generation < generation || (node->generation == generation && node->time < time_floor))
        return times_endpoint(tree->right, generation, receipt_floor, time_floor, last);
    if (node->generation > generation) return times_endpoint(tree->left, generation, receipt_floor, time_floor, last);
    const TimesPoint *found = times_endpoint(last ? tree->right : tree->left, generation, receipt_floor, time_floor, last);
    if (found) return found;
    if (times_maximum(node->receipts) >= receipt_floor) return node;
    return times_endpoint(last ? tree->left : tree->right, generation, receipt_floor, time_floor, last);
}
static int times_query(GmLiveTimes *index, uint64_t generation, double receipt_floor, double time_floor) {
    if (!index) return 0;
    index->error = -1;
    if (!generation || generation > TIMES_SAFE || isnan(receipt_floor) || isnan(time_floor)) return 0;
    index->error = 0; return 1;
}
int gm_live_times_range(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double *start, double *end) {
    if (start) *start = 0;
    if (end) *end = 0;
    if (!times_query(index, generation, receipt_floor, time_floor)) return 0;
    if (!start || !end) { index->error = -1; return 0; }
    const TimesPoint *first = times_endpoint(index->root, generation, receipt_floor, time_floor, 0);
    if (!first) return 0;
    const TimesPoint *last = times_endpoint(index->root, generation, receipt_floor, time_floor, 1);
    const TimesReceipt *a = (const TimesReceipt *)first->receipts, *b = (const TimesReceipt *)last->receipts;
    *start = first->time == 0 && a->negative_maximum != -INFINITY && a->negative_maximum >= receipt_floor ? -0.0 : first->time;
    *end = last->time == 0 && (b->positive_maximum == -INFINITY || b->positive_maximum < receipt_floor) ? -0.0 : last->time;
    return 1;
}
static const TimesPoint *times_adjacent(const TimesTree *tree, uint64_t generation,
    double receipt_floor, double time_floor, double time, int direction) {
    if (!tree) return NULL;
    if (times_observing) ++times_work[2];
    if (tree->maximum < receipt_floor) return NULL;
    const TimesPoint *node = (const TimesPoint *)tree;
    if (node->generation < generation || (node->generation == generation && node->time < time_floor))
        return times_adjacent(tree->right, generation, receipt_floor, time_floor, time, direction);
    if (node->generation > generation)
        return times_adjacent(tree->left, generation, receipt_floor, time_floor, time, direction);
    if (direction < 0 && node->time >= time)
        return times_adjacent(tree->left, generation, receipt_floor, time_floor, time, direction);
    if (direction > 0 && node->time <= time)
        return times_adjacent(tree->right, generation, receipt_floor, time_floor, time, direction);
    /* Search the closer side first; its receipt filter may require skipping several
     * native times even though the tree itself is balanced. */
    const TimesPoint *found = times_adjacent(direction < 0 ? tree->right : tree->left,
        generation, receipt_floor, time_floor, time, direction);
    if (found) return found;
    if (times_maximum(node->receipts) >= receipt_floor) return node;
    return times_adjacent(direction < 0 ? tree->left : tree->right,
        generation, receipt_floor, time_floor, time, direction);
}
int gm_live_times_adjacent(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double time, int direction, double *out) {
    if (out) *out = 0;
    if (!times_query(index, generation, receipt_floor, time_floor)) return 0;
    if (!out || !isfinite(time) || fabs(time) > TIMES_DATE || (direction != -1 && direction != 1)) {
        index->error = -1; return 0;
    }
    const TimesPoint *found = times_adjacent(index->root, generation, receipt_floor, time_floor, time, direction);
    if (!found) return 0;
    *out = found->time; return 1;
}
static uint32_t times_write(const TimesTree *tree, uint64_t generation, double receipt_floor,
    double time_floor, double *out, uint32_t at) {
    if (!tree) return at;
    if (times_observing) ++times_work[2];
    if (tree->maximum < receipt_floor) return at;
    const TimesPoint *node = (const TimesPoint *)tree;
    if (node->generation < generation || (node->generation == generation && node->time < time_floor))
        return times_write(tree->right, generation, receipt_floor, time_floor, out, at);
    if (node->generation > generation) return times_write(tree->left, generation, receipt_floor, time_floor, out, at);
    at = times_write(tree->left, generation, receipt_floor, time_floor, out, at);
    if (times_maximum(node->receipts) >= receipt_floor) {
        if (out) { out[at] = node->time; if (times_observing) ++times_work[3]; }
        ++at;
    }
    return times_write(tree->right, generation, receipt_floor, time_floor, out, at);
}
uint32_t gm_live_times_write(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double *out, uint32_t capacity) {
    if (!times_query(index, generation, receipt_floor, time_floor)) return 0;
    uint32_t count = times_write(index->root, generation, receipt_floor, time_floor, NULL, 0);
    if (out && capacity >= count) times_write(index->root, generation, receipt_floor, time_floor, out, 0);
    return count;
}
const double *gm_live_times_memory(void) { return times_memory; }
const double *gm_live_times_observe(int enabled) { times_observing = enabled != 0; return times_work; }
