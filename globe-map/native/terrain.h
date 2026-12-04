// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TERRAIN_H
#define GLOBE_MAP_TERRAIN_H
#include "raster.h"
#include "elevation-samples.h"

/** Immutable geographic grid; ownership transfers on successful replacement.
 * Payloads are either independently copied or retained completed samples. */
typedef struct GmHeightGrid GmHeightGrid;

/** Enable optional work counters shared by terrain owners in this module.
 * @param enabled Zero disables observation; nonzero enables it without reset.
 * @return Borrowed double[5]: full samples, status-only queries, collection
 * entries inspected for coverage, node-gradient evaluations, and correction
 * definition cells compared (including the first differing cell).
 * @remarks Disabled initially. A full sample counts each gm_terrain_sample call,
 * including batch elements and inactive owners. Entry visits count the initial
 * coverage scan, not parent-key lookup. Each gradient axis is one evaluation.
 * Same-grid/shared-payload and metadata shortcuts inspect zero definition cells.
 * Counters survive owner destruction; reacquire JS views after memory growth. */
const double *gm_terrain_observe(int enabled);

/** Observe region-bound work and auxiliary ownership peaks in this heap.
 * @param enabled Negative reads only; zero disables observation; positive enables it.
 * @return Borrowed double[7]: builtSamples,completedSummaries,querySamples,
 * queryBlocks,allocationAttempts,retains,releases. Node counts are loop
 * iterations, not individual neighboring loads. Retains include initial leases;
 * failed allocation attempts and rollback work count while enabled.
 * @remarks Initially disabled. Enabling from disabled starts a peak interval at
 * current auxiliary ownership; repeated enable preserves it. Work is cumulative
 * and survives owner destruction. Reading does not allocate or toggle observation.
 * Reacquire JS views after memory growth. */
const double *gm_terrain_summary_observe(int enabled);
/** Read the disjoint physical ownership of region summaries.
 * @return Borrowed double[5]: summaries,summaryReferences,referenceBytes,
 * currentBytes,peakBytes. Reference bytes charge each descriptor lease and are
 * not additive with the unique physical current bytes.
 * @remarks Current ownership includes unpublished candidates and stays accurate
 * while observation is disabled. Peak is the simultaneous current-byte maximum
 * in the observation interval and remains after destruction or disabling.
 * Excludes samples, grid descriptors, terrain owners, allocator overhead and
 * Wasm capacity. Reading allocates nothing and does not change work counters. */
const double *gm_terrain_summary_memory(void);
/** Restart the auxiliary peak at current ownership without changing observation
 * mode or cumulative work. */
void gm_terrain_summary_reset_peaks(void);

/** Sample registration inside the geographic coverage rectangle. */
typedef enum {
    GM_HEIGHT_NODES = 0, /**< Bounds coincide with the outer sample nodes. */
    GM_HEIGHT_CELL_CENTERS = 1 /**< Bounds coincide with the outer cell edges. */
} GmHeightLocation;

/** Why a sampled height is or is not a measurement. */
typedef enum {
    GM_HEIGHT_BASE = 0, /**< No active grid; use the reference sphere. */
    GM_HEIGHT_VALID = 1, /**< All nonzero-weight bilinear contributors are valid. */
    GM_HEIGHT_NO_DATA = 2, /**< At least one required contributor is masked. */
    GM_HEIGHT_OUTSIDE = 3, /**< Outside the original coverage, excluding halo. */
    GM_HEIGHT_PREVIOUS = 4, /**< Previous valid grid for the same logical entry. */
    GM_HEIGHT_PARENT = 5, /**< A current parent grid supplied the height. */
    GM_HEIGHT_PARENT_PREVIOUS = 6 /**< A parent's previous grid supplied the height. */
} GmHeightStatus;

/** Native height and continuous lighting gradient, without a heap allocation. */
typedef struct {
    double height; /**< Metres, or zero for every unavailable status. */
    double longitude_gradient; /**< Interpolated lighting slope in metres per longitude radian. */
    double latitude_gradient; /**< Interpolated lighting slope in metres per latitude radian. */
    GmHeightStatus status; /**< Measurement/fallback distinction. */
} GmTerrainSample;

/** Raw construction result written to caller-owned scratch. */
typedef enum {
    GM_HEIGHT_GRID_CREATED = 0, /**< Construction succeeded. */
    GM_HEIGHT_GRID_SAMPLE_INVALID = 1, /**< Invalid mask or valid sample radius/value. */
    GM_HEIGHT_GRID_REJECTED = 2 /**< Other geometry, derivative or allocation rejection. */
} GmHeightGridCreateStatus;

/** Validate and copy a normalized grid. No inputs are retained or transferred.
 * @param width Interior columns; at least two for nodes, one for cell centers.
 * @param height Interior rows; at least two for nodes, one for cell centers.
 * @param scheme Grid axes: 0 Web Mercator, 1 equirectangular.
 * @param location Sample registration: 0 nodes, 1 cell centers.
 * @param halo Zero, one or two samples surrounding each interior edge.
 * @param bounds Four doubles [west,north,east,south] in degrees. West is in
 * [-180,180); west < east <= west+360 permits a continuous dateline region.
 * @param values North-to-south row-major metres, including halo, already in the scene datum.
 * @param mask One byte per value, exactly 0 or 1. Masked values may be non-finite.
 * @param count Exactly (width+2*halo)*(height+2*halo).
 * @param status Optional caller-owned uint32_t output, or explicit NULL. Written
 * on every return; never retained or shared with another invocation. A sample
 * rejection preserves the former JS RangeError category without a second scan.
 * @return Owned candidate or NULL. Free untransferred candidates with gm_height_grid_destroy().
 * @remarks Node bounds are sample positions; cell bounds are cell edges. Without
 * halo, cell-center edge half-cells clamp to the nearest sample. Halo supplies
 * interpolation/gradient neighbors, never additional geographic coverage.
 * Cell centers need one halo sample for height interpolation and two for matching
 * central-difference lighting gradients at shared tile edges.
 * Interior width*height is limited to 1,048,576; stored count is limited to
 * 1,056,784, permitting a 1024-square interior with two halo samples on each edge.
 * Valid values must produce a positive representable drawing radius.
 * Nonuniform or missing grids with more than 4,096 stored samples also own an
 * immutable local summary. Its allocation failure rejects the entire candidate;
 * its full byte size is included in terrain collection admission. */
GmHeightGrid *gm_height_grid_create(uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds,
    const float *values, const uint8_t *mask, uint32_t count, uint32_t *status);
/** Copy fixed descriptor metadata without reading samples or allocating.
 * @param grid Live descriptor. @param output Caller-owned double[6].
 * @return One on success, zero for NULL input/output without writing output.
 * @remarks Output is validCount, nativeMinimum, nativeMaximum, admissionMinimum,
 * admissionMaximum, logicalAllocatedBytes. Admission zero ties follow JS
 * Math.min/max; native extrema remain unchanged. All-missing extrema are +0.
 * Logical bytes include the full descriptor, payload and auxiliary summary,
 * even if physically shared. Each call writes only its own output, which the
 * caller must keep separate from grid/payload storage and reacquire after growth. */
int gm_height_grid_info(const GmHeightGrid *grid, double *output);
/** Validate a geographic descriptor while sharing completed immutable samples.
 * @param samples Completed samples; retained once on success, never transferred.
 * @param width Interior columns. @param height Interior rows.
 * @param scheme Grid axes: 0 Web Mercator, 1 equirectangular.
 * @param location Sample registration: 0 nodes, 1 cell centers.
 * @param halo Zero, one or two surrounding samples on each edge.
 * @param bounds Four doubles [west,north,east,south] in degrees.
 * @return Owned untransferred descriptor, or NULL without changing existing ownership.
 * @remarks Applies every validation of gm_height_grid_create. Stored sample width
 * and height must equal width+2*halo and height+2*halo, respectively. The descriptor
 * and any required summary are allocated; sample arrays are never copied or
 * modified. Separately created descriptors build independent summaries. */
GmHeightGrid *gm_height_grid_from_samples(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds);
/** Clone a shared descriptor in constant time without scanning its payload.
 * @param grid Live descriptor created from samples, whether transferred or not.
 * @return Independent untransferred descriptor retaining the same samples once,
 * or NULL for NULL, a legacy copied grid, reference exhaustion or allocation failure.
 * @remarks Copies validated geographic metadata and derived bounds/slopes and
 * retains the same immutable local summary without rebuilding it. Neither
 * the original descriptor nor its terrain is retained; either may be destroyed first. */
GmHeightGrid *gm_height_grid_clone_shared(const GmHeightGrid *grid);
/** @param grid Immutable registered grid. @return A fresh descriptor sharing its samples and summary, or NULL. */
GmHeightGrid *gm_height_grid_clone_registered(GmHeightGrid *grid);
/** Read current grid ownership, including untransferred and partially allocated candidates.
 * @return Borrowed double[4]: descriptors,descriptorBytes,ownedPayloadBytes,
 * sharedPayloadReferenceBytes. No allocation or work observation is performed.
 * @remarks The first two byte fields are exclusive physical requested storage.
 * Shared reference bytes overlap gm_elevation_memory payloads and must not be
 * added to physical ownership. A descriptor counts once even when terrain's
 * previous-grid bookkeeping temporarily retains it twice. Fixed terrain owners,
 * entry arrays, auxiliary summaries, allocator overhead and Wasm capacity are
 * outside this scope. Summaries have their own gm_terrain_summary_memory counters. */
const double *gm_height_grid_memory(void);
/** Release an untransferred candidate. @param grid Candidate or NULL.
 * @remarks A transferred grid remains owned by its terrain and is not freed here. */
void gm_height_grid_destroy(GmHeightGrid *grid);
/** Create an empty terrain owner. @return Owned terrain or NULL. */
GmTerrain *gm_terrain_create(void);
/** Read an owner identity independent of allocation address reuse.
 * @param terrain Live owner or NULL. @return Nonzero stable identity, or zero.
 * @remarks Identity exhaustion makes subsequent terrain creation fail. */
uint64_t gm_terrain_identity(const GmTerrain *terrain);
/** Compare complete definitions of two independently owned correction grids.
 * @param a First live terrain with exactly one current grid and no previous grid.
 * @param b Second live terrain with the same single-current-grid requirement.
 * @return One when equal, zero when different, or -1 for NULL/empty/collection/
 * previous-grid inputs. Even same-pointer inputs must have the required shape.
 * @remarks Compares dimensions, halo, projection, sample location and numeric
 * bounds (positive/negative zero bounds are equal). Every mask and Float32 cell
 * participates, including masked cells. Values follow Object.is: signed zero
 * differs and all NaN encodings are equal. Identical grid/Samples with matching
 * metadata skip payload inspection; otherwise comparison stops at the first
 * differing cell. Ignores owner identity, runtime revisions and entry keys.
 * Performs no allocation, retain, release, sampling or mutation. Both owners
 * must stay alive throughout the call. This is not rendered-surface equality. */
int gm_terrain_correction_equal(const GmTerrain *a, const GmTerrain *b);
/** Atomically replace a grid. @param terrain Owner. @param grid Untransferred candidate.
 * @return One on success, transferring grid ownership and releasing the previous
 * grid; zero leaves both ownership and the current revision unchanged. */
int gm_terrain_replace(GmTerrain *terrain, GmHeightGrid *grid);
/** Native hierarchy input, independent of the Wasm32 wire representation.
 * @remarks The structure and its bounds are borrowed only during replacement.
 * A successful replacement transfers each non-NULL grid, not this structure. */
typedef struct {
    uint32_t key; /**< Stable nonzero entry identity. */
    uint32_t parent; /**< Parent key, or zero for a root. */
    uint32_t level; /**< Hierarchy level from zero through 27. */
    GmHeightGrid *grid; /**< Untransferred candidate, or NULL for unavailable data. */
    double bounds[4]; /**< Geographic west,north,east,south degrees, including missing entries. */
} GmTerrainInput;
/** Atomically replace a hierarchy using native-width grid pointers.
 * @param terrain Owner. @param inputs Borrowed entries; NULL only for an empty set.
 * @param count Entry count, at most 256. @param retain_previous Zero or one.
 * @param minimum Guaranteed source minimum, covering current and retained samples.
 * @param maximum Guaranteed source maximum, covering current and retained samples.
 * @return One transfers every candidate and increments revision; zero preserves
 * every candidate, the current terrain, and its change journals.
 * @remarks Uses the same hierarchy, exact bounds, previous-grid and 64 MiB
 * validation as gm_terrain_replace_set. Does not copy or revalidate sample arrays.
 * Datum/source identity is validated by the caller. This is a native C input,
 * not a stable serialized layout or a JavaScript collection transport. */
int gm_terrain_replace_entries(GmTerrain *terrain, const GmTerrainInput *inputs,
    uint32_t count, uint32_t retain_previous, double minimum, double maximum);
/** Optional logical identity shared by explicit inputs and native tile snapshots. */
typedef enum {
    GM_TERRAIN_ID_NONE = 0, /**< Unnamed native entry; arbitrary public IDs stay with their caller. */
    GM_TERRAIN_ID_XYZ = 1, /**< Exact canonical z/x/y identity, independent of projection and level. */
    GM_TERRAIN_ID_COVERAGE = 2 /**< Exact public ID "coverage", including an empty tile source. */
} GmTerrainIdKind;
/** Find a key in the last accepted terrain without allocation or mutation.
 * @param terrain Live owner, or NULL. @param kind XYZ or coverage identity kind.
 * @param z Zoom, zero through 22 for XYZ; zero for coverage.
 * @param x Column below 2^(z+1) for XYZ; zero for coverage.
 * @param y Row below 2^z for XYZ; zero for coverage.
 * @return The stable nonzero key, or zero for a missing/invalid identity.
 * @remarks The caller checks source identity before reusing a key. These bounds
 * cover both tile projections; they do not validate the entry's geographic bounds
 * or level. Unnamed replacements and clear discard the previous identity map. */
uint32_t gm_terrain_entry_key(const GmTerrain *terrain, uint32_t kind,
    uint32_t z, uint32_t x, uint32_t y);
/** Replace native inputs and their logical identities in one atomic operation.
 * @param terrain Owner. @param inputs Borrowed native entries.
 * @param identities Four uint32 values per row: kind,z,x,y. Required for nonempty
 * sets. NONE and COVERAGE require three zeros; XYZ follows gm_terrain_entry_key.
 * @param count At most 256. @param retain_previous Zero or one.
 * @param minimum Guaranteed source minimum. @param maximum Guaranteed source maximum.
 * @return One transfers every grid and publishes the identities; zero preserves
 * both inputs and all previous terrain state, including its identity map.
 * @remarks Applies gm_terrain_replace_entries validation and rejects duplicate
 * named identities. Unnamed entries may repeat their all-zero identity. Identity
 * storage is part of the entry bytes charged to the existing 64 MiB limit. */
int gm_terrain_replace_identified_entries(GmTerrain *terrain, const GmTerrainInput *inputs,
    const uint32_t *identities, uint32_t count, uint32_t retain_previous,
    double minimum, double maximum);
/** Replace Wasm32 wire entries and logical identities atomically.
 * @param terrain Owner. @param records Four words per entry as in gm_terrain_replace_set.
 * @param bounds Four geographic doubles per entry.
 * @param identities Four words per entry as in gm_terrain_replace_identified_entries.
 * @param count At most 256. @param retain_previous Zero or one.
 * @param minimum Guaranteed source minimum. @param maximum Guaranteed source maximum.
 * @return One transfers every candidate; zero leaves all inputs and terrain state unchanged.
 * @remarks The identity array contains no pointers and is portable on native hosts;
 * nonzero grid words in records remain Wasm32 pointers. */
int gm_terrain_replace_identified_set(GmTerrain *terrain, const uint32_t *records,
    const double *bounds, const uint32_t *identities, uint32_t count,
    uint32_t retain_previous, double minimum, double maximum);
/** Atomically replace a bounded hierarchy of grids in one vertical reference.
 * @param terrain Owner. @param records Four uint32 values per entry: stable nonzero
 * key, parent key (zero for a root), level [0,27], Wasm32 untransferred grid pointer or zero.
 * @param bounds Four doubles per entry [west,north,east,south], including missing entries.
 * @param count Entry count, at most 256. @param retain_previous Zero or one.
 * @param minimum Guaranteed source minimum, covering current and retained samples.
 * @param maximum Guaranteed source maximum, covering current and retained samples.
 * @return One transfers every candidate and increments revision; zero preserves all ownership/state.
 * @remarks One prior grid with valid samples is retained per surviving key. Missing
 * updates preserve that prior grid; partial NoData never searches older generations.
 * Retained keys must preserve bounds and level. Parent levels strictly decrease,
 * parent bounds contain children, and overlapping unrelated entries are rejected.
 * Total owned grid/entry bytes are bounded to 64 MiB. Datum/source identity is validated by the caller.
 * Native callers with wider pointers use gm_terrain_replace_entries instead. */
int gm_terrain_replace_set(GmTerrain *terrain, const uint32_t *records, const double *bounds,
    uint32_t count, uint32_t retain_previous, double minimum, double maximum);
/** Release the active grid and increment revision if active. @param terrain Owner or NULL. */
void gm_terrain_clear(GmTerrain *terrain);
/** Release a terrain and its grid. @param terrain Owner or NULL. */
void gm_terrain_destroy(GmTerrain *terrain);
/** Observe allocation and sample bounds. @param terrain Owner.
 * @return Borrowed double[10]: revision, active, minimum, maximum, valid count,
 * logical grid/entry bytes (descriptor plus payload per grid reference; excludes
 * the fixed terrain owner). Shared payloads remain charged to each descriptor,
 * so this amount is not a physical allocation total.
 * The final four values are entry count, retained previous-grid count, guaranteed
 * minimum including the zero fallback, and guaranteed maximum including zero.
 * Min/max include valid halo samples; both are zero without valid samples.
 * The pointer remains valid until terrain destruction; values change on replacement/clear. */
const double *gm_terrain_info(const GmTerrain *terrain);
/** Conservatively detect rendered-height or lighting changes in a closed region.
 * @param terrain Owner. @param since Native terrain revision previously evaluated.
 * @param bounds Four doubles [west,north,east,south]; zero-width point queries are valid.
 * @return Zero when no relevant surface changed, one otherwise, including invalid input.
 * @remarks Tracks at most 512 changed rectangles across successful revisions, using
 * about 20 KiB in the fixed terrain owner. Evicted history conservatively changes
 * every region. Identical current/retained contents do not invalidate geometry;
 * metadata provenance may still change. Longitude wraps, and touching edges count.
 * Full scene/datum owner replacement must be distinguished by the caller. */
int gm_terrain_region_changed(const GmTerrain *terrain, double since, const double *bounds);
/** Conservatively detect measurement-status changes in a closed region.
 * @param terrain Owner. @param since Native revision last evaluated.
 * @param bounds Four doubles [west,north,east,south]; point bounds are valid.
 * @return Zero when status is reusable, one for changes or invalid inputs.
 * @remarks Independently tracks 512 rectangles (about 20 KiB) for masks,
 * coverage, hierarchy and current/previous provenance. Values alone do not
 * change status. Evicted history conservatively invalidates every region.
 * The caller must separately compare gm_terrain_identity for owner changes. */
int gm_terrain_status_region_changed(const GmTerrain *terrain, double since, const double *bounds);
/** Conservative local envelope for terrain selection and approximation error. */
typedef struct {
    double minimum; /**< Minimum radius offset, including the zero fallback. */
    double maximum; /**< Maximum radius offset, including unknown-source guarantees. */
    double longitude_slope; /**< Maximum absolute height change per longitude radian. */
    double latitude_slope; /**< Maximum absolute height change per latitude radian. */
    double discontinuity; /**< Unresolved boundary/NoData height error that cannot safely shrink. */
} GmTerrainRegion;
/** Describe all possible surfaces within a geographic rectangle.
 * @param terrain Owner or NULL. @param bounds [west,north,east,south] degrees.
 * @return Conservative bounds and a Lipschitz residual bound; unknown data uses source guarantees.
 * @remarks Coverage transitions and discontinuous full-longitude endpoints use
 * the combined height span, including current/previous grids, parents and zero.
 * A full-longitude grid can cover a region without having continuous heights
 * across its geographic seam. Shared immutable summaries cover complete local
 * blocks and exact constant fragments. Other partial support is scanned up to
 * 4,096 stored nodes per grid. Larger boundaries use only their touched blocks
 * conservatively, potentially extending the envelope by up to 32 nodes at each
 * edge. Queries allocate no heap storage. */
GmTerrainRegion gm_terrain_region(const GmTerrain *terrain, const double *bounds);
/** Bound the heights currently available for drawing within a geographic rectangle.
 * @param terrain Owner or NULL. @param bounds [west,north,east,south] in degrees.
 * @return Envelope of resident grids, their fallbacks and the base sphere.
 * @remarks Source tile demand is re-evaluated when a new terrain revision becomes visible. */
GmTerrainRegion gm_terrain_resident_region(const GmTerrain *terrain, const double *bounds);
/** Bound the stored heights contributing to local lighting gradients.
 * @param terrain Owner or NULL. @param bounds [west,north,east,south] degrees.
 * @return Conservative envelope including each interpolated node's neighbors.
 * @remarks Expands stored support by one node per axis after resolving coverage
 * and periodic coordinates. Uses the same bounded, allocation-free queries as
 * gm_terrain_region. This envelope guides subdivision only; use gm_terrain_region
 * for the actual height range and visibility bounds. Sampling is unchanged. */
GmTerrainRegion gm_terrain_lighting_region(const GmTerrain *terrain, const double *bounds);
/** Sample a finite geographic point. @param terrain Owner or NULL for the base sphere.
 * @param longitude Degrees, periodic. @param latitude Degrees in [-90,90].
 * @return Height and lighting gradient. Unavailable values fall back to zero with their status retained.
 * @remarks Nonzero-weight masked contributors invalidate the height; remaining
 * weights are never renormalized. Lighting gradients use bilinearly interpolated
 * node-centered differences: central with two valid neighbors, one-sided with
 * one, and zero with neither. Halo neighbors are included. These smooth lighting
 * across cell boundaries without changing height interpolation or validity. */
GmTerrainSample gm_terrain_sample(const GmTerrain *terrain, double longitude, double latitude);
/** Scratch for sampling one mesh against immutable grids. Zero-initialize before use. */
typedef struct {
    const GmHeightGrid *row_grid; /**< Grid of the last projected latitude. */
    double latitude, y, scale; /**< Latitude, fractional row and angular derivative. */
    struct {
        const GmHeightGrid *grid; /**< Identity of the immutable node source. */
        uint32_t index; /**< Physical node index, including halo. */
        double dx, dy; /**< Finite differences along the column and row. */
    } nodes[16];
} GmTerrainSampleCache;
/** Sample the same surface as gm_terrain_sample while building mesh vertices.
 * @param terrain Borrowed terrain. @param longitude Periodic degrees. @param latitude Degrees.
 * @param cache Borrowed scratch, valid only until a terrain change or grid release.
 * @return Height, gradients and provenance evaluated at the requested coordinates. */
GmTerrainSample gm_terrain_sample_cached(const GmTerrain *terrain, double longitude, double latitude,
    GmTerrainSampleCache *cache);
/** Query measurement provenance without evaluating height or lighting gradients.
 * @param terrain Owner or NULL for the base sphere. @param longitude Periodic degrees.
 * @param latitude Degrees in [-90,90]. @return The same status as gm_terrain_sample.
 * @remarks Coverage, nonzero-weight masks and fallback order are shared with
 * full sampling; halo samples never extend geographic coverage. */
GmHeightStatus gm_terrain_status(const GmTerrain *terrain, double longitude, double latitude);
/** Sample a batch without allocating or publishing partial results on invalid input.
 * @param terrain Owner or NULL. @param coordinates Longitude[] then latitude[] doubles.
 * @param count Point count. @param heights Output count doubles. @param statuses Output count bytes.
 * @return One on success, zero if any coordinate is non-finite/outside latitude range
 * or a required pointer is NULL. Empty batches succeed. Output must not overlap input. */
int gm_terrain_sample_many(const GmTerrain *terrain, const double *coordinates, uint32_t count,
    double *heights, uint8_t *statuses);
#endif
