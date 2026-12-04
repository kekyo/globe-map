// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_BASE_H
#define GLOBE_MAP_LIVE_BASE_H
#include "live-store.h"

/** Clock-specific reconstruction baseline sharing immutable log observations. */
typedef struct GmLiveBase GmLiveBase;
/** Unpublished or reversibly published baseline edit. */
typedef struct GmLiveBaseEdit GmLiveBaseEdit;
/** Coverage metadata independent of the baseline's current point membership. */
typedef struct {
    double snapshot_time; /**< Latest complete snapshot boundary, or minus infinity. */
    int complete; /**< Whether a complete baseline is known. */
} GmLiveBaseState;

/** @param store Error/identity owner, which must outlive the baseline.
 * @param clock Zero arrival or one event. @return Owned empty baseline or NULL. */
GmLiveBase *gm_live_base_create(GmLiveStore *store, int clock);
/** @param base Borrowed baseline. @param id Canonical identity to copy, including deletion evidence.
 * @return Owned one-ID baseline preserving coverage, or NULL with its store error set. */
GmLiveBase *gm_live_base_select_id(const GmLiveBase *base, const GmLiveKey *id);
/** @param base Borrowed baseline. @return Owned complete copy for full snapshot reconstruction,
 * or NULL with its store error set. Sparse operation batches must use select_id. */
GmLiveBase *gm_live_base_clone(const GmLiveBase *base);
/** @param base Borrowed baseline. @param id Canonical identity. @param out Borrowed point state. */
void gm_live_base_point(const GmLiveBase *base, const GmLiveKey *id, GmLivePointState *out);
/** @param base Borrowed baseline. @param out Coverage metadata destination. */
void gm_live_base_state(const GmLiveBase *base, GmLiveBaseState *out);
/** @param base Borrowed baseline. @param out Borrowed key destinations, or NULL for capacity.
 * @param capacity Number of output entries; insufficient capacity writes nothing.
 * @return Required count, enumerated as live insertion order followed by deletion insertion order. */
uint32_t gm_live_base_ids(const GmLiveBase *base, GmLiveKey **out, uint32_t capacity);
/** Prepare only changed identities, or a replacement full snapshot.
 * @param base Baseline. @param receipt Receipt metadata for every supplied row.
 * @param rows Borrowed rows; the edit retains required keys/observations independently.
 * @param count Number of rows. @param snapshot One complete membership, zero ordered operations.
 * @return Owned edit or NULL with store error set.
 * @remarks Callers filter operations for clock eligibility and strict retained boundary.
 * Snapshot bytes begin at two, then add each raw observation charge plus one. */
GmLiveBaseEdit *gm_live_base_prepare(GmLiveBase *base, const GmLiveReceiptInfo *receipt,
    const GmLiveReceiptRow *rows, uint32_t count, int snapshot);
/** Publish without allocation while retaining replaced entries for rollback.
 * @param edit Prepared edit. @return Zero success or two stale/completed edit.
 * @remarks Further edits may be prepared against the published candidate baseline. */
int gm_live_base_publish(GmLiveBaseEdit *edit);
/** Finish edits in reverse publication order, without allocation.
 * @param edit Owned edit or NULL. @param commit One releases retired entries;
 * zero restores previous links/charges. Unpublished edits are simply discarded.
 * @remarks Every published edit in a transaction uses the same outcome; once an
 * inner edit commits, its outer edit must commit too. Finish always follows reverse order. */
void gm_live_base_finish(GmLiveBaseEdit *edit, int commit);
/** @param base Baseline. @return Raw view ledger plus 96 bytes per live/deleted identity. */
uint64_t gm_live_base_bytes(const GmLiveBase *base);
/** @param base Borrowed baseline or NULL.
 * @return Live observation count, excluding deletion evidence; zero for NULL.
 * Reads retained metadata without allocation or membership traversal. */
uint32_t gm_live_base_count(const GmLiveBase *base);
/** @param base Baseline. @param id Canonical identity. @return One for a retained live point. */
int gm_live_base_contains(const GmLiveBase *base, const GmLiveKey *id);
/** @param base Owner or NULL; all outstanding edits must have been finished. */
void gm_live_base_destroy(GmLiveBase *base);

#endif
