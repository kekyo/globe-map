// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_LOG_INTERNAL_H
#define GLOBE_MAP_LIVE_LOG_INTERNAL_H
#include "live-log.h"
#include "live-snapshot.h"
#include "live-coverage.h"

/* Shared only by the retained log and its policy owner. */
typedef struct LogItem LogItem;
typedef struct LogFrame LogFrame;
typedef struct LogUndo LogUndo;
typedef struct LogTime LogTime;
typedef struct LogTimeUndo LogTimeUndo;
typedef struct LogReconstruction LogReconstruction;
typedef struct LogIndexNode LogIndexNode;
typedef struct LogOperationIndex LogOperationIndex;
typedef struct LogReceiptIndex LogReceiptIndex;
typedef struct LogMembershipIndex LogMembershipIndex;
struct LogIndexNode { LogIndexNode *left, *right; int height; };
/* Separate receipt orderings share immutable frame values. Aggregates allow
 * fixed metadata queries to prune complete generation/sequence subtrees. */
struct LogReceiptIndex {
    LogReceiptIndex *left, *right;
    LogFrame *frame;
    uint64_t first_generation, last_generation, first_sequence, last_sequence;
    double min_event, max_event, validity[2];
    double full_min[2], full_max[2];
    uint64_t count[2], full[2];
    uint64_t selected; /* Event-order tree only; sequence-order nodes keep zero. */
    int height;
};
struct LogItem {
    LogItem *hash_next, *previous, *next;
    GmLiveObservation *value;
};

struct LogFrame {
    LogIndexNode issue_index;
    LogIndexNode snapshot_index;
    LogReceiptIndex receipt_index[2];
    LogFrame *next;
    LogReconstruction *reconstruction;
    GmLiveSnapshot *snapshot;
    uint64_t reconstruction_bytes;
    double validity_end[2];
    uint32_t validity_present;
    GmLiveReceiptInfo info;
    GmLiveObservation **values;
    GmLiveKey **removed, **added;
    uint32_t value_count, removed_count, added_count;
    uint64_t payload_bytes, membership_bytes;
    int checkpoint;
    GmLiveReceiptRow *operations;
    uint32_t operation_count;
    LogOperationIndex *event_indices;
    LogMembershipIndex *membership_indices;
    uint32_t membership_count;
    int membership_indexed;
    GmLiveCoverageCandidate **coverage;
    uint32_t coverage_count;
    int coverage_selected;
    uint64_t validity_epoch;
    double validity_cached_end;
};
struct LogOperationIndex {
    LogIndexNode id_node, global_node, receipt_node;
    LogFrame *frame;
    uint64_t first_generation, last_generation, arrivals;
    double max_receipt_event;
    uint32_t row;
};
struct LogMembershipIndex {
    LogIndexNode node;
    LogFrame *frame;
    GmLiveKey *id;
    int present;
};

struct LogUndo {
    LogUndo *previous;
    LogItem *before, *after;
    GmLiveSnapshot *before_snapshot, *after_snapshot;
    int root;
};

struct LogTime {
    LogTime *left, *right;
    uint64_t generation, references, negative_zeros;
    double time;
    int height;
};

struct LogTimeUndo {
    LogTimeUndo *previous;
    LogTime *node;
    int clock, negative_zero;
};

struct GmLiveLog {
    GmLiveStore *store;
    LogItem **buckets, *first, *last;
    GmLiveSnapshot *snapshot;
    LogFrame *frames, *last_frame;
    LogTime *times[2];
    uint32_t time_count[2];
    uint64_t count, interval, payload_bytes, membership_bytes, operation_bytes;
    uint64_t checkpoints, accepted;
    double retention, event_end, info[8];
    double *output;
    uint32_t output_capacity;
    int valid_time;
};

struct LogReconstruction { uint32_t references; GmLiveLog map; };
typedef struct {
    GmLiveKey **keys;
    uint32_t *next, *buckets, count, bucket_count;
} LogKeys;
void log_keys_destroy(LogKeys *keys);
int log_keys_receipt(const GmLiveReceipt *receipt, uint32_t rows, LogKeys *keys);
int log_keys_has(const LogKeys *keys, const GmLiveKey *key);
void *log_alloc(size_t bytes);
void log_free(void *pointer);
LogItem *log_find(const GmLiveLog *log, const GmLiveKey *key);
int log_set(GmLiveLog *log, GmLiveKey *key, GmLiveObservation *value, LogUndo **undo);
int log_patch_snapshot(GmLiveLog *log, const GmLiveReceiptRow *rows, uint32_t count, int replace, LogUndo **undo);
void log_finish_changes(GmLiveLog *log, LogUndo *undo, int commit);
void log_frame_destroy(LogFrame *frame);
int log_snapshot(GmLiveLog *log, GmLiveAdmission *admission, GmLiveReceipt *receipt, LogFrame *frame, const LogFrame *last, uint64_t record_count, LogUndo **undo);
int log_batch(GmLiveLog *log, GmLiveAdmission *admission, GmLiveReceipt *receipt, LogFrame *frame, const LogFrame *last, LogUndo **undo);
int log_frame_times(GmLiveLog *log, const LogFrame *frame, LogTimeUndo **undo);
void log_finish_times(GmLiveLog *log, LogTimeUndo *undo, int commit);
LogTime *log_time_find(LogTime *node, uint64_t generation, double time);
LogTime *log_time_remove(LogTime *root, const LogTime *node);
LogTime *log_time_insert(LogTime *root, LogTime *node);
void log_times_destroy(LogTime *node);
void log_reconstruction_destroy(LogReconstruction *value);
extern double log_memory[3], log_work[5];
extern int log_observing;
#endif
