// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_SURFACE_H
#define GLOBE_MAP_SURFACE_H
#include "raster.h"

/** Immutable rendered triangle set, replaced as a complete frame generation. */
typedef struct GmSurface GmSurface;

/** Enable optional work counters for all surfaces in this module instance.
 * @param enabled Zero disables counting; nonzero enables it without resetting totals.
 * @return Borrowed double[29]: BVH searches, candidate patches, visited patch
 * BVH nodes, triangle tests, stationary cache reuses, moving-triangle reuses,
 * competitor searches, constructed patch BVHs, reused patch BVHs, built patch
 * nodes, visited upper BVH nodes, constructed upper BVHs, new radial rays,
 * validated origin values, validated xyz values, validated index values,
 * source triangle-bound evaluations, source centroid-component evaluations,
 * logical coordinate values for bounds/centroids, entered uncached patch builds,
 * entered cached patch builds, budget-fallback patch builds, requested scratch bytes,
 * signed-zero-fallback patch builds, query triangle invariant-evaluation attempts,
 * construction triangle invariant-evaluation attempts, retained-anchor identity
 * comparisons, changed-generation radial-ray box checks, BVH traversal box checks.
 * @remarks Disabled initially. Searches include direct rays and competitor checks;
 * candidate patches count entries into patch BVHs, including root-box misses.
 * Node visits count recursive entries. Traversal box checks include the upper
 * and patch roots and the child entry distances used for near-first ordering.
 * Triangle tests include the moving cache candidate. Stationary reuse includes
 * cached misses. Reuse counts each retained patch on replacement, including an
 * identical set. Construction/reuse measure attempted work even if a later
 * allocation rolls back replacement; clearing/destroying does not reset totals.
 * Upper visits count recursive entries, including box misses. An identical or
 * reordered immutable patch set reuses its upper BVH without construction.
 * New radial rays count normal/length calculations for uncached coordinates;
 * refreshing saved radial directions across generations does not increment it.
 * Validation counts each attempted scalar check, including a rejected value;
 * later checks skipped after rejection do not count. Collection and capacity
 * checks are separate. Counters record logical work, not compiler load counts.
 * Bounds count source-derived triangle boxes; repeated uncached scans count again.
 * Centroid components count one source-derived axis sum. Cached metadata reads
 * nine indexed xyz values once per triangle and shares them between its bounds
 * and three centroid sums. Uncached work reads nine per box and three per sum.
 * Reading cached metadata adds no source work. Index reads, validation, radius
 * and query work are excluded; these are logical reads, not hardware traffic.
 * Uncached builds count entry into the root builder after allocation/retention,
 * including work discarded if a later upper-tree allocation fails.
 * Cached builds count entry after scratch allocation and metadata initialization.
 * Budget fallback is the subset of uncached multi-leaf builds whose optional
 * scratch is unrepresentable or cannot fit beside the full candidate charge.
 * Signed-zero fallback counts uncached entry after metadata finds both zero signs
 * in one coordinate axis. Its discarded initialization still counts as source work.
 * Requested scratch bytes include failed malloc requests; failures before an
 * attempted request add nothing. Failed attempts never reset previous work.
 * Triangle invariant evaluations count entry after a nonzero ray determinant,
 * before normal/opposite/area calculations. The attempt counts even if area is
 * zero or later barycentric/interval checks miss; zero area still skips edge work.
 * Cached margin reads add no query invariant calculations; committed patches
 * now prepare these values during construction. Stationary cache reuse and
 * determinant-zero rejection add no such work. Construction invariant evaluations
 * count normal/opposite/area preparation once per new original triangle, including
 * area-zero entries and work discarded by later allocation failure. Retained
 * patches add none. A failed margin allocation adds no preparation work.
 * Retained identity comparisons count each actual patch-identity equality check
 * while refreshing a stationary anchor or validating a moving anchor. This includes
 * the in-range index hint and each visited fallback scan entry; an out-of-range
 * hint adds no equality check. Replacement membership comparisons are excluded.
 * Changed-ray box checks count each patch or enclosing change-group bound tested
 * against a cached radial ray, stopping at the first intersecting patch.
 * Traversal box checks are recorded separately. All counters freeze while off.
 * Acquire a new JS view after memory growth. Observation never changes results. */
const double *gm_surface_observe(int enabled);

/** Caller-owned radial anchor cache; zero initialization makes it empty.
 * @remarks Contains no borrowed pointers. The surface validates stable identities
 * before dereferencing a retained triangle. Reuse of a moving triangle includes
 * conservative competitor traversal and does not mean zero query work. */
typedef struct {
    uint64_t surface_id; /**< Owner identity, distinct even after address reuse. */
    uint64_t generation; /**< Last validated surface generation. */
    uint64_t patch_id; /**< Stable retained patch identity, or zero for a miss. */
    uint32_t patch_index; /**< Hint validated against patch_id before use. */
    uint32_t triangle; /**< Index within the validated immutable patch. */
    uint32_t hit; /**< One for a covered coordinate, zero for an uncovered one. */
    uint32_t searches; /**< Saturating count of anchor acquisitions through the BVH. */
    uint32_t reuses; /**< Saturating count of stationary hit/miss reuse without BVH traversal. */
    uint32_t triangle_reuses; /**< Saturating count of moving anchors retaining their triangle. */
    uint32_t competitor_queries; /**< Saturating count of BVH checks ahead of a moving candidate. */
    double longitude, latitude; /**< Last valid input coordinates in degrees. */
    double normal[3], normal_length; /**< Saved radial direction and its normalization length. */
    double result[7]; /**< Cached xyz, distance, radial height, longitude and latitude. */
} GmSurfaceLocation;

/** Allocate an empty triangle owner. @return Owned surface or NULL. */
GmSurface *gm_surface_create(void);
/** Replace the complete rendered mesh set, retaining meshes on success.
 * @param surface Owner. @param meshes Borrowed distinct non-NULL mesh pointers.
 * @param count At most 256 meshes, totalling at most 1,048,576 triangles.
 * @return One on success; zero leaves the previous set and all caller references intact.
 * @remarks Acceleration data for unchanged meshes is reused. The owner retains
 * mesh references until replacement, clear or destruction. Empty input clears.
 * Origins, counts, vertex positions and index contents must remain unchanged while
 * retained by a surface or another geometry owner. Changed geometry requires a
 * separate mesh; finite-value validation is not a retained-content update API.
 * A live patch in this surface reuses its completed content validation. Meshes
 * newly introduced to this surface are fully validated, including registration
 * after clear or use by another surface. Collection/capacity checks still apply.
 * Committed acceleration charge is bounded to 64 MiB; shared mesh storage and
 * the surface owner are separate. Atomic replacement can hold old and candidate
 * allocations simultaneously, so this charge does not bound their requested-byte peak.
 * Factory grids group adjacent cells directly, including their stitched boundary
 * triangles, and build exact bounds without construction scratch.
 * Other new multi-leaf patches use one temporary bounds/centroid array only when its
 * sizeof-based request plus the complete candidate charge fits the same 64 MiB.
 * Otherwise they use the existing uncached builder without narrowing admission.
 * A patch with both zero signs in one coordinate axis also uses the original
 * builder, preserving its reduction bits; its temporary metadata is discarded.
 * An attempted scratch allocation failure rejects replacement atomically. The
 * array is freed before the next patch and upper-tree allocation; leaves of at
 * most eight triangles and retained patches do not allocate construction scratch.
 * Each new patch owns a mandatory double margin per original triangle, including
 * an area-zero sentinel. Its complete sizeof-based charge is reserved before the
 * scratch decision, so the additional charge can select uncached construction.
 * The array is allocated after scratch release and root-derived tolerance; any
 * attempted failure rejects atomically. Retained patches share their existing
 * immutable margins in this owner; clear/destruction release them. */
int gm_surface_replace(GmSurface *surface, GmMesh *const *meshes, uint32_t count);
/** Publish a geometry owner's next rendered set, optionally retaining retired
 * acceleration data for one subsequent selection. Only active patches can hit.
 * @param surface Surface owner. @param meshes New immutable meshes. @param count New mesh count.
 * @param keep NULL or one flag per previously active patch, in its committed order.
 * @param previous NULL or an old mesh per new slot with matching geographic layout.
 * A matching active tree provides a triangle partition; bounds and hits use the new mesh.
 * @return One on success; failure preserves both the active set and recent candidates.
 * @remarks Retained acceleration is limited to 8 MiB and fits inside the 64 MiB
 * surface budget. Its bytes are included in gm_surface_info. */
int gm_surface_replace_cached(GmSurface *surface, GmMesh *const *meshes, uint32_t count,
    const uint8_t *keep, GmMesh *const *previous);
/** Release inactive acceleration while preserving active hits and generation.
 * @param surface Surface owner or NULL. */
void gm_surface_forget_recent(GmSurface *surface);
/** Release the retained set. @param surface Owner or NULL. */
void gm_surface_clear(GmSurface *surface);
/** Release a surface and its retained meshes. @param surface Owner or NULL. */
void gm_surface_destroy(GmSurface *surface);
/** Observe the committed surface. @param surface Owner.
 * @return Borrowed double[5]: revision, mesh count, triangle count, acceleration
 * bytes (excluding the owner and shared mesh storage), maximum vertex radius. */
const double *gm_surface_info(const GmSurface *surface);
/** @param surface Owner or NULL. @return Stable owner identity, or zero for NULL. */
uint64_t gm_surface_identity(const GmSurface *surface);
/** Find the closest hit on actual rendered triangles, including their back faces.
 * @param surface Owner. @param origin Three world-space doubles.
 * @param direction Three finite doubles; normalized internally.
 * @param minimum Nonnegative minimum distance in metres.
 * @param maximum Finite maximum distance, at least minimum.
 * @param output Seven doubles: world xyz, distance, radial height, longitude, latitude.
 * @return One on a hit, zero without output writes for an invalid ray or no hit.
 * @remarks Patch boundaries admit a local float-precision distance tolerance;
 * the hit height still comes from the selected triangle plane. */
int gm_surface_intersect(const GmSurface *surface, const double *origin, const double *direction,
    double minimum, double maximum, double *output);
/** Scratch-output form of gm_surface_intersect.
 * @param surface Owner. @param origin World origin. @param direction Ray direction.
 * @param minimum Minimum metres. @param maximum Maximum metres.
 * @return Borrowed seven-double hit, invalidated by the next query, or NULL. */
const double *gm_surface_raycast(GmSurface *surface, const double *origin, const double *direction,
    double minimum, double maximum);
/** Intersect a radial ray with the rendered surface.
 * @param surface Owner. @param longitude Continuous degrees. @param latitude Degrees in [-90,90].
 * @return Borrowed seven-double hit, or NULL for an uncovered coordinate.
 * @remarks Uses the actual triangle plane rather than re-interpolating the DEM. */
const double *gm_surface_sample(GmSurface *surface, double longitude, double latitude);
/** Sample actual rendered triangles while retaining a caller-owned radial anchor.
 * @param surface Live surface, or NULL for no coverage.
 * @param longitude Continuous degrees. @param latitude Degrees in [-90,90].
 * @param cache Zero-initialized or previously used cache; NULL disables caching.
 * @return Borrowed seven-double hit in cache, or NULL on invalid/uncovered input.
 * @remarks Stationary anchors skip BVH traversal while the surface is unchanged,
 * or after one generation whose added/removed patch boxes miss the current ray.
 * Moving anchors validate the old triangle and search for closer competitors,
 * including other triangles of the same patch. Skipping multiple generations
 * causes a fresh search. Invalid coordinates leave the prior cache unchanged. */
const double *gm_surface_sample_cached(GmSurface *surface, double longitude, double latitude,
    GmSurfaceLocation *cache);
/** Refresh an unchanged-coordinate anchor after a local surface replacement.
 * @param surface Live surface, or NULL. @param cache Previously acquired anchor.
 * @return Zero when the anchor remains valid; one when sampling is required.
 * @remarks Zero updates generation, retained patch index and radial distance
 * without trigonometry or triangle traversal. One leaves the cache unchanged.
 * Missing/foreign anchors, NULL surfaces and skipped generations require sampling.
 * Added and removed world bounds include cached misses and possible occluders.
 * This bookkeeping does not increment sample reuse or search counters. */
int gm_surface_location_refresh(const GmSurface *surface, GmSurfaceLocation *cache);
/** @return Byte size for aligned, zero-initialized ABI cache allocation. */
uint32_t gm_surface_location_size(void);
/** Observe cache work without depending on its native layout.
 * @param cache Caller-owned cache. @param output Five doubles receiving hit,
 * searches, stationary reuses, moving-triangle reuses and competitor queries.
 * @remarks A moving-triangle reuse may perform BVH work; stationary reuse does not. */
void gm_surface_location_info(const GmSurfaceLocation *cache, double *output);
#endif
