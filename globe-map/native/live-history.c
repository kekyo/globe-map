// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-history.h"
#include "allocation-observation.h"
#include "live-log-internal.h"
#include "live-base.h"
#include "live-times.h"
#include "json-size.h"

#include <math.h>
#include <limits.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define HISTORY_SAFE UINT64_C(9007199254740991)
#define HISTORY_DATE 8640000000000000.0
#define HISTORY_BUCKETS 8192u

typedef struct HistoryGap HistoryGap;
typedef struct HistoryBase HistoryBase;
typedef struct HistorySaved HistorySaved;
typedef struct HistoryChange HistoryChange;
typedef struct HistoryTransaction HistoryTransaction;
typedef struct HistoryEvidence HistoryEvidence;
typedef struct {
    LogIndexNode node;
    HistoryEvidence *entry;
    uint32_t kind;
} HistoryEvidenceSlot;
struct HistoryEvidence {
    HistoryEvidence *next;
    GmLiveKey *id;
    uint64_t snapshot[2], batches[2], membership_refs;
    HistoryEvidenceSlot slots[2];
    LogIndexNode *events, *receipts, *memberships;
};

typedef union {
    struct { size_t bytes; uint32_t category; } value;
    double alignment;
    void *pointer_alignment;
} HistoryAllocation;

static double history_memory[6], history_work[29];
static int history_observing;

static void *history_alloc(size_t size, uint32_t category) {
    if (size > SIZE_MAX - sizeof(HistoryAllocation)) return NULL;
    HistoryAllocation *allocation = malloc(sizeof(*allocation) + size);
    if (!allocation) return NULL;
    allocation->value.bytes = sizeof(*allocation) + size; allocation->value.category = category;
    gm_allocation_add(GM_ALLOCATION_HISTORY, allocation->value.bytes);
    history_memory[category] += (double)allocation->value.bytes;
    memset(allocation + 1, 0, size); return allocation + 1;
}
static void history_free(void *pointer) {
    if (!pointer) return;
    HistoryAllocation *allocation = (HistoryAllocation *)pointer - 1;
    history_memory[allocation->value.category] -= (double)allocation->value.bytes;
    gm_allocation_remove(GM_ALLOCATION_HISTORY, allocation->value.bytes); free(allocation);
}
static void history_category(void *pointer, uint32_t category) {
    if (!pointer) return;
    HistoryAllocation *allocation = (HistoryAllocation *)pointer - 1;
    history_memory[allocation->value.category] -= (double)allocation->value.bytes;
    allocation->value.category = category;
    history_memory[category] += (double)allocation->value.bytes;
}
static int history_safe(double value) { return isfinite(value) && value >= 0 && floor(value) == value && value <= (double)HISTORY_SAFE; }
static int history_utc(double value) { return isfinite(value) && floor(value) == value && fabs(value) <= HISTORY_DATE; }
static double history_max(double a, double b) {
    /* ECMAScript Math.max selects positive zero when either operand is positive. */
    if (a == 0 && b == 0) return signbit(a) && signbit(b) ? -0.0 : 0.0;
    return fmax(a, b);
}

struct HistoryGap {
    HistoryGap *next;
    uint64_t generation;
    double start, end;
    uint32_t clock, has_end, length;
    unsigned char reason[];
};
struct HistoryBase {
    HistoryBase *next;
    uint64_t generation;
    int clock;
    GmLiveBase *value;
};
typedef struct {
    GmLiveEvaluation *result;
    uint64_t *sequences;
    uint32_t *table;
    uint32_t count, capacity;
} HistoryEvaluationBundle;
static void history_evaluation_dispose(HistoryEvaluationBundle *bundle);
struct GmLiveBudget {
    uint32_t references, count, capacity;
    uint64_t maximum;
    GmLiveHistory *first, *last, *pending, *pending_last;
    double *output, info[3];
    int error;
};
struct GmLiveHistory {
    GmLiveBudget *budget;
    GmLiveHistory *previous, *next, *pending_next;
    GmLiveLog *log;
    GmLiveAdmission *candidate;
    HistoryGap *gaps;
    HistoryBase *bases;
    HistoryEvidence **evidence;
    LogIndexNode *evidence_root, *issue_root;
    LogIndexNode *event_root, *snapshot_root;
    LogReceiptIndex *receipt_root[2];
    GmLiveTimes *native_times[2];
    GmLiveCoverage *coverage;
    HistoryEvaluationBundle pin;
    uint64_t pin_bytes;
    double pin_info[4];
    int pin_missing;
    uint64_t maximum, generation, segment, revision, conflicts;
    uint64_t validity_epoch;
    uint64_t reconstruction_bytes, gap_bytes, base_bytes;
    uint32_t reconstructed_ids;
    double projection_info[4];
    double retention, tolerance, info[24], adjacent[2];
    double summary[27], generation_range[3];
    double *ranges;
    unsigned char *gap_output;
    uint32_t range_capacity, gap_capacity;
    int clock, valid_time, recording, stopped, marked, closed, closing;
    int interval_metadata, versioned_intervals, error, input_error;
};
struct HistorySaved {
    HistorySaved *next;
    GmLiveHistory *owner;
    GmLiveHistory state;
    GmLiveLog log;
};
/* Every journal item is allocated before its corresponding mutation. */
enum { HISTORY_MAP, HISTORY_NEW_FRAME, HISTORY_RETIRED_FRAME,
    HISTORY_GAP, HISTORY_POINTER, HISTORY_BASE_EDIT, HISTORY_NEW_BASE, HISTORY_OLD_BASE,
    HISTORY_FRAME_FIELDS, HISTORY_EVIDENCE, HISTORY_EVIDENCE_TABLE, HISTORY_ISSUE, HISTORY_EVENT_INDEX,
    HISTORY_RECEIPT_INDEX, HISTORY_NATIVE_TIME, HISTORY_MEMBERSHIP_INDEX,
    HISTORY_COVERAGE_FIELDS, HISTORY_COVERAGE_EDIT, HISTORY_NEW_COVERAGE, HISTORY_OLD_COVERAGE, HISTORY_PIN };
struct HistoryChange {
    HistoryChange *previous;
    int kind;
    union {
        struct { GmLiveLog *owner; LogUndo *undo; } map;
        LogFrame *frame;
        struct { HistoryGap **link; HistoryGap *before, *after; } gap;
        struct { void **link; void *before; } pointer;
        GmLiveBaseEdit *base_edit;
        HistoryBase *base;
        struct { LogFrame *target; LogFrame before, after; uint32_t fields; } frame_fields;
        struct { GmLiveHistory *owner; HistoryEvidence *entry; uint64_t snapshot[2], batches[2], membership_refs; int before, after; } evidence;
        HistoryEvidence **evidence_table;
        struct { GmLiveHistory *owner; LogFrame *frame; int added; } issue;
        GmLiveTimesEdit *native_time;
        GmLiveCoverage *coverage_owner;
        GmLiveCoverageEdit *coverage_edit;
        struct { HistoryEvaluationBundle before, after; } pin;
        struct {
            GmLiveHistory *owner;
            LogFrame *frame;
            GmLiveCoverageCandidate **before, **after;
            uint32_t count;
            int selected;
        } coverage_fields;
    } value;
};
struct HistoryTransaction {
    GmLiveBudget *budget;
    HistorySaved *saved;
    HistoryChange *changes;
    GmLiveHistory **old_pending;
    uint32_t old_pending_count;
    GmLiveAdmission *admission;
    GmLiveHistory *source;
    int error;
};

typedef int (*HistoryIndexCompare)(const LogIndexNode *, const LogIndexNode *);
typedef struct {
    uint64_t count[2], full[2];
    double validity[2], max_event;
} HistoryReceiptSummary;
static void history_receipt_set(LogReceiptIndex *node) {
    const GmLiveReceiptInfo *info = &node->frame->info;
    node->height = 1; node->first_generation = node->last_generation = info->generation;
    node->first_sequence = node->last_sequence = info->sequence;
    node->min_event = info->event_eligible ? info->event : INFINITY;
    node->max_event = info->event_eligible ? info->event : -INFINITY;
    node->selected = node == &node->frame->receipt_index[1] && node->frame->coverage_selected;
    for (int clock = 0; clock < 2; ++clock) {
        int eligible = clock ? info->event_eligible : info->arrival;
        node->count[clock] = eligible != 0; node->full[clock] = eligible && !info->kind;
        node->full_min[clock] = node->full[clock] ? clock ? info->event : info->received : INFINITY;
        node->full_max[clock] = node->full[clock] ? clock ? info->event : info->received : -INFINITY;
        node->validity[clock] = eligible && (node->frame->validity_present & (1u << clock)) ? node->frame->validity_end[clock] : -INFINITY;
    }
    LogReceiptIndex *children[2] = {node->left, node->right};
    for (int child = 0; child < 2; ++child) if (children[child]) {
        const LogReceiptIndex *part = children[child];
        if (node == &node->frame->receipt_index[1]) node->selected += part->selected;
        if (node->height <= part->height) node->height = part->height + 1;
        if (part->first_generation < node->first_generation) node->first_generation = part->first_generation;
        if (part->last_generation > node->last_generation) node->last_generation = part->last_generation;
        if (part->first_sequence < node->first_sequence) node->first_sequence = part->first_sequence;
        if (part->last_sequence > node->last_sequence) node->last_sequence = part->last_sequence;
        node->min_event = fmin(node->min_event, part->min_event); node->max_event = fmax(node->max_event, part->max_event);
        for (int clock = 0; clock < 2; ++clock) {
            node->count[clock] += part->count[clock]; node->full[clock] += part->full[clock];
            node->full_min[clock] = fmin(node->full_min[clock], part->full_min[clock]);
            node->full_max[clock] = fmax(node->full_max[clock], part->full_max[clock]);
            node->validity[clock] = history_max(node->validity[clock], part->validity[clock]);
        }
    }
}
static int history_receipt_height(const LogReceiptIndex *node) { return node ? node->height : 0; }
static LogReceiptIndex *history_receipt_left(LogReceiptIndex *node) {
    LogReceiptIndex *next = node->right; node->right = next->left; next->left = node;
    history_receipt_set(node); history_receipt_set(next); return next;
}
static LogReceiptIndex *history_receipt_right(LogReceiptIndex *node) {
    LogReceiptIndex *next = node->left; node->left = next->right; next->right = node;
    history_receipt_set(node); history_receipt_set(next); return next;
}
static LogReceiptIndex *history_receipt_balance(LogReceiptIndex *node) {
    if (!node) return NULL;
    history_receipt_set(node);
    int balance = history_receipt_height(node->left) - history_receipt_height(node->right);
    if (balance > 1) {
        if (history_receipt_height(node->left->left) < history_receipt_height(node->left->right)) node->left = history_receipt_left(node->left);
        return history_receipt_right(node);
    }
    if (balance < -1) {
        if (history_receipt_height(node->right->right) < history_receipt_height(node->right->left)) node->right = history_receipt_right(node->right);
        return history_receipt_left(node);
    }
    return node;
}
static int history_receipt_compare(const LogReceiptIndex *a, const LogReceiptIndex *b, int clock) {
    if (history_observing) ++history_work[13];
    const GmLiveReceiptInfo *left = &a->frame->info, *right = &b->frame->info;
    if (left->generation != right->generation) return left->generation < right->generation ? -1 : 1;
    if (clock && left->event != right->event) return left->event < right->event ? -1 : 1;
    return left->sequence < right->sequence ? -1 : left->sequence > right->sequence;
}
static LogReceiptIndex *history_receipt_insert(LogReceiptIndex *root, LogReceiptIndex *node, int clock) {
    if (!root) { node->left = node->right = NULL; history_receipt_set(node); return node; }
    if (history_receipt_compare(node, root, clock) < 0) root->left = history_receipt_insert(root->left, node, clock);
    else root->right = history_receipt_insert(root->right, node, clock);
    return history_receipt_balance(root);
}
static LogReceiptIndex *history_receipt_minimum(LogReceiptIndex *root, LogReceiptIndex **minimum) {
    if (!root->left) { *minimum = root; return root->right; }
    root->left = history_receipt_minimum(root->left, minimum); return history_receipt_balance(root);
}
static LogReceiptIndex *history_receipt_remove(LogReceiptIndex *root, const LogReceiptIndex *node, int clock) {
    if (!root) return NULL;
    int order = history_receipt_compare(node, root, clock);
    if (order < 0) root->left = history_receipt_remove(root->left, node, clock);
    else if (order > 0) root->right = history_receipt_remove(root->right, node, clock);
    else {
        if (!root->right) return root->left;
        LogReceiptIndex *next, *right = history_receipt_minimum(root->right, &next);
        next->left = root->left; next->right = right; return history_receipt_balance(next);
    }
    return history_receipt_balance(root);
}
static void history_receipt_update(GmLiveHistory *owner, LogFrame *frame, int added) {
    for (int clock = 0; clock < 2; ++clock) if (!clock || frame->info.event_eligible) {
        LogReceiptIndex *node = &frame->receipt_index[clock]; node->frame = frame;
        owner->receipt_root[clock] = added ? history_receipt_insert(owner->receipt_root[clock], node, clock) :
            history_receipt_remove(owner->receipt_root[clock], node, clock);
    }
}
static void history_receipt_refresh_selected(LogReceiptIndex *node, const LogFrame *frame) {
    if (!node) return;
    int order = history_receipt_compare(&frame->receipt_index[1], node, 1);
    if (order < 0) history_receipt_refresh_selected(node->left, frame);
    else if (order > 0) history_receipt_refresh_selected(node->right, frame);
    history_receipt_set(node);
}
static void history_receipt_sum(const LogReceiptIndex *node, uint64_t generation, uint64_t begin, uint64_t end,
    double floor, HistoryReceiptSummary *out) {
    if (!node) return;
    if (history_observing) ++history_work[14];
    if (node->last_generation < generation || node->first_generation > generation ||
        node->last_sequence < begin || node->first_sequence >= end || node->max_event < floor) return;
    if (node->first_generation == generation && node->last_generation == generation &&
        node->first_sequence >= begin && node->last_sequence < end && node->min_event >= floor) {
        for (int clock = 0; clock < 2; ++clock) {
            out->count[clock] += node->count[clock]; out->full[clock] += node->full[clock];
            out->validity[clock] = history_max(out->validity[clock], node->validity[clock]);
        }
        out->max_event = fmax(out->max_event, node->max_event); return;
    }
    const GmLiveReceiptInfo *info = &node->frame->info;
    if (info->generation == generation && info->sequence >= begin && info->sequence < end &&
        (floor == -INFINITY || (info->event_eligible && info->event >= floor))) {
        out->max_event = fmax(out->max_event, info->event_eligible ? info->event : -INFINITY);
        for (int clock = 0; clock < 2; ++clock) if (clock ? info->event_eligible : info->arrival) {
            ++out->count[clock]; out->full[clock] += !info->kind;
            if (node->frame->validity_present & (1u << clock)) out->validity[clock] = history_max(out->validity[clock], node->frame->validity_end[clock]);
        }
    }
    history_receipt_sum(node->left, generation, begin, end, floor, out);
    history_receipt_sum(node->right, generation, begin, end, floor, out);
}
static HistoryReceiptSummary history_receipts(const GmLiveHistory *owner, int order, uint64_t generation,
    uint64_t begin, uint64_t end, double floor) {
    HistoryReceiptSummary result = {{0}, {0}, {-INFINITY, -INFINITY}, -INFINITY};
    history_receipt_sum(owner->receipt_root[order], generation, begin, end, floor, &result); return result;
}
static uint64_t history_next_generation(const GmLiveHistory *owner, uint64_t previous) {
    const LogReceiptIndex *node = owner->receipt_root[0]; uint64_t result = 0;
    while (node) {
        if (history_observing) ++history_work[14];
        if (node->frame->info.generation > previous) { result = node->frame->info.generation; node = node->left; }
        else node = node->right;
    }
    return result;
}
static uint64_t history_generation_begin(const GmLiveHistory *owner, uint64_t generation) {
    const LogReceiptIndex *node = owner->receipt_root[0]; uint64_t result = UINT64_MAX;
    while (node) {
        if (history_observing) ++history_work[14];
        if (node->frame->info.generation >= generation) { result = node->frame->info.sequence; node = node->left; }
        else node = node->right;
    }
    return result;
}
static int history_selected_span(const GmLiveHistory *owner, int clock, uint64_t generation, uint64_t begin, uint64_t end, double floor) {
    HistoryReceiptSummary selected = history_receipts(owner, 0, generation, begin, end, -INFINITY);
    return clock ? selected.count[1] && selected.max_event >= floor : selected.count[0] != 0;
}
static double history_next_full(const LogReceiptIndex *node, int clock, uint64_t generation, double time, double floor) {
    if (!node) return INFINITY;
    if (history_observing) ++history_work[14];
    if (node->last_generation < generation || node->first_generation > generation ||
        !node->full[clock] || node->full_max[clock] <= time || (clock && node->max_event < floor)) return INFINITY;
    if (node->first_generation == generation && node->last_generation == generation &&
        node->full_min[clock] > time && (!clock || node->full_min[clock] >= floor)) return node->full_min[clock];
    const GmLiveReceiptInfo *info = &node->frame->info;
    double at = clock ? info->event : info->received;
    double result = info->generation == generation && !info->kind && (clock ? info->event_eligible : info->arrival) &&
        at > time && (!clock || at >= floor) ? at : INFINITY;
    result = fmin(result, history_next_full(node->left, clock, generation, time, floor));
    return fmin(result, history_next_full(node->right, clock, generation, time, floor));
}
typedef void (*HistoryIndexUpdate)(LogIndexNode *);
static int history_index_height(const LogIndexNode *node) { return node ? node->height : 0; }
static void history_index_height_set(LogIndexNode *node, HistoryIndexUpdate update) {
    int left = history_index_height(node->left), right = history_index_height(node->right);
    node->height = 1 + (left > right ? left : right);
    if (update) update(node);
}
static LogIndexNode *history_index_left(LogIndexNode *node, HistoryIndexUpdate update) {
    LogIndexNode *next = node->right; node->right = next->left; next->left = node;
    history_index_height_set(node, update); history_index_height_set(next, update); return next;
}
static LogIndexNode *history_index_right(LogIndexNode *node, HistoryIndexUpdate update) {
    LogIndexNode *next = node->left; node->left = next->right; next->right = node;
    history_index_height_set(node, update); history_index_height_set(next, update); return next;
}
static LogIndexNode *history_index_balance(LogIndexNode *node, HistoryIndexUpdate update) {
    if (!node) return NULL;
    history_index_height_set(node, update);
    int balance = history_index_height(node->left) - history_index_height(node->right);
    if (balance > 1) {
        if (history_index_height(node->left->left) < history_index_height(node->left->right)) node->left = history_index_left(node->left, update);
        return history_index_right(node, update);
    }
    if (balance < -1) {
        if (history_index_height(node->right->right) < history_index_height(node->right->left)) node->right = history_index_right(node->right, update);
        return history_index_left(node, update);
    }
    return node;
}
static LogIndexNode *history_index_insert_aug(LogIndexNode *root, LogIndexNode *node, HistoryIndexCompare compare, HistoryIndexUpdate update) {
    if (!root) { node->left = node->right = NULL; node->height = 1; if (update) update(node); return node; }
    if (compare(node, root) < 0) root->left = history_index_insert_aug(root->left, node, compare, update);
    else root->right = history_index_insert_aug(root->right, node, compare, update);
    return history_index_balance(root, update);
}
static LogIndexNode *history_index_minimum(LogIndexNode *root, LogIndexNode **minimum, HistoryIndexUpdate update) {
    if (!root->left) { *minimum = root; return root->right; }
    root->left = history_index_minimum(root->left, minimum, update); return history_index_balance(root, update);
}
static LogIndexNode *history_index_remove_aug(LogIndexNode *root, const LogIndexNode *node, HistoryIndexCompare compare, HistoryIndexUpdate update) {
    if (!root) return NULL;
    int order = compare(node, root);
    if (order < 0) root->left = history_index_remove_aug(root->left, node, compare, update);
    else if (order > 0) root->right = history_index_remove_aug(root->right, node, compare, update);
    else {
        if (!root->right) return root->left;
        LogIndexNode *next, *right = history_index_minimum(root->right, &next, update);
        next->left = root->left; next->right = right; return history_index_balance(next, update);
    }
    return history_index_balance(root, update);
}
static LogIndexNode *history_index_insert(LogIndexNode *root, LogIndexNode *node, HistoryIndexCompare compare) {
    return history_index_insert_aug(root, node, compare, NULL);
}
static LogIndexNode *history_index_remove(LogIndexNode *root, const LogIndexNode *node, HistoryIndexCompare compare) {
    return history_index_remove_aug(root, node, compare, NULL);
}
static int history_issue_compare(const LogIndexNode *left, const LogIndexNode *right) {
    if (history_observing) ++history_work[7];
    const GmLiveReceiptInfo *a = &((const LogFrame *)left)->info, *b = &((const LogFrame *)right)->info;
    if (a->generation != b->generation) return a->generation < b->generation ? -1 : 1;
    if (a->event != b->event) return a->event < b->event ? -1 : 1;
    if (a->issued != b->issued) return a->issued < b->issued ? -1 : 1;
    return a->sequence < b->sequence ? -1 : a->sequence > b->sequence;
}
static LogFrame *history_snapshot_frame(const LogIndexNode *node) {
    return (LogFrame *)((unsigned char *)node - offsetof(LogFrame, snapshot_index));
}
static LogOperationIndex *history_event_item(const LogIndexNode *node, int global) {
    return (LogOperationIndex *)((unsigned char *)node - (global ? offsetof(LogOperationIndex, global_node) : 0));
}
static int history_order(uint64_t ag, double at, uint64_t as, uint64_t bg, double bt, uint64_t bs) {
    if (ag != bg) return ag < bg ? -1 : 1;
    if (at != bt) return at < bt ? -1 : 1;
    return as < bs ? -1 : as > bs;
}
static int history_event_compare(const LogIndexNode *left, const LogIndexNode *right, int global) {
    if (history_observing) ++history_work[9];
    const LogOperationIndex *a = history_event_item(left, global), *b = history_event_item(right, global);
    const GmLiveReceiptRow *ar = &a->frame->operations[a->row], *br = &b->frame->operations[b->row];
    return history_order(a->frame->info.generation, ar->event, ar->sequence, b->frame->info.generation, br->event, br->sequence);
}
static int history_id_event_compare(const LogIndexNode *a, const LogIndexNode *b) { return history_event_compare(a, b, 0); }
static int history_global_event_compare(const LogIndexNode *a, const LogIndexNode *b) { return history_event_compare(a, b, 1); }
static LogOperationIndex *history_operation_receipt(const LogIndexNode *node) {
    return (LogOperationIndex *)((unsigned char *)node - offsetof(LogOperationIndex, receipt_node));
}
static int history_operation_receipt_compare(const LogIndexNode *a, const LogIndexNode *b) {
    if (history_observing) ++history_work[15];
    const LogOperationIndex *left = history_operation_receipt(a), *right = history_operation_receipt(b);
    int order = history_order(left->frame->info.generation, 0, left->frame->info.sequence,
        right->frame->info.generation, 0, right->frame->info.sequence);
    return order ? order : left->row < right->row ? -1 : left->row > right->row;
}
static void history_operation_receipt_set(LogIndexNode *node) {
    LogOperationIndex *item = history_operation_receipt(node);
    const GmLiveReceiptInfo *info = &item->frame->info;
    item->first_generation = item->last_generation = info->generation;
    item->arrivals = info->arrival != 0; item->max_receipt_event = info->event_eligible ? info->event : -INFINITY;
    LogIndexNode *children[2] = {node->left, node->right};
    for (int i = 0; i < 2; ++i) if (children[i]) {
        const LogOperationIndex *part = history_operation_receipt(children[i]);
        if (part->first_generation < item->first_generation) item->first_generation = part->first_generation;
        if (part->last_generation > item->last_generation) item->last_generation = part->last_generation;
        item->arrivals += part->arrivals; item->max_receipt_event = fmax(item->max_receipt_event, part->max_receipt_event);
    }
}
static int history_operation_selected(const LogIndexNode *node, uint64_t generation, int clock, double floor) {
    if (!node) return 0;
    if (history_observing) ++history_work[15];
    const LogOperationIndex *item = history_operation_receipt(node);
    if (item->last_generation < generation || item->first_generation > generation ||
        (clock ? item->max_receipt_event == -INFINITY || item->max_receipt_event < floor : !item->arrivals)) return 0;
    if (item->first_generation == generation && item->last_generation == generation) return 1;
    const GmLiveReceiptInfo *info = &item->frame->info;
    if (info->generation == generation && (clock ? info->event_eligible && info->event >= floor : info->arrival)) return 1;
    return history_operation_selected(node->left, generation, clock, floor) || history_operation_selected(node->right, generation, clock, floor);
}
static int history_membership_compare(const LogIndexNode *left, const LogIndexNode *right) {
    if (history_observing) ++history_work[15];
    const LogMembershipIndex *a = (const LogMembershipIndex *)left, *b = (const LogMembershipIndex *)right;
    return a->frame->info.sequence < b->frame->info.sequence ? -1 : a->frame->info.sequence > b->frame->info.sequence;
}
static const LogMembershipIndex *history_membership_at(const LogIndexNode *node, uint64_t sequence, int after) {
    const LogMembershipIndex *result = NULL;
    while (node) {
        if (history_observing) ++history_work[15];
        const LogMembershipIndex *item = (const LogMembershipIndex *)node;
        if ((item->frame->info.sequence > sequence) == after) {
            result = item; node = after ? node->left : node->right;
        } else node = after ? node->right : node->left;
    }
    return result;
}
static int history_snapshot_compare(const LogIndexNode *left, const LogIndexNode *right) {
    if (history_observing) ++history_work[9];
    const GmLiveReceiptInfo *a = &history_snapshot_frame(left)->info, *b = &history_snapshot_frame(right)->info;
    return history_order(a->generation, a->event, a->sequence, b->generation, b->event, b->sequence);
}
typedef struct {
    LogFrame *frame;
    const GmLiveReceiptRow *row;
    double time;
    uint64_t sequence;
} HistoryUnit;
typedef struct {
    const LogIndexNode *stack[128];
    uint32_t count;
    uint64_t generation;
    int kind;
} HistoryCursor;
static HistoryUnit history_unit(const LogIndexNode *node, int kind) {
    if (!kind) {
        LogFrame *frame = history_snapshot_frame(node);
        return (HistoryUnit){frame, NULL, frame->info.event, frame->info.sequence};
    }
    LogOperationIndex *item = history_event_item(node, kind == 2);
    const GmLiveReceiptRow *row = &item->frame->operations[item->row];
    return (HistoryUnit){item->frame, row, row->event, row->sequence};
}
static void history_cursor_push(HistoryCursor *cursor, const LogIndexNode *node) {
    while (node) {
        if (history_observing) ++history_work[9];
        HistoryUnit unit = history_unit(node, cursor->kind);
        if (unit.frame->info.generation < cursor->generation) node = node->right;
        else { cursor->stack[cursor->count++] = node; node = node->left; }
    }
}
static HistoryUnit history_cursor_next(HistoryCursor *cursor) {
    if (!cursor->count) return (HistoryUnit){0};
    const LogIndexNode *node = cursor->stack[--cursor->count];
    HistoryUnit unit = history_unit(node, cursor->kind);
    if (unit.frame->info.generation != cursor->generation) { cursor->count = 0; return (HistoryUnit){0}; }
    history_cursor_push(cursor, node->right); return unit;
}
static int history_index_has_time(const LogIndexNode *node, int kind, uint64_t generation, double time) {
    while (node) {
        if (history_observing) ++history_work[9];
        HistoryUnit unit = history_unit(node, kind);
        if (unit.frame->info.generation == generation && unit.time == time) return 1;
        node = unit.frame->info.generation < generation ||
            (unit.frame->info.generation == generation && unit.time < time) ? node->right : node->left;
    }
    return 0;
}
static int history_evidence_compare(const LogIndexNode *left, const LogIndexNode *right) {
    if (history_observing) ++history_work[7];
    const HistoryEvidenceSlot *a = (const HistoryEvidenceSlot *)left, *b = (const HistoryEvidenceSlot *)right;
    uint64_t x = a->entry->snapshot[a->kind], y = b->entry->snapshot[b->kind];
    if (x != y) return x < y ? -1 : 1;
    uintptr_t ai = (uintptr_t)a->entry->id, bi = (uintptr_t)b->entry->id;
    if (ai != bi) return ai < bi ? -1 : 1;
    return a->kind < b->kind ? -1 : a->kind > b->kind;
}
static HistoryEvidence *history_evidence_find(const GmLiveHistory *owner, const GmLiveKey *id) {
    if (!owner->evidence) return NULL;
    for (HistoryEvidence *entry = owner->evidence[gm_live_key_hash(id) % HISTORY_BUCKETS]; entry; entry = entry->next) {
        if (history_observing) ++history_work[6];
        if (entry->id == id) return entry;
    }
    return NULL;
}
static void history_evidence_unlink(GmLiveHistory *owner, HistoryEvidence *entry) {
    HistoryEvidence **link = &owner->evidence[gm_live_key_hash(entry->id) % HISTORY_BUCKETS];
    while (*link != entry) link = &(*link)->next;
    *link = entry->next;
}
static void history_evidence_link(GmLiveHistory *owner, HistoryEvidence *entry) {
    HistoryEvidence **link = &owner->evidence[gm_live_key_hash(entry->id) % HISTORY_BUCKETS];
    entry->next = *link; *link = entry;
}
static void history_evidence_restore(GmLiveHistory *owner, HistoryEvidence *entry,
    const uint64_t *snapshot, const uint64_t *batches) {
    for (unsigned kind = 0; kind < 2; ++kind) if (entry->snapshot[kind])
        owner->evidence_root = history_index_remove(owner->evidence_root, &entry->slots[kind].node, history_evidence_compare);
    memcpy(entry->snapshot, snapshot, sizeof(entry->snapshot)); memcpy(entry->batches, batches, sizeof(entry->batches));
    for (unsigned kind = 0; kind < 2; ++kind) if (entry->snapshot[kind])
        owner->evidence_root = history_index_insert(owner->evidence_root, &entry->slots[kind].node, history_evidence_compare);
}
static void history_evidence_destroy(HistoryEvidence *entry) {
    gm_live_key_destroy(entry->id); history_free(entry);
}

static int history_charge(uint64_t *remaining, uint64_t bytes) {
    if (bytes > *remaining) return 0;
    *remaining -= bytes; return 1;
}
static uint64_t history_bytes(const GmLiveHistory *history) {
    const GmLiveLog *log = history->log;
    uint64_t remaining = HISTORY_SAFE;
    if (log->count > HISTORY_SAFE / 96 || !history_charge(&remaining, log->count * 96) ||
        !history_charge(&remaining, log->payload_bytes) || !history_charge(&remaining, log->membership_bytes) ||
        !history_charge(&remaining, log->operation_bytes) || !history_charge(&remaining, history->reconstruction_bytes) ||
        !history_charge(&remaining, history->gap_bytes) || !history_charge(&remaining, history->base_bytes) ||
        !history_charge(&remaining, history->pin_bytes)) return HISTORY_SAFE + 1;
    return HISTORY_SAFE - remaining;
}
static uint64_t history_total(const GmLiveBudget *budget) {
    uint64_t remaining = HISTORY_SAFE;
    for (const GmLiveHistory *owner = budget->first; owner; owner = owner->next)
        if (!owner->closing && !history_charge(&remaining, history_bytes(owner))) return HISTORY_SAFE + 1;
    return HISTORY_SAFE - remaining;
}
static uint64_t history_pin_total(const GmLiveBudget *budget, const GmLiveHistory *except) {
    uint64_t remaining = HISTORY_SAFE;
    for (const GmLiveHistory *owner = budget->first; owner; owner = owner->next)
        if (owner != except && !owner->closing && !history_charge(&remaining, owner->pin_bytes)) return HISTORY_SAFE + 1;
    return HISTORY_SAFE - remaining;
}
static int history_pin_pending(const GmLiveHistory *owner) {
    return owner->pin.result && gm_live_evaluation_info(owner->pin.result)[7] != (double)owner->revision;
}
static void history_mark(GmLiveHistory *owner) {
    if (owner->marked || owner->closed || owner->closing) return;
    owner->marked = 1; owner->pending_next = NULL;
    GmLiveBudget *budget = owner->budget;
    if (budget->pending_last) budget->pending_last->pending_next = owner; else budget->pending = owner;
    budget->pending_last = owner;
    if (history_observing) ++history_work[5];
}
static int history_changed(HistoryTransaction *transaction, GmLiveHistory *owner) {
    if (owner->revision == HISTORY_SAFE || owner->validity_epoch == UINT64_MAX) { transaction->error = 2; return 0; }
    ++owner->revision; ++owner->validity_epoch; history_mark(owner); return 1;
}
static void history_unmark(GmLiveHistory *owner) {
    GmLiveBudget *budget = owner->budget;
    GmLiveHistory *previous = NULL, *item = budget->pending;
    while (item && item != owner) { previous = item; item = item->pending_next; }
    if (!item) return;
    if (previous) previous->pending_next = item->pending_next; else budget->pending = item->pending_next;
    if (budget->pending_last == item) budget->pending_last = previous;
    item->marked = 0; item->pending_next = NULL;
}

GmLiveBudget *gm_live_budget_create(double maximum) {
    if (!history_safe(maximum)) return NULL;
    GmLiveBudget *budget = history_alloc(sizeof(*budget), 1);
    if (!budget) return NULL;
    ++history_memory[0]; budget->references = 1; budget->maximum = (uint64_t)maximum;
    return budget;
}
int gm_live_budget_error(const GmLiveBudget *budget) { return budget ? budget->error : -1; }
const double *gm_live_budget_info(GmLiveBudget *budget) {
    if (!budget) return NULL;
    budget->info[0] = (double)budget->maximum; budget->info[1] = (double)history_total(budget); budget->info[2] = budget->count;
    return budget->info;
}
const double *gm_live_budget_drain(GmLiveBudget *budget) {
    if (!budget) return NULL;
    if (!budget->output) { budget->info[0] = 0; return budget->info; }
    uint32_t count = 0;
    while (budget->pending) {
        GmLiveHistory *owner = budget->pending; budget->pending = owner->pending_next;
        owner->marked = 0; owner->pending_next = NULL;
        budget->output[++count] = (double)(uintptr_t)owner;
    }
    budget->pending_last = NULL; budget->output[0] = count; return budget->output;
}
void gm_live_budget_release(GmLiveBudget *budget) {
    if (!budget || --budget->references) return;
    history_free(budget->output); --history_memory[0]; history_free(budget);
}

static int history_save(HistoryTransaction *transaction, GmLiveHistory *owner) {
    for (HistorySaved *saved = transaction->saved; saved; saved = saved->next) if (saved->owner == owner) return 1;
    HistorySaved *saved = history_alloc(sizeof(*saved), 4);
    if (!saved) { transaction->error = 1; return 0; }
    saved->owner = owner; saved->state = *owner; saved->log = *owner->log;
    saved->next = transaction->saved; transaction->saved = saved; return 1;
}
static HistoryChange *history_journal(HistoryTransaction *transaction, int kind) {
    HistoryChange *change = history_alloc(sizeof(*change), 4);
    if (!change) { transaction->error = 1; return NULL; }
    change->kind = kind; change->previous = transaction->changes; transaction->changes = change; return change;
}
static void history_latest(const GmLiveHistory *owner, int clock, GmLiveLatestInfo *out);
static double history_query_floor(const GmLiveHistory *owner, int clock, uint64_t generation);
static int history_coverage_edit(HistoryTransaction *transaction, GmLiveHistory *owner,
    LogFrame *frame, const GmLiveReceiptRow *row, GmLiveCoverageCandidate *candidate,
    GmLiveCoverageCandidate **out) {
    HistoryChange *change = history_journal(transaction, HISTORY_COVERAGE_EDIT);
    if (!change) return 0;
    if (candidate) change->value.coverage_edit = gm_live_coverage_prepare_remove(owner->coverage, candidate);
    else if (row) change->value.coverage_edit = gm_live_coverage_prepare_add_operation(owner->coverage,
        frame->info.generation, row->event == 0 ? 0 : row->event, row->sequence, row->id, row->observation);
    else change->value.coverage_edit = gm_live_coverage_prepare_add_snapshot(owner->coverage,
        frame->info.generation, frame->info.event, frame->info.sequence, frame->snapshot);
    if (!change->value.coverage_edit) { transaction->error = gm_live_coverage_error(owner->coverage); return 0; }
    int result = gm_live_coverage_publish(change->value.coverage_edit);
    if (result) { transaction->error = result; return 0; }
    if (out) *out = gm_live_coverage_edit_handle(change->value.coverage_edit);
    if (history_observing) ++history_work[19];
    return 1;
}
static int history_coverage_select(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame, int selected) {
    if (frame->coverage_selected == selected) return 1;
    HistoryChange *change = history_journal(transaction, HISTORY_COVERAGE_FIELDS);
    if (!change) return 0;
    change->value.coverage_fields.owner = owner; change->value.coverage_fields.frame = frame;
    change->value.coverage_fields.before = frame->coverage;
    change->value.coverage_fields.count = frame->coverage_count;
    change->value.coverage_fields.selected = frame->coverage_selected;
    frame->coverage = NULL; frame->coverage_count = 0; frame->coverage_selected = selected;
    if (selected) {
        uint32_t count = !frame->info.kind;
        if (frame->info.kind) for (uint32_t i = 0; i < frame->operation_count; ++i)
            count += frame->operations[i].has_event && frame->operations[i].eligible;
        if (count && sizeof(*frame->coverage) > SIZE_MAX / count) { transaction->error = 1; return 0; }
        frame->coverage = count ? log_alloc((size_t)count * sizeof(*frame->coverage)) : NULL;
        if (count && !frame->coverage) { transaction->error = 1; return 0; }
        if (!frame->info.kind) {
            if (!history_coverage_edit(transaction, owner, frame, NULL, NULL, &frame->coverage[0])) return 0;
            frame->coverage_count = 1;
        } else for (uint32_t i = 0; i < frame->operation_count; ++i) {
            const GmLiveReceiptRow *row = &frame->operations[i];
            if (row->has_event && row->eligible) {
                if (!history_coverage_edit(transaction, owner, frame, row, NULL, &frame->coverage[frame->coverage_count])) return 0;
                ++frame->coverage_count;
            }
        }
    } else for (uint32_t i = 0; i < change->value.coverage_fields.count; ++i)
        if (!history_coverage_edit(transaction, owner, frame, NULL, change->value.coverage_fields.before[i], NULL)) return 0;
    if (history_observing) ++history_work[17];
    return 1;
}
static int history_coverage_nodes(HistoryTransaction *transaction, GmLiveHistory *owner,
    LogReceiptIndex *node, uint64_t generation, double floor) {
    if (!node) return 1;
    if (history_observing) ++history_work[16];
    if (node->last_generation < generation || node->first_generation > generation) return 1;
    if (node->first_generation == generation && node->last_generation == generation &&
        ((node->min_event >= floor && node->selected == node->count[1]) ||
         (node->max_event < floor && !node->selected))) return 1;
    if (!history_coverage_nodes(transaction, owner, node->left, generation, floor)) return 0;
    if (node->frame->info.generation == generation &&
        !history_coverage_select(transaction, owner, node->frame, node->frame->info.event >= floor)) return 0;
    if (!history_coverage_nodes(transaction, owner, node->right, generation, floor)) return 0;
    history_receipt_set(node); return 1;
}
static int history_coverage_generation(HistoryTransaction *transaction, GmLiveHistory *owner, uint64_t generation) {
    return !owner->coverage || !generation || history_coverage_nodes(transaction, owner, owner->receipt_root[1],
        generation, history_query_floor(owner, 1, generation));
}
static int history_coverage_sync(HistoryTransaction *transaction, GmLiveHistory *owner,
    uint64_t generation, const GmLiveLatestInfo *before, int all) {
    if (!owner->versioned_intervals) return 1;
    if (!owner->coverage) {
        HistoryChange *created = history_journal(transaction, HISTORY_NEW_COVERAGE);
        if (!created) return 0;
        created->value.coverage_owner = gm_live_coverage_create();
        if (!created->value.coverage_owner) { transaction->error = 1; return 0; }
        owner->coverage = created->value.coverage_owner; all = 1;
    }
    if (all) {
        if (history_observing) ++history_work[18];
        uint64_t at = 0;
        while ((at = history_next_generation(owner, at))) if (!history_coverage_generation(transaction, owner, at)) return 0;
        return 1;
    }
    if (!history_coverage_generation(transaction, owner, generation)) return 0;
    uint64_t previous = before && before->present ? before->receipt.generation : 0;
    if (previous != generation && !history_coverage_generation(transaction, owner, previous)) return 0;
    GmLiveLatestInfo after; history_latest(owner, 1, &after);
    return !after.present || after.receipt.generation == generation || after.receipt.generation == previous ||
        history_coverage_generation(transaction, owner, after.receipt.generation);
}
static int history_receipt_change(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame, int added) {
    HistoryChange *change = history_journal(transaction, HISTORY_RECEIPT_INDEX);
    if (!change) return 0;
    change->value.issue.owner = owner; change->value.issue.frame = frame; change->value.issue.added = added;
    history_receipt_update(owner, frame, added); return 1;
}
static int history_native_time(HistoryTransaction *transaction, GmLiveTimes *index,
    uint64_t generation, double time, double receipt_event, int delta) {
    HistoryChange *change = history_journal(transaction, HISTORY_NATIVE_TIME);
    if (!change) return 0;
    change->value.native_time = gm_live_times_prepare(index, generation, time, receipt_event, delta);
    if (!change->value.native_time) { transaction->error = gm_live_times_error(index); return 0; }
    int result = gm_live_times_publish(change->value.native_time);
    if (result) { transaction->error = result; return 0; }
    return 1;
}
static int history_native_frame(HistoryTransaction *transaction, GmLiveHistory *owner, const LogFrame *frame, int delta) {
    if (frame->info.arrival && !history_native_time(transaction, owner->native_times[0], frame->info.generation,
        frame->info.received, frame->info.event, delta)) return 0;
    if (!frame->info.event_eligible) return 1;
    if (!frame->info.kind || !frame->operation_count)
        return history_native_time(transaction, owner->native_times[1], frame->info.generation, frame->info.event, frame->info.event, delta);
    for (uint32_t i = 0; i < frame->operation_count; ++i) {
        const GmLiveReceiptRow *row = &frame->operations[i];
        if (row->has_event && row->eligible && !gm_live_observation_timeless(row->observation) &&
            !history_native_time(transaction, owner->native_times[1], frame->info.generation,
                row->event == 0 ? 0 : row->event, frame->info.event, delta)) return 0;
    }
    return 1;
}
static int history_evidence_change(HistoryTransaction *transaction, GmLiveHistory *owner,
    GmLiveKey *id, unsigned kind, uint64_t snapshot, int batch_delta, int membership_delta) {
    if (!owner->evidence) {
        HistoryChange *table = history_journal(transaction, HISTORY_EVIDENCE_TABLE);
        if (!table) return 0;
        table->value.evidence_table = history_alloc(HISTORY_BUCKETS * sizeof(*owner->evidence), 3);
        if (!table->value.evidence_table) { transaction->error = 1; return 0; }
        owner->evidence = table->value.evidence_table;
    }
    HistoryEvidence *entry = history_evidence_find(owner, id);
    int existed = entry != NULL;
    if (!entry) {
        entry = history_alloc(sizeof(*entry), 3);
        if (!entry) { transaction->error = 1; return 0; }
        if (!gm_live_key_retain(id)) { history_free(entry); transaction->error = 2; return 0; }
        entry->id = id;
        for (unsigned index = 0; index < 2; ++index) { entry->slots[index].entry = entry; entry->slots[index].kind = index; }
    }
    HistoryChange *change = history_journal(transaction, HISTORY_EVIDENCE);
    if (!change) { if (!existed) history_evidence_destroy(entry); return 0; }
    change->value.evidence.owner = owner; change->value.evidence.entry = entry;
    memcpy(change->value.evidence.snapshot, entry->snapshot, sizeof(entry->snapshot));
    memcpy(change->value.evidence.batches, entry->batches, sizeof(entry->batches));
    change->value.evidence.membership_refs = entry->membership_refs;
    change->value.evidence.before = change->value.evidence.after = existed;
    if ((batch_delta > 0 && entry->batches[kind] == HISTORY_SAFE) || (batch_delta < 0 && !entry->batches[kind])) {
        transaction->error = 2; return 0;
    }
    if ((membership_delta > 0 && entry->membership_refs == HISTORY_SAFE) || (membership_delta < 0 && !entry->membership_refs)) {
        transaction->error = 2; return 0;
    }
    uint64_t snapshots[2] = {entry->snapshot[0], entry->snapshot[1]}, batches[2] = {entry->batches[0], entry->batches[1]};
    if (snapshot != UINT64_MAX) snapshots[kind] = snapshot;
    if (batch_delta > 0) ++batches[kind]; else if (batch_delta < 0) --batches[kind];
    history_evidence_restore(owner, entry, snapshots, batches);
    if (membership_delta > 0) ++entry->membership_refs; else if (membership_delta < 0) --entry->membership_refs;
    if (history_observing) ++history_work[8];
    int present = snapshots[0] || snapshots[1] || batches[0] || batches[1] || entry->membership_refs;
    if (!existed && present) history_evidence_link(owner, entry);
    if (existed && !present) history_evidence_unlink(owner, entry);
    change->value.evidence.after = present; return 1;
}
static int history_evidence_expire(HistoryTransaction *transaction, GmLiveHistory *owner, uint64_t boundary) {
    while (owner->evidence_root) {
        LogIndexNode *node = owner->evidence_root;
        while (node->left) node = node->left;
        HistoryEvidenceSlot *slot = (HistoryEvidenceSlot *)node;
        if (slot->entry->snapshot[slot->kind] >= boundary) break;
        if (!history_evidence_change(transaction, owner, slot->entry->id, slot->kind, 0, 0, 0)) return 0;
    }
    return 1;
}
static int history_issue_change(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame, int added) {
    if (frame->info.kind || (frame->info.flags & 5) != 5) return 1;
    HistoryChange *change = history_journal(transaction, HISTORY_ISSUE);
    if (!change) return 0;
    change->value.issue.owner = owner; change->value.issue.frame = frame; change->value.issue.added = added;
    owner->issue_root = added ? history_index_insert(owner->issue_root, &frame->issue_index, history_issue_compare) :
        history_index_remove(owner->issue_root, &frame->issue_index, history_issue_compare);
    return 1;
}
static void history_event_update(GmLiveHistory *owner, LogFrame *frame, int added) {
    if (!frame->operation_count) {
        if (!frame->info.event_eligible) return;
        owner->snapshot_root = added ? history_index_insert(owner->snapshot_root, &frame->snapshot_index, history_snapshot_compare) :
            history_index_remove(owner->snapshot_root, &frame->snapshot_index, history_snapshot_compare);
        return;
    }
    for (uint32_t index = 0; index < frame->operation_count; ++index) {
        const GmLiveReceiptRow *row = &frame->operations[index];
        HistoryEvidence *entry = history_evidence_find(owner, row->id);
        LogOperationIndex *item = &frame->event_indices[index];
        entry->receipts = added ? history_index_insert_aug(entry->receipts, &item->receipt_node, history_operation_receipt_compare, history_operation_receipt_set) :
            history_index_remove_aug(entry->receipts, &item->receipt_node, history_operation_receipt_compare, history_operation_receipt_set);
        if (!frame->info.event_eligible || !row->has_event || !row->eligible) continue;
        entry->events = added ? history_index_insert(entry->events, &item->id_node, history_id_event_compare) :
            history_index_remove(entry->events, &item->id_node, history_id_event_compare);
        owner->event_root = added ? history_index_insert(owner->event_root, &item->global_node, history_global_event_compare) :
            history_index_remove(owner->event_root, &item->global_node, history_global_event_compare);
    }
}
static int history_event_change(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame, int added) {
    if (added && frame->operation_count) {
        frame->event_indices = log_alloc((size_t)frame->operation_count * sizeof(*frame->event_indices));
        if (!frame->event_indices) { transaction->error = 1; return 0; }
        for (uint32_t index = 0; index < frame->operation_count; ++index) {
            frame->event_indices[index].frame = frame; frame->event_indices[index].row = index;
        }
    }
    HistoryChange *change = history_journal(transaction, HISTORY_EVENT_INDEX);
    if (!change) return 0;
    change->value.issue.owner = owner; change->value.issue.frame = frame; change->value.issue.added = added;
    history_event_update(owner, frame, added); return 1;
}
static void history_membership_update(GmLiveHistory *owner, LogFrame *frame, int added) {
    for (uint32_t i = 0; i < frame->membership_count; ++i) {
        LogMembershipIndex *item = &frame->membership_indices[i];
        HistoryEvidence *entry = history_evidence_find(owner, item->id);
        entry->memberships = added ? history_index_insert(entry->memberships, &item->node, history_membership_compare) :
            history_index_remove(entry->memberships, &item->node, history_membership_compare);
    }
    frame->membership_indexed = added;
}
static int history_membership_change(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame, int added) {
    if (!added && !frame->membership_indexed) return 1;
    if (added) {
        if (!frame->membership_bytes) return 1;
        uint64_t count = (uint64_t)frame->added_count + frame->removed_count;
        if (count > UINT32_MAX || count > SIZE_MAX / sizeof(LogMembershipIndex)) { transaction->error = 1; return 0; }
        frame->membership_count = (uint32_t)count;
        frame->membership_indices = count ? log_alloc((size_t)count * sizeof(*frame->membership_indices)) : NULL;
        if (count && !frame->membership_indices) { transaction->error = 1; return 0; }
        for (uint32_t i = 0; i < count; ++i) {
            LogMembershipIndex *item = &frame->membership_indices[i]; item->frame = frame;
            item->present = i >= frame->removed_count;
            item->id = item->present ? frame->added[i - frame->removed_count] : frame->removed[i];
            if (!history_evidence_change(transaction, owner, item->id, 0, UINT64_MAX, 0, 1)) return 0;
        }
    }
    HistoryChange *change = history_journal(transaction, HISTORY_MEMBERSHIP_INDEX);
    if (!change) return 0;
    change->value.issue.owner = owner; change->value.issue.frame = frame; change->value.issue.added = added;
    history_membership_update(owner, frame, added);
    if (!added) for (uint32_t i = 0; i < frame->membership_count; ++i)
        if (!history_evidence_change(transaction, owner, frame->membership_indices[i].id, 0, UINT64_MAX, 0, -1)) return 0;
    return 1;
}
static int history_evidence_admit(HistoryTransaction *transaction, GmLiveHistory *owner,
    GmLiveReceipt *receipt, LogFrame *frame) {
    for (uint32_t index = 0; index < frame->info.count; ++index) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, index, &row);
        unsigned kind = gm_live_observation_timeless(row.observation) != 0;
        if (!history_evidence_change(transaction, owner, row.id, kind,
            frame->info.kind ? UINT64_MAX : frame->info.sequence, frame->info.kind ? 1 : 0, 0)) return 0;
    }
    return history_issue_change(transaction, owner, frame, 1) && history_event_change(transaction, owner, frame, 1) &&
        history_membership_change(transaction, owner, frame, 1);
}
static int history_evidence_remove(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *frame) {
    if (!history_membership_change(transaction, owner, frame, 0)) return 0;
    if (!history_event_change(transaction, owner, frame, 0)) return 0;
    for (uint32_t index = 0; index < frame->operation_count; ++index) {
        const GmLiveReceiptRow *row = &frame->operations[index];
        if (!history_evidence_change(transaction, owner, row->id,
            gm_live_observation_timeless(row->observation) != 0, UINT64_MAX, -1, 0)) return 0;
    }
    return history_issue_change(transaction, owner, frame, 0);
}
static int history_evidence_validate(const GmLiveHistory *owner, GmLiveAdmission *admission) {
    uint32_t position = 0;
    for (uint32_t receipt_index = 0; receipt_index < gm_live_admission_count(admission); ++receipt_index) {
        GmLiveReceipt *receipt = gm_live_admission_receipt(admission, receipt_index);
        GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
        for (uint32_t row_index = 0; row_index < info.count; ++row_index, ++position) {
            GmLiveReceiptRow row; gm_live_receipt_row(receipt, row_index, &row);
            HistoryEvidence *entry = history_evidence_find(owner, row.id);
            unsigned opposite = !gm_live_observation_timeless(row.observation);
            if (entry && (entry->snapshot[opposite] || entry->batches[opposite])) return -(int)position - 1;
        }
    }
    return 0;
}
static int history_suppressed(const GmLiveHistory *owner, GmLiveAdmission *admission, const GmLiveReceiptInfo *info) {
    if (info->kind || (info->flags & 3) != 3) return 0;
    double issued = -INFINITY;
    LogIndexNode *node = owner->issue_root;
    while (node) {
        if (history_observing) ++history_work[7];
        const LogFrame *frame = (const LogFrame *)node;
        if (frame->info.generation < owner->generation ||
            (frame->info.generation == owner->generation && frame->info.event <= info->event)) {
            if (frame->info.generation == owner->generation && frame->info.event == info->event) issued = fmax(issued, frame->info.issued);
            node = node->right;
        } else node = node->left;
    }
    GmLiveLatestInfo latest; gm_live_admission_latest(admission, 1, &latest);
    if (latest.present && latest.receipt.generation == owner->generation && latest.receipt.event == info->event && (latest.receipt.flags & 4))
        issued = fmax(issued, latest.receipt.issued);
    return ((info->flags & 4) ? info->issued : -INFINITY) < issued;
}
static HistoryTransaction *history_begin(GmLiveHistory *owner, GmLiveAdmission *admission) {
    HistoryTransaction *transaction = history_alloc(sizeof(*transaction), 4);
    if (!transaction) { gm_live_admission_destroy(admission); owner->error = 1; return NULL; }
    transaction->source = owner; transaction->budget = owner->budget; transaction->admission = admission;
    uint32_t count = 0;
    for (GmLiveHistory *item = owner->budget->pending; item; item = item->pending_next) ++count;
    transaction->old_pending = count ? history_alloc((size_t)count * sizeof(*transaction->old_pending), 4) : NULL;
    if ((count && !transaction->old_pending) || !history_save(transaction, owner)) {
        history_free(transaction->old_pending); history_free(transaction); gm_live_admission_destroy(admission); owner->error = 1; return NULL;
    }
    for (GmLiveHistory *item = owner->budget->pending; item; item = item->pending_next)
        transaction->old_pending[transaction->old_pending_count++] = item;
    owner->candidate = admission;
    if (history_observing) ++history_work[0];
    return transaction;
}
static int history_finish(HistoryTransaction *transaction, int commit) {
    GmLiveHistory *source = transaction->source;
    int result = transaction->error;
    if (commit && transaction->admission) {
        result = gm_live_admission_finalize(transaction->admission);
        if (!result) result = gm_live_store_commit(transaction->admission);
        if (result) commit = 0;
    }
    for (HistoryChange *change = transaction->changes; change; change = change->previous) {
        switch (change->kind) {
        case HISTORY_MAP: log_finish_changes(change->value.map.owner, change->value.map.undo, commit); break;
        case HISTORY_NATIVE_TIME: gm_live_times_finish(change->value.native_time, commit); break;
        case HISTORY_COVERAGE_EDIT: gm_live_coverage_finish(change->value.coverage_edit, commit); break;
        case HISTORY_COVERAGE_FIELDS: {
            LogFrame *frame = change->value.coverage_fields.frame;
            change->value.coverage_fields.after = frame->coverage;
            if (!commit) {
                frame->coverage = change->value.coverage_fields.before;
                frame->coverage_count = change->value.coverage_fields.count;
                frame->coverage_selected = change->value.coverage_fields.selected;
                history_receipt_refresh_selected(change->value.coverage_fields.owner->receipt_root[1], frame);
            }
            break;
        }
        case HISTORY_MEMBERSHIP_INDEX:
            if (!commit) history_membership_update(change->value.issue.owner, change->value.issue.frame, !change->value.issue.added);
            break;
        case HISTORY_RECEIPT_INDEX:
            if (!commit) history_receipt_update(change->value.issue.owner, change->value.issue.frame, !change->value.issue.added);
            break;
        case HISTORY_POINTER: if (!commit) memcpy(change->value.pointer.link, &change->value.pointer.before, sizeof(void *)); break;
        case HISTORY_GAP: if (!commit) *change->value.gap.link = change->value.gap.before; break;
        case HISTORY_BASE_EDIT: gm_live_base_finish(change->value.base_edit, commit); break;
        case HISTORY_EVENT_INDEX:
            if (!commit) history_event_update(change->value.issue.owner, change->value.issue.frame, !change->value.issue.added);
            break;
        case HISTORY_ISSUE:
            if (!commit) {
                GmLiveHistory *owner = change->value.issue.owner;
                LogIndexNode *node = &change->value.issue.frame->issue_index;
                owner->issue_root = change->value.issue.added ? history_index_remove(owner->issue_root, node, history_issue_compare) :
                    history_index_insert(owner->issue_root, node, history_issue_compare);
            }
            break;
        case HISTORY_EVIDENCE:
            if (!commit) {
                GmLiveHistory *owner = change->value.evidence.owner;
                HistoryEvidence *entry = change->value.evidence.entry;
                history_evidence_restore(owner, entry, change->value.evidence.snapshot, change->value.evidence.batches);
                entry->membership_refs = change->value.evidence.membership_refs;
                if (change->value.evidence.before && !change->value.evidence.after) history_evidence_link(owner, entry);
                if (!change->value.evidence.before && change->value.evidence.after) history_evidence_unlink(owner, entry);
            }
            break;
        case HISTORY_FRAME_FIELDS:
            change->value.frame_fields.after = *change->value.frame_fields.target;
            if (!commit) {
                LogIndexNode issue = change->value.frame_fields.target->issue_index;
                LogIndexNode snapshot = change->value.frame_fields.target->snapshot_index;
                LogReceiptIndex receipts[2] = {change->value.frame_fields.target->receipt_index[0], change->value.frame_fields.target->receipt_index[1]};
                GmLiveCoverageCandidate **coverage = change->value.frame_fields.target->coverage;
                uint32_t coverage_count = change->value.frame_fields.target->coverage_count;
                int coverage_selected = change->value.frame_fields.target->coverage_selected;
                *change->value.frame_fields.target = change->value.frame_fields.before;
                change->value.frame_fields.target->issue_index = issue;
                change->value.frame_fields.target->snapshot_index = snapshot;
                memcpy(change->value.frame_fields.target->receipt_index, receipts, sizeof(receipts));
                change->value.frame_fields.target->coverage = coverage;
                change->value.frame_fields.target->coverage_count = coverage_count;
                change->value.frame_fields.target->coverage_selected = coverage_selected;
            }
            break;
        }
    }
    /* Retired owners survive all structural undo/base edits, even when a newly
     * appended frame is evicted later in the same multi-receipt transaction. */
    while (transaction->changes) {
        HistoryChange *change = transaction->changes; transaction->changes = change->previous;
        if ((change->kind == HISTORY_NEW_FRAME && !commit) || (change->kind == HISTORY_RETIRED_FRAME && commit))
            log_frame_destroy(change->value.frame);
        else if (change->kind == HISTORY_GAP) history_free(commit ? change->value.gap.before : change->value.gap.after);
        else if (change->kind == HISTORY_EVIDENCE_TABLE && !commit) history_free(change->value.evidence_table);
        else if ((change->kind == HISTORY_NEW_COVERAGE && !commit) || (change->kind == HISTORY_OLD_COVERAGE && commit))
            gm_live_coverage_destroy(change->value.coverage_owner);
        else if (change->kind == HISTORY_COVERAGE_FIELDS && change->value.coverage_fields.before != change->value.coverage_fields.after)
            log_free(commit ? change->value.coverage_fields.before : change->value.coverage_fields.after);
        else if (change->kind == HISTORY_EVIDENCE &&
            (commit ? change->value.evidence.before && !change->value.evidence.after : !change->value.evidence.before))
            history_evidence_destroy(change->value.evidence.entry);
        else if ((change->kind == HISTORY_NEW_BASE && !commit) || (change->kind == HISTORY_OLD_BASE && commit)) {
            if (change->value.base) { gm_live_base_destroy(change->value.base->value); history_free(change->value.base); }
        } else if (change->kind == HISTORY_FRAME_FIELDS) {
            LogFrame *value = commit ? &change->value.frame_fields.before : &change->value.frame_fields.after;
            LogFrame *other = commit ? &change->value.frame_fields.after : &change->value.frame_fields.before;
            uint32_t fields = change->value.frame_fields.fields;
            if ((fields & 1) && value->values != other->values) { for (uint32_t i = 0; i < value->value_count; ++i) gm_live_observation_destroy(value->values[i]); log_free(value->values); }
            if ((fields & 2) && value->removed != other->removed) { for (uint32_t i = 0; i < value->removed_count; ++i) gm_live_key_destroy(value->removed[i]); log_free(value->removed); }
            if ((fields & 4) && value->added != other->added) { for (uint32_t i = 0; i < value->added_count; ++i) gm_live_key_destroy(value->added[i]); log_free(value->added); }
            if ((fields & 8) && value->reconstruction != other->reconstruction) log_reconstruction_destroy(value->reconstruction);
        }
        if (change->kind == HISTORY_PIN)
            history_evaluation_dispose(commit ? &change->value.pin.before : &change->value.pin.after);
        history_free(change);
    }
    if (!commit) {
        /* Clear newly marked owners before restoring saved intrusive links. */
        while (transaction->budget->pending) {
            GmLiveHistory *item = transaction->budget->pending;
            transaction->budget->pending = item->pending_next; item->marked = 0; item->pending_next = NULL;
        }
        transaction->budget->pending_last = NULL;
    }
    while (transaction->saved) {
        HistorySaved *saved = transaction->saved; transaction->saved = saved->next;
        if (!commit) {
            /* Reversing AVL updates restores the keys, not necessarily the old shape. */
            LogIndexNode *evidence = saved->owner->evidence_root, *issue = saved->owner->issue_root;
            LogIndexNode *events = saved->owner->event_root, *snapshots = saved->owner->snapshot_root;
            LogReceiptIndex *receipts[2] = {saved->owner->receipt_root[0], saved->owner->receipt_root[1]};
            *saved->owner = saved->state; *saved->owner->log = saved->log;
            saved->owner->evidence_root = evidence; saved->owner->issue_root = issue;
            saved->owner->event_root = events; saved->owner->snapshot_root = snapshots;
            memcpy(saved->owner->receipt_root, receipts, sizeof(receipts));
        }
        else log_memory[2] += (double)saved->owner->log->count - (double)saved->log.count;
        history_free(saved);
    }
    if (!commit) {
        transaction->budget->pending = transaction->budget->pending_last = NULL;
        for (uint32_t i = 0; i < transaction->old_pending_count; ++i) {
            GmLiveHistory *item = transaction->old_pending[i]; item->marked = 0; item->pending_next = NULL; history_mark(item);
        }
    }
    if (commit) source->candidate = NULL;
    gm_live_admission_destroy(transaction->admission);
    history_free(transaction->old_pending); history_free(transaction);
    source->error = commit ? 0 : result ? result : 1;
    return source->error;
}
static int history_pointer(HistoryTransaction *transaction, void **link, void *value) {
    HistoryChange *change = history_journal(transaction, HISTORY_POINTER);
    if (!change) return 0;
    change->value.pointer.link = link; memcpy(&change->value.pointer.before, link, sizeof(void *));
    memcpy(link, &value, sizeof(void *)); return 1;
}

static int history_add_gap(HistoryTransaction *transaction, GmLiveHistory *owner, int clock,
    uint64_t generation, double start, int has_end, double end, const unsigned char *reason, uint32_t length) {
    if (has_end && end <= start) return 1;
    HistoryGap **link = &owner->gaps;
    while (*link) {
        HistoryGap *gap = *link;
        if (gap->clock == (uint32_t)clock && gap->generation == generation && gap->length == length &&
            (!length || !memcmp(gap->reason, reason, length)) && gap->start <= start && (!gap->has_end || gap->end >= start)) break;
        link = &gap->next;
    }
    HistoryChange *change = history_journal(transaction, HISTORY_GAP);
    if (!change) return 0;
    change->value.gap.link = link; change->value.gap.before = *link;
    HistoryGap *gap = history_alloc(sizeof(*gap) + length, 3);
    if (!gap) { transaction->error = 1; return 0; }
    HistoryGap *before = *link;
    gap->next = before ? before->next : NULL; gap->clock = (uint32_t)clock; gap->generation = generation;
    gap->start = before ? before->start : start; gap->has_end = has_end && (!before || before->has_end);
    gap->end = gap->has_end ? before ? fmax(before->end, end) : end : 0;
    gap->length = length; if (length) memcpy(gap->reason, reason, length);
    change->value.gap.link = link; change->value.gap.before = before; change->value.gap.after = gap;
    owner->gap_bytes += 48 + length;
    if (before) owner->gap_bytes -= 48 + before->length;
    *link = gap; return 1;
}
static int history_gap_internal(HistoryTransaction *transaction, GmLiveHistory *owner,
    const unsigned char *reason, uint32_t length, double arrival, int has_event, double event) {
    if (owner->segment == HISTORY_SAFE) { transaction->error = 2; return 0; }
    ++owner->segment;
    if (transaction->admission && owner == transaction->source) {
        int result = gm_live_admission_gap(transaction->admission);
        if (result) { transaction->error = result; return 0; }
        gm_live_admission_continuity(transaction->admission, owner->generation, owner->segment);
    }
    return history_add_gap(transaction, owner, 0, owner->generation, arrival, 0, 0, reason, length) &&
        (!has_event || history_add_gap(transaction, owner, 1, owner->generation, event, 0, 0, reason, length)) && history_changed(transaction, owner);
}

static int history_close_gaps(HistoryTransaction *transaction, GmLiveHistory *owner, const GmLiveReceiptInfo *receipt) {
    HistoryGap **link = &owner->gaps;
    while (*link) {
        HistoryGap *before = *link;
        double time = before->clock ? receipt->event : receipt->received;
        int eligible = before->clock ? receipt->event_eligible : receipt->arrival;
        if (before->generation != receipt->generation || before->has_end || !eligible || time < before->start) {
            link = &before->next; continue;
        }
        HistoryChange *change = history_journal(transaction, HISTORY_GAP);
        if (!change) return 0;
        change->value.gap.link = link; change->value.gap.before = before;
        HistoryGap *after = history_alloc(sizeof(*after) + before->length, 3);
        if (!after) { transaction->error = 1; return 0; }
        memcpy(after, before, sizeof(*after) + before->length);
        after->has_end = 1; after->end = time;
        change->value.gap.after = after; *link = after; link = &after->next;
    }
    return 1;
}

/* Added below as the retained-history policy grows; every call stays inside the
 * same transaction so pool-induced mutations share source rollback. */
static int history_expire(HistoryTransaction *transaction, GmLiveHistory *owner);
static int history_enforce(HistoryTransaction *transaction);
static int history_clear(HistoryTransaction *transaction, GmLiveHistory *owner);

GmLiveHistory *gm_live_history_create(GmLiveBudget *budget, int clock, double retention_ms,
    double max_bytes, double future_tolerance_ms, int valid_time, double checkpoint_interval) {
    if (!budget) return NULL;
    budget->error = -1;
    if ((clock != 0 && clock != 1) || !history_safe(max_bytes) || !history_safe(retention_ms) ||
        !history_safe(future_tolerance_ms) || (valid_time != 0 && valid_time != 1) ||
        !history_safe(checkpoint_interval) || checkpoint_interval < 1) return NULL;
    if (budget->references == UINT32_MAX || budget->count == UINT32_MAX) { budget->error = 2; return NULL; }
    GmLiveHistory *owner = history_alloc(sizeof(*owner), 3);
    if (!owner) { budget->error = 1; return NULL; }
    owner->log = gm_live_log_create(retention_ms, future_tolerance_ms, valid_time, checkpoint_interval);
    if (!owner->log) { history_free(owner); budget->error = 1; return NULL; }
    owner->native_times[0] = gm_live_times_create(); owner->native_times[1] = gm_live_times_create();
    if (!owner->native_times[0] || !owner->native_times[1]) {
        gm_live_times_destroy(owner->native_times[0]); gm_live_times_destroy(owner->native_times[1]);
        gm_live_log_destroy(owner->log); history_free(owner); budget->error = 1; return NULL;
    }
    if (budget->count == budget->capacity) {
        uint32_t capacity = budget->capacity ? budget->capacity * 2 : 4;
        if (capacity <= budget->count || (uint64_t)capacity + 1 > SIZE_MAX / sizeof(double)) {
            gm_live_times_destroy(owner->native_times[0]); gm_live_times_destroy(owner->native_times[1]);
            gm_live_log_destroy(owner->log); history_free(owner); budget->error = 2; return NULL;
        }
        double *output = history_alloc(((size_t)capacity + 1) * sizeof(*output), 1);
        if (!output) { gm_live_times_destroy(owner->native_times[0]); gm_live_times_destroy(owner->native_times[1]); gm_live_log_destroy(owner->log); history_free(owner); budget->error = 1; return NULL; }
        history_free(budget->output); budget->output = output; budget->capacity = capacity;
    }
    owner->budget = budget; ++budget->references; ++budget->count; ++history_memory[2];
    owner->clock = clock; owner->retention = retention_ms; owner->tolerance = future_tolerance_ms;
    owner->maximum = (uint64_t)max_bytes; owner->valid_time = valid_time; owner->recording = 1;
    owner->generation = owner->segment = 1;
    owner->validity_epoch = 1;
    owner->previous = budget->last;
    if (budget->last) budget->last->next = owner; else budget->first = owner;
    budget->last = owner; budget->error = 0; return owner;
}
void *gm_live_history_reserve(GmLiveHistory *owner, uint32_t bytes) {
    return owner && !owner->closed ? gm_live_log_reserve(owner->log, bytes) : NULL;
}
int gm_live_history_error(const GmLiveHistory *owner) { return owner ? owner->error : -1; }
GmLiveBudget *gm_live_history_budget(GmLiveHistory *owner) { return owner ? owner->budget : NULL; }

static double history_query_floor(const GmLiveHistory *owner, int clock, uint64_t generation);

static int history_same_receipt(const GmLiveSnapshot *snapshot, const GmLiveReceipt *receipt, uint32_t count) {
    if (gm_live_snapshot_count(snapshot) != count) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, i, &row);
        GmLiveObservation *value = gm_live_snapshot_get(snapshot, row.id);
        if (!value || !gm_live_observation_equal(value, row.observation)) return 0;
    }
    return 1;
}

/* Full late snapshots preserve the historical map's insertion order. Sparse
 * event reconstruction instead reads one identity from the persistent root. */
static LogReconstruction *history_materialize_read(GmLiveHistory *owner, LogFrame *target, int *error) {
    LogFrame *anchor = NULL;
    for (LogFrame *frame = owner->log->frames; frame; frame = frame->next) {
        if (frame->checkpoint) anchor = frame;
        if (frame == target) break;
    }
    LogReconstruction *scratch = log_alloc(sizeof(*scratch));
    if (!scratch) { *error = 1; return NULL; }
    scratch->references = 1; scratch->map.buckets = log_alloc(8192u * sizeof(*scratch->map.buckets));
    if (!scratch->map.buckets) { log_reconstruction_destroy(scratch); *error = 1; return NULL; }
    LogUndo *undo = NULL; int result = 0;
    if (anchor && anchor->reconstruction) for (LogItem *item = anchor->reconstruction->map.first; item; item = item->next) {
        result = log_set(&scratch->map, gm_live_observation_id(item->value), item->value, &undo);
        if (result) break;
    }
    for (LogFrame *frame = anchor; frame && !result; frame = frame->next) {
        if (!frame->reconstruction) {
            for (uint32_t i = 0; i < frame->removed_count && !result; ++i) result = log_set(&scratch->map, frame->removed[i], NULL, &undo);
            for (uint32_t i = 0; i < frame->value_count && !result; ++i)
                result = log_set(&scratch->map, gm_live_observation_id(frame->values[i]), frame->values[i], &undo);
        }
        if (frame == target) break;
    }
    log_finish_changes(&scratch->map, undo, 1);
    if (result) { log_reconstruction_destroy(scratch); *error = result; return NULL; }
    return scratch;
}
static LogReconstruction *history_materialize(HistoryTransaction *transaction, LogFrame *target) {
    return history_materialize_read(transaction->source, target, &transaction->error);
}

static int history_snapshot_conflict(HistoryTransaction *transaction, GmLiveHistory *owner,
    GmLiveReceipt *receipt, const GmLiveReceiptInfo *info) {
    if (!info->event_eligible || info->event < history_query_floor(owner, 1, info->generation)) return 1;
    LogFrame *target = NULL;
    const LogReceiptIndex *node = owner->receipt_root[1];
    while (node) {
        if (history_observing) ++history_work[14];
        const GmLiveReceiptInfo *at = &node->frame->info;
        if (at->generation < info->generation || (at->generation == info->generation && at->event <= info->event)) {
            if (at->generation == info->generation && at->event == info->event) target = node->frame;
            node = node->right;
        } else node = node->left;
    }
    if (!target) return 1;
    int equal = history_same_receipt(target->snapshot, receipt, info->count);
    if (!equal) {
        if (owner->conflicts == HISTORY_SAFE) { transaction->error = 2; return 0; }
        ++owner->conflicts;
    }
    return 1;
}

static int history_batch_conflict(HistoryTransaction *transaction, GmLiveHistory *owner,
    const LogFrame *candidate, const GmLiveLatestInfo *before) {
    if (!candidate->info.event_eligible || !before->present) return 1;
    int needs_check = 0;
    for (uint32_t i = 0; i < candidate->operation_count; ++i)
        if (candidate->operations[i].eligible && candidate->operations[i].event <= before->receipt.event) needs_check = 1;
    if (!needs_check) return 1;
    for (uint32_t i = 0; i < candidate->operation_count; ++i) {
        const GmLiveReceiptRow *row = &candidate->operations[i];
        if (!row->eligible) continue;
        HistoryEvidence *entry = history_evidence_find(owner, row->id);
        if (history_index_has_time(owner->snapshot_root, 0, candidate->info.generation, row->event) ||
            (entry && history_index_has_time(entry->events, 1, candidate->info.generation, row->event))) {
            if (owner->conflicts == HISTORY_SAFE) { transaction->error = 2; return 0; }
            ++owner->conflicts; return 1;
        }
    }
    return 1;
}

static int history_event_gap(const GmLiveHistory *owner, double time) {
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next)
        if (gap->clock == 1 && gap->generation == owner->generation && gap->start <= time &&
            (!gap->has_end || time < gap->end)) return 1;
    return 0;
}
static int history_fold_edit(HistoryTransaction *transaction, GmLiveBase *view,
    const GmLiveReceiptInfo *receipt, const GmLiveReceiptRow *rows, uint32_t count, int snapshot) {
    GmLiveBaseEdit *edit = gm_live_base_prepare(view, receipt, rows, count, snapshot);
    if (!edit) { transaction->error = gm_live_store_error(transaction->source->log->store); return 0; }
    int result = gm_live_base_publish(edit);
    gm_live_base_finish(edit, !result);
    if (result) transaction->error = result;
    return !result;
}
static GmLiveBase *history_fold(HistoryTransaction *transaction, GmLiveKey *id, double limit, int simple) {
    GmLiveHistory *owner = transaction->source;
    HistoryBase *base = owner->bases;
    while (base && (base->clock != 1 || base->generation != owner->generation)) base = base->next;
    GmLiveBase *view = !simple && base ? id ? gm_live_base_select_id(base->value, id) : gm_live_base_clone(base->value) :
        gm_live_base_create(owner->log->store, 1);
    if (!view) { transaction->error = gm_live_store_error(owner->log->store); return NULL; }
    HistoryEvidence *entry = id ? history_evidence_find(owner, id) : NULL;
    HistoryCursor snapshots = {.generation = owner->generation, .kind = 0};
    HistoryCursor operations = {.generation = owner->generation, .kind = id ? 1 : 2};
    history_cursor_push(&snapshots, owner->snapshot_root);
    if (!simple) history_cursor_push(&operations, id ? entry ? entry->events : NULL : owner->event_root);
    HistoryUnit snapshot = history_cursor_next(&snapshots), operation = history_cursor_next(&operations);
    double previous_time = -INFINITY, floor = simple ? history_query_floor(owner, 1, owner->generation) : -INFINITY;
    uint64_t previous_segment = 0;
    while (snapshot.frame || operation.frame) {
        int use_snapshot = snapshot.frame && (!operation.frame || snapshot.time < operation.time ||
            (snapshot.time == operation.time && snapshot.sequence < operation.sequence));
        HistoryUnit unit = use_snapshot ? snapshot : operation;
        if (unit.time > limit) break;
        if (use_snapshot) snapshot = history_cursor_next(&snapshots); else operation = history_cursor_next(&operations);
        if (unit.time < floor) continue;
        if (history_observing) ++history_work[10];
        if (unit.row) {
            GmLiveReceiptRow row = *unit.row;
            /* Operation tuples pass through JSON; collection receipt metadata does not. */
            if (row.event == 0) row.event = 0;
            if (!history_fold_edit(transaction, view, &unit.frame->info, &row, 1, 0)) goto failure;
        } else if (!unit.frame->info.kind) {
            if (simple) {
                int broken = previous_segment && previous_segment != unit.frame->info.segment;
                for (HistoryGap *gap = owner->gaps; gap && !broken; gap = gap->next)
                    if (gap->clock == 1 && gap->generation == owner->generation &&
                        gap->start >= previous_time && gap->start <= unit.time) broken = 1;
                if (broken && !history_fold_edit(transaction, view, &unit.frame->info, NULL, 0, 1)) goto failure;
                previous_time = unit.time; previous_segment = unit.frame->info.segment;
            }
            if (id) {
                GmLiveObservation *observation = gm_live_snapshot_get(unit.frame->snapshot, id);
                GmLiveReceiptRow row = {.id = id, .observation = observation};
                if (!history_fold_edit(transaction, view, &unit.frame->info, &row, observation ? 1 : 0, 1)) goto failure;
            } else {
                LogReconstruction *materialized = history_materialize(transaction, unit.frame);
                if (!materialized) goto failure;
                uint32_t count = 0;
                for (LogItem *item = materialized->map.first; item; item = item->next) ++count;
                GmLiveReceiptRow *rows = count ? history_alloc((size_t)count * sizeof(*rows), 4) : NULL;
                if (count && !rows) { log_reconstruction_destroy(materialized); transaction->error = 1; goto failure; }
                uint32_t at = 0;
                for (LogItem *item = materialized->map.first; item; item = item->next)
                    rows[at++] = (GmLiveReceiptRow){.id = gm_live_observation_id(item->value), .observation = item->value};
                if (history_observing) history_work[11] += count;
                int result = history_fold_edit(transaction, view, &unit.frame->info, rows, count, 1);
                history_free(rows); log_reconstruction_destroy(materialized);
                if (!result) goto failure;
            }
        }
    }
    return view;
failure:
    gm_live_base_destroy(view); return NULL;
}
static int history_event_replace(HistoryTransaction *transaction, GmLiveBase *view, GmLiveKey *id) {
    GmLivePointState before, after; GmLiveBaseState coverage;
    gm_live_admission_point_state(transaction->admission, 1, id, &before);
    gm_live_base_point(view, id, &after); gm_live_base_state(view, &coverage);
    if (before.present && before.receipt.event > (after.present ? after.receipt.event : coverage.snapshot_time)) return 1;
    after.normalized = 1;
    int result = gm_live_admission_event_point(transaction->admission, id, &after);
    if (result) transaction->error = result;
    return !result;
}
static int history_event_coverage(HistoryTransaction *transaction, GmLiveBase *view, double event) {
    GmLiveBaseState coverage; gm_live_base_state(view, &coverage);
    int result = gm_live_admission_event_coverage(transaction->admission,
        coverage.complete && !history_event_gap(transaction->source, event), coverage.snapshot_time);
    if (result) transaction->error = result;
    return !result;
}
static int history_event_rebuild(HistoryTransaction *transaction, GmLiveReceipt *receipt, const GmLiveLatestInfo *latest) {
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    if (info.kind) {
        LogKeys keys = {0}; int result = log_keys_receipt(receipt, info.count, &keys);
        if (result) { log_keys_destroy(&keys); transaction->error = result; return 0; }
        transaction->source->reconstructed_ids = keys.count;
        for (uint32_t i = 0; i < keys.count; ++i) {
            GmLiveBase *view = history_fold(transaction, keys.keys[i], INFINITY, 0);
            if (!view) { log_keys_destroy(&keys); return 0; }
            if (history_observing) ++history_work[12];
            result = history_event_replace(transaction, view, keys.keys[i]) && history_event_coverage(transaction, view, latest->receipt.event);
            gm_live_base_destroy(view);
            if (!result) { log_keys_destroy(&keys); return 0; }
        }
        log_keys_destroy(&keys); return 1;
    }
    HistoryBase *base = transaction->source->bases;
    while (base && (base->clock != 1 || base->generation != transaction->source->generation)) base = base->next;
    /* The public diagnostic describes the starting baseline, not the full
     * rebuilt union or the number of identities actually replaced. */
    transaction->source->reconstructed_ids = gm_live_base_count(base ? base->value : NULL);
    GmLiveBase *view = history_fold(transaction, NULL, INFINITY, 0);
    if (!view) return 0;
    uint32_t current = gm_live_admission_ids(transaction->admission, 1, NULL, 0), reconstructed = gm_live_base_ids(view, NULL, 0);
    uint64_t count = (uint64_t)current + reconstructed;
    if (count > UINT32_MAX || (count && sizeof(GmLiveKey *) > SIZE_MAX / count)) {
        transaction->error = 2; gm_live_base_destroy(view); return 0;
    }
    GmLiveKey **ids = count ? history_alloc((size_t)count * sizeof(*ids), 4) : NULL;
    unsigned char *extra = reconstructed ? history_alloc(reconstructed, 4) : NULL;
    if ((count && !ids) || (reconstructed && !extra)) {
        history_free(ids); history_free(extra); gm_live_base_destroy(view); transaction->error = 1; return 0;
    }
    gm_live_admission_ids(transaction->admission, 1, ids, current);
    gm_live_base_ids(view, ids ? ids + current : NULL, reconstructed);
    for (uint32_t i = 0; i < reconstructed; ++i) {
        GmLivePointState state; gm_live_admission_point_state(transaction->admission, 1, ids[current + i], &state);
        extra[i] = !state.present;
    }
    int result = 1;
    for (uint32_t i = 0; i < count && result; ++i) if (i < current || extra[i - current]) {
        if (history_observing) ++history_work[12];
        result = history_event_replace(transaction, view, ids[i]);
    }
    if (result) result = history_event_coverage(transaction, view, latest->receipt.event);
    history_free(ids); history_free(extra); gm_live_base_destroy(view); return result;
}
static int history_late_snapshot_lifetimes(HistoryTransaction *transaction, GmLiveReceipt *receipt,
    const GmLiveReceiptInfo *info, const GmLiveLatestInfo *latest) {
    GmLiveHistory *owner = transaction->source;
    if (history_event_gap(owner, latest->receipt.event)) return 1;
    int simple = !owner->interval_metadata && !owner->bases && !owner->log->operation_bytes;
    uint32_t count = gm_live_admission_ids(transaction->admission, 1, NULL, 0);
    GmLiveKey **ids = count ? history_alloc((size_t)count * sizeof(*ids), 4) : NULL;
    if (count && !ids) { transaction->error = 1; return 0; }
    gm_live_admission_ids(transaction->admission, 1, ids, count);
    LogKeys incoming = {0}; int result = log_keys_receipt(receipt, info->count, &incoming);
    if (result) { log_keys_destroy(&incoming); history_free(ids); transaction->error = result; return 0; }
    int same_segment = info->segment == latest->receipt.segment, necessary = !same_segment;
    for (uint32_t i = 0; i < count && !necessary; ++i) if (!log_keys_has(&incoming, ids[i])) necessary = 1;
    if (!necessary) { history_free(ids); log_keys_destroy(&incoming); return 1; }
    for (uint32_t i = 0; i < count; ++i) {
        GmLivePointState before, after;
        gm_live_admission_latest_point_state(transaction->admission, 1, ids[i], &before);
        if (!before.observation) continue;
        GmLiveBase *view = history_fold(transaction, ids[i], latest->receipt.event, simple);
        if (!view) { history_free(ids); log_keys_destroy(&incoming); return 0; }
        gm_live_base_point(view, ids[i], &after);
        if (history_observing) ++history_work[12];
        if (!(same_segment && log_keys_has(&incoming, ids[i])))
            before.lifetime = after.observation ? after.lifetime : latest->receipt.sequence;
        result = gm_live_admission_event_lifetime(transaction->admission, ids[i], before.lifetime);
        gm_live_base_destroy(view);
        if (result) { history_free(ids); log_keys_destroy(&incoming); transaction->error = result; return 0; }
    }
    history_free(ids); log_keys_destroy(&incoming); return 1;
}
static int history_late(HistoryTransaction *transaction, GmLiveReceipt *receipt, const GmLiveLatestInfo *before) {
    GmLiveHistory *owner = transaction->source;
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    GmLiveLatestInfo latest; gm_live_admission_latest(transaction->admission, 1, &latest);
    if (!info.event_eligible || !latest.present || latest.receipt.generation != owner->generation) return 1;
    if (info.kind) {
        if (!before->present) return 1;
        double floor = owner->valid_time ? -INFINITY : before->receipt.event - owner->retention;
        for (uint32_t i = 0; i < info.count; ++i) {
            GmLiveReceiptRow row; gm_live_receipt_row(receipt, i, &row);
            if (row.eligible && row.has_event && row.event < before->receipt.event && row.event >= floor)
                return history_event_rebuild(transaction, receipt, &latest);
        }
    } else {
        double floor = owner->valid_time ? -INFINITY : latest.receipt.event - owner->retention;
        if (info.event < floor) return 1;
        if (info.event < latest.receipt.event && owner->log->operation_bytes) return history_event_rebuild(transaction, receipt, &latest);
        if (info.sequence != latest.receipt.sequence) return history_late_snapshot_lifetimes(transaction, receipt, &info, &latest);
    }
    return 1;
}

static int history_append(HistoryTransaction *transaction, GmLiveHistory *owner, GmLiveReceipt *receipt,
    const GmLiveLatestInfo *before_event) {
    GmLiveLog *log = owner->log;
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    owner->reconstructed_ids = 0;
    for (uint32_t i = 0; i < info.count; ++i) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, i, &row);
        if (!info.kind && gm_live_observation_interval(row.observation)) owner->interval_metadata = 1;
        if (info.kind ? gm_live_observation_versioned_end(row.observation) :
            (info.flags & 4) && gm_live_observation_end(row.observation, NULL)) owner->versioned_intervals = 1;
    }
    if (info.event_eligible) log->event_end = fmax(log->event_end, info.event);
    ++log->accepted; history_mark(owner);
    if (!owner->recording || owner->stopped || (!info.arrival && !info.event_eligible))
        return history_coverage_sync(transaction, owner, info.generation, before_event, 0);
    uint64_t pins = history_pin_total(owner->budget, NULL);
    if (owner->pin_bytes > owner->maximum || pins > owner->budget->maximum) { transaction->error = 2; return 0; }
    uint64_t source_available = owner->maximum - owner->pin_bytes, pool_available = owner->budget->maximum - pins;
    uint64_t available = source_available < pool_available ? source_available : pool_available;
    if (!info.kind && 96 + info.full_bytes > available) {
        owner->stopped = 1;
        return history_gap_internal(transaction, owner, (const unsigned char *)"budget-exceeded", 15,
            info.received, info.event_eligible, info.event) && history_coverage_sync(transaction, owner, info.generation, before_event, 0);
    }
    if (!info.kind && !history_snapshot_conflict(transaction, owner, receipt, &info)) return 0;
    HistoryChange *created = history_journal(transaction, HISTORY_NEW_FRAME);
    if (!created) return 0;
    LogFrame *frame = log_alloc(sizeof(*frame));
    if (!frame) { transaction->error = 1; return 0; }
    created->value.frame = frame; frame->info = info;
    for (uint32_t i = 0; i < info.count; ++i) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, i, &row);
        double end;
        if (!row.observation || !gm_live_observation_end(row.observation, &end)) continue;
        for (int clock = 0; clock < 2; ++clock) if (!info.kind || !clock || row.eligible) {
            frame->validity_end[clock] = frame->validity_present & (1u << clock) ? history_max(frame->validity_end[clock], end) : end;
            frame->validity_present |= 1u << clock;
        }
    }
    HistoryChange *map = history_journal(transaction, HISTORY_MAP);
    if (!map) return 0;
    map->value.map.owner = log;
    int result = info.kind ? log_batch(log, transaction->admission, receipt, frame, log->last_frame, &map->value.map.undo) :
        log_snapshot(log, transaction->admission, receipt, frame, log->last_frame, log->count, &map->value.map.undo);
    if (result) { transaction->error = result; return 0; }
    if (info.kind && 96 + frame->payload_bytes + info.operation_bytes > available) {
        /* Logical admission rejection keeps latest values but retains no candidate log. */
        log_finish_changes(log, map->value.map.undo, 0);
        transaction->changes = created->previous;
        history_free(map); log_frame_destroy(frame); history_free(created);
        owner->stopped = 1;
        return history_gap_internal(transaction, owner, (const unsigned char *)"budget-exceeded", 15,
            info.received, info.event_eligible, info.event) && history_coverage_sync(transaction, owner, info.generation, before_event, 0);
    }
    if (info.kind && !history_batch_conflict(transaction, owner, frame, before_event)) return 0;
    if (!history_native_frame(transaction, owner, frame, 1) || !history_receipt_change(transaction, owner, frame, 1)) return 0;
    if (log->last_frame && !history_pointer(transaction, (void **)&log->last_frame->next, frame)) return 0;
    if (!log->frames) log->frames = frame;
    log->last_frame = frame; ++log->count;
    log->payload_bytes += frame->payload_bytes; log->membership_bytes += frame->membership_bytes;
    log->operation_bytes += info.kind ? info.operation_bytes : 0; log->checkpoints += frame->checkpoint != 0;
    if (log_observing) { log_work[3] += frame->value_count; log_work[4] += frame->operation_count; }
    return history_evidence_admit(transaction, owner, receipt, frame) && (info.kind || history_close_gaps(transaction, owner, &info)) &&
        history_changed(transaction, owner) && history_coverage_sync(transaction, owner, info.generation, before_event, 0) &&
        history_expire(transaction, owner) && history_late(transaction, receipt, before_event);
}

int gm_live_history_accept(GmLiveHistory *owner, uint32_t bytes, uint32_t flags) {
    if (!owner) return -1;
    owner->input_error = 0;
    if (owner->closed || flags > 1) return -1;
    GmLiveAdmission *admission = gm_live_store_parse(owner->log->store, bytes);
    if (!admission) {
        owner->input_error = gm_live_store_input_error(owner->log->store);
        return owner->error = gm_live_store_error(owner->log->store);
    }
    int validation = history_evidence_validate(owner, admission);
    if (validation) { owner->input_error = 1; gm_live_admission_destroy(admission); return owner->error = validation; }
    uint32_t count = gm_live_admission_count(admission);
    if (!flags && count != 1) { gm_live_admission_destroy(admission); return owner->error = -1; }
    HistoryTransaction *transaction = history_begin(owner, admission);
    if (!transaction) return owner->error;
    for (uint32_t index = 0; index < count; ++index) {
        GmLiveReceipt *receipt = gm_live_admission_receipt(admission, index);
        GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
        if (log_observing) log_work[0] += info.count;
        if (flags && info.kind) { transaction->error = -1; return history_finish(transaction, 0); }
        if (history_suppressed(owner, admission, &info)) {
            int result = gm_live_admission_skip(admission);
            if (result) { transaction->error = result; return history_finish(transaction, 0); }
            continue;
        }
        GmLiveAdmissionState state; gm_live_admission_state(admission, &state);
        if (state.has_received && info.received < state.last_received && !state.uncertain) {
            if (!history_add_gap(transaction, owner, 0, owner->generation, fmin(state.last_received + 1, HISTORY_DATE), 0, 0,
                (const unsigned char *)"clock-rollback", 14) || !history_changed(transaction, owner)) return history_finish(transaction, 0);
        }
        GmLiveLatestInfo before_event; gm_live_admission_latest(admission, 1, &before_event);
        int result = gm_live_admission_stage(admission, owner->generation, owner->segment);
        if (result) { transaction->error = result; return history_finish(transaction, 0); }
        if (log_observing) ++log_work[1];
        if (!history_append(transaction, owner, receipt, &before_event) || !history_enforce(transaction)) return history_finish(transaction, 0);
    }
    if (flags && !history_enforce(transaction)) return history_finish(transaction, 0);
    return history_finish(transaction, 1);
}
int gm_live_history_input_error(const GmLiveHistory *owner) { return owner ? owner->input_error : 0; }

static HistoryTransaction *history_control(GmLiveHistory *owner) {
    if (!owner || owner->closed) return NULL;
    GmLiveAdmission *admission = gm_live_store_begin(owner->log->store);
    if (!admission) { owner->error = gm_live_store_error(owner->log->store); return NULL; }
    return history_begin(owner, admission);
}
int gm_live_history_clock(GmLiveHistory *owner, int clock) {
    if (!owner || owner->closed || (clock != 0 && clock != 1)) return -1;
    if (owner->clock == clock) return owner->error = 0;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    owner->clock = clock; history_mark(owner);
    return history_finish(transaction, history_enforce(transaction));
}
int gm_live_history_limits(GmLiveHistory *owner, double retention, double maximum, int valid_time) {
    if (!owner || owner->closed || !history_safe(retention) || !history_safe(maximum) || valid_time < -1 || valid_time > 1) return -1;
    if ((uint64_t)maximum < owner->pin_bytes) return owner->error = 3;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    if (owner->validity_epoch == UINT64_MAX) { transaction->error = 2; return history_finish(transaction, 0); }
    ++owner->validity_epoch;
    owner->retention = retention; owner->maximum = (uint64_t)maximum;
    if (valid_time >= 0) owner->valid_time = valid_time;
    owner->log->retention = retention; owner->log->valid_time = owner->valid_time;
    int result = gm_live_admission_policy(transaction->admission, retention, owner->valid_time);
    if (result) { transaction->error = result; return history_finish(transaction, 0); }
    history_mark(owner);
    return history_finish(transaction, history_coverage_sync(transaction, owner, 0, NULL, 1) &&
        history_expire(transaction, owner) && history_enforce(transaction));
}
static int history_reason(const unsigned char *text, uint32_t length) {
    if (!length || !text || gm_json_utf8_size(text, length) == GM_JSON_SIZE_INVALID) return 0;
    for (uint32_t at = 0; at < length;) {
        uint32_t value = text[at++];
        if (value >= 0xc0) {
            unsigned tail = value < 0xe0 ? 1 : value < 0xf0 ? 2 : 3;
            value &= tail == 1 ? 31u : tail == 2 ? 15u : 7u;
            while (tail--) value = (value << 6) | (text[at++] & 63u);
        }
        if (!((value >= 9 && value <= 13) || value == 32 || value == 160 || value == 0x1680 ||
            (value >= 0x2000 && value <= 0x200a) || value == 0x2028 || value == 0x2029 || value == 0x202f ||
            value == 0x205f || value == 0x3000 || value == 0xfeff)) return 1;
    }
    return 0;
}
int gm_live_history_gap(GmLiveHistory *owner, const unsigned char *reason, uint32_t length, double boundary) {
    if (!owner || owner->closed || !history_utc(boundary) || !history_reason(reason, length)) return -1;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    return history_finish(transaction, history_gap_internal(transaction, owner, reason, length, boundary, 1, boundary) && history_enforce(transaction));
}
int gm_live_history_recording(GmLiveHistory *owner, int enabled) {
    if (!owner || owner->closed || (enabled != 0 && enabled != 1)) return -1;
    if (owner->recording == enabled) return owner->error = 0;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    owner->recording = enabled;
    GmLiveAdmissionState state; gm_live_admission_state(transaction->admission, &state);
    GmLiveLatestInfo event; gm_live_admission_latest(transaction->admission, 1, &event);
    if (!enabled && state.has_received && !history_gap_internal(transaction, owner,
        (const unsigned char *)"recording-disabled", 18, fmin(state.last_received + 1, HISTORY_DATE), event.present,
        fmin(event.receipt.event + 1, HISTORY_DATE))) return history_finish(transaction, 0);
    history_mark(owner); return history_finish(transaction, history_enforce(transaction));
}
int gm_live_history_resume(GmLiveHistory *owner) {
    if (!owner || owner->closed) return -1;
    if (owner->generation == HISTORY_SAFE || owner->segment == HISTORY_SAFE) return owner->error = 2;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    ++owner->generation; ++owner->segment; owner->recording = 1; owner->stopped = 0;
    int result = gm_live_admission_resume(transaction->admission, owner->generation, owner->segment);
    if (result) { transaction->error = result; return history_finish(transaction, 0); }
    return history_finish(transaction, history_changed(transaction, owner) && history_enforce(transaction));
}

GmLiveSelection *gm_live_history_select(GmLiveHistory *owner, double max_age, int changes, int reset) {
    if (!owner || owner->closed) return NULL;
    GmLiveSelection *selection = gm_live_store_select(owner->log->store, owner->clock, max_age, changes, reset);
    owner->error = selection ? 0 : gm_live_store_error(owner->log->store); return selection;
}
const double *gm_live_history_projection_info(GmLiveHistory *owner) {
    if (!owner) return NULL;
    owner->projection_info[0] = owner->clock;
    owner->projection_info[1] = (double)owner->generation;
    owner->projection_info[2] = (double)owner->revision;
    owner->projection_info[3] = owner->reconstructed_ids;
    return owner->projection_info;
}
static void history_latest(const GmLiveHistory *owner, int clock, GmLiveLatestInfo *out) {
    if (owner->candidate) gm_live_admission_latest(owner->candidate, clock, out);
    else gm_live_store_latest(owner->log->store, clock, out);
}
static double history_query_floor(const GmLiveHistory *owner, int clock, uint64_t generation) {
    if (!clock || owner->valid_time) return -INFINITY;
    GmLiveLatestInfo latest; history_latest(owner, 1, &latest);
    double end = latest.present && latest.receipt.generation == generation ? latest.receipt.event : -INFINITY;
    /* Receipt selection and native-time retention have independent lower bounds. */
    HistoryReceiptSummary selected = history_receipts(owner, 1, generation, 0, UINT64_MAX, -INFINITY);
    return fmax(end, selected.max_event) - owner->retention;
}
static double history_native_floor(GmLiveHistory *owner, int clock, uint64_t generation, double receipt_floor) {
    if (!clock || owner->valid_time) return -INFINITY;
    double start, end = -INFINITY;
    if (!gm_live_times_range(owner->native_times[clock], generation, receipt_floor, -INFINITY, &start, &end)) end = -INFINITY;
    GmLiveLatestInfo latest; history_latest(owner, clock, &latest);
    if (latest.present && latest.receipt.generation == generation) end = fmax(end, latest.receipt.event);
    return end - owner->retention;
}
typedef struct {
    LogFrame *frame;
    uint64_t epoch;
    double end;
} HistoryValidityObservation;
static double history_cached_validity(GmLiveHistory *owner, uint64_t generation, HistoryValidityObservation *pending) {
    /* The first retained receipt survives selection-floor changes. Its eviction
       invalidates the owner epoch, so it can represent this generation's cache. */
    LogReceiptIndex *node = owner->receipt_root[0]; LogFrame *first = NULL;
    while (node) {
        if (history_observing) ++history_work[14];
        if (node->frame->info.generation >= generation) {
            if (node->frame->info.generation == generation) first = node->frame;
            node = node->left;
        } else node = node->right;
    }
    if (!first) return -INFINITY;
    if (first->validity_epoch != owner->validity_epoch) {
        double end = gm_live_coverage_generation_end(owner->coverage, generation);
        if (pending) *pending = (HistoryValidityObservation){first, owner->validity_epoch, end};
        else { first->validity_cached_end = end; first->validity_epoch = owner->validity_epoch; }
        return end;
    }
    return first->validity_cached_end;
}
static int history_range_query(GmLiveHistory *owner, int clock, uint64_t generation, double *start, double *end,
    int cache, HistoryValidityObservation *pending) {
    double floor = history_query_floor(owner, clock, generation);
    double native_floor = history_native_floor(owner, clock, generation, floor);
    if (!gm_live_times_range(owner->native_times[clock], generation, floor, native_floor, start, end)) return 0;
    /* Only public range observations populate the legacy validity cache. Internal
       gap trimming must not make a previously unobserved range persistent. */
    if (clock && owner->versioned_intervals) *end = history_max(*end, cache ? history_cached_validity(owner, generation, pending) :
        gm_live_coverage_generation_end(owner->coverage, generation));
    else {
        HistoryReceiptSummary selected = history_receipts(owner, clock, generation, 0, UINT64_MAX, floor);
        *end = history_max(*end, selected.validity[clock]);
    }
    return 1;
}
static int history_range(GmLiveHistory *owner, int clock, uint64_t generation, double *start, double *end, int cache) {
    return history_range_query(owner, clock, generation, start, end, cache, NULL);
}
/* Explicit evaluation scratch never belongs to retained history or its logical ledger. */

typedef struct {
    const LogReceiptIndex *stack[128];
    uint32_t count;
    uint64_t generation;
    int clock;
    double floor;
} HistoryReceiptCursor;
static void history_evaluation_push(HistoryReceiptCursor *cursor, const LogReceiptIndex *node) {
    while (node) {
        if (history_observing) ++history_work[14];
        if (node->frame->info.generation < cursor->generation) node = node->right;
        else { cursor->stack[cursor->count++] = node; node = node->left; }
    }
}
static LogFrame *history_evaluation_next(HistoryReceiptCursor *cursor) {
    while (cursor->count) {
        const LogReceiptIndex *node = cursor->stack[--cursor->count];
        LogFrame *frame = node->frame;
        if (frame->info.generation != cursor->generation) { cursor->count = 0; return NULL; }
        history_evaluation_push(cursor, node->right);
        if (cursor->clock ? frame->info.event_eligible && frame->info.event >= cursor->floor : frame->info.arrival) return frame;
    }
    return NULL;
}
static int history_evaluation_gap(const GmLiveHistory *owner, uint64_t generation, double time) {
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next)
        if (gap->clock == (uint32_t)owner->clock && gap->generation == generation && gap->start <= time &&
            (!gap->has_end || time < gap->end)) return 1;
    return 0;
}
static int history_evaluation_boundary(const GmLiveHistory *owner, uint64_t generation, double time) {
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next)
        if (gap->clock == (uint32_t)owner->clock && gap->generation == generation && gap->start > time) return 1;
    return 0;
}
static int history_evaluation_break(const GmLiveHistory *owner, uint64_t generation, const LogFrame *previous, const LogFrame *frame) {
    if (!previous || previous->info.segment != frame->info.segment) return 1;
    double start = owner->clock ? previous->info.event : previous->info.received;
    double end = owner->clock ? frame->info.event : frame->info.received;
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next)
        if (gap->clock == (uint32_t)owner->clock && gap->generation == generation && gap->start >= start && gap->start <= end) return 1;
    return 0;
}
static uint32_t history_dependency_hash(uint64_t sequence) {
    sequence ^= sequence >> 33; sequence *= UINT64_C(0xff51afd7ed558ccd); sequence ^= sequence >> 33;
    return (uint32_t)sequence;
}
typedef struct { uint32_t *table, capacity; int scratch; } HistoryEvaluationDependencies;
static int history_evaluation_dependency(GmLiveHistory *owner, HistoryEvaluationBundle *bundle,
    HistoryEvaluationDependencies *index, uint64_t sequence) {
    if (index->capacity) {
        uint32_t at = history_dependency_hash(sequence) & (index->capacity * 2 - 1);
        while (index->table[at]) {
            if (bundle->sequences[index->table[at] - 1] == sequence) return 1;
            at = (at + 1) & (index->capacity * 2 - 1);
        }
    }
    if (bundle->count == index->capacity) {
        if (index->capacity > UINT32_MAX / 4) { owner->error = 2; return 0; }
        uint32_t capacity = index->capacity ? index->capacity * 2 : 8;
        if (sizeof(uint64_t) > SIZE_MAX / capacity) { owner->error = 1; return 0; }
        uint64_t *sequences = history_alloc((size_t)capacity * sizeof(*sequences), 5);
        uint32_t *table = history_alloc((size_t)capacity * 2 * sizeof(*table), 5);
        if (!sequences || !table) { history_free(sequences); history_free(table); owner->error = 1; return 0; }
        if (bundle->count) memcpy(sequences, bundle->sequences, (size_t)bundle->count * sizeof(*sequences));
        for (uint32_t i = 0; i < bundle->count; ++i) {
            uint32_t at = history_dependency_hash(sequences[i]) & (capacity * 2 - 1);
            while (table[at]) at = (at + 1) & (capacity * 2 - 1);
            table[at] = i + 1;
        }
        history_free(bundle->sequences); history_free(index->table);
        bundle->sequences = sequences; index->table = table; index->capacity = capacity;
    }
    uint32_t at = history_dependency_hash(sequence) & (index->capacity * 2 - 1);
    while (index->table[at]) at = (at + 1) & (index->capacity * 2 - 1);
    bundle->sequences[bundle->count++] = sequence; index->table[at] = bundle->count;
    if (history_observing && !index->scratch) ++history_work[26];
    return 1;
}
static void history_evaluation_dispose(HistoryEvaluationBundle *bundle) {
    gm_live_evaluation_destroy(bundle->result); history_free(bundle->sequences); history_free(bundle->table); memset(bundle, 0, sizeof(*bundle));
}
static LogReconstruction *history_evaluation_materialize(GmLiveHistory *owner, LogFrame *frame) {
    LogReconstruction *result = history_materialize_read(owner, frame, &owner->error);
    if (result && history_observing) for (LogItem *item = result->map.first; item; item = item->next) ++history_work[24];
    return result;
}
static void history_evaluation_metadata(GmLiveEvaluationInfo *info, const GmLiveReceiptInfo *receipt, int complete) {
    info->received = receipt->received; info->has_received = 1;
    info->event = receipt->flags & 1 ? receipt->event : 0; info->has_event = (receipt->flags & 1) != 0;
    info->receipt_uncertain = (receipt->flags & 8) != 0; info->complete = complete;
}
typedef struct { uint64_t sequence; uint32_t references; } HistoryLifetime;
typedef struct HistoryLifetimeEntry HistoryLifetimeEntry;
struct HistoryLifetimeEntry {
    HistoryLifetimeEntry *hash_next, *previous, *next;
    GmLiveKey *id;
    HistoryLifetime *token;
};
typedef struct { HistoryLifetimeEntry **buckets, *first; } HistoryLifetimeMap;
static void history_lifetime_release(HistoryLifetime *token) { if (token && !--token->references) history_free(token); }
static HistoryLifetime *history_lifetime_create(uint64_t sequence) {
    HistoryLifetime *token = history_alloc(sizeof(*token), 5);
    if (token) { token->sequence = sequence; token->references = 1; }
    return token;
}
static HistoryLifetimeEntry *history_lifetime_find(const HistoryLifetimeMap *map, const GmLiveKey *id) {
    for (HistoryLifetimeEntry *entry = map->buckets ? map->buckets[gm_live_key_hash(id) % HISTORY_BUCKETS] : NULL; entry; entry = entry->hash_next)
        if (entry->id == id) return entry;
    return NULL;
}
static void history_lifetime_remove(HistoryLifetimeMap *map, HistoryLifetimeEntry *entry) {
    HistoryLifetimeEntry **link = &map->buckets[gm_live_key_hash(entry->id) % HISTORY_BUCKETS];
    while (*link != entry) link = &(*link)->hash_next;
    *link = entry->hash_next;
    if (entry->previous) entry->previous->next = entry->next; else map->first = entry->next;
    if (entry->next) entry->next->previous = entry->previous;
    history_lifetime_release(entry->token); history_free(entry);
    if (history_observing) ++history_work[23];
}
static int history_lifetime_set(GmLiveHistory *owner, HistoryLifetimeMap *map, GmLiveKey *id, uint64_t sequence) {
    if (!map->buckets) map->buckets = history_alloc(HISTORY_BUCKETS * sizeof(*map->buckets), 5);
    if (!map->buckets) { owner->error = 1; return 0; }
    HistoryLifetime *token = history_lifetime_create(sequence);
    if (!token) { owner->error = 1; return 0; }
    HistoryLifetimeEntry *entry = history_lifetime_find(map, id);
    if (entry) history_lifetime_release(entry->token);
    else {
        entry = history_alloc(sizeof(*entry), 5);
        if (!entry) { history_lifetime_release(token); owner->error = 1; return 0; }
        uint32_t at = gm_live_key_hash(id) % HISTORY_BUCKETS;
        entry->id = id; entry->hash_next = map->buckets[at]; map->buckets[at] = entry;
        entry->next = map->first; if (map->first) map->first->previous = entry; map->first = entry;
    }
    entry->token = token; if (history_observing) ++history_work[23]; return 1;
}
static void history_lifetime_clear(HistoryLifetimeMap *map) {
    while (map->first) history_lifetime_remove(map, map->first);
}
/* Rows may move during timeless overlay; endpoint storage stays stable and owns
   references even when a later future group replaces its reconstruction value. */
typedef struct {
    GmLiveEvaluationInput *rows;
    GmLivePointState *right;
    uint32_t count, capacity, right_count;
    uint64_t snapshot_next;
} HistoryEvaluationPlan;
static void *history_evaluation_array(GmLiveHistory *owner, uint32_t count, size_t size) {
    if (!count) return NULL;
    if (count > INT_MAX || size > SIZE_MAX / count) { owner->error = 1; return NULL; }
    void *out = history_alloc((size_t)count * size, 5);
    if (!out) owner->error = 1;
    return out;
}
static int history_plan_reserve(GmLiveHistory *owner, HistoryEvaluationPlan *plan, uint32_t capacity) {
    if (capacity <= plan->capacity) return 1;
    GmLiveEvaluationInput *rows = history_evaluation_array(owner, capacity, sizeof(*rows));
    if (!rows) return 0;
    if (plan->count) memcpy(rows, plan->rows, (size_t)plan->count * sizeof(*rows));
    history_free(plan->rows); plan->rows = rows; plan->capacity = capacity; return 1;
}
static int history_plan_left(GmLiveHistory *owner, HistoryEvaluationPlan *plan, const GmLivePointState *state) {
    if (!gm_live_observation_retain(state->observation)) { owner->error = 2; return 0; }
    plan->rows[plan->count++].left = *state; return 1;
}
static int history_plan_rights(GmLiveHistory *owner, HistoryEvaluationPlan *plan) {
    if (!plan->count) return 1;
    plan->right = history_evaluation_array(owner, plan->count, sizeof(*plan->right));
    if (!plan->right) return 0;
    plan->right_count = plan->count; return 1;
}
static int history_plan_right(GmLiveHistory *owner, HistoryEvaluationPlan *plan, uint32_t index,
    const GmLivePointState *state, double start, double end) {
    if (!gm_live_observation_retain(state->observation)) { owner->error = 2; return 0; }
    plan->right[index] = *state; plan->right[index].normalized = 1;
    plan->rows[index].right = plan->right + index; plan->rows[index].start = start; plan->rows[index].end = end;
    return 1;
}
static void history_plan_clear(HistoryEvaluationPlan *plan) {
    for (uint32_t i = 0; i < plan->count; ++i) gm_live_observation_destroy(plan->rows[i].left.observation);
    for (uint32_t i = 0; i < plan->right_count; ++i) gm_live_observation_destroy(plan->right[i].observation);
    history_free(plan->rows); history_free(plan->right); memset(plan, 0, sizeof(*plan));
}
static int history_evaluation_index(GmLiveHistory *owner, uint32_t count, uint32_t **out, uint32_t *capacity) {
    uint64_t size = count ? 8 : 0;
    while (size < (uint64_t)count * 2) size *= 2;
    if (size > UINT32_MAX) { owner->error = 1; return 0; }
    *capacity = (uint32_t)size;
    *out = history_evaluation_array(owner, *capacity, sizeof(**out));
    return !count || *out != NULL;
}
static uint32_t history_plan_find(const HistoryEvaluationPlan *plan, const uint32_t *index,
    uint32_t capacity, GmLiveKey *id) {
    if (!capacity) return UINT32_MAX;
    uint32_t at = gm_live_key_hash(id) & (capacity - 1);
    while (index[at]) {
        uint32_t row = index[at] - 1;
        if (gm_live_observation_id(plan->rows[row].left.observation) == id) return row;
        at = (at + 1) & (capacity - 1);
    }
    return UINT32_MAX;
}
static int history_plan_latest(GmLiveHistory *owner, HistoryEvaluationPlan *plan, int timeless_only) {
    uint32_t count = gm_live_store_latest_points(owner->log->store, owner->clock, timeless_only, NULL, 0);
    if (!count) return 1;
    if (count > UINT32_MAX - plan->count) { owner->error = 1; return 0; }
    GmLivePointState *latest = history_evaluation_array(owner, count, sizeof(*latest));
    if (!latest) return 0;
    gm_live_store_latest_points(owner->log->store, owner->clock, timeless_only, latest, count);
    uint32_t *index = NULL, capacity = 0; int success = 0;
    if (!history_evaluation_index(owner, count, &index, &capacity)) goto done;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t at = gm_live_key_hash(gm_live_observation_id(latest[i].observation)) & (capacity - 1);
        while (index[at]) at = (at + 1) & (capacity - 1);
        index[at] = i + 1;
    }
    uint32_t kept = 0;
    for (uint32_t i = 0; i < plan->count; ++i) {
        GmLiveKey *id = gm_live_observation_id(plan->rows[i].left.observation);
        uint32_t at = gm_live_key_hash(id) & (capacity - 1);
        while (index[at] && gm_live_observation_id(latest[index[at] - 1].observation) != id) at = (at + 1) & (capacity - 1);
        if (index[at]) gm_live_observation_destroy(plan->rows[i].left.observation);
        else plan->rows[kept++] = plan->rows[i];
    }
    plan->count = kept;
    if (!history_plan_reserve(owner, plan, kept + count)) goto done;
    /* Compaction can leave stale endpoint pointers in the now-vacant tail. */
    memset(plan->rows + kept, 0, (size_t)count * sizeof(*plan->rows));
    for (uint32_t i = 0; i < count; ++i) if (!history_plan_left(owner, plan, latest + i)) goto done;
    success = 1;
done:
    history_free(index); history_free(latest); return success;
}
static int history_evaluation_snapshots(GmLiveHistory *owner, GmLiveEvaluationInfo *info, double max_gap,
    HistoryEvaluationBundle *bundle, HistoryEvaluationDependencies *dependencies, HistoryEvaluationPlan *plan) {
    uint64_t generation = info->generation;
    double floor = history_query_floor(owner, owner->clock, generation);
    HistoryReceiptCursor cursor = {.generation = generation, .clock = owner->clock, .floor = floor};
    history_evaluation_push(&cursor, owner->receipt_root[owner->clock]);
    LogFrame *chosen = NULL, *frame;
    while ((frame = history_evaluation_next(&cursor))) {
        if (history_observing) ++history_work[21];
        double time = owner->clock ? frame->info.event : frame->info.received;
        if (time > info->time) break;
        chosen = frame;
    }
    if (!chosen) { info->status = 3; return 1; }
    LogFrame *next = NULL;
    double start = owner->clock ? chosen->info.event : chosen->info.received;
    if (max_gap >= 0 && info->time > start && frame) {
        double end = owner->clock ? frame->info.event : frame->info.received;
        if (end - start <= max_gap) {
            next = frame;
            while ((frame = history_evaluation_next(&cursor))) {
                if ((owner->clock ? frame->info.event : frame->info.received) != end) break;
                next = frame;
            }
        }
    }
    HistoryLifetimeMap groups = {0}; HistoryLifetime **selected = NULL, **targets = NULL;
    uint32_t count = 0;
    LogReconstruction *values = NULL, *future = NULL; LogFrame *previous = NULL; int success = 0;
    cursor.count = 0; history_evaluation_push(&cursor, owner->receipt_root[owner->clock]);
    while ((frame = history_evaluation_next(&cursor))) {
        if (history_observing) ++history_work[21];
        int broken = history_evaluation_break(owner, generation, previous, frame);
        LogReconstruction *materialized = NULL;
        if (previous && previous->next == frame) {
            if (frame->membership_bytes) {
                for (uint32_t i = 0; i < frame->removed_count; ++i) {
                    HistoryLifetimeEntry *entry = history_lifetime_find(&groups, frame->removed[i]);
                    if (entry) history_lifetime_remove(&groups, entry);
                }
                for (uint32_t i = 0; i < frame->added_count; ++i)
                    if (!history_lifetime_set(owner, &groups, frame->added[i], frame->info.sequence)) goto done;
            }
            if (broken) for (HistoryLifetimeEntry *entry = groups.first; entry; entry = entry->next)
                if (!history_lifetime_set(owner, &groups, entry->id, frame->info.sequence)) goto done;
        } else {
            materialized = history_evaluation_materialize(owner, frame); if (!materialized) goto done;
            if (broken) history_lifetime_clear(&groups);
            for (HistoryLifetimeEntry *entry = groups.first; entry;) {
                HistoryLifetimeEntry *next = entry->next;
                if (!log_find(&materialized->map, entry->id)) history_lifetime_remove(&groups, entry);
                entry = next;
            }
            for (LogItem *item = materialized->map.first; item; item = item->next) {
                GmLiveKey *id = gm_live_observation_id(item->value);
                HistoryLifetimeEntry *entry = history_lifetime_find(&groups, id);
                if (entry) {
                    if (frame->info.sequence < entry->token->sequence) entry->token->sequence = frame->info.sequence;
                } else if (!history_lifetime_set(owner, &groups, id, frame->info.sequence)) {
                    log_reconstruction_destroy(materialized); goto done;
                }
            }
        }
        if (frame == chosen) {
            values = materialized ? materialized : history_evaluation_materialize(owner, frame); materialized = NULL;
            if (!values) goto done;
            for (LogItem *item = values->map.first; item; item = item->next) ++count;
            if (!history_plan_reserve(owner, plan, count)) goto done;
            selected = history_evaluation_array(owner, count, sizeof(*selected));
            if (count && !selected) goto done;
            uint32_t at = 0;
            for (LogItem *item = values->map.first; item; item = item->next, ++at) {
                HistoryLifetimeEntry *entry = history_lifetime_find(&groups, gm_live_observation_id(item->value));
                if (entry) {
                    if (entry->token->references == UINT32_MAX) { owner->error = 2; goto done; }
                    selected[at] = entry->token; ++entry->token->references;
                }
                GmLivePointState state = {.observation = item->value, .receipt = frame->info,
                    .lifetime = frame->info.sequence, .present = 1, .normalized = 1};
                if (!history_plan_left(owner, plan, &state)) goto done;
            }
        }
        if (frame == next) {
            future = materialized ? materialized : history_evaluation_materialize(owner, frame); materialized = NULL;
            if (!future || !history_plan_rights(owner, plan)) goto done;
            targets = history_evaluation_array(owner, count, sizeof(*targets));
            if (count && !targets) goto done;
            for (uint32_t i = 0; i < count; ++i) {
                GmLiveKey *id = gm_live_observation_id(plan->rows[i].left.observation);
                LogItem *item = log_find(&future->map, id); if (!item) continue;
                HistoryLifetimeEntry *entry = history_lifetime_find(&groups, id);
                if (entry) {
                    if (entry->token->references == UINT32_MAX) { owner->error = 2; goto done; }
                    targets[i] = entry->token; ++entry->token->references;
                }
                GmLivePointState state = {.observation = item->value, .receipt = frame->info,
                    .lifetime = frame->info.sequence, .present = 1, .normalized = 1};
                if (!history_plan_right(owner, plan, i, &state, start, owner->clock ? frame->info.event : frame->info.received)) goto done;
            }
            plan->snapshot_next = frame->info.sequence;
        }
        log_reconstruction_destroy(materialized); previous = frame;
    }
    for (uint32_t i = 0; i < count; ++i) {
        if (selected[i]) plan->rows[i].left.lifetime = selected[i]->sequence;
        if (targets && targets[i]) plan->right[i].lifetime = targets[i]->sequence;
    }
    history_evaluation_metadata(info, &chosen->info, 1);
    if (!history_evaluation_dependency(owner, bundle, dependencies, chosen->info.sequence)) goto done;
    success = 1;
done:
    for (uint32_t i = 0; i < count; ++i) {
        if (selected) history_lifetime_release(selected[i]);
        if (targets) history_lifetime_release(targets[i]);
    }
    history_free(selected); history_free(targets); history_lifetime_clear(&groups); history_free(groups.buckets);
    log_reconstruction_destroy(values); log_reconstruction_destroy(future); return success;
}
static int history_evaluation_apply(GmLiveHistory *owner, GmLiveBase *view, const HistoryUnit *unit,
    GmLiveReceiptInfo *chosen) {
    *chosen = unit->frame->info;
    GmLiveReceiptRow operation; const GmLiveReceiptRow *rows = NULL; uint32_t count = 0;
    LogReconstruction *values = NULL; GmLiveReceiptRow *snapshot = NULL;
    if (unit->row) {
        operation = *unit->row; if (operation.event == 0) operation.event = 0;
        rows = &operation; count = 1;
        chosen->sequence = operation.sequence; chosen->event = operation.event;
        chosen->flags = (chosen->flags & ~1u) | !!operation.has_event;
    } else if (!unit->frame->info.kind) {
        values = history_evaluation_materialize(owner, unit->frame); if (!values) return 0;
        for (LogItem *item = values->map.first; item; item = item->next) ++count;
        snapshot = count ? history_alloc((size_t)count * sizeof(*snapshot), 5) : NULL;
        if (count && !snapshot) { log_reconstruction_destroy(values); owner->error = 1; return 0; }
        uint32_t at = 0;
        for (LogItem *item = values->map.first; item; item = item->next)
            snapshot[at++] = (GmLiveReceiptRow){.id = gm_live_observation_id(item->value), .observation = item->value};
        rows = snapshot;
    } else return 1; /* Empty batches establish provenance without replacing membership. */
    GmLiveBaseEdit *edit = gm_live_base_prepare(view, &unit->frame->info, rows, count, !unit->row);
    history_free(snapshot); log_reconstruction_destroy(values);
    if (!edit) { owner->error = gm_live_store_error(owner->log->store); return 0; }
    int error = gm_live_base_publish(edit); gm_live_base_finish(edit, !error);
    if (error) owner->error = error;
    return !error;
}
typedef struct {
    HistoryCursor snapshots, operations;
    HistoryReceiptCursor receipts;
    HistoryUnit snapshot, operation;
    LogFrame *frame;
    uint32_t row;
    int clock;
} HistoryEvaluationCursor;
static void history_evaluation_cursor(GmLiveHistory *owner, uint64_t generation, HistoryEvaluationCursor *cursor) {
    cursor->clock = owner->clock;
    if (owner->clock) {
        cursor->snapshots.generation = cursor->operations.generation = generation;
        cursor->operations.kind = 2;
        history_cursor_push(&cursor->snapshots, owner->snapshot_root);
        history_cursor_push(&cursor->operations, owner->event_root);
        cursor->snapshot = history_cursor_next(&cursor->snapshots);
        cursor->operation = history_cursor_next(&cursor->operations);
    } else {
        cursor->receipts.generation = generation; cursor->receipts.floor = -INFINITY;
        history_evaluation_push(&cursor->receipts, owner->receipt_root[0]);
        cursor->frame = history_evaluation_next(&cursor->receipts);
    }
}
static HistoryUnit history_evaluation_unit(HistoryEvaluationCursor *cursor) {
    if (cursor->clock) {
        int pick = cursor->snapshot.frame && (!cursor->operation.frame || cursor->snapshot.time < cursor->operation.time ||
            (cursor->snapshot.time == cursor->operation.time && cursor->snapshot.sequence < cursor->operation.sequence));
        HistoryUnit out = pick ? cursor->snapshot : cursor->operation;
        if (pick) cursor->snapshot = history_cursor_next(&cursor->snapshots);
        else cursor->operation = history_cursor_next(&cursor->operations);
        if (out.row && out.time == 0) out.time = 0;
        return out;
    }
    LogFrame *frame = cursor->frame;
    if (!frame) return (HistoryUnit){0};
    HistoryUnit out = {frame, frame->operation_count ? frame->operations + cursor->row : NULL,
        frame->info.received, frame->info.sequence};
    if (++cursor->row >= (frame->operation_count ? frame->operation_count : 1)) {
        cursor->frame = history_evaluation_next(&cursor->receipts); cursor->row = 0;
    }
    return out;
}
static int history_evaluation_segment(const GmHistoryId *left, const GmHistoryId *right) {
    return left->type == right->type && (!left->type || (left->type == 1 ? left->number == right->number :
        left->length == right->length && (!left->length || !memcmp(left->text, right->text, left->length))));
}
static int history_evaluation_future(GmLiveHistory *owner, GmLiveEvaluationInfo *info, double max_gap,
    HistoryEvaluationBundle *bundle, HistoryEvaluationDependencies *dependencies, HistoryEvaluationPlan *plan,
    GmLiveBase *view, HistoryEvaluationCursor *cursor, HistoryUnit unit) {
    int enabled = max_gap >= 0;
    for (uint32_t i = 0; !enabled && i < plan->count; ++i) {
        GmLiveObservationDetails details; gm_live_observation_details(plan->rows[i].left.observation, &details);
        enabled = details.metadata.present && details.metadata.interpolation == 1;
    }
    if (!enabled || !plan->count || !unit.frame) return 1;
    uint32_t *index = NULL, capacity = 0, *touched = NULL;
    unsigned char *pending = NULL; uint32_t remaining = plan->count;
    HistoryEvaluationBundle group = {0}; HistoryEvaluationDependencies group_index = {.scratch = 1}; int success = 0;
    if (!history_evaluation_index(owner, plan->count, &index, &capacity) || !history_plan_rights(owner, plan)) goto done;
    touched = history_evaluation_array(owner, plan->count, sizeof(*touched));
    pending = history_evaluation_array(owner, plan->count, sizeof(*pending));
    if (!touched || !pending) goto done;
    memset(pending, 1, plan->count);
    for (uint32_t i = 0; i < plan->count; ++i) {
        uint32_t at = gm_live_key_hash(gm_live_observation_id(plan->rows[i].left.observation)) & (capacity - 1);
        while (index[at]) at = (at + 1) & (capacity - 1);
        index[at] = i + 1;
    }
    while (unit.frame && remaining) {
        double end = unit.time; uint32_t count = 0; int broken = 0;
        for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next)
            if (gap->clock == (uint32_t)owner->clock && gap->generation == info->generation &&
                gap->start > info->time && gap->start <= end) { broken = 1; break; }
        if (broken) break;
        group.count = 0;
        if (group_index.capacity) memset(group_index.table, 0, (size_t)group_index.capacity * 2 * sizeof(*group_index.table));
        do {
            if (unit.row) {
                uint32_t at = history_plan_find(plan, index, capacity, unit.row->id);
                if (at != UINT32_MAX && pending[at] == 1) { pending[at] = 2; touched[count++] = at; }
            } else if (!unit.frame->info.kind) {
                for (uint32_t i = 0; i < plan->count; ++i)
                    if (pending[i] == 1) { pending[i] = 2; touched[count++] = i; }
            }
            GmLiveReceiptInfo ignored;
            if (history_observing) ++history_work[22];
            if (!history_evaluation_apply(owner, view, &unit, &ignored) ||
                !history_evaluation_dependency(owner, &group, &group_index, unit.frame->info.sequence)) goto done;
            unit = history_evaluation_unit(cursor);
        } while (unit.frame && unit.time == end);
        int adopted = 0;
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t at = touched[i]; pending[at] = 0; --remaining;
            GmLiveEvaluationInput *row = plan->rows + at; GmLivePointState target;
            gm_live_base_point(view, gm_live_observation_id(row->left.observation), &target);
            if (!target.observation || target.lifetime != row->left.lifetime) continue;
            GmLiveObservationDetails left, right;
            gm_live_observation_details(row->left.observation, &left); gm_live_observation_details(target.observation, &right);
            double start = owner->clock ? row->left.receipt.event : row->left.receipt.received;
            if (!history_evaluation_segment(&left.segment, &right.segment) || end <= start ||
                !((left.metadata.present && left.metadata.interpolation == 1) || (max_gap >= 0 && end - start <= max_gap))) continue;
            if (!history_plan_right(owner, plan, at, &target, start, end)) goto done;
            adopted = 1;
        }
        /* Dependency admission precedes per-row issued/height/step rejection. */
        if (adopted) for (uint32_t i = 0; i < group.count; ++i)
            if (!history_evaluation_dependency(owner, bundle, dependencies, group.sequences[i])) goto done;
    }
    success = 1;
done:
    history_free(index); history_free(touched); history_free(pending);
    history_free(group_index.table); history_evaluation_dispose(&group); return success;
}
static int history_evaluation_operations(GmLiveHistory *owner, GmLiveEvaluationInfo *info, double max_gap,
    HistoryEvaluationBundle *bundle, HistoryEvaluationDependencies *dependencies, HistoryEvaluationPlan *plan) {
    HistoryBase *base = owner->bases;
    while (base && (base->clock != owner->clock || base->generation != info->generation)) base = base->next;
    GmLiveBase *view = base ? gm_live_base_clone(base->value) : gm_live_base_create(owner->log->store, owner->clock);
    if (!view) { owner->error = gm_live_store_error(owner->log->store); return 0; }
    int success = 0; GmLiveReceiptInfo chosen = {0}; GmLiveKey **ids = NULL;
    HistoryEvaluationCursor cursor = {0}; history_evaluation_cursor(owner, info->generation, &cursor);
    HistoryUnit unit = history_evaluation_unit(&cursor);
    while (unit.frame && unit.time <= info->time) {
        if (history_observing) ++history_work[22];
        if (!history_evaluation_apply(owner, view, &unit, &chosen) ||
            !history_evaluation_dependency(owner, bundle, dependencies, unit.frame->info.sequence)) goto done;
        unit = history_evaluation_unit(&cursor);
    }
    if (!chosen.sequence) { info->status = 3; success = 1; goto done; }
    uint32_t capacity = gm_live_base_ids(view, NULL, 0);
    ids = history_evaluation_array(owner, capacity, sizeof(*ids));
    if ((capacity && !ids) || !history_plan_reserve(owner, plan, capacity)) goto done;
    gm_live_base_ids(view, ids, capacity);
    for (uint32_t i = 0; i < capacity; ++i) {
        GmLivePointState state; gm_live_base_point(view, ids[i], &state);
        if (!state.observation) continue;
        state.normalized = 1; if (!history_plan_left(owner, plan, &state)) goto done;
    }
    GmLiveBaseState coverage; gm_live_base_state(view, &coverage);
    history_evaluation_metadata(info, &chosen, coverage.complete);
    success = history_evaluation_future(owner, info, max_gap, bundle, dependencies, plan, view, &cursor, unit);
done:
    history_free(ids); gm_live_base_destroy(view); return success;
}
static int history_evaluation_arguments(GmLiveHistory *owner, double utc, double max_age, double generation, double max_gap) {
    if (!owner || owner->closed) return 0;
    owner->error = 0;
    if (!history_utc(utc) || !history_safe(generation) || !generation ||
        !(max_age == -1 || history_safe(max_age)) || !(max_gap == -1 || history_safe(max_gap))) {
        owner->error = -1; return 0;
    }
    return 1;
}
static HistoryEvaluationBundle history_evaluate_build(GmLiveHistory *owner, double utc, double max_age, double generation, double max_gap) {
    HistoryEvaluationBundle bundle = {0};
    if (owner && !owner->closed && history_observing) ++history_work[20];
    if (!history_evaluation_arguments(owner, utc, max_age, generation, max_gap)) return bundle;
    GmLiveEvaluationInfo info = {.time = utc, .has_time = 1, .generation = (uint64_t)generation,
        .revision = owner->revision, .clock = (uint32_t)owner->clock};
    HistoryValidityObservation cache = {0}; HistoryEvaluationDependencies dependencies = {0};
    HistoryEvaluationPlan plan = {0};
    int native = owner->interval_metadata || owner->bases || owner->log->operation_bytes;
    double start = 0, end = 0; int range = 0;
    if (native) range = history_range_query(owner, owner->clock, info.generation, &start, &end, 1, &cache);
    if (history_evaluation_gap(owner, info.generation, utc)) info.status = 2;
    else {
        if (!native) range = history_range_query(owner, owner->clock, info.generation, &start, &end, 1, &cache);
        if (!range || utc < start || (utc > end && !history_evaluation_boundary(owner, info.generation, utc))) info.status = 3;
    }
    if (!info.status && !(native ? history_evaluation_operations(owner, &info, max_gap, &bundle, &dependencies, &plan) :
        history_evaluation_snapshots(owner, &info, max_gap, &bundle, &dependencies, &plan))) goto done;
    GmLiveLatestInfo latest; gm_live_store_latest(owner->log->store, owner->clock, &latest);
    if (latest.present && latest.receipt.generation == info.generation && !history_plan_latest(owner, &plan, 1)) goto done;
    if (history_observing) history_work[25] += plan.count;
    bundle.result = gm_live_evaluation_create(&info, plan.rows, plan.count, max_age, &owner->error);
    if (!bundle.result) goto done;
    if (plan.snapshot_next) for (uint32_t i = 0; i < gm_live_evaluation_count(bundle.result); ++i) {
        GmLiveEvaluationRow row; gm_live_evaluation_row(bundle.result, i, &row);
        if (row.interpolated) {
            if (!history_evaluation_dependency(owner, &bundle, &dependencies, plan.snapshot_next)) {
                gm_live_evaluation_destroy(bundle.result); bundle.result = NULL;
            }
            break;
        }
    }
done:
    history_plan_clear(&plan);
    if (!bundle.result) { history_free(dependencies.table); history_evaluation_dispose(&bundle); return bundle; }
    bundle.table = dependencies.table; bundle.capacity = dependencies.capacity;
    /* A failed read must not warm the explicit-query cache. Pin budget rejection
       happens later, after this successful evaluation observation is committed. */
    if (cache.frame) { cache.frame->validity_cached_end = cache.end; cache.frame->validity_epoch = cache.epoch; }
    return bundle;
}
GmLiveEvaluation *gm_live_history_evaluate(GmLiveHistory *owner, double utc, double max_age, double generation, double max_gap) {
    HistoryEvaluationBundle bundle = history_evaluate_build(owner, utc, max_age, generation, max_gap);
    GmLiveEvaluation *result = bundle.result; bundle.result = NULL; history_evaluation_dispose(&bundle); return result;
}
GmLiveEvaluation *gm_live_history_current(GmLiveHistory *owner, double utc, double max_age, double max_gap) {
    if (!history_evaluation_arguments(owner, utc, max_age, owner ? (double)owner->generation : 0, max_gap)) {
        if (owner && !owner->closed && history_observing) ++history_work[20];
        return NULL;
    }
    GmLiveLatestInfo latest; gm_live_store_latest(owner->log->store, owner->clock, &latest);
    if (!latest.present || utc <= (owner->clock ? latest.receipt.event : latest.receipt.received))
        return gm_live_history_evaluate(owner, utc, max_age, (double)owner->generation, max_gap);
    if (history_observing) ++history_work[20];
    GmLiveEvaluationInfo info = {.time = utc, .has_time = 1, .generation = latest.receipt.generation,
        .revision = owner->revision, .clock = (uint32_t)owner->clock};
    history_evaluation_metadata(&info, &latest.receipt, latest.complete);
    HistoryEvaluationPlan plan = {0}; GmLiveEvaluation *result = NULL;
    if (history_plan_latest(owner, &plan, 0)) {
        if (history_observing) history_work[25] += plan.count;
        result = gm_live_evaluation_create(&info, plan.rows, plan.count, max_age, &owner->error);
    }
    history_plan_clear(&plan); return result;
}

static int history_pin_exchange(HistoryTransaction *transaction, GmLiveHistory *owner, HistoryEvaluationBundle *candidate) {
    HistoryChange *change = history_journal(transaction, HISTORY_PIN);
    if (!change) return 0;
    change->value.pin.before = owner->pin;
    change->value.pin.after = candidate ? *candidate : (HistoryEvaluationBundle){0};
    owner->pin = change->value.pin.after;
    if (candidate) memset(candidate, 0, sizeof(*candidate));
    history_category(owner->pin.sequences, 3); history_category(owner->pin.table, 3);
    owner->pin_bytes = gm_live_evaluation_bytes(owner->pin.result); owner->pin_missing = 0;
    return 1;
}
int gm_live_history_pin(GmLiveHistory *owner, double utc, double max_age, double generation, double max_gap) {
    if (!owner || owner->closed) { if (owner) owner->error = -1; return -1; }
    HistoryEvaluationBundle candidate = history_evaluate_build(owner, utc, max_age, generation, max_gap);
    if (!candidate.result) return owner->error;
    uint64_t bytes = gm_live_evaluation_bytes(candidate.result), others = history_pin_total(owner->budget, owner);
    /* Range observation belongs to the completed evaluation, even when this
       later budget admission or transaction fails. Save state only afterwards. */
    if (bytes > owner->maximum || others > owner->budget->maximum || bytes > owner->budget->maximum - others) {
        history_evaluation_dispose(&candidate); return owner->error = 3;
    }
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) { history_evaluation_dispose(&candidate); return owner->error; }
    if (!history_pin_exchange(transaction, owner, &candidate)) {
        history_evaluation_dispose(&candidate); return history_finish(transaction, 0);
    }
    history_mark(owner);
    return history_finish(transaction, history_enforce(transaction));
}
int gm_live_history_unpin(GmLiveHistory *owner) {
    if (!owner || owner->closed) { if (owner) owner->error = -1; return -1; }
    if (!owner->pin.result) return owner->error = 0;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    if (!history_pin_exchange(transaction, owner, NULL)) return history_finish(transaction, 0);
    history_mark(owner);
    return history_finish(transaction, history_enforce(transaction));
}
GmLiveEvaluation *gm_live_history_pinned(GmLiveHistory *owner) {
    if (!owner || owner->closed) { if (owner) owner->error = -1; return NULL; }
    owner->error = 0;
    if (!gm_live_evaluation_retain(owner->pin.result)) { owner->error = 2; return NULL; }
    return owner->pin.result;
}
const double *gm_live_history_pin_info(GmLiveHistory *owner) {
    if (!owner) return NULL;
    owner->pin_info[0] = owner->pin.result != NULL; owner->pin_info[1] = owner->pin_missing;
    owner->pin_info[2] = history_pin_pending(owner); owner->pin_info[3] = (double)owner->pin_bytes;
    return owner->pin_info;
}

double gm_live_history_generation(const GmLiveHistory *owner) { return owner ? (double)owner->generation : 0; }
int gm_live_history_latest_time(GmLiveHistory *owner, double output[2]) {
    if (!owner) return -1;
    if (owner->closed || !output) { owner->error = -1; return -1; }
    GmLiveLatestInfo latest;
    /* The admission-aware history_latest helper can expose a pending receipt.
       Read the same committed store as info, without info's coverage adoption. */
    gm_live_store_latest(owner->log->store, owner->clock, &latest);
    output[0] = latest.present;
    output[1] = latest.present ? owner->clock ? latest.receipt.event : latest.receipt.received : 0;
    owner->error = 0; return 0;
}
const double *gm_live_history_info(GmLiveHistory *owner) {
    if (!owner) return NULL;
    GmLiveLatestInfo latest; gm_live_store_latest(owner->log->store, owner->clock, &latest);
    const double *store = gm_live_store_info(owner->log->store);
    double *out = owner->info; memset(out, 0, sizeof(owner->info));
    out[0] = latest.complete; out[1] = owner->clock; out[2] = (double)owner->generation;
    out[3] = (double)owner->revision; out[4] = owner->recording;
    out[5] = !owner->recording ? 1 : owner->stopped ? 3 : !owner->clock && store[7] ? 2 : 0;
    out[6] = store[7]; out[7] = store[8]; out[8] = owner->tolerance; out[9] = owner->retention; out[10] = (double)owner->maximum;
    out[11] = history_range(owner, owner->clock, owner->generation, &out[12], &out[13], 1);
    out[14] = latest.present; out[15] = latest.present ? owner->clock ? latest.receipt.event : latest.receipt.received : 0;
    out[16] = (double)owner->log->count; out[17] = (double)owner->conflicts;
    out[18] = (double)history_bytes(owner); out[19] = (double)owner->pin_bytes; out[20] = store[9];
    out[21] = history_pin_pending(owner); out[22] = owner->pin_missing; out[23] = (double)owner->segment; return out;
}
const double *gm_live_history_summary(GmLiveHistory *owner) {
    if (!owner) return NULL;
    if (owner->closed) { owner->error = -1; return NULL; }
    double *out = owner->summary;
    /* Preserve getState's observation order: current metadata first, then every
       retained generation in arrival/event order, without materializing rows. */
    memcpy(out, gm_live_history_info(owner), sizeof(owner->info));
    uint64_t previous = 0, ranges = 0, gaps = 0, current_ranges = 0;
    while ((previous = history_next_generation(owner, previous))) {
        for (int clock = 0; clock < 2; ++clock) {
            double start, end;
            if (history_range(owner, clock, previous, &start, &end, 1)) {
                ++ranges;
                if (clock == owner->clock) ++current_ranges;
            }
        }
    }
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next) ++gaps;
    out[24] = (double)ranges; out[25] = (double)gaps; out[26] = (double)current_ranges;
    owner->error = 0; return out;
}
const double *gm_live_history_generation_range(GmLiveHistory *owner, double generation) {
    if (!owner) return NULL;
    if (owner->closed || !history_safe(generation) || !generation) { owner->error = -1; return NULL; }
    HistoryValidityObservation pending = {0};
    double *out = owner->generation_range;
    /* Honor an adopted end, but leave a cold observation pending. Passing
       cache=0 would instead ignore an end already adopted by publication. */
    out[0] = history_range_query(owner, owner->clock, (uint64_t)generation,
        &out[1], &out[2], 1, &pending);
    owner->error = 0; return out;
}
int gm_live_history_coverage(GmLiveHistory *owner, double generation,
    GmTimeRange *output, GmTimeRange *scratch, size_t capacity, size_t *count, double *work) {
    if (!owner) return -1;
    if (owner->closed || !history_safe(generation) || !generation || !count ||
        capacity > SIZE_MAX / sizeof(GmTimeRange)) { owner->error = -1; return -1; }
    HistoryValidityObservation pending = {0};
    GmTimeRange range = {0};
    if (!history_range_query(owner, owner->clock, (uint64_t)generation,
        &range.start, &range.end, 1, &pending)) {
        *count = 0; owner->error = 0; return 0;
    }
    size_t required = 1;
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next) {
        if (work) ++work[0];
        if (gap->clock != (uint32_t)owner->clock || gap->generation != (uint64_t)generation) continue;
        if (required == SIZE_MAX / sizeof(GmTimeRange)) { owner->error = -1; return -1; }
        ++required;
    }
    if (capacity < required) { *count = required; owner->error = 1; return 1; }
    if (!output || !scratch) { owner->error = -1; return -1; }
    GmTimeRange *input = output, *next = scratch;
    size_t used = 1;
    input[0] = range;
    /* Sorting or merging gaps changes the legacy signed-zero result. Each valid
       half-open gap adds at most one segment, so the preflight bound is sufficient. */
    for (const HistoryGap *gap = owner->gaps; gap; gap = gap->next) {
        if (work) ++work[0];
        if (gap->clock != (uint32_t)owner->clock || gap->generation != (uint64_t)generation) continue;
        double end = gap->has_end ? gap->end : INFINITY;
        size_t written = 0;
        for (size_t i = 0; i < used; ++i) {
            if (work) ++work[1];
            GmTimeRange segment = input[i];
            if (gap->start > segment.end || end <= segment.start) next[written++] = segment;
            else {
                if (gap->start > segment.start)
                    next[written++] = (GmTimeRange){segment.start, gap->start - 1};
                if (end <= segment.end) next[written++] = (GmTimeRange){end, segment.end};
            }
        }
        GmTimeRange *previous = input; input = next; next = previous; used = written;
    }
    if (input != output && used) memcpy(output, input, used * sizeof(*output));
    *count = used; owner->error = 0; return 0;
}
const double *gm_live_history_ranges(GmLiveHistory *owner) {
    if (!owner) return NULL;
    uint64_t generations = 0, previous = 0;
    while ((previous = history_next_generation(owner, previous))) ++generations;
    uint64_t required = 1 + generations * 8;
    if (required > UINT32_MAX || required > SIZE_MAX / sizeof(double)) { owner->error = 1; return NULL; }
    if (required > owner->range_capacity) {
        double *output = history_alloc((size_t)required * sizeof(*output), 3);
        if (!output) { owner->error = 1; return NULL; }
        history_free(owner->ranges); owner->ranges = output; owner->range_capacity = (uint32_t)required;
    }
    previous = 0; uint32_t count = 0;
    while ((previous = history_next_generation(owner, previous))) {
        for (int clock = 0; clock < 2; ++clock) {
            double start, end;
            if (!history_range(owner, clock, previous, &start, &end, 1)) continue;
            double *row = owner->ranges + 1 + count++ * 4;
            row[0] = clock; row[1] = (double)previous; row[2] = start; row[3] = end;
        }
    }
    owner->ranges[0] = count; owner->error = 0; return owner->ranges;
}
static void history_put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void history_put64(unsigned char *p, double value) { memcpy(p, &value, 8); }
const unsigned char *gm_live_history_gaps(GmLiveHistory *owner) {
    if (!owner) return NULL;
    uint64_t bytes = 8; uint32_t count = 0;
    for (HistoryGap *gap = owner->gaps; gap; gap = gap->next) { bytes += 48 + (((uint64_t)gap->length + 7) & ~UINT64_C(7)); ++count; }
    if (bytes > UINT32_MAX || bytes > SIZE_MAX) { owner->error = 1; return NULL; }
    if (bytes > owner->gap_capacity) {
        unsigned char *output = history_alloc((size_t)bytes, 3);
        if (!output) { owner->error = 1; return NULL; }
        history_free(owner->gap_output); owner->gap_output = output; owner->gap_capacity = (uint32_t)bytes;
    }
    memset(owner->gap_output, 0, (size_t)bytes); history_put32(owner->gap_output, count); history_put32(owner->gap_output + 4, (uint32_t)bytes);
    uint32_t at = 8;
    for (HistoryGap *gap = owner->gaps; gap; gap = gap->next) {
        unsigned char *row = owner->gap_output + at; uint32_t size = 48 + ((gap->length + 7) & ~7u);
        history_put32(row, size); history_put32(row + 4, gap->length); history_put32(row + 8, gap->clock); history_put32(row + 12, gap->has_end);
        history_put64(row + 16, (double)gap->generation); history_put64(row + 24, gap->start); history_put64(row + 32, gap->end);
        if (gap->length) memcpy(row + 48, gap->reason, gap->length);
        at += size;
    }
    owner->error = 0; return owner->gap_output;
}
const double *gm_live_history_adjacent(GmLiveHistory *owner, double time, int direction, double generation) {
    if (!owner) return NULL;
    if (owner->closed || !history_safe(generation) || !generation || !isfinite(time) ||
        fabs(time) > HISTORY_DATE || (direction != -1 && direction != 1)) {
        owner->error = -1; return NULL;
    }
    /* Match explicit record-time selection without observing adopted coverage ends. */
    double floor = history_query_floor(owner, owner->clock, (uint64_t)generation);
    double native_floor = history_native_floor(owner, owner->clock, (uint64_t)generation, floor);
    GmLiveTimes *index = owner->native_times[owner->clock];
    int present = gm_live_times_adjacent(index, (uint64_t)generation, floor, native_floor,
        time, direction, owner->adjacent + 1);
    owner->error = gm_live_times_error(index);
    if (owner->error) return NULL;
    owner->adjacent[0] = present; return owner->adjacent;
}
const double *gm_live_history_times(GmLiveHistory *owner, double generation) {
    if (!owner) return NULL;
    if (owner->closed || !history_safe(generation) || !generation) { owner->error = -1; return NULL; }
    GmLiveLog *log = owner->log;
    double floor = history_query_floor(owner, owner->clock, (uint64_t)generation);
    double native_floor = history_native_floor(owner, owner->clock, (uint64_t)generation, floor);
    uint32_t count = gm_live_times_write(owner->native_times[owner->clock], (uint64_t)generation, floor, native_floor, NULL, 0);
    if (count == UINT32_MAX || (uint64_t)count + 1 > SIZE_MAX / sizeof(double)) { owner->error = 1; return NULL; }
    if (count + 1 > log->output_capacity) {
        double *output = log_alloc(((size_t)count + 1) * sizeof(*output));
        if (!output) { owner->error = 1; return NULL; }
        log_free(log->output); log->output = output; log->output_capacity = count + 1;
    }
    gm_live_times_write(owner->native_times[owner->clock], (uint64_t)generation, floor, native_floor, log->output + 1, count);
    log->output[0] = count; owner->error = 0; return log->output;
}
int gm_live_history_contains(GmLiveHistory *owner, uint32_t type, double number, const unsigned char *text, uint32_t length, double generation) {
    if (!owner || owner->closed || !history_safe(generation) || !generation ||
        (type != 1 && type != 2) || (type == 1 && (!isfinite(number) || length)) ||
        (type == 2 && ((!text && length) || gm_json_utf8_size(text, length) == GM_JSON_SIZE_INVALID))) {
        if (owner) owner->error = -1;
        return -1;
    }
    owner->error = 0;
    if (owner->pin.result) {
        const double *info = gm_live_evaluation_info(owner->pin.result);
        GmHistoryId id = {type, length, number, text};
        if (info[5] == owner->clock && info[6] == generation && gm_live_evaluation_find(owner->pin.result, &id) != UINT32_MAX) return 1;
    }
    GmLiveKey *key = gm_live_store_identity(owner->log->store, type, number, text, length);
    if (!key) return 0;
    if (gm_live_store_contains(owner->log->store, owner->clock, key, (uint64_t)generation)) return 1;
    double floor = history_query_floor(owner, owner->clock, (uint64_t)generation);
    if (!history_selected_span(owner, owner->clock, (uint64_t)generation, 0, UINT64_MAX, floor)) return 0;
    for (HistoryBase *base = owner->bases; base; base = base->next)
        if (base->generation == (uint64_t)generation && base->clock == owner->clock && gm_live_base_contains(base->value, key)) return 1;
    HistoryEvidence *entry = history_evidence_find(owner, key);
    if (entry && history_operation_selected(entry->receipts, (uint64_t)generation, owner->clock, floor)) return 1;
    /* Membership is the legacy global snapshot trace, not the actual contents
     * of every batch snapshot. Only intersect its present spans with receipts. */
    uint64_t begin = history_generation_begin(owner, (uint64_t)generation);
    uint64_t end = history_generation_begin(owner, (uint64_t)generation + 1);
    int present = gm_live_snapshot_get(owner->log->frames->snapshot, key) != NULL;
    const LogIndexNode *memberships = entry ? entry->memberships : NULL;
    const LogMembershipIndex *previous = history_membership_at(memberships, begin, 0);
    if (previous) present = previous->present;
    while (begin < end) {
        const LogMembershipIndex *next = history_membership_at(memberships, begin, 1);
        uint64_t boundary = next && next->frame->info.sequence < end ? next->frame->info.sequence : end;
        if (present && history_selected_span(owner, owner->clock, (uint64_t)generation, begin, boundary, floor)) return 1;
        begin = boundary;
        if (next) present = next->present;
    }
    return 0;
}

int gm_live_history_close(GmLiveHistory *owner) {
    if (!owner) return -1;
    if (owner->closed) return 0;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    owner->closing = 1;
    int result = history_finish(transaction, history_clear(transaction, owner) && history_enforce(transaction));
    if (result) return result;
    history_unmark(owner);
    if (owner->previous) owner->previous->next = owner->next; else owner->budget->first = owner->next;
    if (owner->next) owner->next->previous = owner->previous; else owner->budget->last = owner->previous;
    --owner->budget->count; owner->closed = 1; owner->closing = 0; return 0;
}
void gm_live_history_destroy(GmLiveHistory *owner) {
    if (!owner || !owner->closed) return;
    while (owner->gaps) { HistoryGap *next = owner->gaps->next; history_free(owner->gaps); owner->gaps = next; }
    while (owner->bases) { HistoryBase *next = owner->bases->next; gm_live_base_destroy(owner->bases->value); history_free(owner->bases); owner->bases = next; }
    gm_live_times_destroy(owner->native_times[0]); gm_live_times_destroy(owner->native_times[1]);
    gm_live_coverage_destroy(owner->coverage); history_evaluation_dispose(&owner->pin);
    gm_live_log_destroy(owner->log); history_free(owner->ranges); history_free(owner->gap_output); history_free(owner->evidence);
    gm_live_budget_release(owner->budget); --history_memory[2]; history_free(owner);
}
const double *gm_live_history_observe(int enabled) { history_observing = enabled != 0; return history_work; }
const double *gm_live_history_memory(void) { return history_memory; }

static double history_frame_time(const LogFrame *frame, int clock) { return clock ? frame->info.event : frame->info.received; }
static int history_frame_eligible(const LogFrame *frame, int clock) { return clock ? frame->info.event_eligible : frame->info.arrival; }
static double history_frame_minimum(const LogFrame *frame, int clock, double floor) {
    if (!history_frame_eligible(frame, clock)) return INFINITY;
    if (!clock || !frame->info.kind || !frame->operation_count) {
        double time = history_frame_time(frame, clock); return time >= floor ? time : INFINITY;
    }
    double minimum = INFINITY;
    for (uint32_t i = 0; i < frame->operation_count; ++i) {
        const GmLiveReceiptRow *row = &frame->operations[i];
        if (row->has_event && row->eligible && !gm_live_observation_timeless(row->observation) && row->event >= floor)
            minimum = fmin(minimum, row->event);
    }
    return minimum;
}
static HistoryChange *history_frame_fields(HistoryTransaction *transaction, LogFrame *frame, uint32_t fields) {
    HistoryChange *change = history_journal(transaction, HISTORY_FRAME_FIELDS);
    if (!change) return NULL;
    change->value.frame_fields.target = frame; change->value.frame_fields.before = *frame;
    change->value.frame_fields.fields = fields; return change;
}
static LogReconstruction *history_reconstruction(HistoryTransaction *transaction, const LogFrame *frame) {
    if (frame->reconstruction) {
        if (frame->reconstruction->references == UINT32_MAX) { transaction->error = 2; return NULL; }
        ++frame->reconstruction->references; return frame->reconstruction;
    }
    LogReconstruction *value = log_alloc(sizeof(*value));
    if (!value) { transaction->error = 1; return NULL; }
    value->references = 1;
    value->map.buckets = log_alloc(8192u * sizeof(*value->map.buckets));
    if (!value->map.buckets) { log_reconstruction_destroy(value); transaction->error = 1; return NULL; }
    LogUndo *undo = NULL;
    for (uint32_t i = 0; i < frame->value_count; ++i) {
        GmLiveObservation *observation = frame->values[i];
        int result = log_set(&value->map, gm_live_observation_id(observation), observation, &undo);
        if (result) {
            log_finish_changes(&value->map, undo, 1); log_reconstruction_destroy(value); transaction->error = result; return NULL;
        }
    }
    log_finish_changes(&value->map, undo, 1); return value;
}
static int history_promote(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *removed, LogFrame *next) {
    if (!next || next->checkpoint) return 1;
    LogReconstruction *reconstruction = history_reconstruction(transaction, removed);
    if (!reconstruction) return 0;
    HistoryChange *fields = history_frame_fields(transaction, next, 1 | 2 | 8);
    if (!fields) { log_reconstruction_destroy(reconstruction); return 0; }
    next->reconstruction = reconstruction;
    next->reconstruction_bytes = removed->reconstruction ? removed->reconstruction_bytes : removed->payload_bytes;
    HistoryChange *map = history_journal(transaction, HISTORY_MAP);
    if (!map) return 0;
    map->value.map.owner = &reconstruction->map;
    for (uint32_t i = 0; i < next->removed_count; ++i) {
        GmLiveKey *key = next->removed[i]; LogItem *before = log_find(&reconstruction->map, key);
        if (before) next->reconstruction_bytes -= gm_live_observation_bytes(before->value) + 1;
        int result = log_set(&reconstruction->map, key, NULL, &map->value.map.undo);
        if (result) { transaction->error = result; return 0; }
        if (history_observing) ++history_work[4];
    }
    for (uint32_t i = 0; i < next->value_count; ++i) {
        GmLiveObservation *value = next->values[i]; GmLiveKey *key = gm_live_observation_id(value);
        LogItem *before = log_find(&reconstruction->map, key);
        if (before) next->reconstruction_bytes -= gm_live_observation_bytes(before->value) + 1;
        next->reconstruction_bytes += gm_live_observation_bytes(value) + 1;
        int result = log_set(&reconstruction->map, key, value, &map->value.map.undo);
        if (result) { transaction->error = result; return 0; }
        if (history_observing) ++history_work[4];
    }
    owner->log->payload_bytes -= next->payload_bytes; next->payload_bytes = 0;
    next->values = NULL; next->value_count = 0; next->removed = NULL; next->removed_count = 0;
    next->checkpoint = 1; ++owner->log->checkpoints;
    owner->reconstruction_bytes += next->reconstruction_bytes;
    return 1;
}
static int history_operation_compare(const void *a, const void *b) {
    const GmLiveReceiptRow *left = a, *right = b;
    if (left->event != right->event) return left->event < right->event ? -1 : 1;
    return left->sequence < right->sequence ? -1 : left->sequence > right->sequence;
}
static int history_base_update(HistoryTransaction *transaction, GmLiveHistory *owner, LogFrame *removed, int clock) {
    if (!history_frame_eligible(removed, clock)) return 1;
    HistoryReceiptSummary selected = history_receipts(owner, 0, removed->info.generation, 0, UINT64_MAX, -INFINITY);
    double boundary, end;
    if (!gm_live_times_range(owner->native_times[clock], removed->info.generation, -INFINITY, -INFINITY, &boundary, &end)) boundary = INFINITY;
    int remaining = selected.count[clock] != 0;
    HistoryBase **link = &owner->bases;
    while (*link && ((*link)->clock != clock || (*link)->generation != removed->info.generation)) link = &(*link)->next;
    HistoryBase *base = *link;
    if (!remaining) {
        if (!base) return 1;
        HistoryChange *retired = history_journal(transaction, HISTORY_OLD_BASE);
        if (!retired) return 0;
        retired->value.base = base; owner->base_bytes -= gm_live_base_bytes(base->value);
        return history_pointer(transaction, (void **)link, base->next);
    }
    if (!base) {
        HistoryChange *created = history_journal(transaction, HISTORY_NEW_BASE);
        if (!created) return 0;
        base = history_alloc(sizeof(*base), 3);
        if (!base) { transaction->error = 1; return 0; }
        created->value.base = base; base->clock = clock; base->generation = removed->info.generation;
        base->value = gm_live_base_create(owner->log->store, clock);
        if (!base->value) { transaction->error = gm_live_store_error(owner->log->store); return 0; }
        if (!history_pointer(transaction, (void **)link, base)) return 0;
        owner->base_bytes += gm_live_base_bytes(base->value);
    }
    uint32_t count = removed->operation_count;
    if (!removed->info.kind) {
        if (history_frame_time(removed, clock) >= boundary) return 1;
        count = removed->value_count;
        if (removed->reconstruction) { count = 0; for (LogItem *item = removed->reconstruction->map.first; item; item = item->next) ++count; }
    }
    if (count && sizeof(GmLiveReceiptRow) > SIZE_MAX / count) { transaction->error = 1; return 0; }
    GmLiveReceiptRow *rows = count ? history_alloc((size_t)count * sizeof(*rows), 4) : NULL;
    if (count && !rows) { transaction->error = 1; return 0; }
    uint32_t used = 0;
    if (removed->info.kind) {
        for (uint32_t i = 0; i < removed->operation_count; ++i) {
            GmLiveReceiptRow row = removed->operations[i];
            if (row.event == 0) row.event = 0;
            double time = clock ? row.event : removed->info.received;
            if ((!clock || (row.has_event && row.eligible)) && time < boundary) rows[used++] = row;
        }
        if (clock && used > 1) qsort(rows, used, sizeof(*rows), history_operation_compare);
    } else if (removed->reconstruction) {
        for (LogItem *item = removed->reconstruction->map.first; item; item = item->next)
            rows[used++] = (GmLiveReceiptRow){gm_live_observation_id(item->value), item->value, removed->info.sequence, removed->info.event, removed->info.flags & 1, 1};
    } else for (uint32_t i = 0; i < count; ++i) {
        GmLiveObservation *value = removed->values[i];
        rows[used++] = (GmLiveReceiptRow){gm_live_observation_id(value), value, removed->info.sequence, removed->info.event, removed->info.flags & 1, 1};
    }
    HistoryChange *change = history_journal(transaction, HISTORY_BASE_EDIT);
    if (!change) { history_free(rows); return 0; }
    uint64_t before = gm_live_base_bytes(base->value);
    change->value.base_edit = gm_live_base_prepare(base->value, &removed->info, rows, used, !removed->info.kind);
    history_free(rows);
    if (!change->value.base_edit) { transaction->error = gm_live_store_error(owner->log->store); return 0; }
    int result = gm_live_base_publish(change->value.base_edit);
    if (result) { transaction->error = result; return 0; }
    owner->base_bytes = owner->base_bytes - before + gm_live_base_bytes(base->value);
    if (history_observing) history_work[3] += used;
    return 1;
}
static int history_remove_gap(HistoryTransaction *transaction, GmLiveHistory *owner, HistoryGap **link) {
    HistoryChange *change = history_journal(transaction, HISTORY_GAP);
    if (!change) return 0;
    HistoryGap *gap = *link;
    change->value.gap.link = link; change->value.gap.before = gap;
    change->value.gap.after = NULL;
    *link = gap->next; owner->gap_bytes -= 48 + gap->length; return 1;
}
static int history_trim_gaps(HistoryTransaction *transaction, GmLiveHistory *owner) {
    HistoryGap **link = &owner->gaps;
    while (*link) {
        HistoryGap *gap = *link;
        double start, end;
        /* Internal trimming only needs existence/start; its following changed()
         * invalidates the legacy public adopted-end cache. Do not warm it here. */
        if (!history_range(owner, gap->clock, gap->generation, &start, &end, 0) || (gap->has_end && gap->end <= start)) {
            if (!history_remove_gap(transaction, owner, link)) return 0;
        } else link = &gap->next;
    }
    return 1;
}
static int history_clear_map(HistoryTransaction *transaction, GmLiveLog *log) {
    if (!log->first && !log->snapshot) return 1;
    HistoryChange *map = history_journal(transaction, HISTORY_MAP);
    if (!map) return 0;
    map->value.map.owner = log;
    for (LogItem *item = log->first; item;) {
        LogItem *next = item->next;
        int result = log_set(log, gm_live_observation_id(item->value), NULL, &map->value.map.undo);
        if (result) { transaction->error = result; return 0; }
        item = next;
    }
    int result = log_patch_snapshot(log, NULL, 0, 1, &map->value.map.undo);
    if (result) { transaction->error = result; return 0; }
    return 1;
}
static int history_evict(HistoryTransaction *transaction, GmLiveHistory *owner) {
    if (!history_save(transaction, owner)) return 0;
    GmLiveLog *log = owner->log;
    LogFrame *removed = log->frames;
    if (!removed) {
        if (!owner->gaps) return 0;
        while (owner->gaps) if (!history_remove_gap(transaction, owner, &owner->gaps)) return 0;
        if (history_observing) ++history_work[2];
        return history_changed(transaction, owner);
    }
    if (!history_coverage_select(transaction, owner, removed, 0) ||
        !history_native_frame(transaction, owner, removed, -1) || !history_receipt_change(transaction, owner, removed, 0)) return 0;
    int needs_base = owner->interval_metadata || owner->bases != NULL || log->operation_bytes != 0;
    if (needs_base) for (int clock = 0; clock < 2; ++clock)
        if (!history_base_update(transaction, owner, removed, clock)) return 0;
    if (!history_promote(transaction, owner, removed, removed->next)) return 0;
    HistoryChange *retired = history_journal(transaction, HISTORY_RETIRED_FRAME);
    if (!retired) return 0;
    retired->value.frame = removed;
    if (!history_evidence_remove(transaction, owner, removed)) return 0;
    log->frames = removed->next;
    if (!log->frames) {
        log->last_frame = NULL;
        /* No retained frame owns a comparison baseline. Keep latest state only
         * in the store; a later first frame starts with empty membership. */
        if (!history_clear_map(transaction, log)) return 0;
    }
    if (owner->pin.capacity) {
        uint32_t at = history_dependency_hash(removed->info.sequence) & (owner->pin.capacity * 2 - 1);
        while (owner->pin.table[at]) {
            if (history_observing) ++history_work[27];
            if (owner->pin.sequences[owner->pin.table[at] - 1] == removed->info.sequence) {
                owner->pin_missing = 1; if (history_observing) ++history_work[28]; break;
            }
            at = (at + 1) & (owner->pin.capacity * 2 - 1);
        }
    }
    --log->count; log->payload_bytes -= removed->payload_bytes;
    log->membership_bytes -= removed->membership_bytes; log->operation_bytes -= removed->info.kind ? removed->info.operation_bytes : 0;
    log->checkpoints -= removed->checkpoint != 0; owner->reconstruction_bytes -= removed->reconstruction_bytes;
    if (!history_evidence_expire(transaction, owner, log->frames ? log->frames->info.sequence : UINT64_MAX)) return 0;
    if (log->frames && log->frames->membership_bytes) {
        LogFrame *frame = log->frames;
        if (!history_membership_change(transaction, owner, frame, 0)) return 0;
        if (!history_frame_fields(transaction, frame, 2 | 4)) return 0;
        log->membership_bytes -= frame->membership_bytes; frame->membership_bytes = 0;
        frame->added = frame->removed = NULL; frame->added_count = frame->removed_count = 0;
    }
    if (!history_coverage_generation(transaction, owner, removed->info.generation)) return 0;
    for (int clock = 0; clock < 2; ++clock) {
        if (!history_frame_eligible(removed, clock)) continue;
        double earliest, end, floor = history_query_floor(owner, clock, removed->info.generation);
        if (!gm_live_times_range(owner->native_times[clock], removed->info.generation, floor, -INFINITY, &earliest, &end)) earliest = INFINITY;
        double time = fmin(history_frame_time(removed, clock), history_frame_minimum(removed, clock, earliest));
        double at;
        int same = gm_live_times_range(owner->native_times[clock], removed->info.generation, floor, time, &at, &end) && at == time;
        int before = earliest < time;
        double next = history_next_full(owner->receipt_root[clock], clock, removed->info.generation, time, floor);
        if (!same && before && !history_add_gap(transaction, owner, clock, removed->info.generation, time,
            isfinite(next), isfinite(next) ? next : 0, (const unsigned char *)"evicted", 7)) return 0;
    }
    if (!history_trim_gaps(transaction, owner)) return 0;
    if (history_observing) ++history_work[2];
    return history_changed(transaction, owner);
}
static int history_expire(HistoryTransaction *transaction, GmLiveHistory *owner) {
    while (owner->log->frames) {
        LogFrame *first = owner->log->frames;
        double start, newest;
        if (!gm_live_times_range(owner->native_times[0], first->info.generation, -INFINITY, -INFINITY, &start, &newest)) newest = first->info.received;
        if (first->info.received >= newest - owner->retention) return 1;
        if (!history_evict(transaction, owner)) return 0;
    }
    return 1;
}
static int history_enforce(HistoryTransaction *transaction) {
    GmLiveBudget *budget = transaction->budget;
    if (history_total(budget) > HISTORY_SAFE) { transaction->error = 2; return 0; }
    for (GmLiveHistory *owner = budget->first; owner; owner = owner->next) {
        if (history_observing) ++history_work[1];
        if (owner->closing) continue;
        while (history_bytes(owner) > owner->maximum) {
            if (history_bytes(owner) > HISTORY_SAFE) { transaction->error = 2; return 0; }
            if (!history_evict(transaction, owner)) return 0;
        }
    }
    while (history_total(budget) > budget->maximum) {
        if (history_total(budget) > HISTORY_SAFE) { transaction->error = 2; return 0; }
        GmLiveHistory *oldest = NULL;
        double order = INFINITY;
        for (GmLiveHistory *owner = budget->first; owner; owner = owner->next) {
            if (history_observing) ++history_work[1];
            if (owner->closing) continue;
            double candidate = owner->log->frames ? (double)owner->log->frames->info.sequence : owner->gaps ? -1 : INFINITY;
            if (candidate < order) { order = candidate; oldest = owner; }
        }
        if (!oldest) { transaction->error = 2; return 0; }
        if (!history_evict(transaction, oldest)) return 0;
    }
    return 1;
}

static int history_clear(HistoryTransaction *transaction, GmLiveHistory *owner) {
    GmLiveLog *log = owner->log;
    int result = owner->closing ? gm_live_admission_clear(transaction->admission) :
        gm_live_admission_reset(transaction->admission, owner->generation, owner->segment);
    if (result) { transaction->error = result; return 0; }
    if (owner->pin.result && !history_pin_exchange(transaction, owner, NULL)) return 0;
    if (!history_clear_map(transaction, log)) return 0;
    for (LogFrame *frame = log->frames; frame; frame = frame->next) {
        HistoryChange *retired = history_journal(transaction, HISTORY_RETIRED_FRAME);
        if (!retired) return 0;
        retired->value.frame = frame;
        if (!history_coverage_select(transaction, owner, frame, 0)) return 0;
        if (!history_evidence_remove(transaction, owner, frame)) return 0;
        if (!history_native_frame(transaction, owner, frame, -1) || !history_receipt_change(transaction, owner, frame, 0)) return 0;
    }
    log->frames = log->last_frame = NULL;
    if (owner->coverage) {
        HistoryChange *retired = history_journal(transaction, HISTORY_OLD_COVERAGE);
        if (!retired) return 0;
        retired->value.coverage_owner = owner->coverage; owner->coverage = NULL;
    }
    log->count = log->payload_bytes = log->membership_bytes = log->operation_bytes = log->checkpoints = 0;
    log->event_end = -INFINITY;
    if (!history_evidence_expire(transaction, owner, UINT64_MAX)) return 0;
    owner->reconstruction_bytes = 0;
    while (owner->gaps) if (!history_remove_gap(transaction, owner, &owner->gaps)) return 0;
    while (owner->bases) {
        HistoryBase *base = owner->bases;
        HistoryChange *retired = history_journal(transaction, HISTORY_OLD_BASE);
        if (!retired) return 0;
        retired->value.base = base; owner->bases = base->next;
    }
    owner->base_bytes = 0;
    return 1;
}

int gm_live_history_reset(GmLiveHistory *owner) {
    if (!owner || owner->closed) return -1;
    if (owner->generation == HISTORY_SAFE || owner->segment == HISTORY_SAFE) return owner->error = 2;
    HistoryTransaction *transaction = history_control(owner);
    if (!transaction) return owner->error;
    ++owner->generation; ++owner->segment; owner->stopped = 0;
    owner->interval_metadata = owner->versioned_intervals = 0; owner->conflicts = 0;
    return history_finish(transaction, history_clear(transaction, owner) && history_changed(transaction, owner) && history_enforce(transaction));
}
