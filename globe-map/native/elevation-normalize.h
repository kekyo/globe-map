// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_NORMALIZE_H
#define GLOBE_MAP_ELEVATION_NORMALIZE_H
#include "elevation-samples.h"
#include "elevation-model.h"

/** Bounded normalization of completed immutable metre samples.
 * Datum names and direct/approximate/grid interpretation are checked by the
 * caller; this owner performs the selected numeric conversion. */
typedef struct GmElevationNormalize GmElevationNormalize;

/** Query conservative normalized bounds before raw samples are available.
 * @param minimum Finite declared source minimum.
 * @param maximum Finite declared source maximum, at least minimum.
 * @param model Completed model with valid offsets, or NULL for positive zero.
 * @return Borrowed double[2] minimum/maximum, or NULL for invalid declarations,
 * incomplete/all-missing model, or bounds outside the supported drawing range.
 * @remarks Performs no allocation, retain, sample scan or observation work.
 * The result is overwritten by the next successful query; failure preserves it.
 * Copy the two numbers immediately and reacquire JS views after heap growth.
 * The model must remain alive for this call, including at reference saturation. */
const double *gm_elevation_normalize_bounds(double minimum, double maximum,
                                           GmElevationModel *model);

/** Retain raw samples and prepare conservative output bounds without scanning.
 * @param samples Completed immutable samples, at most 1,048,576 stored cells,
 * with canonical missing positive zeros. The caller keeps its reference
 * independently of this job; larger halo results are not raw inputs.
 * @param minimum Inclusive finite declared source minimum in metres.
 * @param maximum Inclusive finite declared source maximum, at least minimum.
 * @return Owned job, or NULL for invalid samples/bounds, reference exhaustion,
 * or allocation failure. Failure preserves the caller's samples and ownership.
 * @remarks Bounds include double-to-Float32 rounding of each bound plus zero.
 * Their minimum must exceed -6378137 and their maximum must remain finite.
 * Valid cell range and Float32 drawing constraints are checked later by step.
 * Creation is O(1); no geographic or drawing-gradient constraint is introduced. */
GmElevationNormalize *gm_elevation_normalize_create(GmElevationSamples *samples,
                                                   double minimum, double maximum);
/** Retain raw samples and an additive offset model for bounded grid conversion.
 * @param samples Completed samples; stored dimensions must match width/height/halo.
 * @param width Interior columns. @param height Interior rows.
 * @param scheme Web Mercator or equirectangular raw-grid projection.
 * @param location Nodes or cell centres; nodes require two interior cells per axis.
 * @param halo Zero or one stored cell outside each interior edge.
 * @param bounds Borrowed double[4]: west,north,east,south, copied here.
 * @param minimum Inclusive finite declared source minimum.
 * @param maximum Inclusive finite declared source maximum, at least minimum.
 * @param model Completed correction model with at least one valid offset.
 * Its halo may be zero, one or two; application-specific input restrictions
 * and datum/model identity checks belong to the caller.
 * @return Owned job or NULL for invalid metadata/model/conservative bounds,
 * reference exhaustion or allocation failure. Existing owners are unchanged.
 * @remarks Creation is O(1), including projected axes and conservative bounds.
 * Stored output count must not exceed 1,048,576. Raw/model payloads remain
 * immutable. Grid mode always produces a separate Samples owner, with missing
 * cells kept positive zero. Only the corrected result has drawing constraints.
 * Geographic endpoints are not snapped after Mercator inverse projection. */
GmElevationNormalize *gm_elevation_normalize_grid_create(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme, GmHeightLocation location,
    uint32_t halo, const double *bounds, double minimum, double maximum,
    GmElevationModel *model);
/** Advance bounded validation/conversion and output writes.
 * @param job Live normalization job, or NULL.
 * @param max_samples Positive combined cell budget across validation and copy.
 * @return 0 pending, 1 complete, -1 drawing/precision/malformed-cell failure,
 * -3 allocation failure, -4 invalid call/state, -5 correction coverage outside,
 * -6 required correction sample missing, or -7 grid-mode source-range failure.
 * Direct mode retains its existing -1 source-range result. Terminal results
 * are stable until destruction.
 * @remarks Missing cells also consume one cell of budget per pass. Direct-mode
 * conversion is Float32(value + positive zero); grid mode uses value plus the
 * interpolated offset. Both allow 0.01 metre rounding error plus
 * abs(sum)*DBL_EPSILON*4, result greater than -6378137 and at most FLT_MAX/2.
 * In direct mode with no valid negative zero, the retained raw reference becomes the result
 * without allocating or copying payload. Otherwise a second bounded pass
 * writes an unpublished immutable result. Neither pass increments decodedSamples.
 * Grid mode spends one budget unit validating/interpolating a cell and another
 * writing it, including missing cells. One pending Float32 value bridges calls
 * when the budget ends between these operations. Bilinear interpolation uses
 * only nonzero weights, in upper-left/right then lower-left/right order. A NaN
 * projected axis yields positive-zero offset, preserving JS's skipped NaN
 * weights without unsafe floor/cast/index operations. Required missing samples
 * never become zero offsets. Completion releases retained raw/model references.
 * A zero budget, NULL job, or call after take returns -4 without changing state.
 * The completed result and all candidate storage remain owned until take/destroy. */
int gm_elevation_normalize_step(GmElevationNormalize *job, uint32_t max_samples);
/** Read progress and conservative bounds without scanning or allocating.
 * @param job Live job, or NULL.
 * @return Borrowed double[10]: width,height,count,validatedSamples,writtenSamples,
 * status,taken,shared,minimumBound,maximumBound; NULL for NULL.
 * @remarks shared is one only for a completed result sharing the raw payload.
 * Invalid calls do not overwrite status. The view is overwritten by later info
 * calls, lives until job destruction, and must be reacquired after heap growth. */
const double *gm_elevation_normalize_info(GmElevationNormalize *job);
/** Transfer the completed owned sample reference once, without retain or copy.
 * @param job Live job, or NULL.
 * @return Owned completed samples, or NULL before completion/after prior take.
 * @remarks The result survives destruction of this job and the input owner. */
GmElevationSamples *gm_elevation_normalize_take(GmElevationNormalize *job);
/** Release the job and any retained input, unfinished or untaken result.
 * @param job Owned job, or NULL (harmless).
 * @remarks Cancellation needs no scan. Job allocation is included in elevation
 * ownerBytes/current/peak, without increasing the decoder count. */
void gm_elevation_normalize_destroy(GmElevationNormalize *job);
#endif
