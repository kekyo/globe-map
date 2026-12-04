// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_GEOMETRY_H
#define GLOBE_MAP_GEOMETRY_H
#include "surface.h"

/** Resident canonical equirectangular geometry, independent of GPU ownership. */
typedef struct GmGeometry GmGeometry;
/** Map-scoped constant-shape interning; never a process-wide or dormant mesh cache. */
typedef struct GmGeometryPool GmGeometryPool;

/** Create one map's empty constant-shape pool.
 * @return Owned pool reference, or NULL on allocation failure.
 * @remarks Geometry owners retain the pool. Entries exist only while a current or
 * candidate geometry owns their meshes; packet-only retired meshes are not cached.
 * Pool headers and complete ordered edge keys count once in geometry exclusive bytes. */
GmGeometryPool *gm_geometry_pool_create(void);
/** Release one pool reference. @param pool Owned pool or NULL.
 * @remarks Live geometry references defer final pool destruction. */
void gm_geometry_pool_destroy(GmGeometryPool *pool);
/** Create an independent constant selection owner using a map's shape pool.
 * @param height_meters Same finite radius contract as gm_geometry_create.
 * @param pool Borrowed pool from the same map and coordinate heap.
 * @return Owned geometry or NULL; no reference is taken on failure.
 * @remarks Selection, hysteresis and patch identities remain owner-local. Only
 * equal height, equirectangular tile/grid and ordered four-side cut keys share
 * immutable meshes. Ground-following geometry cannot use this constructor. */
GmGeometry *gm_geometry_create_shared(double height_meters, GmGeometryPool *pool);

/** Results leave committed patches and surface unchanged on a negative value. */
enum {
    GM_GEOMETRY_OK = 0, /**< Accepted without a descriptor-array change. */
    GM_GEOMETRY_CHANGED = 1, /**< Patch descriptors or their order changed. */
    GM_GEOMETRY_INVALID = -1, /**< Invalid owner, input or camera values. */
    GM_GEOMETRY_ALLOCATION = -2, /**< Candidate allocation/build failed. */
    GM_GEOMETRY_CAPACITY = -3 /**< Identity or mesh-reference capacity exhausted. */
};

/** Borrowed mesh descriptor. WASM32 offsets are fixed, with a 96-byte stride.
 * @remarks Host pointers use their native layout. No vertex/index data is copied.
 * Retain mesh before keeping it past the next successful geometry replacement.
 * Recreate JS views after any call that can grow the Wasm heap. */
typedef struct {
    uint32_t identity; /**< Offset 0: owner-local nonzero, never-reused patch ID. */
    GmMesh *mesh; /**< Offset 4: borrowed immutable mesh. */
    uint32_t z, x, y, grid; /**< Offsets 8,12,16,20: tile address and dyadic level. */
    uint32_t vertex_count, index_count; /**< Offsets 24,28: initialized element counts. */
    const float *vertices; /**< Offset 32: GM_RASTER_PLANES borrowed float planes. */
    const uint32_t *indices; /**< Offset 36: borrowed triangle indices. */
    double origin[3]; /**< Offset 40: world origin in metres. */
    double bounds[4]; /**< Offset 64: west,north,east,south in degrees. */
} GmGeometryPatch;

/** Create an empty geometry with fixed placement.
 * @param height_meters Finite height whose sphere radius is positive and <= FLT_MAX/2.
 * @param follows_terrain Exactly zero or one. Terrain replaces height when active.
 * @return Owned geometry, or NULL for invalid input/allocation failure.
 * @remarks Selection uses tile size 256, zooms 0..22 and equirectangular geometry. */
GmGeometry *gm_geometry_create(double height_meters, uint32_t follows_terrain);
/** Replace selection and hysteresis without changing rendered patches.
 * @param owner Geometry. @param camera Finite camera with positive viewport and clip distances.
 * @param dpr Positive finite buffer ratio. @param error Positive finite geometry tolerance.
 * @param density Positive finite image density. @param terrain Borrowed terrain or NULL.
 * @return OK on success; negative on failure, preserving the old selection too.
 * @remarks The terrain supplies occlusion bounds even for constant-height geometry.
 * No camera or terrain pointer is retained. */
int gm_geometry_select(GmGeometry *owner, GmCamera *camera, double dpr,
    double error, double density, const GmTerrain *terrain);
/** Prepare the current selection and atomically publish its meshes and surface.
 * @param owner Geometry. @param terrain Current borrowed terrain or NULL; inactive means a sphere.
 * @return CHANGED for a descriptor-array/order change, OK otherwise, or negative failure.
 * @remarks Before select, the selection is empty. On failure patches, identities,
 * terrain observation and surface remain unchanged; selection remains retryable.
 * Retains only terrain identity/revision, never its pointer. Constant geometry
 * never enters the exact-ground surface. Surface replacement precedes a no-fail
 * cache exchange. Surface acceleration retains its existing separate 64 MiB bound. */
int gm_geometry_prepare(GmGeometry *owner, const GmTerrain *terrain);
/** Read current geometry metadata without allocation.
 * @param owner Geometry. @return Borrowed double[8], or NULL: patch count, vertex
 * count, index count, selected count, split count, geometry limited, cached mesh
 * reference bytes, surface acceleration bytes. Reference bytes include each
 * cached mesh once and must not be added to gm_mesh_memory's physical bytes.
 * Ground navigation may retain one previous selection's retired meshes and
 * ordered edge keys, up to 16 MiB together. Surface acceleration has a
 * separate 8 MiB retention limit inside its existing budget. */
const double *gm_geometry_info(const GmGeometry *owner);
/** @param owner Geometry. @return Borrowed descriptor array, or NULL when empty.
 * @remarks Stable until a successful CHANGED prepare, lose or destruction.
 * Selection, failed preparation and unchanged preparation preserve this array. */
const GmGeometryPatch *gm_geometry_patches(const GmGeometry *owner);
/** @param owner Geometry. @return Borrowed exact-ground surface, or NULL before creation.
 * @remarks Clear camera bindings before destroying its geometry owner. */
GmSurface *gm_geometry_surface(const GmGeometry *owner);
/** Clear only hysteresis, retaining the current selection and rendered patches.
 * @param owner Geometry or NULL. No allocation. */
void gm_geometry_reset_splits(GmGeometry *owner);
/** Release cached patches/edges and hysteresis, retaining selection and surface.
 * @param owner Geometry or NULL. No allocation.
 * @remarks The exact-ground surface keeps its mesh references across GPU loss;
 * subsequent prepare can reconstruct using the retained selection. IDs never reset. */
void gm_geometry_lose(GmGeometry *owner);
/** Clear exact-ground triangles and request registration on next prepare.
 * @param owner Geometry or NULL. Cached meshes remain live; no allocation. */
void gm_geometry_invalidate_surface(GmGeometry *owner);
/** Release geometry, cache and surface references. @param owner Geometry or NULL. */
void gm_geometry_destroy(GmGeometry *owner);
/** Toggle optional cumulative work without resetting it.
 * @param enabled Nonzero enables observation, initially disabled.
 * @return Borrowed double[11]: selection calls, selected tiles, edge builds,
 * created meshes, reused meshes, unchanged preparations, surface replace calls,
 * surface clear calls, patch comparisons, edge cut comparisons, terrain region checks.
 * @remarks Attempts count actual work even when a later step fails. Created meshes
 * count completed factories; reused meshes count successful owner-cache or pool
 * reuse decisions. Patch
 * comparisons count tile/grid tuple tests; edge comparisons count integer side
 * lengths and cut values. No allocation; observation does not change results. */
const double *gm_geometry_observe(int enabled);
/** Observe always-current ownership across geometry owners.
 * @return Borrowed double[4]: owners, exclusive allocated bytes, cached mesh
 * reference bytes, surface acceleration bytes. Exclusive bytes include owner,
 * retained selection/edges/descriptors, cached terrain bounds and unique pool headers/edge keys, but
 * exclude meshes and surface owners. Pool storage is counted once, not per reference.
 * @remarks Mesh references are not physical allocations. Surface bytes exclude
 * its fixed owner and mesh storage. Candidate/partial allocations, internal
 * scratch, allocator overhead and peaks are excluded; no live-ledger group is used. */
const double *gm_geometry_memory(void);
#endif
