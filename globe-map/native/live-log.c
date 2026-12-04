// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-log-internal.h"
#include "allocation-observation.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define LOG_BUCKETS 8192u
#define LOG_SAFE UINT64_C(9007199254740991)


typedef union {
    size_t bytes;
    double alignment;
    void *pointer_alignment;
} LogAllocation;

double log_memory[3], log_work[5];
int log_observing;

void *log_alloc(size_t bytes) {
    if (bytes > SIZE_MAX - sizeof(LogAllocation)) return NULL;
    LogAllocation *allocation = malloc(sizeof(*allocation) + bytes);
    if (!allocation) return NULL;
    allocation->bytes = sizeof(*allocation) + bytes;
    gm_allocation_add(GM_ALLOCATION_LOG, allocation->bytes);
    log_memory[1] += (double)allocation->bytes;
    memset(allocation + 1, 0, bytes);
    return allocation + 1;
}

void log_free(void *pointer) {
    if (!pointer) return;
    LogAllocation *allocation = (LogAllocation *)pointer - 1;
    log_memory[1] -= (double)allocation->bytes;
    gm_allocation_remove(GM_ALLOCATION_LOG, allocation->bytes);
    free(allocation);
}







/* Each indexed time has one reference per contributing receipt/operation.
 * Removing a retained frame can therefore release only its own contributions. */







LogItem *log_find(const GmLiveLog *log, const GmLiveKey *key) {
    for (LogItem *item = log->buckets[gm_live_key_hash(key) % LOG_BUCKETS]; item; item = item->hash_next)
        if (gm_live_observation_id(item->value) == key) return item;
    return NULL;
}

static void log_link(GmLiveLog *log, LogItem *item, LogItem *previous, LogItem *next) {
    uint32_t bucket = gm_live_key_hash(gm_live_observation_id(item->value)) % LOG_BUCKETS;
    item->hash_next = log->buckets[bucket]; log->buckets[bucket] = item;
    item->previous = previous; item->next = next;
    if (previous) previous->next = item; else log->first = item;
    if (next) next->previous = item; else log->last = item;
}

static void log_unlink(GmLiveLog *log, LogItem *item) {
    uint32_t bucket = gm_live_key_hash(gm_live_observation_id(item->value)) % LOG_BUCKETS;
    LogItem **link = &log->buckets[bucket];
    while (*link != item) link = &(*link)->hash_next;
    *link = item->hash_next;
    if (item->previous) item->previous->next = item->next; else log->first = item->next;
    if (item->next) item->next->previous = item->previous; else log->last = item->previous;
}

static void log_item_destroy(LogItem *item) {
    if (item) { gm_live_observation_destroy(item->value); log_free(item); }
}

int log_set(GmLiveLog *log, GmLiveKey *key, GmLiveObservation *value, LogUndo **undo) {
    LogItem *before = log_find(log, key);
    if ((!before && !value) || (before && before->value == value)) return 0;
    LogUndo *change = log_alloc(sizeof(*change));
    if (!change) return 1;
    LogItem *after = value ? log_alloc(sizeof(*after)) : NULL;
    if (value && !after) { log_free(change); return 1; }
    if (value && !gm_live_observation_retain(value)) { log_free(after); log_free(change); return 2; }
    if (after) after->value = value;
    change->before = before; change->after = after; change->previous = *undo; *undo = change;
    if (before) log_unlink(log, before);
    if (after) log_link(log, after, before ? before->previous : log->last, before ? before->next : NULL);
    return 0;
}

int log_patch_snapshot(GmLiveLog *log, const GmLiveReceiptRow *rows, uint32_t count, int replace, LogUndo **undo) {
    GmLiveSnapshot *next = NULL;
    int result = gm_live_snapshot_patch(log->snapshot, rows, count, replace, &next);
    if (result) return result;
    if (next == log->snapshot) { gm_live_snapshot_destroy(next); return 0; }
    LogUndo *change = log_alloc(sizeof(*change));
    if (!change) { gm_live_snapshot_destroy(next); return 1; }
    change->root = 1; change->before_snapshot = log->snapshot; change->after_snapshot = next;
    change->previous = *undo; *undo = change; log->snapshot = next; return 0;
}

void log_finish_changes(GmLiveLog *log, LogUndo *undo, int commit) {
    while (undo) {
        LogUndo *previous = undo->previous;
        if (undo->root) {
            gm_live_snapshot_destroy(commit ? undo->before_snapshot : undo->after_snapshot);
            if (!commit) log->snapshot = undo->before_snapshot;
        }
        else if (commit) log_item_destroy(undo->before);
        else {
            if (undo->after) { log_unlink(log, undo->after); log_item_destroy(undo->after); }
            if (undo->before) log_link(log, undo->before, undo->before->previous, undo->before->next);
        }
        log_free(undo); undo = previous;
    }
}

void log_keys_destroy(LogKeys *keys) {
    log_free(keys->keys); log_free(keys->next); log_free(keys->buckets);
}

int log_keys_receipt(const GmLiveReceipt *receipt, uint32_t rows, LogKeys *keys) {
    keys->bucket_count = 16;
    while (keys->bucket_count < LOG_BUCKETS && keys->bucket_count < rows * 2) keys->bucket_count *= 2;
    keys->buckets = log_alloc(keys->bucket_count * sizeof(*keys->buckets));
    if (rows && (sizeof(*keys->keys) > SIZE_MAX / rows || sizeof(*keys->next) > SIZE_MAX / rows)) return 1;
    keys->keys = rows ? log_alloc((size_t)rows * sizeof(*keys->keys)) : NULL;
    keys->next = rows ? log_alloc((size_t)rows * sizeof(*keys->next)) : NULL;
    if (!keys->buckets || (rows && (!keys->keys || !keys->next))) return 1;
    for (uint32_t index = 0; index < rows; ++index) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, index, &row);
        uint32_t bucket = gm_live_key_hash(row.id) % keys->bucket_count, found = 0;
        for (uint32_t cursor = keys->buckets[bucket]; cursor; cursor = keys->next[cursor - 1])
            if (keys->keys[cursor - 1] == row.id) { found = 1; break; }
        if (found) continue;
        uint32_t at = keys->count++;
        keys->keys[at] = row.id; keys->next[at] = keys->buckets[bucket]; keys->buckets[bucket] = at + 1;
    }
    return 0;
}

int log_keys_has(const LogKeys *keys, const GmLiveKey *key) {
    for (uint32_t at = keys->buckets[gm_live_key_hash(key) % keys->bucket_count]; at; at = keys->next[at - 1])
        if (keys->keys[at - 1] == key) return 1;
    return 0;
}

static int log_height(const LogTime *node) { return node ? node->height : 0; }
static void log_time_height(LogTime *node) {
    int left = log_height(node->left), right = log_height(node->right);
    node->height = 1 + (left > right ? left : right);
}
static LogTime *log_rotate_left(LogTime *node) {
    LogTime *next = node->right; node->right = next->left; next->left = node;
    log_time_height(node); log_time_height(next); return next;
}
static LogTime *log_rotate_right(LogTime *node) {
    LogTime *next = node->left; node->left = next->right; next->right = node;
    log_time_height(node); log_time_height(next); return next;
}
static LogTime *log_balance(LogTime *node) {
    if (!node) return NULL;
    log_time_height(node);
    int balance = log_height(node->left) - log_height(node->right);
    if (balance > 1) {
        if (log_height(node->left->left) < log_height(node->left->right)) node->left = log_rotate_left(node->left);
        return log_rotate_right(node);
    }
    if (balance < -1) {
        if (log_height(node->right->right) < log_height(node->right->left)) node->right = log_rotate_right(node->right);
        return log_rotate_left(node);
    }
    return node;
}
static int log_time_compare(uint64_t generation, double time, const LogTime *node) {
    if (generation != node->generation) return generation < node->generation ? -1 : 1;
    return time < node->time ? -1 : time > node->time;
}
LogTime *log_time_find(LogTime *node, uint64_t generation, double time) {
    while (node) {
        int order = log_time_compare(generation, time, node);
        if (!order) return node;
        node = order < 0 ? node->left : node->right;
    }
    return NULL;
}
LogTime *log_time_insert(LogTime *root, LogTime *node) {
    if (!root) return node;
    if (log_time_compare(node->generation, node->time, root) < 0) root->left = log_time_insert(root->left, node);
    else root->right = log_time_insert(root->right, node);
    return log_balance(root);
}
static LogTime *log_time_minimum(LogTime *root, LogTime **minimum) {
    if (!root->left) { *minimum = root; return root->right; }
    root->left = log_time_minimum(root->left, minimum); return log_balance(root);
}
LogTime *log_time_remove(LogTime *root, const LogTime *node) {
    int order = log_time_compare(node->generation, node->time, root);
    if (order < 0) root->left = log_time_remove(root->left, node);
    else if (order > 0) root->right = log_time_remove(root->right, node);
    else {
        if (!root->left) return root->right;
        if (!root->right) return root->left;
        LogTime *next;
        LogTime *right = log_time_minimum(root->right, &next);
        next->left = root->left; next->right = right; root = next;
    }
    return log_balance(root);
}
static int log_add_time(GmLiveLog *log, int clock, uint64_t generation, double time, LogTimeUndo **undo) {
    LogTime *node = log_time_find(log->times[clock], generation, time);
    if ((node && node->references == LOG_SAFE) || (!node && log->time_count[clock] == UINT32_MAX)) return 2;
    LogTimeUndo *change = log_alloc(sizeof(*change));
    if (!change) return 1;
    if (!node) {
        node = log_alloc(sizeof(*node));
        if (!node) { log_free(change); return 1; }
        node->generation = generation; node->time = time == 0 ? 0 : time; node->height = 1;
        log->times[clock] = log_time_insert(log->times[clock], node); ++log->time_count[clock];
    }
    ++node->references;
    change->negative_zero = time == 0 && signbit(time);
    node->negative_zeros += change->negative_zero;
    change->node = node; change->clock = clock; change->previous = *undo; *undo = change;
    return 0;
}
void log_finish_times(GmLiveLog *log, LogTimeUndo *undo, int commit) {
    while (undo) {
        LogTimeUndo *previous = undo->previous;
        if (!commit) {
            undo->node->negative_zeros -= undo->negative_zero;
            if (!--undo->node->references) {
                log->times[undo->clock] = log_time_remove(log->times[undo->clock], undo->node);
                --log->time_count[undo->clock]; log_free(undo->node);
            }
        }
        log_free(undo); undo = previous;
    }
}
void log_times_destroy(LogTime *node) {
    if (!node) return;
    log_times_destroy(node->left); log_times_destroy(node->right); log_free(node);
}
static void log_times_write(const LogTime *node, uint64_t generation, double floor, double *out, uint32_t *count) {
    if (!node) return;
    if (node->generation >= generation) log_times_write(node->left, generation, floor, out, count);
    if (node->generation == generation && node->time >= floor) out[1 + (*count)++] = node->time;
    if (node->generation <= generation) log_times_write(node->right, generation, floor, out, count);
}

void log_reconstruction_destroy(LogReconstruction *value) {
    if (!value || --value->references) return;
    LogItem *item = value->map.first;
    while (item) { LogItem *next = item->next; log_item_destroy(item); item = next; }
    log_free(value->map.buckets); log_free(value);
}

void log_frame_destroy(LogFrame *frame) {
    if (!frame) return;
    log_reconstruction_destroy(frame->reconstruction);
    gm_live_snapshot_destroy(frame->snapshot);
    log_free(frame->event_indices);
    log_free(frame->membership_indices);
    log_free(frame->coverage);
    for (uint32_t index = 0; index < frame->value_count; ++index) gm_live_observation_destroy(frame->values[index]);
    for (uint32_t index = 0; index < frame->removed_count; ++index) gm_live_key_destroy(frame->removed[index]);
    for (uint32_t index = 0; index < frame->added_count; ++index) gm_live_key_destroy(frame->added[index]);
    for (uint32_t index = 0; index < frame->operation_count; ++index) {
        gm_live_key_destroy(frame->operations[index].id);
        gm_live_observation_destroy(frame->operations[index].observation);
    }
    log_free(frame->operations);
    log_free(frame->values); log_free(frame->removed); log_free(frame->added); log_free(frame);
}

static int log_frame_storage(LogFrame *frame, uint32_t values, uint32_t removed, uint32_t added) {
    if ((values && sizeof(*frame->values) > SIZE_MAX / values) ||
        (removed && sizeof(*frame->removed) > SIZE_MAX / removed) ||
        (added && sizeof(*frame->added) > SIZE_MAX / added)) return 1;
    frame->values = values ? log_alloc((size_t)values * sizeof(*frame->values)) : NULL;
    frame->removed = removed ? log_alloc((size_t)removed * sizeof(*frame->removed)) : NULL;
    frame->added = added ? log_alloc((size_t)added * sizeof(*frame->added)) : NULL;
    return (values && !frame->values) || (removed && !frame->removed) || (added && !frame->added);
}

static uint64_t log_commas(uint32_t count) { return count ? count - 1 : 0; }

int log_snapshot(GmLiveLog *log, GmLiveAdmission *admission, GmLiveReceipt *receipt,
    LogFrame *frame, const LogFrame *last, uint64_t record_count, LogUndo **undo) {
    LogKeys keys = {0};
    int result = log_keys_receipt(receipt, frame->info.count, &keys);
    if (result) { log_keys_destroy(&keys); return result; }
    uint32_t changed = 0, added = 0, removed = 0;
    uint64_t changed_bytes = 0, added_bytes = 0, removed_bytes = 0;
    for (uint32_t index = 0; index < keys.count; ++index) {
        GmLiveKey *key = keys.keys[index];
        LogItem *previous = log_find(log, key);
        GmLiveObservation *value = gm_live_admission_point(admission, key);
        if (log_observing) ++log_work[2];
        if (!previous || !gm_live_observation_equal(previous->value, value)) {
            ++changed; changed_bytes += gm_live_observation_bytes(value);
        }
        if (last && !previous) { ++added; added_bytes += gm_live_key_bytes(key); }
    }
    for (LogItem *item = log->first; item; item = item->next) {
        GmLiveKey *key = gm_live_observation_id(item->value);
        if (!log_keys_has(&keys, key)) { ++removed; removed_bytes += gm_live_key_bytes(key); }
    }
    frame->checkpoint = !last || last->info.generation != frame->info.generation || record_count % log->interval == 0;
    uint64_t delta = changed || removed ? 7 + changed_bytes + log_commas(changed) + removed_bytes + log_commas(removed) : 0;
    if (!frame->checkpoint && ((changed && changed == keys.count) || delta >= frame->info.full_bytes)) frame->checkpoint = 1;
    frame->payload_bytes = frame->checkpoint ? frame->info.full_bytes : delta;
    frame->membership_bytes = added || removed ? 7 + added_bytes + log_commas(added) + removed_bytes + log_commas(removed) : 0;
    result = log_frame_storage(frame, frame->checkpoint ? keys.count : changed, removed, added);
    if (result) goto done;
    for (LogItem *item = log->first; item; item = item->next) {
        GmLiveKey *key = gm_live_observation_id(item->value);
        if (!log_keys_has(&keys, key)) {
            if (!gm_live_key_retain(key)) { result = 2; goto done; }
            frame->removed[frame->removed_count++] = key;
        }
    }
    for (uint32_t index = 0; index < keys.count; ++index) {
        GmLiveKey *key = keys.keys[index];
        LogItem *previous = log_find(log, key);
        GmLiveObservation *value = gm_live_admission_point(admission, key);
        int equal = previous && gm_live_observation_equal(previous->value, value);
        if (log_observing) ++log_work[2];
        if (frame->checkpoint || !equal) {
            if (!gm_live_observation_retain(value)) { result = 2; goto done; }
            frame->values[frame->value_count++] = value;
        }
        if (last && !previous) {
            if (!gm_live_key_retain(key)) { result = 2; goto done; }
            frame->added[frame->added_count++] = key;
        }
        if (!equal && (result = log_set(log, key, value, undo))) goto done;
    }
    for (uint32_t index = 0; index < frame->removed_count; ++index)
        if ((result = log_set(log, frame->removed[index], NULL, undo))) goto done;
    GmLiveReceiptRow *rows = keys.count ? log_alloc((size_t)keys.count * sizeof(*rows)) : NULL;
    if (keys.count && !rows) { result = 1; goto done; }
    for (uint32_t index = 0; index < keys.count; ++index) gm_live_receipt_row(receipt, index, &rows[index]);
    result = log_patch_snapshot(log, rows, keys.count, 1, undo); log_free(rows);
    if (!result) {
        if (!gm_live_snapshot_retain(log->snapshot)) result = 2;
        else frame->snapshot = log->snapshot;
    }
done:
    log_keys_destroy(&keys); return result;
}

int log_batch(GmLiveLog *log, GmLiveAdmission *admission, GmLiveReceipt *receipt,
    LogFrame *frame, const LogFrame *last, LogUndo **undo) {
    LogKeys keys = {0};
    int result = log_keys_receipt(receipt, frame->info.count, &keys);
    if (result) { log_keys_destroy(&keys); return result; }
    if (frame->info.count && sizeof(*frame->operations) > SIZE_MAX / frame->info.count) { result = 1; goto done; }
    frame->operations = frame->info.count ? log_alloc((size_t)frame->info.count * sizeof(*frame->operations)) : NULL;
    if (frame->info.count && !frame->operations) { result = 1; goto done; }
    for (uint32_t index = 0; index < frame->info.count; ++index) {
        GmLiveReceiptRow row; gm_live_receipt_row(receipt, index, &row);
        if (!gm_live_key_retain(row.id)) { result = 2; goto done; }
        if (!gm_live_observation_retain(row.observation)) { gm_live_key_destroy(row.id); result = 2; goto done; }
        frame->operations[frame->operation_count++] = row;
    }
    frame->checkpoint = !last || last->info.generation != frame->info.generation || frame->info.previous_arrival != last->info.sequence;
    uint32_t values = 0, removed = 0;
    uint64_t value_bytes = 0, removed_bytes = 0;
    for (uint32_t index = 0; index < keys.count; ++index) {
        GmLiveObservation *value = gm_live_admission_point(admission, keys.keys[index]);
        if (value) { ++values; value_bytes += gm_live_observation_bytes(value); }
        else { ++removed; removed_bytes += gm_live_key_bytes(keys.keys[index]); }
    }
    uint32_t complete_count = frame->checkpoint ? gm_live_admission_points(admission, NULL, 0) : 0;
    result = log_frame_storage(frame, frame->checkpoint ? complete_count : values, removed, 0);
    if (result) goto done;
    if (frame->checkpoint) {
        gm_live_admission_points(admission, frame->values, complete_count);
        frame->payload_bytes = 2 + log_commas(complete_count);
        for (uint32_t index = 0; index < complete_count; ++index) {
            if (!gm_live_observation_retain(frame->values[index])) { result = 2; goto done; }
            ++frame->value_count;
            frame->payload_bytes += gm_live_observation_bytes(frame->values[index]);
        }
    } else frame->payload_bytes = 7 + value_bytes + log_commas(values) + removed_bytes + log_commas(removed);
    for (uint32_t index = 0; index < keys.count; ++index) {
        GmLiveKey *key = keys.keys[index];
        GmLiveObservation *value = gm_live_admission_point(admission, key);
        if (!frame->checkpoint && value) {
            if (!gm_live_observation_retain(value)) { result = 2; goto done; }
            frame->values[frame->value_count++] = value;
        } else if (!value) {
            if (!gm_live_key_retain(key)) { result = 2; goto done; }
            frame->removed[frame->removed_count++] = key;
        }
        if ((result = log_set(log, key, value, undo))) goto done;
    }
    /* A checkpoint may follow unrecorded receipts. Replace that missing baseline
     * explicitly; this complete scan is never part of an ordinary sparse delta. */
    if (frame->checkpoint) {
        for (uint32_t index = 0; index < frame->value_count; ++index) {
            GmLiveObservation *value = frame->values[index];
            if ((result = log_set(log, gm_live_observation_id(value), value, undo))) goto done;
        }
        for (LogItem *item = log->first; item;) {
            LogItem *next = item->next;
            GmLiveKey *key = gm_live_observation_id(item->value);
            if (!gm_live_admission_point(admission, key) && (result = log_set(log, key, NULL, undo))) goto done;
            item = next;
        }
    }
    uint32_t patched = frame->value_count + (frame->checkpoint ? 0 : frame->removed_count);
    GmLiveReceiptRow *rows = patched ? log_alloc((size_t)patched * sizeof(*rows)) : NULL;
    if (patched && !rows) { result = 1; goto done; }
    for (uint32_t index = 0; index < frame->value_count; ++index)
        rows[index] = (GmLiveReceiptRow){gm_live_observation_id(frame->values[index]), frame->values[index], 0, 0, 0, 0};
    if (!frame->checkpoint) for (uint32_t index = 0; index < frame->removed_count; ++index)
        rows[frame->value_count + index] = (GmLiveReceiptRow){frame->removed[index], NULL, 0, 0, 0, 0};
    result = log_patch_snapshot(log, rows, patched, frame->checkpoint, undo); log_free(rows);
    if (!result) {
        if (!gm_live_snapshot_retain(log->snapshot)) result = 2;
        else frame->snapshot = log->snapshot;
    }
done:
    log_keys_destroy(&keys); return result;
}

int log_frame_times(GmLiveLog *log, const LogFrame *frame, LogTimeUndo **undo) {
    int result;
    if (frame->info.arrival && (result = log_add_time(log, 0, frame->info.generation, frame->info.received, undo))) return result;
    if (!frame->info.event_eligible) return 0;
    if (!frame->info.kind || !frame->info.count) return log_add_time(log, 1, frame->info.generation, frame->info.event, undo);
    for (uint32_t index = 0; index < frame->info.count; ++index) {
        GmLiveReceiptRow row = frame->operations[index];
        if (row.event == 0) row.event = 0;
        if (row.has_event && row.eligible && !gm_live_observation_timeless(row.observation) &&
            (result = log_add_time(log, 1, frame->info.generation, row.event, undo))) return result;
    }
    return 0;
}

GmLiveLog *gm_live_log_create(double retention_ms, double future_tolerance_ms, int valid_time, double checkpoint_interval) {
    if (!isfinite(checkpoint_interval) || checkpoint_interval < 1 || floor(checkpoint_interval) != checkpoint_interval || checkpoint_interval > (double)LOG_SAFE) return NULL;
    GmLiveLog *log = log_alloc(sizeof(*log));
    if (!log) return NULL;
    ++log_memory[0];
    log->store = gm_live_store_create(retention_ms, future_tolerance_ms, valid_time);
    log->buckets = log_alloc(LOG_BUCKETS * sizeof(*log->buckets));
    if (!log->store || !log->buckets) { gm_live_log_destroy(log); return NULL; }
    log->interval = (uint64_t)checkpoint_interval; log->retention = retention_ms;
    log->valid_time = valid_time; log->event_end = -INFINITY;
    return log;
}

void *gm_live_log_reserve(GmLiveLog *log, uint32_t bytes) { return log ? gm_live_store_reserve(log->store, bytes) : NULL; }
GmLiveStore *gm_live_log_store(GmLiveLog *log) { return log ? log->store : NULL; }

static int log_charge(uint64_t *remaining, uint64_t bytes) {
    if (bytes > *remaining) return 0;
    *remaining -= bytes; return 1;
}

int gm_live_log_accept(GmLiveLog *log, uint32_t bytes) {
    if (!log) return -1;
    uint64_t remaining = LOG_SAFE;
    if (log->count > LOG_SAFE / 96 || !log_charge(&remaining, log->count * 96) ||
        !log_charge(&remaining, log->payload_bytes) || !log_charge(&remaining, log->membership_bytes) ||
        !log_charge(&remaining, log->operation_bytes)) return 2;
    GmLiveAdmission *admission = gm_live_store_parse(log->store, bytes);
    if (!admission) return gm_live_store_error(log->store);
    LogFrame *first = NULL, *last = NULL;
    LogUndo *undo = NULL;
    LogTimeUndo *time_undo = NULL;
    uint64_t count = 0;
    double event_end = log->event_end;
    int result = 0;
    for (uint32_t index = 0; index < gm_live_admission_count(admission); ++index) {
        GmLiveReceipt *receipt = gm_live_admission_receipt(admission, index);
        GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
        if (log_observing) log_work[0] += info.count;
        result = gm_live_admission_stage(admission, 1, 1);
        if (result) goto failure;
        gm_live_receipt_info(receipt, &info);
        if (log_observing) ++log_work[1];
        if (info.event_eligible) event_end = fmax(event_end, info.event);
        if (!info.arrival && !info.event_eligible) continue;
        LogFrame *frame = log_alloc(sizeof(*frame));
        if (!frame) { result = 1; goto failure; }
        frame->info = info;
        const LogFrame *previous = last ? last : log->last_frame;
        result = info.kind ? log_batch(log, admission, receipt, frame, previous, &undo) :
            log_snapshot(log, admission, receipt, frame, previous, log->count + count, &undo);
        if (!result && (!log_charge(&remaining, 96) || !log_charge(&remaining, frame->payload_bytes) ||
            !log_charge(&remaining, frame->membership_bytes) ||
            !log_charge(&remaining, info.kind ? info.operation_bytes : 0))) result = 2;
        if (!result) result = log_frame_times(log, frame, &time_undo);
        if (result) { log_frame_destroy(frame); goto failure; }
        if (last) last->next = frame; else first = frame;
        last = frame; ++count;
    }
    result = gm_live_store_commit(admission);
    if (result) goto failure;
    log_finish_changes(log, undo, 1); log_finish_times(log, time_undo, 1);
    if (log->last_frame) log->last_frame->next = first; else log->frames = first;
    if (last) log->last_frame = last;
    for (LogFrame *frame = first; frame; frame = frame->next) {
        log->payload_bytes += frame->payload_bytes; log->membership_bytes += frame->membership_bytes;
        log->operation_bytes += frame->info.kind ? frame->info.operation_bytes : 0;
        log->checkpoints += frame->checkpoint != 0;
        if (log_observing) { log_work[3] += frame->value_count; log_work[4] += frame->info.kind ? frame->info.count : 0; }
    }
    log->count += count; log->accepted += gm_live_admission_count(admission);
    log_memory[2] += (double)count; log->event_end = event_end;
    gm_live_admission_destroy(admission);
    return 0;
failure:
    log_finish_times(log, time_undo, 0); log_finish_changes(log, undo, 0);
    while (first) { LogFrame *next = first->next; log_frame_destroy(first); first = next; }
    gm_live_admission_destroy(admission);
    return result;
}

const double *gm_live_log_info(GmLiveLog *log) {
    if (!log) return NULL;
    log->info[0] = (double)log->count;
    log->info[1] = (double)(log->count * 96 + log->payload_bytes + log->membership_bytes + log->operation_bytes);
    log->info[2] = (double)log->payload_bytes; log->info[3] = (double)log->membership_bytes;
    log->info[4] = (double)log->operation_bytes; log->info[5] = (double)log->checkpoints;
    log->info[6] = (double)(log->count - log->checkpoints); log->info[7] = (double)log->accepted;
    return log->info;
}

const double *gm_live_log_times(GmLiveLog *log, int clock, double generation) {
    if (!log || (clock != 0 && clock != 1) || !isfinite(generation) || generation < 1 ||
        generation > (double)LOG_SAFE || floor(generation) != generation) return NULL;
    uint64_t required = (uint64_t)log->time_count[clock] + 1;
    if (required > UINT32_MAX || required > SIZE_MAX / sizeof(double)) return NULL;
    if (required > log->output_capacity) {
        double *output = log_alloc((size_t)required * sizeof(*output));
        if (!output) return NULL;
        log_free(log->output); log->output = output; log->output_capacity = (uint32_t)required;
    }
    uint32_t count = 0;
    log_times_write(log->times[clock], (uint64_t)generation,
        clock && !log->valid_time ? log->event_end - log->retention : -INFINITY, log->output, &count);
    log->output[0] = count; return log->output;
}

const double *gm_live_log_observe(int enabled) { log_observing = enabled != 0; return log_work; }
const double *gm_live_log_memory(void) { return log_memory; }

void gm_live_log_destroy(GmLiveLog *log) {
    if (!log) return;
    gm_live_snapshot_destroy(log->snapshot);
    while (log->frames) { LogFrame *next = log->frames->next; log_frame_destroy(log->frames); log->frames = next; }
    while (log->first) { LogItem *next = log->first->next; log_item_destroy(log->first); log->first = next; }
    log_times_destroy(log->times[0]); log_times_destroy(log->times[1]);
    gm_live_store_destroy(log->store);
    log_free(log->buckets); log_free(log->output);
    log_memory[2] -= (double)log->count; --log_memory[0]; log_free(log);
}
