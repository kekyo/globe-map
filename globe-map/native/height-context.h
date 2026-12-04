// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_HEIGHT_CONTEXT_H
#define GLOBE_MAP_HEIGHT_CONTEXT_H
#include "terrain.h"

/** Scene-owned vertical reference and explicitly selected correction models. */
typedef struct GmHeightContext GmHeightContext;
/** Result of evaluating one input-reference metre value at its current position. */
typedef struct {
    double height; /**< Converted metres; NaN when unresolved. */
    uint32_t status; /**< 1 resolved, 2 reference mismatch, 3 unavailable correction, 4 invalid height. */
} GmHeightResolution;
/** Allocate a scene datum owner.
 * @param reference Interned nonzero reference, excluding UINT32_MAX (unknown).
 * @return Owned context or NULL for an invalid reference/allocation failure. */
GmHeightContext *gm_height_context_create(uint32_t reference);
/** Configure explicit same-metre aliases on an unpublished context candidate.
 * @param context Fresh context, before its first model replacement.
 * @param references Up to 64 distinct known reference tokens; zero and UINT32_MAX are rejected.
 * @param count Token count; zero removes all aliases.
 * @return One on success; zero preserves the previous aliases.
 * @remarks Aliases affect only model zero. An explicitly selected model always
 * performs its own reference check. Aliases become immutable after the first
 * model replacement, and the caller must configure them before any evaluation. */
int gm_height_context_reinterpret(GmHeightContext *context, const uint32_t *references, uint32_t count);
/** Atomically replace selected correction models.
 * @param context Owner. @param records Four uint32 values per entry: nonzero model
 * key, nonzero source-reference key (UINT32_MAX permits an explicit approximation
 * of unknown input), mode (1 explicit approximation, 2 additive correction grid),
 * borrowed GmTerrain pointer (zero for mode 1, nonzero for mode 2).
 * @param count At most 64 entries with distinct keys.
 * @return One on success; zero preserves the prior models and revision.
 * @remarks The caller retains immutable grid owners until a successful replacement
 * removes their references, or until context destruction. Registered owners must
 * never be replaced or cleared in place: create a new grid owner, replace the model
 * table, and only then destroy the removed owner. Grids contain offsets in metres;
 * only a valid sample is usable, and no terrain fallback is adopted as correction.
 * The candidate table has a separate 64 MiB logical grid limit, summing each
 * borrowed terrain's gm_terrain_info()[5]. Repeated/shared owners are charged per
 * model; approximations and empty terrains cost zero. Rejection occurs before
 * allocating or publishing the new table and preserves all previous borrows. */
int gm_height_context_replace(GmHeightContext *context, const uint32_t *records, uint32_t count);
/** @param context Owner or NULL for legacy scene-relative metres. @return Current model revision, or zero. */
uint32_t gm_height_context_revision(const GmHeightContext *context);
/** Observe one model's dependency revision without borrowing a table pointer.
 * @param context Owner or NULL. @param model Model key.
 * @return Zero for an unavailable key; otherwise a revision retained while the
 * key, source reference, mode and immutable grid owner are unchanged. Removing
 * and registering a key again assigns a new revision. */
uint32_t gm_height_context_model_revision(const GmHeightContext *context, uint32_t model);
/** Evaluate after position and original-height interpolation.
 * @param context Scene datum owner, or NULL for legacy coordinates.
 * @param model Model key, zero for a direct same-reference value.
 * @param reference Input reference key; zero means the scene reference.
 * @param longitude Continuous degrees. @param latitude Degrees in [-90,90].
 * @param height Input-reference metres, never modified.
 * @return Converted height or an explicit unresolved status. */
GmHeightResolution gm_height_context_evaluate(const GmHeightContext *context,
    uint32_t model, uint32_t reference, double longitude, double latitude, double height);
/** Batch ABI for current positions, without point-by-point host callbacks.
 * @param context Owner. @param model Model key. @param reference Input reference key.
 * @param input Three double planes: longitude, latitude, original height in metres.
 * @param count Number of values in each plane. @param output Converted double heights.
 * @param statuses One uint32 result status per point.
 * @return One for a completed or empty batch; zero without output writes for
 * null buffers, overlapping buffers or an unrepresentable byte count.
 * @remarks The caller supplies complete readable/writable nonoverlapping ranges.
 * Invalid numeric values are reported per point, not treated as missing heights. */
int gm_height_context_sample_many(const GmHeightContext *context, uint32_t model, uint32_t reference,
    const double *input, uint32_t count, double *output, uint32_t *statuses);
/** Release the context and its model table; borrowed grids remain caller-owned.
 * @param context Owned context or NULL. */
void gm_height_context_destroy(GmHeightContext *context);
#endif
