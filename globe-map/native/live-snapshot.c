// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-snapshot.h"
#include "allocation-observation.h"
#include <math.h>
#include <stdlib.h>

struct GmLiveSnapshot {
    GmLiveSnapshot *left, *right;
    GmLiveObservation *value;
    uint32_t references, count;
    int height;
    double end;
};

static double snapshot_memory[3], snapshot_work[3];
static int snapshot_observing;
static int snapshot_height(const GmLiveSnapshot *node) { return node ? node->height : 0; }
static int snapshot_compare(const GmLiveKey *a, const GmLiveKey *b) {
    if (snapshot_observing) ++snapshot_work[0];
    uint32_t x = gm_live_key_hash(a), y = gm_live_key_hash(b);
    if (x != y) return x < y ? -1 : 1;
    uintptr_t left = (uintptr_t)a, right = (uintptr_t)b;
    return left < right ? -1 : left > right;
}
int gm_live_snapshot_retain(GmLiveSnapshot *snapshot) {
    if (!snapshot) return 1;
    if (snapshot->references == UINT32_MAX) return 0;
    ++snapshot->references;
    if (snapshot_observing) ++snapshot_work[2];
    return 1;
}
void gm_live_snapshot_destroy(GmLiveSnapshot *snapshot) {
    if (!snapshot || --snapshot->references) return;
    gm_live_snapshot_destroy(snapshot->left); gm_live_snapshot_destroy(snapshot->right);
    gm_live_observation_destroy(snapshot->value);
    --snapshot_memory[0]; snapshot_memory[1] -= sizeof(*snapshot);
    gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, sizeof(*snapshot)); free(snapshot);
}
static GmLiveSnapshot *snapshot_share(const GmLiveSnapshot *node, int *status) {
    GmLiveSnapshot *shared = (GmLiveSnapshot *)node;
    if (!gm_live_snapshot_retain(shared)) { *status = 2; return NULL; }
    return shared;
}
static GmLiveSnapshot *snapshot_create(GmLiveObservation *value, GmLiveSnapshot *left,
    GmLiveSnapshot *right, int *status) {
    if (*status) return NULL;
    uint64_t count = 1 + (uint64_t)gm_live_snapshot_count(left) + gm_live_snapshot_count(right);
    if (count > UINT32_MAX) { *status = 1; return NULL; }
    GmLiveSnapshot *node = malloc(sizeof(*node));
    if (!node) { *status = 1; return NULL; }
    // Even an unpublished node can contribute to peak ownership before a
    // reference-capacity check rejects it.
    gm_allocation_add(GM_ALLOCATION_SNAPSHOT, sizeof(*node));
    if (!gm_live_snapshot_retain(left)) {
        gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, sizeof(*node)); free(node); *status = 2; return NULL;
    }
    if (!gm_live_snapshot_retain(right)) {
        gm_live_snapshot_destroy(left);
        gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, sizeof(*node)); free(node); *status = 2; return NULL;
    }
    if (!gm_live_observation_retain(value)) {
        gm_live_snapshot_destroy(left); gm_live_snapshot_destroy(right);
        gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, sizeof(*node)); free(node); *status = 2; return NULL;
    }
    int a = snapshot_height(left), b = snapshot_height(right);
    double end = -INFINITY, own;
    if (!gm_live_observation_timeless(value) && gm_live_observation_end(value, &own)) end = own == 0 ? 0 : own;
    end = fmax(end, fmax(gm_live_snapshot_end(left), gm_live_snapshot_end(right)));
    *node = (GmLiveSnapshot){left, right, value, 1, (uint32_t)count, 1 + (a > b ? a : b), end};
    ++snapshot_memory[0]; snapshot_memory[1] += sizeof(*node);
    if (snapshot_observing) ++snapshot_work[1];
    return node;
}
/* Construct rotations from borrowed children. Published nodes are never modified,
 * and every partial construction is released before reporting an allocation error. */
static GmLiveSnapshot *snapshot_balance(GmLiveObservation *value, GmLiveSnapshot *left,
    GmLiveSnapshot *right, int *status) {
    int balance = snapshot_height(left) - snapshot_height(right);
    if (balance > 1) {
        if (snapshot_height(left->left) >= snapshot_height(left->right)) {
            GmLiveSnapshot *next = snapshot_create(value, left->right, right, status);
            GmLiveSnapshot *root = snapshot_create(left->value, left->left, next, status);
            gm_live_snapshot_destroy(next); return root;
        }
        GmLiveSnapshot *middle = left->right;
        GmLiveSnapshot *a = snapshot_create(left->value, left->left, middle->left, status);
        GmLiveSnapshot *b = snapshot_create(value, middle->right, right, status);
        GmLiveSnapshot *root = snapshot_create(middle->value, a, b, status);
        gm_live_snapshot_destroy(a); gm_live_snapshot_destroy(b); return root;
    }
    if (balance < -1) {
        if (snapshot_height(right->right) >= snapshot_height(right->left)) {
            GmLiveSnapshot *next = snapshot_create(value, left, right->left, status);
            GmLiveSnapshot *root = snapshot_create(right->value, next, right->right, status);
            gm_live_snapshot_destroy(next); return root;
        }
        GmLiveSnapshot *middle = right->left;
        GmLiveSnapshot *a = snapshot_create(value, left, middle->left, status);
        GmLiveSnapshot *b = snapshot_create(right->value, middle->right, right->right, status);
        GmLiveSnapshot *root = snapshot_create(middle->value, a, b, status);
        gm_live_snapshot_destroy(a); gm_live_snapshot_destroy(b); return root;
    }
    return snapshot_create(value, left, right, status);
}
static GmLiveSnapshot *snapshot_update(const GmLiveSnapshot *node, const GmLiveKey *id,
    GmLiveObservation *value, int *status) {
    if (!node) return value ? snapshot_create(value, NULL, NULL, status) : NULL;
    int order = snapshot_compare(id, gm_live_observation_id(node->value));
    if (!order) {
        if (value) return gm_live_observation_equal(value, node->value) ? snapshot_share(node, status) :
            snapshot_create(value, node->left, node->right, status);
        if (!node->left) return snapshot_share(node->right, status);
        if (!node->right) return snapshot_share(node->left, status);
        const GmLiveSnapshot *next = node->right;
        while (next->left) next = next->left;
        GmLiveSnapshot *right = snapshot_update(node->right, gm_live_observation_id(next->value), NULL, status);
        GmLiveSnapshot *root = *status ? NULL : snapshot_balance(next->value, node->left, right, status);
        gm_live_snapshot_destroy(right); return root;
    }
    GmLiveSnapshot *child = snapshot_update(order < 0 ? node->left : node->right, id, value, status);
    if (*status) { gm_live_snapshot_destroy(child); return NULL; }
    if (child == (order < 0 ? node->left : node->right)) {
        gm_live_snapshot_destroy(child); return snapshot_share(node, status);
    }
    GmLiveSnapshot *root = snapshot_balance(node->value, order < 0 ? child : node->left,
        order < 0 ? node->right : child, status);
    gm_live_snapshot_destroy(child); return root;
}
GmLiveObservation *gm_live_snapshot_get(const GmLiveSnapshot *snapshot, const GmLiveKey *id) {
    if (!id) return NULL;
    while (snapshot) {
        int order = snapshot_compare(id, gm_live_observation_id(snapshot->value));
        if (!order) return snapshot->value;
        snapshot = order < 0 ? snapshot->left : snapshot->right;
    }
    return NULL;
}
uint32_t gm_live_snapshot_count(const GmLiveSnapshot *snapshot) { return snapshot ? snapshot->count : 0; }
double gm_live_snapshot_end(const GmLiveSnapshot *snapshot) { return snapshot ? snapshot->end : -INFINITY; }

static int snapshot_row_order(const void *left, const void *right) {
    const GmLiveReceiptRow *const *a = left, *const *b = right;
    return snapshot_compare((*a)->id, (*b)->id);
}
static GmLiveSnapshot *snapshot_build(const GmLiveReceiptRow *const *rows, uint32_t count, int *status) {
    if (!count || *status) return NULL;
    uint32_t middle = count / 2;
    GmLiveSnapshot *left = snapshot_build(rows, middle, status);
    GmLiveSnapshot *right = snapshot_build(rows + middle + 1, count - middle - 1, status);
    GmLiveSnapshot *root = snapshot_create(rows[middle]->observation, left, right, status);
    gm_live_snapshot_destroy(left); gm_live_snapshot_destroy(right); return root;
}
static int snapshot_row_present(const GmLiveReceiptRow *const *rows, uint32_t count, const GmLiveKey *id) {
    uint32_t left = 0, right = count;
    while (left < right) {
        uint32_t middle = left + (right - left) / 2;
        int order = snapshot_compare(id, rows[middle]->id);
        if (!order) return 1;
        if (order < 0) right = middle; else left = middle + 1;
    }
    return 0;
}
static void snapshot_remove_missing(const GmLiveSnapshot *previous, const GmLiveReceiptRow *const *rows,
    uint32_t count, GmLiveSnapshot **candidate, int *status) {
    if (!previous || *status) return;
    snapshot_remove_missing(previous->left, rows, count, candidate, status);
    if (*status) return;
    GmLiveKey *id = gm_live_observation_id(previous->value);
    if (!snapshot_row_present(rows, count, id)) {
        GmLiveSnapshot *next = snapshot_update(*candidate, id, NULL, status);
        if (*status) return;
        gm_live_snapshot_destroy(*candidate); *candidate = next;
    }
    snapshot_remove_missing(previous->right, rows, count, candidate, status);
}
int gm_live_snapshot_patch(const GmLiveSnapshot *previous, const GmLiveReceiptRow *rows,
    uint32_t count, int replace, GmLiveSnapshot **out) {
    if (!out || (count && !rows) || (replace != 0 && replace != 1)) return -1;
    for (uint32_t index = 0; index < count; ++index)
        if (!rows[index].id || (rows[index].observation && gm_live_observation_id(rows[index].observation) != rows[index].id) ||
            (replace && !rows[index].observation)) return -1;
    if (replace && !count) { *out = NULL; return 0; }
    const GmLiveReceiptRow **sorted = NULL;
    size_t bytes = 0;
    int status = 0;
    if (replace) {
        if (sizeof(*sorted) > SIZE_MAX / count) return 1;
        bytes = (size_t)count * sizeof(*sorted); sorted = malloc(bytes);
        if (!sorted) return 1;
        snapshot_memory[2] += bytes;
        gm_allocation_add(GM_ALLOCATION_SNAPSHOT, bytes);
        for (uint32_t index = 0; index < count; ++index) sorted[index] = &rows[index];
        qsort(sorted, count, sizeof(*sorted), snapshot_row_order);
        for (uint32_t index = 1; index < count; ++index) if (sorted[index - 1]->id == sorted[index]->id) {
            snapshot_memory[2] -= bytes;
            gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, bytes); free(sorted); return -1;
        }
    }
    GmLiveSnapshot *candidate = replace && !previous ? snapshot_build(sorted, count, &status) : snapshot_share(previous, &status);
    if (previous || !replace) for (uint32_t index = 0; index < count && !status; ++index) {
        const GmLiveReceiptRow *row = replace ? sorted[index] : &rows[index];
        GmLiveSnapshot *next = snapshot_update(candidate, row->id, row->observation, &status);
        if (!status) { gm_live_snapshot_destroy(candidate); candidate = next; }
    }
    if (replace && previous && !status) snapshot_remove_missing(previous, sorted, count, &candidate, &status);
    if (sorted) {
        snapshot_memory[2] -= bytes;
        gm_allocation_remove(GM_ALLOCATION_SNAPSHOT, bytes); free(sorted);
    }
    if (status) { gm_live_snapshot_destroy(candidate); return status; }
    *out = candidate; return 0;
}
const double *gm_live_snapshot_memory(void) { return snapshot_memory; }
const double *gm_live_snapshot_observe(int enabled) { snapshot_observing = enabled != 0; return snapshot_work; }
