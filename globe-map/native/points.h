// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_POINTS_H
#define GLOBE_MAP_POINTS_H
#include "core.h"
#include "height-context.h"
#include "surface.h"
#include <stdint.h>

/** Owned coordinate store. IDs are managed by the caller, handles by this store. */
typedef struct GmPoints GmPoints;
/** Effective interpretation of an original-reference metre value. */
typedef struct {
    uint32_t mode; /**< Zero absolute, one rendered ground, two radial ground offset. */
    uint32_t present; /**< Zero for an omitted height, one for a supplied value. */
    uint32_t reference; /**< Interned input datum, zero for the scene reference. */
    uint32_t model; /**< Explicit correction key, zero without a correction. */
} GmPointPlacement;
/** Source-cached double position and geographic tangent basis for every live handle. */
typedef struct {
    double coordinates[3]; /**< Longitude, latitude and height. */
    double world[3]; /**< Earth-centered metres, never rounded to GPU floats. */
    double normal[3]; /**< Radial unit vector, retained across height-only changes. */
    double east[3]; /**< East unit vector from the input meridian. */
    double north[3]; /**< North unit vector, including the specified polar meridian. */
    uint32_t active; /**< Nonzero while the feature exists. */
    uint32_t generation; /**< Source-wide insertion order, renewed on handle reuse. */
    uint64_t revision; /**< Coordinate revision, shared by every referencing layer. */
    GmPointPlacement placement; /**< Input interpretation, never substituted into coordinates. */
    double rendered_height; /**< Evaluated scene-reference metres; usable only when height_status is resolved. */
    uint32_t height_status; /**< 0 pending, 1 resolved, 2 reference mismatch, 3 unavailable correction,
                               4 invalid height, 5 missing input, 6 unavailable rendered surface. */
    uint32_t surface_status; /**< GmHeightStatus for a ground anchor; unused for absolute height. */
    uint32_t height_revision; /**< Changes in interpretation or resolved drawing state only. */
    uint32_t input_revision, evaluated_input_revision, model_revision; /**< Dependency versions. */
    uint32_t dirty_index, dependency_index; /**< Dense-set indices plus one, or zero when absent. */
    uint32_t status_valid; /**< Nonzero when the terrain provenance belongs to these coordinates. */
    uint64_t terrain_id; /**< Stable terrain identity for the cached provenance. */
    double terrain_revision; /**< Last validated provenance revision. */
    GmSurfaceLocation location; /**< Validated actual-triangle cache; no unchecked mesh pointers. */
} GmPointPosition;
/** Handle slots covered by each height bound and display revision. */
#define GM_POINT_BLOCK_SIZE 256u
/** @param points Source coordinates. @return Reserved handle count. */
uint32_t gm_points_capacity(const GmPoints *points);
/** @param points Source coordinates. @return Shared coordinate/removal revision; reading does not consume changes. */
uint64_t gm_points_revision(const GmPoints *points);
/** @param points Source coordinates. @return Last display change per block in handle order.
 * Borrowed until capacity grows. Reading heights or preparing a layer does not consume changes. */
const uint64_t *gm_points_block_revisions(const GmPoints *points);
/** @param points Source coordinates. @return Borrowed positions, invalidated by source growth. */
const GmPointPosition *gm_points_positions(const GmPoints *points);
/** Cached bounds of resolved active drawing anchors, recomputed only after point changes.
 * @param points Store. @return Borrowed double[3]: minimum height, maximum height, resolved count.
 * Empty bounds are zero. The query never changes input or observation revisions. */
const double *gm_points_height_bounds(GmPoints *points);
/** Enable optional cumulative height work observation for this module instance.
 * @param enabled Zero disables observation, nonzero enables it without resetting totals.
 * @return Borrowed double[8]: candidate handles, evaluated heights, reused heights,
 * computed radial/tangent bases, inspected bounds slots, updated internal bounds tree nodes,
 * dirty-handle insertions, reused terrain statuses. Counters are disabled initially.
 * @remarks Candidates count visited dependency or dirty handles, including those
 * whose current dependency versions permit reuse. Bounds slots include inactive
 * slots in changed 256-handle blocks; unchanged blocks are never scanned. */
const double *gm_points_observe(int enabled);
/** @param placement Four integer settings. @return Nonzero for a valid configuration. */
int gm_point_placement_valid(const GmPointPlacement *placement);
/** Update interpretation after complete command validation, without changing raw coordinates.
 * @param points Store. @param handle Active handle. @param placement Valid configuration.
 * @return One on success; zero for an inactive handle or invalid configuration. */
int gm_points_set_placement(GmPoints *points, uint32_t handle, const GmPointPlacement *placement);
/** Evaluate original heights after interpolation against the frame's actual ground.
 * @param points Store. @param surface Rendered ground, or NULL if unavailable.
 * @param terrain Source metadata for distinguishing measured and fallback surfaces.
 * @param context Immutable correction owners for the scene reference.
 * @return Number of changed drawing states. Raw coordinates and observation times stay unchanged.
 * @remarks NULL surface with no active terrain deliberately uses the zero-height sphere. */
uint32_t gm_points_resolve_heights(GmPoints *points, GmSurface *surface,
    const GmTerrain *terrain, const GmHeightContext *context);

/** @return Owned store or NULL. */
GmPoints *gm_points_create(void);
/** @param source Live coordinates. @return An independently owned view of their drawing heights, or NULL. */
GmPoints *gm_points_view_create(GmPoints *source);
/** Synchronizes changed positions with a live or playback source. Direct absolute positions can be borrowed.
 * @param view Drawing owner. @param source Current source, which outlives the binding. @return One on success. */
int gm_points_view_sync(GmPoints *view, GmPoints *source);
/** Reserve coordinate slots without changing live points, revisions or statistics.
 * @param points Store. @param capacity Required handle capacity.
 * @return Nonzero on success; zero leaves existing positions intact. */
int gm_points_reserve(GmPoints *points, uint32_t capacity);
/** Check that insertion generations cannot wrap to an earlier identity.
 * @param points Store. @param count Number of newly active, distinct handles.
 * @return Nonzero if all generations can be assigned without wrapping. */
int gm_points_generations_available(const GmPoints *points, uint32_t count);
/** @param points Store. @param input Three double planes, each count elements.
 * @param handles Stable integer handles. @param count Batch size.
 * @return Nonzero on success. Allocation failure invalidates the store's operation. */
int gm_points_put(GmPoints *points, const double *input, const uint32_t *handles, uint32_t count);
/** Update coordinates from three input planes separated by a common stride.
 * @param points Store. @param input Three double planes, each beginning stride elements apart.
 * @param handles Stable integer handles. @param count Batch size. @param stride Plane separation, at least count.
 * @return Nonzero on success. Allocation failure invalidates the store's operation.
 * @remarks The caller retains the complete input allocation. Only the first count values in each plane are read. */
int gm_points_put_strided(GmPoints *points, const double *input, const uint32_t *handles,
    uint32_t count, uint32_t stride);
/** @param points Store. @param handles Handles to release. @param count Batch size. */
void gm_points_remove(GmPoints *points, const uint32_t *handles, uint32_t count);
/** @param points Store. @param handle Active handle.
 * @return Three scratch doubles (longitude, latitude, height), or NULL. */
double *gm_points_get(GmPoints *points, uint32_t handle);
/** @param points Store. @return Two cumulative counters: transformed positions and update/removal batches. */
double *gm_points_statistics(GmPoints *points);
/** @param points Owned store or NULL. */
void gm_points_destroy(GmPoints *points);
#endif
