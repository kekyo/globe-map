// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_LOG_H
#define GLOBE_MAP_LIVE_LOG_H
#include "live-store.h"

/** Retained source receipts and their independently owned latest views.
 * @remarks This initial kernel records checkpoints/deltas without eviction, gaps,
 * shared budgets, historical issue precedence or historical lifetime repair.
 * It is a native composition boundary, not the completed application history API. */
typedef struct GmLiveLog GmLiveLog;

/** @param retention_ms Latest event eligibility and record-time floor in milliseconds.
 * @param future_tolerance_ms Allowed future event distance.
 * @param valid_time One disables event eligibility/floor restrictions.
 * @param checkpoint_interval Positive safe integer, counted in retained receipts.
 * @return Owned log or NULL for invalid configuration/allocation failure. */
GmLiveLog *gm_live_log_create(double retention_ms, double future_tolerance_ms,
    int valid_time, double checkpoint_interval);
/** @param log Owner. @param bytes Input transport capacity.
 * @return Borrowed buffer using the live-store input wire; NULL preserves the old buffer. */
void *gm_live_log_reserve(GmLiveLog *log, uint32_t bytes);
/** Parse a complete unit once, then stage each receipt's latest state and log.
 * @param log Owner. @param bytes Used transport bytes.
 * @return The live-store admission status convention; status two also rejects
 * logical charges exceeding the exactly representable safe-integer range.
 * @remarks Failure preserves latest state, retained records and shared sequence.
 * Internal map mutations keep undo references until allocation-free publication;
 * rollback also performs no allocation. Ordinary sparse batches do not clone views. */
int gm_live_log_accept(GmLiveLog *log, uint32_t bytes);
/** @param log Owner. @return Borrowed latest store; callers must not destroy or mutate it. */
GmLiveStore *gm_live_log_store(GmLiveLog *log);
/** @param log Owner.
 * @return Borrowed double[8]: records, managed logical bytes, payload bytes,
 * membership bytes, operation bytes, checkpoints, deltas, accepted receipts.
 * @remarks Logical charges reproduce encoded JSON sizes, independently of allocation. */
const double *gm_live_log_info(GmLiveLog *log);
/** @param log Owner. @param clock Zero arrival, one event.
 * @param generation Positive safe generation identifier.
 * @return Borrowed double[count, sorted unique times...] or NULL on failure.
 * Batch times come from eligible operations, or the receipt time for an empty batch. */
const double *gm_live_log_times(GmLiveLog *log, int clock, double generation);
/** @param enabled Nonzero enables cumulative work, initially disabled.
 * @return Borrowed double[5]: parsed rows, staged receipts, signature comparisons,
 * retained payload observations, retained batch operations. */
const double *gm_live_log_observe(int enabled);
/** @return Borrowed double[3]: current logs, exclusive log bytes, retained frames.
 * @remarks Exclusive bytes include unfinished admission scratch while a native
 * admission is running. Shared observations/keys/attributes/latest allocations are measured by
 * live-store memory and are not counted again here. Allocator overhead is excluded. */
const double *gm_live_log_memory(void);
/** @param log Owner or NULL. Independently selected latest observations remain valid. */
void gm_live_log_destroy(GmLiveLog *log);

#endif
