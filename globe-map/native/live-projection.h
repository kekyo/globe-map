// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_PROJECTION_H
#define GLOBE_MAP_LIVE_PROJECTION_H
#include "state.h"
#include "live-evaluation.h"

/** Selected live observations and their last successfully projected meaning. */
typedef struct GmLiveProjection GmLiveProjection;
/** Independently owned, validated changes awaiting ordered source publications. */
typedef struct GmLivePreparation GmLivePreparation;
/** @param state Borrowed destination, which must outlive this owner.
 * @return Empty projection owner or NULL on allocation failure. */
GmLiveProjection *gm_live_projection_create(GmState *state);
/** @param owner Projection. @param bytes Required input bytes, at most 64 MiB plus configuration.
 * @return Reusable input or NULL without replacing its previous allocation.
 * @remarks Raw input is three generated interpolation items followed by PROJECTION_HEADER
 * and variable-length PROJECTION_RECORD observations. Native preparation uses only
 * the three configuration items; explicit queries may reuse this buffer for an ID.
 * Reserve may grow Wasm memory. */
void *gm_live_projection_reserve(GmLiveProjection *owner, uint32_t bytes);
/** Validate and own a complete selection before publishing any source changes.
 * @param owner Projection. @param bytes Used input length. @param time Finite nonnegative drawing time.
 * @param flags Height interpretation bits 0..3, as in gm_state_history.
 * @param placement Source -1, absolute 0, clamp 1, relative 2.
 * @param unit Source -1, metres 0, feet 1. @param reference Optional reference token.
 * @param correction Optional correction token. @param snapshot One replaces membership atomically; zero applies changes.
 * @return Owned preparation or NULL; gm_live_projection_error describes rejection.
 * @remarks Accepted preparation supersedes older preparations from this owner.
 * No source values, revisions or clocks change. All accepted observations are copied.
 * Only actual UPDATE commands require time at least the source's evaluated/accepted time.
 * Remove, add, identical-target skips and historical replacement leave that clock unchanged. */
GmLivePreparation *gm_live_projection_prepare(GmLiveProjection *owner, uint32_t bytes,
    double time, uint32_t flags, int placement, int unit, uint32_t reference,
    uint32_t correction, int snapshot);
/** Prepare borrowed latest values directly, without a serialized point batch.
 * @param owner Destination projection, with three interpolation items in its input.
 * @param selection Independent latest result, borrowed only during this call.
 * @param time Drawing time. @param flags Height interpretation flags.
 * @param placement Placement override. @param unit Unit override.
 * @param reference Reference override token. @param correction Correction token.
 * @param full Nonzero for complete membership, including a reset change result.
 * @param snapshot Nonzero for an immediate replacement; requires full membership.
 * @return Owned preparation or NULL with projection error. All values needed by
 * later publications and explicit queries are acquired before success.
 * @remarks The resulting comparison and confirmed selection each remain within
 * 100,000 rows and 64 MiB of reachable row/attribute storage. Preparation, old
 * unconfirmed values, shared references and transport buffers are separate capacity. */
GmLivePreparation *gm_live_projection_prepare_selection(GmLiveProjection *owner,
    const GmLiveSelection *selection, double time, uint32_t flags, int placement,
    int unit, uint32_t reference, uint32_t correction, int full, int snapshot);
/** Prepare one complete evaluated membership directly.
 * @param owner Projection with three interpolation items in its input.
 * @param evaluation Independent result, borrowed only during preparation.
 * @param time Drawing time. @param flags Height interpretation flags.
 * @param placement Placement override. @param unit Unit override.
 * @param reference Reference override token. @param correction Correction token.
 * @param snapshot Immediate replacement when nonzero; otherwise remove/add/update.
 * @return Owned preparation or NULL with projection error. */
GmLivePreparation *gm_live_projection_prepare_evaluation(GmLiveProjection *owner,
    const GmLiveEvaluation *evaluation, double time, uint32_t flags, int placement,
    int unit, uint32_t reference, uint32_t correction, int snapshot);
/** @param owner Projection. @return Last prepare/query status: zero accepted, one allocation/capacity,
 * two exhausted preparation identity or references, negative invalid input index minus one. */
int gm_live_projection_error(const GmLiveProjection *owner);
/** Apply one atomic publication after checking current native targets again.
 * @param prepared Live preparation. @param operation REMOVE, ADD, UPDATE in that order,
 * or one REPLACE for a complete snapshot.
 * @return Zero success, one allocation failure, two superseded preparation/generation
 * exhaustion, negative invalid command. A rejected phase does not change the source.
 * @remarks Public notifications belong between calls. Previously published phases
 * remain accepted if the caller discards the preparation or a later phase fails.
 * UPDATE commands created after an intervening callback recheck the source clock. */
int gm_live_projection_apply(GmLivePreparation *prepared, uint32_t operation);
/** Confirm public selected values after all source publications and notifications.
 * @param prepared Completed native-input preparation.
 * @return Zero success, minus one incomplete/already confirmed/raw input, two superseded.
 * @remarks Allocates nothing. A failed confirmation leaves the previous selection
 * unchanged; previously applied source phases and their comparison meaning remain. */
int gm_live_projection_commit_selected(GmLivePreparation *prepared);
/** Borrow a confirmed selected row without reading the mutable drawing source.
 * @param owner Projection. @param id Typed identity. @param out Borrowed row destination.
 * @return One found, zero missing/invalid with out unchanged. No allocation occurs.
 * Pointer fields last until the next successful confirmation or owner destruction. */
int gm_live_projection_selected(const GmLiveProjection *owner, const GmHistoryId *id,
    GmLiveEvaluationRow *out);
/** Explicitly serialize zero or one confirmed row using the 216-byte evaluation ABI.
 * @param owner Projection. @param type Numeric one or text two. @param number Numeric ID.
 * @param text Borrowed UTF-8 identity. @param length Text bytes.
 * @return Borrowed output until the next query/destruction, or NULL with projection error. */
const unsigned char *gm_live_projection_query(GmLiveProjection *owner, uint32_t type,
    double number, const unsigned char *text, uint32_t length);
/** @param prepared Preparation. @return Borrowed double[4]: prepared input observations,
 * accepted removal, addition/replacement and update command rows. A replacement
 * reports its complete selection size even when every value was already equal. */
const double *gm_live_projection_info(const GmLivePreparation *prepared);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[28]: visited raw, selection and evaluation input rows;
 * typed ID/segment equality comparisons; drawing-state target lookups; attribute
 * difference comparisons; explicit query rows and bytes. The remaining four
 * groups describe REMOVE, ADD, UPDATE and REPLACE, each with visited candidate
 * rows, generated command rows/bytes, and successfully applied command rows/bytes.
 * @remarks Preparation also generates validation commands. Failed work remains
 * counted; generated bytes include completed rows and successful batch headers.
 * Attribute counts cover gm_attributes_difference only, including its write pass,
 * and exclude gm_attributes_equal and internal state comparisons. */
const double *gm_live_projection_observe(int enabled);
/** @return Borrowed double[17]: owners, owner-exclusive bytes, preparations,
 * preparation/array-exclusive bytes, unique rows, row-exclusive bytes, input
 * capacity, output capacity, temporary seen-table bytes; comparison rows/reference
 * bytes, selected rows/reference bytes, partial rows/reference bytes, and tracked
 * comparison-or-partial rows/reference bytes.
 * @remarks Always current, including partially prepared allocations. Row storage
 * is counted once until its last release. Reference charges include shared
 * attributes and are used for membership limits; they are not physical ownership
 * and must not be added to exclusive bytes or attribute memory. Drawing-state
 * command buffers, allocator overhead, peaks and Wasm capacity are excluded. */
const double *gm_live_projection_memory(void);
/** @param prepared Preparation or NULL. Releases input independently of accepted source state. */
void gm_live_projection_discard(GmLivePreparation *prepared);
/** @param owner Projection or NULL. Discards all preparations and cached observations. */
void gm_live_projection_destroy(GmLiveProjection *owner);
#endif
