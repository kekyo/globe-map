// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_SNAPSHOT_H
#define GLOBE_MAP_LIVE_SNAPSHOT_H
#include "live-store.h"

/** Immutable membership root sharing observation values and unchanged subtrees. NULL is empty. */
typedef struct GmLiveSnapshot GmLiveSnapshot;

/** Prepare an independently owned membership version without changing the previous root.
 * @param previous Borrowed prior root, or NULL.
 * @param rows Borrowed adopted values; a NULL observation deletes the canonical row ID.
 * @param count Number of rows. Complete replacements require unique, non-deleted IDs.
 * @param replace One replaces the complete membership, zero applies rows in input order.
 * @param out Receives the owned result only on success, including NULL for empty membership.
 * @return Zero success, one allocation/capacity failure, two reference exhaustion,
 * minus one invalid arguments. The previous root and output are unchanged on failure.
 * @remarks Identical values preserve their existing observations. Complete snapshots
 * may inspect all rows; sparse patches visit only changed identities and tree paths. */
int gm_live_snapshot_patch(const GmLiveSnapshot *previous, const GmLiveReceiptRow *rows,
    uint32_t count, int replace, GmLiveSnapshot **out);
/** @param snapshot Borrowed root or NULL. @return One retained, zero reference exhaustion. */
int gm_live_snapshot_retain(GmLiveSnapshot *snapshot);
/** @param snapshot Owned root reference or NULL. Values survive through other owners. */
void gm_live_snapshot_destroy(GmLiveSnapshot *snapshot);
/** @param snapshot Borrowed root. @param id Canonical identity.
 * @return Borrowed observation or NULL if absent; does not allocate. */
GmLiveObservation *gm_live_snapshot_get(const GmLiveSnapshot *snapshot, const GmLiveKey *id);
/** @param snapshot Borrowed root or NULL. @return Live membership count. */
uint32_t gm_live_snapshot_count(const GmLiveSnapshot *snapshot);
/** Inspect the maximum explicit validity end among non-timeless members.
 * @param snapshot Borrowed root or NULL.
 * @return Maximum end, or minus infinity when no member contributes an end.
 * @remarks Numeric zero is normalized as in a JSON payload. This fixed-size
 * query does not allocate or enumerate members. */
double gm_live_snapshot_end(const GmLiveSnapshot *snapshot);
/** @return Borrowed double[3]: live nodes, exclusive node bytes, temporary preparation bytes.
 * Shared observations/keys are already counted by their original store owner. */
const double *gm_live_snapshot_memory(void);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[3]: key comparisons, created nodes, retained root/child references.
 * Failed preparations contribute to the work counters. */
const double *gm_live_snapshot_observe(int enabled);
#endif
