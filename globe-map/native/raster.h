// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_RASTER_H
#define GLOBE_MAP_RASTER_H
#include "core.h"
#include "layout.h"
#include <stdint.h>

/** Immutable grid owner sampled during mesh construction, never retained by meshes. */
typedef struct GmTerrain GmTerrain;

/** Tile selection modes for cartography with a zoom-dependent feature inventory. */
enum {
    GM_CARTOGRAPHIC_SURFACE = 3, /**< Follow the sphere or locally resident terrain. */
    GM_CARTOGRAPHIC_SHELL = 4 /**< Follow a shell at a constant height. */
};

/** Integer XYZ address. */
typedef struct {
    uint32_t z; /**< Zoom level. */
    uint32_t x; /**< Horizontal address. */
    uint32_t y; /**< Vertical address. */
} GmTile;

/** Bounded tile selection. Owned by the caller and released with free(). */
typedef struct {
    uint32_t count; /**< Number of selected tiles. */
    uint32_t grid; /**< Shared dyadic grid zoom. */
    uint32_t limited; /**< Whether geometry quality was relaxed. */
    uint32_t split_count; /**< Number of split addresses. */
    GmTile tiles[256]; /**< Visible leaves, ordered by screen footprint. */
    GmTile splits[5632]; /**< Split addresses for hysteresis. */
    uint32_t grids[256]; /**< Per-leaf dyadic grid levels, in the same order as tiles. */
} GmSelection;

/** Boundary connectivity, owned until gm_edges_destroy(). */
typedef struct {
    uint32_t count; /**< Tile count. */
    uint32_t *offsets; /**< 4*count+1 offsets into cuts. Sides: west, south, east, north. */
    uint32_t *cuts; /**< Sorted global dyadic positions in units of 2^-27. */
} GmEdges;

/** Tile-relative mesh. Owned until gm_mesh_destroy(). */
typedef struct {
    double origin[3]; /**< World origin in double precision. */
    uint32_t count; /**< Vertex count and plane capacity. */
    uint32_t index_count; /**< Triangle index count. */
    float *vertices; /**< Fourteen planes: relative x,y,z, u,v, world normals nx,ny,nz,
        then world high x,y,z and low x,y,z. High is Float32(world); low is
        Float32(world-high). The first eight planes preserve the surface/UV contract. */
    uint32_t *indices; /**< Triangle connectivity, separate from vertex attributes. */
    double *locations; /**< Original geographic longitude and latitude planes, independent of lighting normals. */
    double longitude; /**< Unwrapped patch-center longitude used to keep UVs continuous across the dateline. */
    uint32_t references; /**< Native owners retaining immutable vertex/index data. */
    uint32_t segments; /**< Cells per side of a completed factory grid, zero for other meshes.
        Marks accounted allocations in the former tail padding without changing layout. */
} GmMesh;

/** Raster coordinate convention. */
typedef enum {
    GM_WEB_MERCATOR = GM_TILING_WEB_MERCATOR, /**< One root, latitude limited to atan(sinh(pi)). */
    GM_EQUIRECTANGULAR = GM_TILING_EQUIRECTANGULAR /**< Two horizontal roots, including both poles. */
} GmTilingScheme;

/** Convert global fractions. @param scheme Projection and root layout.
 * @param u Horizontal fraction. @param v Vertical fraction.
 * @param output Two doubles receiving longitude and latitude. */
void gm_tile_location(GmTilingScheme scheme, double u, double v, double *output);
/** Select visible raster tiles. @param camera Camera. @param tile_size Image size.
 * @param scheme Projection and root layout. @param min_zoom Source minimum. @param max_zoom Source maximum. @param dpr Buffer ratio.
 * @param error Projected geometry tolerance. @param density Image density multiplier.
 * @param previous Prior split addresses. @param previous_count Number of addresses.
 * @param height_meters Height above the drawing sphere; zero preserves the reference surface.
 * @param terrain Borrowed terrain for conservative occlusion, or NULL.
 * @param terrain_surface Zero selects a constant shell; one selects terrain
 * geometry; two selects DEM data by source density and guaranteed heights. Three
 * selects cartographic data on the surface and four selects it on a constant shell.
 * Both use the tile's projected scale to select its feature detail.
 * @param bounds Borrowed [west,north,east,south] source coverage for mode two,
 * or NULL for the whole world. Longitude is continuous, west in [-180,180),
 * west < east <= west+360; latitude satisfies -90 <= south < north <= 90.
 * @return Owned selection or NULL for invalid radius or allocation failure. */
GmSelection *gm_select(GmCamera *camera, GmTilingScheme scheme, uint32_t tile_size, uint32_t min_zoom,
    uint32_t max_zoom, double dpr, double error, double density,
    const GmTile *previous, uint32_t previous_count, double height_meters,
    const GmTerrain *terrain, uint32_t terrain_surface, const double *bounds);
/** Build shared boundary cuts. @param tiles Addresses. @param count Address count.
 * @param scheme Projection and root layout. @param grid Shared dyadic grid. @return Owned connectivity or NULL. */
GmEdges *gm_edges_create(GmTilingScheme scheme, const GmTile *tiles, uint32_t count, uint32_t grid);
/** Build cuts for mixed dyadic patch resolutions within a 262,144-vertex frame budget.
 * @param scheme Projection. @param tiles Addresses. @param count At most 256 addresses.
 * @param grids One grid level [0,27] per address. @return Owned connectivity or NULL on invalid/excessive input. */
GmEdges *gm_edges_create_levels(GmTilingScheme scheme, const GmTile *tiles, uint32_t count, const uint32_t *grids);
/** Release connectivity. @param edges Owned connectivity or NULL. */
void gm_edges_destroy(GmEdges *edges);
/** Create a mesh. @param z Zoom. @param x Address x. @param y Address y.
 * @param scheme Projection and root layout. @param grid Shared grid. @param edges Connectivity or NULL. @param tile_index Index into edges.
 * @param height_meters Height above the drawing sphere; radius must remain positive and representable.
 * @param terrain Borrowed terrain or NULL. When present, sampled heights replace height_meters;
 * unavailable samples use zero. No terrain pointer is retained after construction.
 * @return Owned mesh or NULL. */
GmMesh *gm_mesh_create(GmTilingScheme scheme, uint32_t z, uint32_t x, uint32_t y, uint32_t grid,
    const GmEdges *edges, uint32_t tile_index, double height_meters, const GmTerrain *terrain);
/** Normalize original geographic vertices to image bounds in double precision.
 * @param mesh Borrowed source mesh. @param scheme Image projection and root layout.
 * @param z Image zoom. @param x Image address x. @param y Image address y.
 * @return Owned longitude u[] and latitude v[] float planes, released with free(), or NULL on invalid input/allocation failure.
 * @remarks UVs remain outside image coverage. Interpolate geographic v before projecting
 * Mercator imagery; poles remain finite and are never clamped to image edges. */
float *gm_mesh_uv(const GmMesh *mesh, GmTilingScheme scheme, uint32_t z, uint32_t x, uint32_t y);
/** Retain immutable mesh data. @param mesh Live borrowed mesh.
 * @return One on success, zero for NULL or a reference-count overflow. */
int gm_mesh_retain(GmMesh *mesh);
/** Release a mesh reference. @param mesh Owned reference or NULL. */
void gm_mesh_destroy(GmMesh *mesh);
/** Observe completed mesh allocations across this module, regardless of reference owner.
 * @return Borrowed double[2]: live completed meshes and exclusive allocated bytes
 * (mesh header, vertices, indices and original geographic locations).
 * @remarks Always current. Retaining does not add bytes; final destruction removes
 * them. Hand-built zero-initialized meshes, partial failed construction, polygon
 * scratch, allocator overhead, UV allocations and peaks are excluded. */
const double *gm_mesh_memory(void);
#endif
