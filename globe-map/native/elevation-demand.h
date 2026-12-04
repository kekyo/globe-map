// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_DEMAND_H
#define GLOBE_MAP_ELEVATION_DEMAND_H
#include "requests.h"
#include "terrain.h"

/** Fixed source settings for DEM demand; no sample or request ownership. */
typedef struct {
    GmTilingScheme scheme; /**< Web Mercator or equirectangular. */
    GmHeightLocation location; /**< Nodes or cell centers; selects the halo budget. */
    uint32_t tile_size; /**< Interior edge size, 2 through 1024. */
    uint32_t minimum; /**< Provider minimum zoom, at most maximum. */
    uint32_t maximum; /**< Provider maximum zoom, at most 22. */
    double bounds[4]; /**< Source coverage: west,north,east,south; may cross the dateline. */
} GmElevationDemandSettings;

/** One wanted DEM address, before acquisition-record ordering is applied. */
typedef struct {
    uint32_t z; /**< Requested zoom. */
    uint32_t x; /**< Requested column. */
    uint32_t y; /**< Requested row. */
    double bounds[4]; /**< Recomputed west,north,east,south, never borrowed input bounds. */
} GmElevationDemandTile;

/** Complete bounded wanted set, stored by value for native composition.
 * @remarks This is not a Wasm wire ABI. No field owns resources or heap storage.
 * All rows after count are zero. Existing acquisition records retain their own
 * surviving order; a wanted refresh does not reorder already-known records. */
typedef struct {
    uint32_t count; /**< Active rows, at most budget. */
    uint32_t budget; /**< min(64,floor(24 MiB / planned tile payload bytes)). */
    uint32_t limited; /**< Upstream limit or any whole-region coarsening/truncation. */
    uint32_t maximum_zoom; /**< Final cap used for all leaves, at least minimum. */
    GmElevationDemandTile tiles[64]; /**< Selection order, then minimum/parent/leaf; first occurrences only. */
} GmElevationDemand;

/** Demand preparation results; errors leave the destination byte-for-byte unchanged. */
enum {
    GM_ELEVATION_DEMAND_OK = 0, /**< A complete wanted set was published. */
    GM_ELEVATION_DEMAND_INVALID = -1 /**< Invalid settings, source rows, flags or destination. */
};

/** Build one bounded DEM wanted set without heap allocation or input mutation.
 * @param settings Borrowed validated source settings; copied before publication.
 * @param tiles Borrowed selected rows, or NULL only when count is zero. Their
 * finite geographic bounds are used for coverage filtering, including edge contact.
 * @param count Number of readable input rows; duplicate addresses are allowed.
 * @param limited Exactly zero or one from the upstream selection.
 * @param out Destination used only after every input is validated and preparation succeeds.
 * @return OK or INVALID; errors do not change out. Source pointers may alias out.
 * @remarks Rows must lie within the provider zoom/address range. Grid fields are ignored.
 * Sparse levels are minimum, max(minimum,leafZoom-1), leafZoom, with duplicates removed.
 * The entire region is coarsened until it fits; only minimum-zoom overflow keeps a prefix.
 * Mercator conversion preserves the legacy multiply/divide order. Transcendental
 * library rounding can differ from JavaScript; this does not relax sample validation. */
int gm_elevation_demand_prepare(const GmElevationDemandSettings *settings,
    const GmRequestsTile *tiles, uint32_t count, uint32_t limited, GmElevationDemand *out);

/** Read one committed native request selection directly, without JS tile export.
 * @param settings Settings matching the supplied DEM selection.
 * @param requests Borrowed owner, valid for this whole call; never retained or mutated.
 * @param id Registered display ID with a committed selection.
 * @param out Destination with the same publication guarantee as prepare.
 * @return OK or INVALID for an absent display or invalid input.
 * @remarks An empty registered display is accepted and keeps its limited flag.
 * Camera selection and acquisition ownership are separate subsequent operations. */
int gm_elevation_demand_from_requests(const GmElevationDemandSettings *settings,
    const GmRequests *requests, uint32_t id, GmElevationDemand *out);
#endif
