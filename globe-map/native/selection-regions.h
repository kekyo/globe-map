// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_SELECTION_REGIONS_H
#define GLOBE_MAP_SELECTION_REGIONS_H
#include "terrain.h"

// Camera-independent bounds for one equirectangular geometry owner. Zero keys
// are empty; no borrowed pointers survive a terrain replacement.
typedef struct {
    uint64_t key;
    GmTerrainRegion ground, lighting;
    int has_lighting;
} GmTileRegion;

#define GM_REGION_SLOTS 1024u
typedef struct {
    uint64_t identity;
    double revision;
    GmTileRegion slots[GM_REGION_SLOTS];
} GmSelectionRegions;

/** Select canonical ground geometry with an optional region cache.
 * @param camera Current view. @param dpr Pixel ratio. @param error Geometry tolerance.
 * @param density Tile density. @param previous Prior split addresses. @param count Number of splits.
 * @param height Constant shell height. @param terrain Active height data, also used for shell occlusion.
 * @param follows Whether the ground uses terrain. @param regions Optional cache for this terrain revision.
 * @return Owned selection or NULL on allocation failure. */
GmSelection *gm_select_geometry(GmCamera *camera, double dpr, double error, double density,
    const GmTile *previous, uint32_t count, double height, const GmTerrain *terrain,
    uint32_t follows, GmSelectionRegions *regions);
#endif
