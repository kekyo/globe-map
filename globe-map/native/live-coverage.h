// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_COVERAGE_H
#define GLOBE_MAP_LIVE_COVERAGE_H
#include "live-snapshot.h"

/** Adopted observation sets grouped by source generation and target event time. */
typedef struct GmLiveCoverage GmLiveCoverage;
/** Owned unpublished or reversibly published candidate edit. */
typedef struct GmLiveCoverageEdit GmLiveCoverageEdit;
/** Borrowed stable identity of a retained snapshot or operation candidate. */
typedef struct GmLiveCoverageCandidate GmLiveCoverageCandidate;

/** @return Owned empty index, or NULL on allocation failure. */
GmLiveCoverage *gm_live_coverage_create(void);
/** Release an index and its active candidates.
 * @param owner Owned index or NULL. Pending edits prevent destruction and set error two. */
void gm_live_coverage_destroy(GmLiveCoverage *owner);
/** @param owner Borrowed index.
 * @return Zero success, one allocation/capacity failure, two stale publication/reference
 * exhaustion, or minus one invalid input/duplicate generation-time-sequence identity. */
int gm_live_coverage_error(const GmLiveCoverage *owner);
/** Prepare a sample or deletion without changing published observations.
 * @param owner Index which must outlive the edit.
 * @param generation Positive safe integer source generation.
 * @param time Finite integer UTC millisecond target, within the ECMAScript Date range.
 * @param sequence Positive safe integer operation sequence, unique within its group.
 * @param id Borrowed canonical identity, shared with the owner's other inputs.
 * @param observation Borrowed sample whose ID matches id, or NULL for a deletion.
 * @return Owned edit or NULL with owner error set. Input references are retained during preparation.
 * @remarks The caller selects eligible receipts/operations before registration. Timeless
 * samples with an event time still participate in adoption. Operations are folded in
 * sequence order after the last complete snapshot, using the existing publication rule. */
GmLiveCoverageEdit *gm_live_coverage_prepare_add_operation(GmLiveCoverage *owner,
    uint64_t generation, double time, uint64_t sequence, GmLiveKey *id,
    GmLiveObservation *observation);
/** Prepare a complete replacement candidate, including an empty snapshot.
 * @param owner Index. @param generation Positive safe integer source generation.
 * @param time Valid UTC millisecond target. @param sequence Positive safe integer sequence.
 * @param snapshot Borrowed complete root, or NULL for empty membership.
 * @return Owned edit or NULL. A retained root shares values and unchanged tree branches.
 * @remarks Snapshots replace membership without publication-priority filtering. Earlier
 * candidates remain retained so removing a later snapshot can reveal them again. */
GmLiveCoverageEdit *gm_live_coverage_prepare_add_snapshot(GmLiveCoverage *owner,
    uint64_t generation, double time, uint64_t sequence, GmLiveSnapshot *snapshot);
/** Prepare removal of one active candidate without changing published queries.
 * @param owner The candidate's owner. @param candidate Borrowed active handle.
 * @return Owned edit or NULL. No earlier caller-owned input buffer is needed. */
GmLiveCoverageEdit *gm_live_coverage_prepare_remove(GmLiveCoverage *owner,
    GmLiveCoverageCandidate *candidate);
/** @param edit Borrowed prepared edit.
 * @return Borrowed candidate identity, or NULL for a NULL edit.
 * @remarks A newly added handle becomes active after successful publication. Addition
 * rollback/unpublished disposal or committed removal invalidates that handle. Published
 * removal is reversible until finish; rollback restores the same handle. */
GmLiveCoverageCandidate *gm_live_coverage_edit_handle(const GmLiveCoverageEdit *edit);
/** Publish a prepared change without allocation.
 * @param edit Pending edit. @return Zero success or two stale/already-published edit.
 * @remarks Publishing invalidates other unpublished edits prepared at the old revision. */
int gm_live_coverage_publish(GmLiveCoverageEdit *edit);
/** Dispose an unpublished edit, or finish published edits in reverse publication order.
 * @param edit Owned edit or NULL. @param commit Nonzero keeps the published change.
 * @remarks All edits in the same pending publication stack must use the same decision.
 * Preparing further edits while finishing that stack is invalid. An invalid finish
 * leaves its edit alive and sets owner error two. Commit and rollback do not allocate. */
void gm_live_coverage_finish(GmLiveCoverageEdit *edit, int commit);
/** Query the maximum adopted non-timeless explicit end across target groups.
 * @param owner Index. @param generation Positive safe integer source generation.
 * @return Maximum end, with positive zero, or minus infinity when absent/invalid.
 * @remarks Invalid input sets error minus one. The query neither allocates nor enumerates IDs. */
double gm_live_coverage_generation_end(GmLiveCoverage *owner, uint64_t generation);
/** Inspect one adopted observation without allocating or retaining it.
 * @param owner Index. @param generation Positive safe integer generation.
 * @param time Valid target event time. @param id Borrowed canonical identity.
 * @return Borrowed observation or NULL when absent/invalid; inspect error for invalid input.
 * @remarks The value remains borrowed only until the next publication or owner destruction. */
GmLiveObservation *gm_live_coverage_observation(GmLiveCoverage *owner,
    uint64_t generation, double time, const GmLiveKey *id);
/** @param owner Borrowed owner or NULL. @return Number of published active candidates. */
uint64_t gm_live_coverage_count(const GmLiveCoverage *owner);
/** @return Borrowed double[5]: allocated owners, groups, identity entries, candidates,
 * and exclusive bytes. Prepared/retired allocations remain counted until released.
 * Shared snapshot/key/observation memory retains its existing separate counters. */
const double *gm_live_coverage_memory(void);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[5]: group comparisons, identity/sequence index comparisons, folded operations,
 * identities rebuilt after complete snapshot changes, and prepared edits.
 * Failed preparation/rollback work is included. */
const double *gm_live_coverage_observe(int enabled);
#endif
