#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "raster.h"

// Fixed topology oracle, independent of the production sorting/collection code.
// A z2 tile spans [1/4,1/2] vertically. Its grid3 already contains 3/8;
// four z4 neighbors contribute only 5/16 and 7/16 as additional cuts.
static const uint32_t expected_cuts[2] = {41943040u, 58720256u};

static void fixed_cuts(GmTilingScheme scheme, int dateline, int horizontal) {
    const uint32_t columns = scheme == GM_EQUIRECTANGULAR ? 32 : 16;
    GmTile original[7] = {{2, dateline ? 0u : 1u, 1}};
    uint32_t levels[7] = {3, 4, 4, 4, 4, 4, 4};
    for (uint32_t i = 0; i < 4; ++i)
        original[i + 1] = (GmTile){4, dateline ? columns - 1 : 8, 4 + i};
    // Both distant tiles share the tested axis but lie outside the coarse edge.
    original[5] = (GmTile){4, dateline ? columns - 1 : 8, 0};
    original[6] = (GmTile){4, dateline ? columns - 1 : 8, 12};
    if (horizontal) for (uint32_t i = 0; i < 7; ++i) {
        uint32_t x = original[i].x;
        original[i].x = original[i].y; original[i].y = x;
    }
    const uint32_t orders[3][7] = {
        {0, 1, 2, 3, 4, 5, 6},
        {6, 5, 4, 3, 2, 1, 0},
        {3, 0, 6, 1, 5, 4, 2},
    };
    for (uint32_t order = 0; order < 3; ++order) {
        GmTile tiles[7], saved[7]; uint32_t grids[7], saved_grids[7], coarse = 7;
        for (uint32_t i = 0; i < 7; ++i) {
            uint32_t source = orders[order][i];
            tiles[i] = original[source]; grids[i] = levels[source];
            if (source == 0) coarse = i;
        }
        memcpy(saved, tiles, sizeof(tiles)); memcpy(saved_grids, grids, sizeof(grids));
        GmEdges *edges = gm_edges_create_levels(scheme, tiles, 7, grids);
        assert(edges && edges->count == 7 && coarse < 7);
        // Public side order is west, south, east, north. Every other side is
        // empty. Adjacent fine tiles duplicate their common endpoints, which
        // must not duplicate cuts or add the existing 3/8 grid point.
        uint32_t side = dateline ? 0 : horizontal ? 1 : 2;
        uint32_t boundary = coarse * 4 + side;
        for (uint32_t i = 0; i <= 28; ++i)
            assert(edges->offsets[i] == (i > boundary ? 2u : 0u));
        assert(edges->cuts[0] == expected_cuts[0] && edges->cuts[1] == expected_cuts[1]);
        assert(!memcmp(saved, tiles, sizeof(tiles)) && !memcmp(saved_grids, grids, sizeof(grids)));
        gm_edges_destroy(edges);
    }
}

static void ordinary(void) {
    for (int scheme = 0; scheme < 2; ++scheme)
        for (int horizontal = 0; horizontal < 2; ++horizontal)
            fixed_cuts(scheme ? GM_EQUIRECTANGULAR : GM_WEB_MERCATOR, 0, horizontal);
}

static void dateline(void) {
    fixed_cuts(GM_WEB_MERCATOR, 1, 0);
    fixed_cuts(GM_EQUIRECTANGULAR, 1, 0);
}

static void no_cuts(GmEdges *edges, uint32_t count) {
    assert(edges && edges->count == count);
    for (uint32_t i = 0; i <= count * 4; ++i) assert(edges->offsets[i] == 0);
    gm_edges_destroy(edges);
}

static void boundaries(void) {
    for (int projection = 0; projection < 2; ++projection) {
        GmTilingScheme scheme = projection ? GM_EQUIRECTANGULAR : GM_WEB_MERCATOR;
        no_cuts(gm_edges_create_levels(scheme, NULL, 0, NULL), 0);
        no_cuts(gm_edges_create(scheme, NULL, 0, 0), 0);
        GmTile tile = {22, (1u << 22) * (projection ? 2u : 1u) - 1, (1u << 22) - 1};
        uint32_t grid = 27;
        no_cuts(gm_edges_create_levels(scheme, &tile, 1, &grid), 1);
        assert(!gm_edges_create_levels(scheme, NULL, 1, &grid));
        assert(!gm_edges_create_levels(scheme, &tile, 1, NULL));
        ++tile.x; assert(!gm_edges_create_levels(scheme, &tile, 1, &grid)); --tile.x;
        ++tile.y; assert(!gm_edges_create_levels(scheme, &tile, 1, &grid)); --tile.y;
        grid = 28; assert(!gm_edges_create_levels(scheme, &tile, 1, &grid));
        grid = 0; no_cuts(gm_edges_create_levels(scheme, &tile, 1, &grid), 1);
        tile = (GmTile){23, 0, 0}; grid = 23;
        assert(!gm_edges_create_levels(scheme, &tile, 1, &grid));
        tile = (GmTile){19, 0, 0}; grid = 27;
        no_cuts(gm_edges_create_levels(scheme, &tile, 1, &grid), 1);
        tile.z = 18; assert(!gm_edges_create_levels(scheme, &tile, 1, &grid));

        GmTile tiles[257]; uint32_t grids[257];
        for (uint32_t i = 0; i < 257; ++i) {
            tiles[i] = (GmTile){4, i % 16, (i / 16) % 16}; grids[i] = 4;
        }
        no_cuts(gm_edges_create_levels(scheme, tiles, 256, grids), 256);
        assert(!gm_edges_create_levels(scheme, tiles, 257, grids));
    }
    assert(!gm_edges_create_levels((GmTilingScheme)-1, NULL, 0, NULL));
    gm_edges_destroy(NULL);
}

static void capacity(void) {
    for (int projection = 0; projection < 2; ++projection) {
        GmTilingScheme scheme = projection ? GM_EQUIRECTANGULAR : GM_WEB_MERCATOR;
        GmTile large[2] = {{19, 0, 0}, {19, 1, 0}};
        uint32_t large_grids[2] = {27, 27};
        // Each 256-segment tile needs 131585 regular/fan vertices: two exceed
        // the unchanged 262144 frame budget even before additional cuts.
        assert(!gm_edges_create_levels(scheme, large, 2, large_grids));

        GmTile tiles[18];
        uint32_t grids[18] = {12, 11, 11, 11, 10, 10, 10, 9, 9, 9, 7, 4, 4, 4, 4, 4, 4, 4};
        for (uint32_t i = 0; i < 18; ++i)
            tiles[i] = (GmTile){4, 2 * (i % 8), 2 * (i / 8)};
        // Disjoint tiles: 131585 + 3*33025 + 3*8321 + 3*2113 + 145 + 7*5
        // = 262142 vertices, with no cuts, just below the existing limit.
        no_cuts(gm_edges_create_levels(scheme, tiles, 18, grids), 18);
        // Move one coarse tile beside the eight-segment tile at (4,2).
        // Seven interior points are required: 262142+7=262149 must be refused.
        tiles[17] = (GmTile){4, 5, 2};
        assert(!gm_edges_create_levels(scheme, tiles, 18, grids));
    }
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "ordinary")) ordinary();
    else if (!strcmp(argv[1], "dateline")) dateline();
    else if (!strcmp(argv[1], "boundaries")) boundaries();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else assert(0);
    puts("ok");
    return 0;
}
