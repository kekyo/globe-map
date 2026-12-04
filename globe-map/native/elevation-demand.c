// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-demand.h"
#include <math.h>
#include <string.h>

static int valid_bounds(const double *bounds) {
    for (unsigned i = 0; i < 4; ++i) if (!isfinite(bounds[i])) return 0;
    return bounds[0] >= -180 && bounds[0] < 180 && bounds[2] > bounds[0] &&
        bounds[2] <= bounds[0] + 360 && bounds[1] > bounds[3] &&
        bounds[1] <= 90 && bounds[3] >= -90;
}

static int intersects(const double *tile, const double *coverage) {
    if (tile[1] <= coverage[3] || tile[3] >= coverage[1]) return 0;
    for (int turn = -360; turn <= 360; turn += 360)
        if (tile[0] + turn < coverage[2] && tile[2] + turn > coverage[0]) return 1;
    return 0;
}

static void tile_bounds(GmTilingScheme scheme, GmElevationDemandTile *tile) {
    double rows = (double)(1u << tile->z);
    double columns = rows * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    double north = tile->y / rows;
    double south = (tile->y + 1) / rows;
    tile->bounds[0] = tile->x / columns * 360 - 180;
    tile->bounds[2] = (tile->x + 1) / columns * 360 - 180;
    if (scheme == GM_EQUIRECTANGULAR) {
        tile->bounds[1] = 90 - 180 * north;
        tile->bounds[3] = 90 - 180 * south;
    } else {
        /* Preserve the legacy multiply/divide sequence. libm and JavaScript may
           round transcendentals differently; this function adds no edge tolerance.
           https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.atan */
        const double pi = 3.141592653589793;
        tile->bounds[1] = atan(sinh(pi * (1 - 2 * north))) * 180 / pi;
        tile->bounds[3] = atan(sinh(pi * (1 - 2 * south))) * 180 / pi;
    }
}

/* Return one only for a distinct row beyond the budget. A full set can still
   accept duplicate inputs; overflow must never masquerade as a complete plan. */
static int append(GmElevationDemand *candidate, GmTilingScheme scheme,
    uint32_t z, uint32_t x, uint32_t y) {
    for (uint32_t i = 0; i < candidate->count; ++i) {
        const GmElevationDemandTile *tile = candidate->tiles + i;
        if (tile->z == z && tile->x == x && tile->y == y) return 0;
    }
    if (candidate->count == candidate->budget) return 1;
    GmElevationDemandTile *tile = candidate->tiles + candidate->count++;
    tile->z = z; tile->x = x; tile->y = y;
    tile_bounds(scheme, tile);
    return 0;
}

int gm_elevation_demand_prepare(const GmElevationDemandSettings *settings,
    const GmRequestsTile *tiles, uint32_t count, uint32_t limited, GmElevationDemand *out) {
    if (!settings || !out || (count && !tiles) || limited > 1) return GM_ELEVATION_DEMAND_INVALID;
    const GmElevationDemandSettings source = *settings;
    if ((source.scheme != GM_WEB_MERCATOR && source.scheme != GM_EQUIRECTANGULAR) ||
        (source.location != GM_HEIGHT_NODES && source.location != GM_HEIGHT_CELL_CENTERS) ||
        source.tile_size < 2 || source.tile_size > 1024 || source.maximum > 22 ||
        source.minimum > source.maximum || !valid_bounds(source.bounds)) return GM_ELEVATION_DEMAND_INVALID;

    uint32_t maximum = source.minimum;
    /* Validate every row before coarsening, including rows outside coverage or
       after the retained minimum-zoom prefix. Invalid tails cannot be ignored. */
    for (uint32_t i = 0; i < count; ++i) {
        const GmRequestsTile *tile = tiles + i;
        if (tile->z < source.minimum || tile->z > source.maximum) return GM_ELEVATION_DEMAND_INVALID;
        uint32_t rows = 1u << tile->z;
        uint32_t columns = rows * (source.scheme == GM_EQUIRECTANGULAR ? 2u : 1u);
        if (tile->x >= columns || tile->y >= rows || !valid_bounds(tile->bounds))
            return GM_ELEVATION_DEMAND_INVALID;
        if (intersects(tile->bounds, source.bounds) && tile->z > maximum) maximum = tile->z;
    }
    uint32_t edge = source.tile_size + (source.location == GM_HEIGHT_CELL_CENTERS ? 4u : 0u);
    uint32_t budget = (24u * 1024u * 1024u) / (edge * edge * 5u);
    if (budget > 64) budget = 64;

    for (;;) {
        GmElevationDemand candidate;
        memset(&candidate, 0, sizeof candidate);
        candidate.budget = budget;
        candidate.maximum_zoom = maximum;
        candidate.limited = limited;
        int overflow = 0;
        for (uint32_t i = 0; i < count && !overflow; ++i) {
            const GmRequestsTile *tile = tiles + i;
            if (!intersects(tile->bounds, source.bounds)) continue;
            uint32_t leaf = tile->z < maximum ? tile->z : maximum;
            uint32_t levels[3] = {source.minimum, leaf > source.minimum ? leaf - 1 : source.minimum, leaf};
            for (unsigned level = 0; level < 3; ++level) {
                uint32_t z = levels[level];
                if (level && z == levels[level - 1]) continue;
                uint32_t factor = 1u << (tile->z - z);
                if (append(&candidate, source.scheme, z, tile->x / factor, tile->y / factor)) {
                    overflow = 1;
                    break;
                }
            }
        }
        if (!overflow || maximum == source.minimum) {
            if (overflow) candidate.limited = 1;
            memcpy(out, &candidate, sizeof candidate);
            return GM_ELEVATION_DEMAND_OK;
        }
        /* Revisit every selected leaf at the next cap. Only the provider's
           minimum zoom permits retaining the first budget rows of a larger set. */
        limited = 1;
        --maximum;
    }
}

int gm_elevation_demand_from_requests(const GmElevationDemandSettings *settings,
    const GmRequests *requests, uint32_t id, GmElevationDemand *out) {
    GmRequestsDisplay display;
    if (!gm_requests_display(requests, id, &display)) return GM_ELEVATION_DEMAND_INVALID;
    const double *info = gm_requests_slot_info(requests, id);
    if (!info) return GM_ELEVATION_DEMAND_INVALID;
    return gm_elevation_demand_prepare(settings, display.tiles, display.count, info[2] != 0, out);
}
