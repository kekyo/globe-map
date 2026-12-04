// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_HALO_H
#define GLOBE_MAP_ELEVATION_HALO_H
#include "elevation-samples.h"

/** Bounded immutable two-cell halo construction from nine directional interiors.
 * @remarks Geography, datum, same-zoom selection, polar exclusion and longitude
 * wrapping belong to the caller. This owner only copies the supplied stencil. */
typedef struct GmElevationHalo GmElevationHalo;

/** Reserve a candidate and retain a fixed north-west to south-east stencil.
 * @param slots Borrowed array of nine pointers, in row-major direction order.
 * Index four is required; other positions may be NULL for unavailable interiors.
 * @return Owned job, or NULL for invalid metadata, reference or allocation failure.
 * Failure leaves caller ownership unchanged.
 * @remarks Every non-NULL entry must be completed and have the same stored width
 * and height, each at least two. These dimensions are treated as halo-free
 * interiors: Samples carries no geographic halo tag. The caller must bypass
 * nodes and local grids with existing halos. Interior count is at most 1,048,576;
 * (width+4)*(height+4) is at most 1,056,784. Each occupied direction retains one
 * reference, even when several directions name the same Samples. All candidate
 * allocations happen here; no payload is scanned or initialized before step. */
GmElevationHalo *gm_elevation_halo_create(GmElevationSamples *const *slots);

/** Copy bounded row-major output cells without allocation or interpolation.
 * @param job Live job, or NULL. @param max_samples Positive uint32 cell budget.
 * @return Zero pending, one complete, or -4 for NULL, zero budget or taken output.
 * Invalid calls leave progress unchanged; completed untaken jobs return one.
 * @remarks Missing cells consume one budget unit too. Boundary fallback chooses
 * diagonal, horizontal, vertical, then centre by slot presence, never by mask.
 * Only axes whose selected direction is zero are clamped. Valid negative zero
 * is preserved; missing cells remain positive zero. Completion releases all input
 * references and publishes the separate immutable candidate. Work is reflected
 * in info, not decodedSamples; completion uses the existing completedGrids count. */
int gm_elevation_halo_step(GmElevationHalo *job, uint32_t max_samples);

/** Borrow fixed progress metadata without allocation or sample traversal.
 * @param job Live job, or NULL.
 * @return double[9]: interior width,height,stored stride,rows,count,
 * copiedInterior,copiedBoundary,status,taken; NULL for NULL input.
 * @remarks Status is zero pending or one complete. Taken is zero/one. Available
 * after take; copy or reacquire this owner-local view after mutation/heap growth. */
const double *gm_elevation_halo_info(GmElevationHalo *job);

/** Transfer the completed result reference once, without retaining or copying.
 * @param job Live job, or NULL.
 * @return Owned completed Samples, or NULL while incomplete or already taken.
 * @remarks Rejection leaves state unchanged. Result Samples dimensions are
 * stride/rows, unlike info's interior width/height. Their lifetime is independent
 * of this job and suitable for a halo-two shared height-grid descriptor. */
GmElevationSamples *gm_elevation_halo_take(GmElevationHalo *job);

/** Cancel or release a job and every reference it still owns.
 * @param job Owned job, or NULL (harmless).
 * @remarks Includes unpublished candidate storage; taken output is independent.
 * As with other native destroy APIs, a non-NULL pointer must be destroyed once. */
void gm_elevation_halo_destroy(GmElevationHalo *job);
#endif
