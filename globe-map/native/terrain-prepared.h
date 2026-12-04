// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TERRAIN_PREPARED_H
#define GLOBE_MAP_TERRAIN_PREPARED_H
#include "elevation-tiles.h"

/** Independent, one-shot terrain candidate with native tile identities.
 * @remarks Owns cloned descriptors but shares their immutable sample payloads.
 * Source/datum/revision metadata and the historical next key stay with the caller. */
typedef struct GmTerrainPrepared GmTerrainPrepared;

/** Prepare a completed tile snapshot without exposing its rows to JavaScript.
 * @param tiles Completed snapshot, borrowed only for this call.
 * @param empty_bounds Geographic west,north,east,south degrees for an empty
 * snapshot. Required and validated only when tiles has zero rows; otherwise ignored.
 * @return Owned candidate, or NULL without changing tiles or any existing owner.
 * @remarks Clones each output descriptor once without copying/revalidating samples.
 * XYZ, parent rows and bounds stay native. The original Tiles can be destroyed
 * immediately. Empty Tiles prepare one missing coverage entry at level zero,
 * distinct from an empty terrain set or clear. The caller destroys every candidate,
 * including consumed candidates, with gm_terrain_prepared_destroy. */
GmTerrainPrepared *gm_terrain_prepared_create(GmElevationTiles *tiles, const double *empty_bounds);
/** @param original Unconsumed registered XYZ snapshot. @return Independently consumable descriptors, or NULL. */
GmTerrainPrepared *gm_terrain_prepared_clone(const GmTerrainPrepared *original);

/** Atomically adopt a prepared candidate using the last accepted logical identities.
 * @param terrain Destination owner. @param prepared Independent unconsumed candidate.
 * @param same_source Zero or one; only one reuses accepted XYZ/coverage keys.
 * @param retain_previous Zero or one; old grids survive only with same_source one.
 * @param next_key Historical next integer key, from 1 through 2^32 inclusive.
 * It must exceed every currently accepted key. The caller preserves the historical
 * high-water value across deleted keys/source changes and resets it only on clear.
 * @param minimum Guaranteed source minimum. @param maximum Guaranteed source maximum.
 * @param next_key_out Independent writable double, changed only on success.
 * @return One transfers all descriptors, consumes prepared and writes the next
 * key; zero preserves terrain, identities, journals, candidate and output value.
 * @remarks At 2^32, existing named keys can be reused but new identities fail.
 * Failed candidates remain retryable or can be destroyed. Source equality is
 * validated by the caller; full scene replacement uses a fresh terrain owner.
 * Existing strict bounds/level checks still apply when retaining old grids. */
int gm_terrain_prepared_apply(GmTerrain *terrain, GmTerrainPrepared *prepared,
    uint32_t same_source, uint32_t retain_previous, double next_key,
    double minimum, double maximum, double *next_key_out);

/** Borrow fixed preparation ownership and consumption metadata.
 * @param prepared Live candidate, or NULL.
 * @return Borrowed double[6], or NULL: entries,ownedGrids,ownedValidSamples,
 * ownedPayloadReferenceBytes,metadataBytes,consumed. Consumption keeps entries
 * and metadataBytes but zeros the three descriptor-ownership fields.
 * @remarks Payload reference bytes overlap shared Samples and terrain ownership;
 * metadataBytes are exclusive and included in elevation ownerBytes. Reacquire
 * views after heap growth. Reading allocates nothing and performs no sample work. */
const double *gm_terrain_prepared_info(const GmTerrainPrepared *prepared);

/** Release metadata and all untransferred descriptors.
 * @param prepared Owned candidate or NULL; a non-NULL pointer is destroyed once.
 * @remarks Destruction after consumption leaves the destination terrain alive. */
void gm_terrain_prepared_destroy(GmTerrainPrepared *prepared);
#endif
