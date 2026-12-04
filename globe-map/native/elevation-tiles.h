// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_TILES_H
#define GLOBE_MAP_ELEVATION_TILES_H
#include "elevation-samples.h"
#include "terrain.h"

/** Independent normalized XYZ snapshot, immutable after complete preparation.
 * @remarks Inputs stay retained for the snapshot's entire lifetime, including
 * after completion, so directional pointer identities cannot suffer address reuse.
 * Source/datum interpretation and acquisition remain the caller's responsibility. */
typedef struct GmElevationTiles GmElevationTiles;

/** Copy fixed metadata, retain inputs and clone reusable validated descriptors.
 * @param previous Completed snapshot borrowed only during this call, or NULL.
 * A different configuration is allowed but does not reuse descriptors.
 * @param width Common interior columns, 2 through 1024.
 * @param height Common interior rows, 2 through 1024.
 * @param scheme Web Mercator zero or equirectangular one.
 * @param location Nodes zero or cell centers one; input samples have no halo.
 * @param xyz Three uint32 values per row: zoom,x,y, with zoom at most 22.
 * @param bounds Four doubles per row: west,north,east,south. Copied bit-for-bit;
 * finite geographic bounds must satisfy the projection's existing latitude limit.
 * @param inputs Completed same-sized samples or NULL per row for unavailable data.
 * @param count Zero through 64 unique XYZ rows, in required output order. The three
 * input arrays may be NULL only when count is zero.
 * @return Owned pending snapshot, or NULL without changing previous/input ownership.
 * @remarks Planned output payloads, including NULL rows, must total at most 24 MiB.
 * This logical budget excludes metadata and simultaneous snapshots; it is not a
 * physical-memory ceiling. Nodes reuse only their center; cell centers compare
 * all nine directional input identities, including NULL and repeated identities.
 * Matching XYZ, configuration and central bounds bits are also required. Reuse
 * clones allocate a descriptor but neither copy nor validate its sample arrays.
 * No unfinished samples or grids are returned by this constructor. */
GmElevationTiles *gm_elevation_tiles_create(const GmElevationTiles *previous,
    uint32_t width, uint32_t height, GmTilingScheme scheme, GmHeightLocation location,
    const uint32_t *xyz, const double *bounds, GmElevationSamples *const *inputs,
    uint32_t count);

/** Prepare ordered entries, with bounded halo writes and at most one new grid validation.
 * @param owner Live snapshot, or NULL. @param max_samples Positive output-cell budget.
 * @return Zero pending, one complete, -3 latched preparation failure, or -4 for
 * NULL/zero budget without changing state. Completed snapshots keep returning one.
 * @remarks -3 includes descriptor validation, reference exhaustion and allocation
 * rejection, which the existing child constructors do not distinguish. Failure
 * is terminal; destroy and recreate the candidate to retry. Halo writes alone are
 * budgeted; a new descriptor performs the existing synchronous sample validation.
 * NULL/reused rows can advance without writes; nodes advance by grid validation.
 * Existing elevation work does not include these owner-local progress counters. */
int gm_elevation_tiles_step(GmElevationTiles *owner, uint32_t max_samples);

/** Borrow fixed settings, progress and ownership-reference metadata.
 * @param owner Live snapshot, or NULL. @return Borrowed double[20], or NULL:
 * width,height,scheme,location,count,preparedTiles,status,missingInputs,validInputs,
 * inputValidSamples,outputGrids,outputValidSamples,reusedGrids,descriptorValidations,
 * haloGrids,copiedInterior,copiedBoundary,logicalPayloadBytes,inputReferenceBytes,
 * metadataBytes. validInputs counts interiors with at least one valid sample.
 * @remarks Output counts include only rows finished by step. ReusedGrids counts
 * successful constructor clones, even before step; validations count attempted
 * new descriptor constructions. HaloGrids counts successfully created halo jobs.
 * Input reference bytes may overlap other inputs/outputs. Metadata bytes are this
 * owner's exclusive requested allocation, excluding child halo storage, samples
 * and descriptors. They are included in elevation ownerBytes; descriptors are
 * counted by height-grid memory. Getters allocate nothing and add no work.
 * Reacquire the view after mutation or Wasm memory growth. */
const double *gm_elevation_tiles_info(GmElevationTiles *owner);

/** Borrow metadata for one row, including pending progress.
 * @param owner Live snapshot, or NULL. @param index Zero-based input/output row.
 * @return Borrowed double[20], or NULL for an invalid row:
 * z,x,y,parentIndex,west,north,east,south,prepared,hasInput,inputValidCount,
 * hasOutput,outputValidCount,reused,halo,stride,rows,outputCount,minimum,maximum.
 * Parent is the nearest selected XYZ ancestor, including NULL-input rows, or -1.
 * @remarks hasOutput and output values are zero until this row is prepared.
 * Halo/stride/rows/outputCount describe planned geometry even for NULL rows.
 * Output validity includes the halo and differs from interior input validity.
 * This scratch is overwritten by the next tile_info call on the same owner;
 * copy fixed values or reacquire after mutation/memory growth. No payload is read. */
const double *gm_elevation_tiles_tile_info(GmElevationTiles *owner, uint32_t index);

/** Borrow completed output without adding a reference.
 * @param owner Completed snapshot, or NULL. @param index Output row.
 * @return Output samples or NULL for incomplete/failed owner, invalid row or
 * unavailable input. The descriptor retains the payload until owner destruction.
 * @remarks Do not release this borrowed reference. Call samples_retain explicitly
 * for independent ownership. Inputs have a separate full-snapshot lease; output
 * does not add a redundant lease beyond its descriptor. */
GmElevationSamples *gm_elevation_tiles_samples(const GmElevationTiles *owner, uint32_t index);

/** Clone a prepared descriptor for independent terrain ownership.
 * @param owner Completed snapshot, or NULL. @param index Output row.
 * @return Owned untransferred grid, or NULL for unavailable/invalid state or
 * reference/allocation rejection. Destroy or transfer each successful result.
 * @remarks Constant-time metadata copy; no sample validation or payload copy.
 * Rejection does not change the snapshot or any other clone. */
GmHeightGrid *gm_elevation_tiles_clone_grid(const GmElevationTiles *owner, uint32_t index);

/** Release inputs, descriptors, partial halo work and fixed metadata.
 * @param owner Owned snapshot or NULL; non-NULL pointers are destroyed once.
 * @remarks Independently cloned grids and other snapshots remain alive. */
void gm_elevation_tiles_destroy(GmElevationTiles *owner);
#endif
