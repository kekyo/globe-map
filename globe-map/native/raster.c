// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "raster.h"
#include "layout.h"
#include "terrain.h"
#include "selection-regions.h"
#include <float.h>
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define GM_PI 3.14159265358979323846
#define GM_GRID (1u << 27)

static double mesh_memory[2];

#if UINTPTR_MAX == UINT32_MAX
typedef char mesh_layout_size[(sizeof(GmMesh) == 64) ? 1 : -1];
typedef char mesh_layout_references[(offsetof(GmMesh, references) == 56) ? 1 : -1];
typedef char mesh_layout_locations[(offsetof(GmMesh, locations) == 40) ? 1 : -1];
typedef char mesh_layout_segments[(offsetof(GmMesh, segments) == 60) ? 1 : -1];
#endif

static size_t mesh_allocated_bytes(const GmMesh *mesh) {
    return sizeof(*mesh) + (size_t)mesh->count * (GM_RASTER_PLANES * sizeof(float) + 2 * sizeof(double))
        + (size_t)mesh->index_count * sizeof(uint32_t);
}

const double *gm_mesh_memory(void) { return mesh_memory; }

static double clamp(double value, double minimum, double maximum) {
    return fmax(minimum, fmin(maximum, value));
}

static double tile_latitude(GmTilingScheme scheme, double v) {
    return scheme == GM_EQUIRECTANGULAR ? 90 - 180 * v : atan(sinh(GM_PI * (1 - 2 * v))) / GM_RAD;
}

void gm_tile_location(GmTilingScheme scheme, double u, double v, double *output) {
    output[0] = u * 360 - 180;
    output[1] = tile_latitude(scheme, v);
}

typedef struct { GmTile tile; double pixels, priority; uint32_t grid; } Leaf;

typedef struct {
    const GmTile *previous;
    uint32_t count, detail, min_zoom, max_zoom;
    int data_requests, cartography;
    double merge_pixels, split_pixels;
} SplitRules;

// A leaf's projected size and its prior split history stay fixed for this
// selection. Only tiles inside the hysteresis band need an address lookup.
static double split_priority(const Leaf *leaf, const SplitRules *rules) {
    GmTile tile = leaf->tile;
    if (tile.z >= 22) return -1;
    if (tile.z < rules->min_zoom || (!rules->data_requests && tile.z + 5 < leaf->grid))
        return leaf->pixels * 1000;
    if (tile.z >= rules->max_zoom || leaf->pixels <= rules->merge_pixels) return -1;
    if (leaf->pixels > rules->split_pixels) return leaf->pixels;
    if (rules->cartography) return tile.z < rules->detail ? leaf->pixels : -1;
    for (uint32_t i = 0; i < rules->count; ++i) {
        GmTile prior = rules->previous[i];
        if (tile.z == prior.z && tile.x == prior.x && tile.y == prior.y) return leaf->pixels;
    }
    return -1;
}

#define GM_MAX_VERTICES 262144u
#define GM_MAX_TRIANGLES 1048576u

static int valid_height(double height) {
    double radius = GM_RADIUS + height;
    return isfinite(height) && radius > 0 && radius <= FLT_MAX / 2;
}

static int interval_intersects(double a0, double a1, double b0, double b1) {
    double low = fmax(a0, b0), high = fmin(a1, b1);
    // Tile-edge latitude may differ by a few ulps between the provider's JS
    // inverse Mercator and libm. Touching edges do not require adjacent tiles.
    double tolerance = 8 * DBL_EPSILON * fmax(1, fmax(fabs(low), fabs(high)));
    return high > low && fabs(a1 - b0) > tolerance && fabs(b1 - a0) > tolerance;
}

static int coverage_intersects(const double *tile, const double *coverage) {
    if (!coverage) return 1;
    if (!interval_intersects(tile[3], tile[1], coverage[3], coverage[1])) return 0;
    for (int shift = -1; shift <= 1; ++shift)
        if (interval_intersects(tile[0], tile[2], coverage[0] + shift * 360,
                                coverage[2] + shift * 360)) return 1;
    return 0;
}

// When even the upper corners see ground, the farthest ray hit bounds the
// geographic footprint of the whole viewport. Raised surfaces on these rays
// are nearer the camera's subpoint. Include both the lowest resident elevation
// and the reference sphere used where no elevation has arrived.
static double cartography_min_cosine(const GmCamera *camera, double height,
                                     const GmTerrain *terrain, uint32_t surface) {
    if (surface < GM_CARTOGRAPHIC_SURFACE) return -1;
    if (surface != GM_CARTOGRAPHIC_SURFACE || !terrain)
        return gm_camera_footprint_cosine(camera, GM_RADIUS + height);
    double floor = fmin(0, gm_terrain_info(terrain)[2]);
    double global = gm_camera_footprint_cosine(camera, GM_RADIUS + floor);
    if (floor == 0 || global <= 0) return global;
    // Every visible ray meets the global lower sphere within this cap. Its
    // path from the eye's subpoint to that first intersection stays in the cap.
    // Only resident heights inside the cap can therefore extend these rays.
    double angle = acos(global);
    double lat = camera->view[1], lng = gm_wrap(camera->view[0]);
    double span = angle / GM_RAD + 1e-8, west = -180, east = 180;
    if (fabs(lat) + span < 90) {
        double half = asin(clamp(sin(angle) / cos(lat * GM_RAD), 0, 1)) / GM_RAD + 1e-8;
        west = lng - half; east = lng + half;
    }
    double bounds[4] = {west, fmin(90, lat + span), east, fmax(-90, lat - span)};
    GmTerrainRegion local = gm_terrain_resident_region(terrain, bounds);
    return fmax(global, gm_camera_footprint_cosine(camera, GM_RADIUS + local.minimum));
}

typedef struct { double lng, horizontal, vertical; } SidePlane;

// Looking toward the horizon, every screen ray has a positive horizontal
// component along the bearing. Its azimuth lies between two planes through
// the eye and Earth's center, independently of terrain or building height.
static int cartography_sides(const GmCamera *camera, SidePlane *sides) {
    double normals[2][3];
    if (!gm_camera_footprint_sides(camera, normals)) return 0;
    for (int side = 0; side < 2; ++side) {
        const double *p = normals[side];
        sides[side] = (SidePlane){atan2(p[1], p[0]) / GM_RAD, hypot(p[0], p[1]), p[2]};
    }
    return 1;
}

static int outside_sides(const SidePlane *sides, double lng, double half_width, double south, double north) {
    for (int i = 0; i < 2; ++i) {
        const SidePlane *plane = sides + i;
        double delta = fmax(0, fabs(gm_wrap(plane->lng - lng)) - half_width) * GM_RAD;
        // For a given latitude the nearest longitude maximizes the dot product.
        // Its sign then varies as horizontal*cos(delta) + vertical*tan(lat).
        double lat = (plane->vertical >= 0 ? north : south) * GM_RAD;
        if (plane->horizontal * cos(delta) * cos(lat) + plane->vertical * sin(lat)
            < -64 * DBL_EPSILON * (plane->horizontal + fabs(plane->vertical))) return 1;
    }
    return 0;
}

// A dyadic tile has one immutable geographic rectangle within a revision.
// Keep collisions bounded and always compare the complete address before reuse.
static GmTileRegion *tile_region(GmSelectionRegions *regions, GmTile tile,
                                 const GmTerrain *terrain, const double *bounds) {
    uint64_t key = (UINT64_C(2) << (2 * tile.z)) | ((uint64_t)tile.x << tile.z) | tile.y;
    uint32_t hash = tile.x * 0x9e3779b1u ^ tile.y * 0x85ebca6bu ^ tile.z * 0xc2b2ae35u;
    uint32_t first = (hash ^ (hash >> 16)) % GM_REGION_SLOTS;
    GmTileRegion *slot = regions->slots + first;
    for (uint32_t i = 0; i < 4; ++i) {
        GmTileRegion *probe = regions->slots + (first + i) % GM_REGION_SLOTS;
        if (probe->key == key) return probe;
        if (!probe->key) { slot = probe; break; }
    }
    slot->key = key; slot->has_lighting = 0;
    slot->ground = gm_terrain_region(terrain, bounds);
    return slot;
}

static int describe(GmTile tile, GmTilingScheme scheme, GmCamera *camera, double dpr,
                    double height, const GmTerrain *terrain, uint32_t terrain_surface,
                    double error, uint32_t requested, const double *coverage, double min_cosine,
                    const SidePlane *sides, GmSelectionRegions *regions, const SplitRules *rules, Leaf *leaf) {
    const int cartography = terrain_surface >= GM_CARTOGRAPHIC_SURFACE;
    if (terrain_surface == GM_CARTOGRAPHIC_SHELL) terrain_surface = 0;
    double shell_radius = GM_RADIUS + height;
    double size = (double)(1u << tile.z);
    double columns = size * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    double nw[2], se[2], normal[3];
    gm_tile_location(scheme, tile.x / columns, tile.y / size, nw);
    gm_tile_location(scheme, (tile.x + 1) / columns, (tile.y + 1) / size, se);
    if (sides && outside_sides(sides, (nw[0] + se[0]) / 2, 180 / columns, se[1], nw[1])) return 0;
    double bounds[4] = {nw[0], nw[1], se[0], se[1]};
    if (terrain_surface == 2 && !coverage_intersects(bounds, coverage)) return 0;
    // Acquisition must not oscillate as a request's measurements replace its
    // conservative placeholder: evicting it would restore that placeholder and
    // immediately request it again. Geometry uses the tighter local envelope;
    // HTTP demand stays within the source's fixed guaranteed height interval.
    GmTileRegion *cached = regions ? tile_region(regions, tile, terrain, bounds) : NULL;
    GmTerrainRegion region = cached ? cached->ground : terrain_surface == 2
        ? (GmTerrainRegion){gm_terrain_info(terrain)[8], gm_terrain_info(terrain)[9], 0, 0, 0}
        : terrain_surface == GM_CARTOGRAPHIC_SURFACE ? gm_terrain_resident_region(terrain, bounds)
        : terrain_surface ? gm_terrain_region(terrain, bounds)
        : (GmTerrainRegion){height, height, 0, 0, 0};
    double minimum_radius = GM_RADIUS + region.minimum, maximum_radius = GM_RADIUS + region.maximum;
    if (terrain_surface) shell_radius = (minimum_radius + maximum_radius) / 2;
    double lat = (nw[1] + se[1]) / 2, lng = (nw[0] + se[0]) / 2;
    gm_normal(lng, lat, normal);
    double max_cos = cos(fmin(fmin(fabs(nw[1]), fabs(se[1])),
                             se[1] <= 0 && nw[1] >= 0 ? 0 : 90) * GM_RAD);
    // A path along a meridian and then a parallel bounds the entire patch,
    // including curved edges. Corner-only culling misses a small globe in space.
    double angle = fmin(GM_PI, ((nw[1] - se[1]) / 2 + 180 / columns * max_cos) * GM_RAD);
    double separation = acos(clamp(gm_dot(camera->normal, normal), -1, 1));
    double altitude = camera->view[2];
    double eye_radius = GM_RADIUS + altitude;
    // Earth occlusion and the shell's facing hemisphere are different bounds.
    // Inside a shell there is no shell horizon; its inward-facing surface can
    // remain visible above Earth's horizon. The patch angular bound is conservative.
    double horizon;
    if (terrain) {
        double inner_radius = GM_RADIUS + gm_terrain_info(terrain)[8];
        horizon = acos(clamp(inner_radius / eye_radius, -1, 1)) + acos(clamp(inner_radius / maximum_radius, -1, 1));
        if (!terrain_surface && eye_radius > shell_radius)
            horizon = fmin(horizon, acos(clamp(shell_radius / eye_radius, -1, 1)));
    } else {
        horizon = acos(clamp(GM_RADIUS / eye_radius, -1, 1));
        if (height != 0) {
            horizon += acos(clamp(GM_RADIUS / shell_radius, -1, 1));
            if (eye_radius > shell_radius)
                horizon = fmin(horizon, acos(clamp(shell_radius / eye_radius, -1, 1)));
        }
    }
    if (separation > horizon + angle) return 0;
    double radius = 2 * maximum_radius * sin(angle / 2) + (maximum_radius - minimum_radius) / 2;
    double *p = gm_camera_local(camera, normal[0] * shell_radius, normal[1] * shell_radius, normal[2] * shell_radius);
    double tx = camera->viewport[2] * camera->viewport[0] / camera->viewport[1];
    double ty = camera->viewport[2];
    if (fabs(p[0]) + p[2] * tx > radius * hypot(1, tx) ||
        fabs(p[1]) + p[2] * ty > radius * hypot(1, ty) || p[2] > radius) return 0;
    // The nearest spherical point on the geographic rectangle determines a
    // conservative texel footprint; latitude at the view center is insufficient
    // when looking at the polar caps.
    double closest_lng = lng + clamp(gm_wrap(camera->view[0] - lng), -180 / columns, 180 / columns);
    double difference = gm_wrap(camera->view[0] - closest_lng) * GM_RAD;
    double best_lat = clamp(atan2(sin(camera->view[1] * GM_RAD),
                           cos(camera->view[1] * GM_RAD) * cos(difference)) / GM_RAD, se[1], nw[1]);
    double nearest_normal[3];
    gm_normal(closest_lng, best_lat, nearest_normal);
    double cosine = clamp(gm_dot(camera->normal, nearest_normal), -1, 1);
    if (cosine < min_cosine) return 0;
    double distance;
    if (cartography) {
        // Bound range in the plane of the camera tilt. A lateral offset makes
        // the slant range longer without reducing the projected scale of a
        // street at the same depth. Keep the forward range toward the horizon.
        double nearest_radius = clamp(eye_radius * cosine, minimum_radius, maximum_radius);
        distance = hypot(eye_radius - nearest_radius * cosine,
                         nearest_radius * gm_dot(camera->tangent_up, nearest_normal));
    } else if (terrain_surface && terrain) {
        double nearest_radius = clamp(eye_radius * cosine, minimum_radius, maximum_radius);
        distance = fmax(camera->clip[0], hypot(eye_radius - nearest_radius,
            sqrt(fmax(0, 2 * nearest_radius * eye_radius * (1 - cosine)))));
    } else distance = height == 0
        ? sqrt(altitude * altitude + 2 * GM_RADIUS * eye_radius * (1 - cosine))
        : fmax(camera->clip[0], hypot(altitude - height, sqrt(2 * shell_radius * eye_radius * (1 - cosine))));
    leaf->tile = tile;
    // Equirectangular meridians retain their full angular spacing at the poles;
    // the vertical footprint, not the shortened parallel, bounds texel density.
    double angular_size = scheme == GM_EQUIRECTANGULAR ? GM_PI / size : 2 * GM_PI * max_cos / size;
    double depth = distance;
    if (cartography) {
        // Perspective scale depends on depth along the viewing axis. Slant
        // distance makes equally sized city blocks lose detail at the edges
        // of a nadir view. Bound the nearest depth using the tile's angular
        // extent and the longest visible ray, including when the camera tilts.
        double alignment = clamp(gm_dot(camera->back, normal), -1, 1);
        double nearest_cos = cos(fmax(0, acos(alignment) - angle));
        double radius_at_depth = nearest_cos >= 0 ? maximum_radius : minimum_radius;
        double axis_depth = gm_dot(camera->eye, camera->back) - radius_at_depth * nearest_cos;
        depth = fmax(camera->clip[0], fmax(axis_depth, distance / sqrt(1 + tx * tx + ty * ty)));
    }
    leaf->pixels = angular_size * maximum_radius * camera->viewport[3] * dpr / depth;
    leaf->grid = requested;
    if (terrain_surface == 1) {
        // Smoothed normals can vary on a flat height patch because their
        // finite differences reach adjacent nodes. Keep physical visibility
        // bounds above unchanged, but refine for this lighting support too.
        if (cached && !cached->has_lighting) {
            cached->lighting = gm_terrain_lighting_region(terrain, bounds);
            cached->has_lighting = 1;
        }
        GmTerrainRegion lighting = cached ? cached->lighting : gm_terrain_lighting_region(terrain, bounds);
        leaf->grid = 5;
        // Reaching 28 records an unmet request beyond the finest supported grid;
        // the committed level is capped at 27 and exposes geometryLimited.
        while (leaf->grid <= 27) {
            double spacing = (scheme == GM_EQUIRECTANGULAR ? GM_PI : 2 * GM_PI) / (1u << leaf->grid);
            // A Lipschitz bound remains safe when the canonical triangles cross
            // DEM cell creases. The height range also bounds any interpolation.
            double residual = fmin(region.maximum - region.minimum,
                (region.longitude_slope + region.latitude_slope) * spacing + region.discontinuity);
            double lighting_residual = fmin(lighting.maximum - lighting.minimum,
                (lighting.longitude_slope + lighting.latitude_slope) * spacing + lighting.discontinuity);
            double metres = maximum_radius * spacing * spacing / 8 + fmax(residual, lighting_residual);
            if (metres * camera->viewport[3] * dpr <= error * distance) break;
            ++leaf->grid;
        }
    }
    leaf->priority = split_priority(leaf, rules);
    return 1;
}

static int compare_leaves(const void *a, const void *b) {
    const Leaf *left = a, *right = b;
    if (left->pixels != right->pixels) return left->pixels > right->pixels ? -1 : 1;
    if (left->tile.y != right->tile.y) return left->tile.y < right->tile.y ? -1 : 1;
    return left->tile.x < right->tile.x ? -1 : left->tile.x > right->tile.x;
}

static GmSelection *select_tiles(GmCamera *camera, GmTilingScheme scheme, uint32_t tile_size, uint32_t min_zoom,
    uint32_t max_zoom, double dpr, double error, double density,
    const GmTile *previous, uint32_t previous_count, double height_meters,
    const GmTerrain *terrain, uint32_t terrain_surface, const double *bounds, GmSelectionRegions *regions) {
    if (!valid_height(height_meters) || terrain_surface > GM_CARTOGRAPHIC_SHELL
        || ((terrain_surface == 1 || terrain_surface == 2) && !terrain)) return NULL;
    if (bounds && (terrain_surface != 2 ||
        !isfinite(bounds[0]) || !isfinite(bounds[1]) || !isfinite(bounds[2]) || !isfinite(bounds[3]) ||
        bounds[0] < -180 || bounds[0] >= 180 || bounds[2] <= bounds[0] || bounds[2] > bounds[0] + 360 ||
        bounds[3] < -90 || bounds[1] > 90 || bounds[1] <= bounds[3])) return NULL;
    GmSelection *result = calloc(1, sizeof(GmSelection));
    if (!result) return NULL;
    result->grid = 5;
    double shell_radius = GM_RADIUS + height_meters;
    double surface_distance = height_meters == 0 ? camera->view[2]
        : fmax(camera->clip[0], fabs(camera->view[2] - height_meters));
    // Global dyadic geometry spacing targets the requested projected chord error.
    // Imagery can refine beyond this level without changing the geometry target.
    // Logarithms keep even very small positive error requests finite.
    uint32_t requested = (uint32_t)fmax(5, ceil(log2((scheme == GM_EQUIRECTANGULAR ? 1 : 2) * GM_PI) +
        (log2(shell_radius) + log2(camera->viewport[3]) + log2(dpr) - log2(8) -
         log2(surface_distance) - log2(error)) / 2));
    // Source tiles can cover many independently refined ground patches. Their
    // addresses must stay within the source's advertised zoom range.
    const int data_requests = terrain_surface >= 2;
    const int cartography = terrain_surface >= GM_CARTOGRAPHIC_SURFACE;
    uint32_t previous_detail = 0;
    if (cartography) {
        // Keep zoom hysteresis across the view. A newly exposed street at the
        // same scale as its neighbour must not lose a whole layer of features
        // just because its own tile address was absent from the previous view.
        for (uint32_t i = 0; i < previous_count; ++i)
            if (previous[i].z >= previous_detail && previous[i].z < 22)
                previous_detail = previous[i].z + 1;
    }
    Leaf leaves[256];
    const SplitRules rules = {previous, previous_count, previous_detail, min_zoom, max_zoom,
        data_requests, cartography, tile_size * 0.8 / density, tile_size * 1.05 / density};
    uint32_t count = 0;
    double min_cosine = cartography_min_cosine(camera, height_meters, terrain, terrain_surface);
    SidePlane side_planes[2];
    const SidePlane *sides = cartography && min_cosine == -1 && cartography_sides(camera, side_planes)
        ? side_planes : NULL;
    for (uint32_t root = 0; root < (scheme == GM_EQUIRECTANGULAR ? 2u : 1u); ++root)
        if (describe((GmTile){0,root,0}, scheme, camera, dpr, height_meters, terrain, terrain_surface, error, requested, bounds, min_cosine, sides, regions, &rules, leaves + count)) ++count;
    for (;;) {
        int candidate = -1;
        double priority = -1;
        for (uint32_t i = 0; i < count; ++i) {
            if (leaves[i].priority > priority) {
                candidate = (int)i;
                priority = leaves[i].priority;
            }
        }
        if (candidate < 0 || (!data_requests && count + 3 > 256)) break;
        GmTile tile = leaves[candidate].tile;
        Leaf children[4];
        uint32_t children_count = 0;
        for (uint32_t y = 0; y < 2; ++y)
            for (uint32_t x = 0; x < 2; ++x)
                if (describe((GmTile){tile.z + 1, tile.x * 2 + x, tile.y * 2 + y},
                             scheme, camera, dpr, height_meters, terrain, terrain_surface, error, requested, bounds, min_cosine, sides, regions, &rules, &children[children_count])) ++children_count;
        if (count - 1 + children_count > 256) {
            result->limited = 1;
            break;
        }
        result->splits[result->split_count++] = tile;
        memmove(leaves + candidate + children_count, leaves + candidate + 1,
                (count - (uint32_t)candidate - 1) * sizeof(Leaf));
        memcpy(leaves + candidate, children, children_count * sizeof(Leaf));
        count = count - 1 + children_count;
    }
    // Fetch the largest screen footprints first after the common ancestors.
    qsort(leaves, count, sizeof(Leaf), compare_leaves);
    // Data requests follow source texel density. A missing DEM's conservative
    // geometry error must not force every download to the finest source zoom.
    if (data_requests) {
        for (uint32_t i = 0; i < count; ++i) {
            result->tiles[i] = leaves[i].tile;
            result->grids[i] = leaves[i].tile.z;
        }
        result->count = count;
        return result;
    }
    // Hitting the leaf budget must not leave a coarse patch with exponentially
    // many vertices. Relax the shared grid to at most 32 segments per patch;
    // a common dyadic grid and edge stitching keep adjacent patches watertight.
    result->grid = count ? requested : 5;
    for (uint32_t i = 0; i < count; ++i) {
        result->tiles[i] = leaves[i].tile;
        result->grids[i] = leaves[i].grid < leaves[i].tile.z + 5 ? leaves[i].grid : leaves[i].tile.z + 5;
        if (result->grids[i] < leaves[i].grid) result->limited = 1;
        if (leaves[i].tile.z + 5 < result->grid) result->grid = leaves[i].tile.z + 5;
    }
    // Preserve the shared zero-sphere topology, while terrain can use local grids.
    if (!terrain_surface) for (uint32_t i = 0; i < count; ++i) result->grids[i] = result->grid;
    for (;;) {
        uint64_t vertices = 0;
        int reduce = -1; uint32_t largest = 0;
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t difference = result->grids[i] > leaves[i].tile.z ? result->grids[i] - leaves[i].tile.z : 0;
            uint32_t segments = 1u << difference;
            // Every inserted cut comes from a neighbor's boundary. Reserve all
            // four boundaries in addition to fan vertices before constructing edges.
            vertices += 2u * segments * segments + 6u * segments + 5u;
            if (segments > largest && difference) { largest = segments; reduce = (int)i; }
        }
        if (vertices <= GM_MAX_VERTICES || reduce < 0) break;
        result->limited = 1;
        if (terrain_surface) --result->grids[reduce];
        else {
            if (result->grid) --result->grid;
            for (uint32_t i = 0; i < count; ++i) result->grids[i] = result->grid;
        }
    }
    result->count = count;
    return result;
}

GmSelection *gm_select(GmCamera *camera, GmTilingScheme scheme, uint32_t tile_size, uint32_t min_zoom,
    uint32_t max_zoom, double dpr, double error, double density, const GmTile *previous,
    uint32_t previous_count, double height, const GmTerrain *terrain, uint32_t surface, const double *bounds) {
    return select_tiles(camera, scheme, tile_size, min_zoom, max_zoom, dpr, error, density,
        previous, previous_count, height, terrain, surface, bounds, NULL);
}

GmSelection *gm_select_geometry(GmCamera *camera, double dpr, double error, double density,
    const GmTile *previous, uint32_t count, double height, const GmTerrain *terrain,
    uint32_t follows, GmSelectionRegions *regions) {
    return select_tiles(camera, GM_EQUIRECTANGULAR, 256, 0, 22, dpr, error, density,
        previous, count, height, terrain, follows, NULL, regions);
}

typedef struct { uint32_t axis, value; } EdgePoint;

static int point_less(EdgePoint left, EdgePoint right) {
    return left.axis < right.axis || (left.axis == right.axis && left.value < right.value);
}

static void sift_points(EdgePoint *points, uint32_t count, uint32_t root) {
    EdgePoint point = points[root];
    while (root < count / 2) {
        uint32_t child = root * 2 + 1;
        if (child + 1 < count && point_less(points[child], points[child + 1])) ++child;
        if (!point_less(point, points[child])) break;
        points[root] = points[child];
        root = child;
    }
    points[root] = point;
}

static void sort_points(EdgePoint *points, uint32_t count) {
    // Typed, in-place heapsort avoids generic comparator callbacks and byte
    // moves on the two rebuilt edge arrays. Equal points are interchangeable;
    // collect_cuts relies only on the same axis/value ordering and deduplication.
    for (uint32_t root = count / 2; root; --root) sift_points(points, count, root - 1);
    for (uint32_t end = count; end > 1;) {
        --end;
        EdgePoint last = points[end];
        points[end] = points[0];
        points[0] = last;
        sift_points(points, end, 0);
    }
}

static uint32_t collect_cuts(const EdgePoint *points, uint32_t count, uint32_t axis,
                            uint32_t minimum, uint32_t size, uint32_t stride, uint32_t *output) {
    uint32_t lo = 0, hi = count;
    while (lo < hi) {
        uint32_t middle = (lo + hi) / 2;
        if (points[middle].axis < axis) lo = middle + 1;
        else hi = middle;
    }
    uint32_t found = 0, previous = UINT32_MAX;
    for (uint32_t i = lo; i < count && points[i].axis == axis; ++i) {
        uint32_t value = points[i].value;
        if (value != previous && value > minimum && value < minimum + size && (value - minimum) % stride) {
            if (output) output[found] = value;
            ++found;
        }
        previous = value;
    }
    return found;
}

GmEdges *gm_edges_create_levels(GmTilingScheme scheme, const GmTile *tiles, uint32_t count, const uint32_t *grids) {
    if (count > 256 || (count && (!tiles || !grids)) || (scheme != GM_EQUIRECTANGULAR && scheme != GM_WEB_MERCATOR)) return NULL;
    uint64_t total_vertices = 0;
    for (uint32_t i = 0; i < count; ++i) {
        if (tiles[i].z > 22 || grids[i] > 27 || tiles[i].x >= (1u << tiles[i].z) * (scheme == GM_EQUIRECTANGULAR ? 2u : 1u) ||
            tiles[i].y >= (1u << tiles[i].z)) return NULL;
        uint32_t difference = grids[i] > tiles[i].z ? grids[i] - tiles[i].z : 0;
        if (difference > 8) return NULL;
        uint32_t segments = 1u << difference;
        total_vertices += 2u * segments * segments + 2u * segments + 1;
        if (total_vertices > GM_MAX_VERTICES) return NULL;
    }
    uint32_t period = GM_GRID * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    GmEdges *edges = calloc(1, sizeof(GmEdges));
    if (!edges) return NULL;
    edges->count = count;
    edges->offsets = calloc(count * 4 + 1, sizeof(uint32_t));
    uint32_t point_count = 0;
    for (uint32_t i = 0; i < count; ++i) point_count += 2 * ((1u << (grids[i] > tiles[i].z ? grids[i] - tiles[i].z : 0)) + 1);
    EdgePoint *vertical = malloc((point_count ? point_count : 1) * sizeof(EdgePoint));
    EdgePoint *horizontal = malloc((point_count ? point_count : 1) * sizeof(EdgePoint));
    if (!edges->offsets || !vertical || !horizontal) {
        free(vertical); free(horizontal); gm_edges_destroy(edges); return NULL;
    }
    uint32_t cursor = 0;
    for (uint32_t i = 0; i < count; ++i) {
        GmTile tile = tiles[i];
        uint32_t size = GM_GRID >> tile.z;
        uint32_t segments = 1u << (grids[i] > tile.z ? grids[i] - tile.z : 0);
        for (uint32_t j = 0; j <= segments; ++j) {
            uint32_t u = tile.x * size + j * (size / segments);
            uint32_t v = tile.y * size + j * (size / segments);
            vertical[cursor] = (EdgePoint){tile.x * size, v};
            vertical[cursor + 1] = (EdgePoint){((tile.x + 1) * size) % period, v};
            horizontal[cursor] = (EdgePoint){tile.y * size, u};
            horizontal[cursor + 1] = (EdgePoint){(tile.y + 1) * size, u};
            cursor += 2;
        }
    }
    sort_points(vertical, point_count);
    sort_points(horizontal, point_count);
    for (int pass = 0; pass < 2; ++pass) {
        cursor = 0;
        for (uint32_t i = 0; i < count; ++i) {
            GmTile tile = tiles[i];
            uint32_t size = GM_GRID >> tile.z;
            uint32_t stride = size >> (grids[i] > tile.z ? grids[i] - tile.z : 0);
            for (uint32_t side = 0; side < 4; ++side) {
                int is_vertical = side == 0 || side == 2;
                uint32_t axis = is_vertical ? ((tile.x + (side == 2)) * size) % period : (tile.y + (side == 1)) * size;
                edges->offsets[i * 4 + side] = cursor;
                cursor += collect_cuts(is_vertical ? vertical : horizontal, point_count, axis,
                    (is_vertical ? tile.y : tile.x) * size, size, stride,
                    pass ? edges->cuts + cursor : NULL);
            }
        }
        edges->offsets[count * 4] = cursor;
        if (!pass) {
            if (total_vertices + cursor > GM_MAX_VERTICES) { free(vertical); free(horizontal); gm_edges_destroy(edges); return NULL; }
            edges->cuts = malloc((cursor ? cursor : 1) * sizeof(uint32_t));
            if (!edges->cuts) { free(vertical); free(horizontal); gm_edges_destroy(edges); return NULL; }
        }
    }
    free(vertical); free(horizontal);
    return edges;
}

GmEdges *gm_edges_create(GmTilingScheme scheme, const GmTile *tiles, uint32_t count, uint32_t grid) {
    if (count > 256) return NULL;
    uint32_t grids[256];
    for (uint32_t i = 0; i < count; ++i) grids[i] = grid;
    return gm_edges_create_levels(scheme, tiles, count, grids);
}

void gm_edges_destroy(GmEdges *edges) {
    if (!edges) return;
    free(edges->offsets); free(edges->cuts); free(edges);
}

typedef struct { double degrees, sine, cosine; } MeshAngle;

static MeshAngle mesh_longitude(double position) {
    double degrees = position * 360 - 180, radians = gm_wrap(degrees) * GM_RAD;
    return (MeshAngle){degrees, sin(radians), cos(radians)};
}

static MeshAngle mesh_latitude(GmTilingScheme scheme, double position) {
    double degrees = tile_latitude(scheme, position), radians = degrees * GM_RAD;
    return (MeshAngle){degrees, sin(radians), cos(radians)};
}

static void add_vertex(GmMesh *mesh, uint32_t index, MeshAngle lng, MeshAngle lat, double u, double v,
                       double radius, const GmTerrain *terrain, GmTerrainSampleCache *cache) {
    mesh->locations[index] = lng.degrees;
    mesh->locations[mesh->count + index] = lat.degrees;
    double normal[3] = {lat.cosine * lng.cosine, lat.cosine * lng.sine, lat.sine};
    if (lat.degrees == 90 || lat.degrees == -90) {
        normal[0] = normal[1] = 0;
        normal[2] = lat.degrees > 0 ? 1 : -1;
    }
    double lighting[3] = {normal[0], normal[1], normal[2]};
    if (terrain) {
        GmTerrainSample sample = gm_terrain_sample_cached(terrain, lng.degrees, lat.degrees, cache);
        radius = GM_RADIUS + sample.height;
        // Geographic coordinates and radial position are independent of the
        // terrain normal. Both adjacent patches sample the same double location.
        double cosine = lat.cosine;
        if ((sample.status == GM_HEIGHT_VALID || sample.status >= GM_HEIGHT_PREVIOUS) && fabs(cosine) > 1e-12 &&
            (sample.longitude_gradient || sample.latitude_gradient)) {
            double east[3] = {-lng.sine, lng.cosine, 0};
            double north[3] = {-lat.sine * lng.cosine, -lat.sine * lng.sine, cosine};
            // Scale before taking a ratio so representable steep gradients and
            // very small positive radii cannot overflow the unit-normal calculation.
            double scale = fmax(radius, fmax(fabs(sample.longitude_gradient), fabs(sample.latitude_gradient)));
            double dx = (sample.longitude_gradient / scale) / cosine, dy = sample.latitude_gradient / scale;
            for (int axis = 0; axis < 3; ++axis)
                lighting[axis] = normal[axis] * (radius / scale) - dx * east[axis] - dy * north[axis];
            double length = hypot(hypot(lighting[0], lighting[1]), lighting[2]);
            for (int axis = 0; axis < 3; ++axis) lighting[axis] /= length;
        }
    }
    for (uint32_t axis = 0; axis < 3; ++axis) {
        double world = normal[axis] * radius;
        mesh->vertices[axis * mesh->count + index] = (float)(world - mesh->origin[axis]);
        mesh->vertices[(5 + axis) * mesh->count + index] = (float)lighting[axis];
        // Shared geographic vertices use the same world pair regardless of the
        // patch origin. Keep the original relative positions for the surface BVH.
        float high = (float)world;
        mesh->vertices[(8 + axis) * mesh->count + index] = high;
        mesh->vertices[(11 + axis) * mesh->count + index] = (float)(world - high);
    }
    mesh->vertices[3 * mesh->count + index] = (float)u;
    mesh->vertices[4 * mesh->count + index] = (float)v;
}

GmMesh *gm_mesh_create(GmTilingScheme scheme, uint32_t z, uint32_t x, uint32_t y, uint32_t grid,
    const GmEdges *edges, uint32_t tile_index, double height_meters, const GmTerrain *terrain) {
    if (!valid_height(height_meters) || z > 22 || grid > 27 || (grid > z && grid - z > 8) ||
        (scheme != GM_EQUIRECTANGULAR && scheme != GM_WEB_MERCATOR) ||
        x >= (1u << z) * (scheme == GM_EQUIRECTANGULAR ? 2u : 1u) || y >= (1u << z) ||
        (edges && tile_index >= edges->count)) return NULL;
    double radius = GM_RADIUS + height_meters;
    uint32_t segments = 1u << (grid > z ? grid - z : 0);
    uint32_t regular = (segments + 1) * (segments + 1);
    uint32_t base = regular + segments * segments;
    const uint32_t empty[5] = {0,0,0,0,0};
    const uint32_t *offsets = edges ? edges->offsets + tile_index * 4 : empty;
    uint32_t extra = offsets[4] - offsets[0];
    if ((uint64_t)base + extra > GM_MAX_VERTICES || (uint64_t)segments * segments * 4 + extra > GM_MAX_TRIANGLES) return NULL;
    GmMesh *mesh = calloc(1, sizeof(GmMesh));
    if (!mesh) return NULL;
    mesh->references = 1;
    mesh->count = base + extra;
    mesh->index_count = segments * segments * 12 + extra * 3;
    // One SoA buffer: relative xyz, uv, normals, canonical world high xyz and low xyz.
    // Attributes reference contiguous planes without render-time conversion.
    mesh->vertices = malloc(mesh->count * GM_RASTER_PLANES * sizeof(float));
    mesh->indices = malloc(mesh->index_count * sizeof(uint32_t));
    mesh->locations = malloc(mesh->count * 2 * sizeof(double));
    uint32_t *polygon = malloc((4 + extra) * sizeof(uint32_t));
    if (!mesh->vertices || !mesh->indices || !mesh->locations || !polygon) {
        free(polygon); gm_mesh_destroy(mesh); return NULL;
    }
    double size = (double)(1u << z), center[2];
    double columns = size * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    gm_tile_location(scheme, (x + 0.5) / columns, (y + 0.5) / size, center);
    gm_normal(center[0], center[1], mesh->origin);
    mesh->longitude = center[0];
    GmTerrainSampleCache cache = {0};
    if (terrain) radius = GM_RADIUS + gm_terrain_sample_cached(terrain, center[0], center[1], &cache).height;
    for (int i = 0; i < 3; ++i) mesh->origin[i] *= radius;
    uint32_t cursor = 0;
    // Corners, then cell centres, retain their original row-major vertex IDs.
    // The checked grid depth limits scratch to 257 longitudes in either pass.
    MeshAngle longitudes[segments + 1];
    for (uint32_t pass = 0; pass < 2; ++pass) {
        uint32_t count = segments + 1 - pass;
        double offset = pass * 0.5;
        for (uint32_t col = 0; col < count; ++col)
            longitudes[col] = mesh_longitude((x + (col + offset) / segments) / columns);
        for (uint32_t row = 0; row < count; ++row) {
            double v = (row + offset) / segments;
            MeshAngle latitude = mesh_latitude(scheme, (y + v) / size);
            for (uint32_t col = 0; col < count; ++col)
                add_vertex(mesh, cursor++, longitudes[col], latitude, (col + offset) / segments, v, radius, terrain, &cache);
        }
    }
    uint32_t unit = GM_GRID >> z;
    for (uint32_t side = 0; side < 4; ++side)
        for (uint32_t i = offsets[side]; i < offsets[side + 1]; ++i) {
            double value = (double)(edges->cuts[i] - (side % 2 ? x : y) * unit) / unit;
            double u = side == 0 ? 0 : side == 2 ? 1 : value;
            double v = side == 1 ? 1 : side == 3 ? 0 : value;
            add_vertex(mesh, cursor++, mesh_longitude((x + u) / columns), mesh_latitude(scheme, (y + v) / size),
                       u, v, radius, terrain, &cache);
        }
    cursor = 0;
    for (uint32_t row = 0; row < segments; ++row)
        for (uint32_t col = 0; col < segments; ++col) {
            uint32_t a = row * (segments + 1) + col, c = a + segments + 1;
            uint32_t corners[4] = {a,c,c+1,a+1};
            uint32_t length = 0;
            // Insert all neighboring edge vertices, then triangulate this convex
            // spherical cell as a fan. Both sides have identical boundary chords,
            // including at the dateline and between different image/geometry levels.
            for (uint32_t side = 0; side < 4; ++side) {
                polygon[length++] = corners[side];
                int boundary = side == 0 ? col == 0 : side == 1 ? row == segments - 1 :
                               side == 2 ? col == segments - 1 : row == 0;
                if (!boundary) continue;
                uint32_t position = side % 2 ? col : row;
                uint32_t minimum = (side % 2 ? x : y) * unit + position * (unit / segments);
                uint32_t maximum = minimum + unit / segments;
                for (uint32_t j = 0; j < offsets[side + 1] - offsets[side]; ++j) {
                    uint32_t i = side < 2 ? offsets[side] + j : offsets[side + 1] - j - 1;
                    if (edges->cuts[i] > minimum && edges->cuts[i] < maximum)
                        polygon[length++] = base + i - offsets[0];
                }
            }
            uint32_t middle = regular + row * segments + col;
            for (uint32_t i = 0; i < length; ++i) {
                mesh->indices[cursor++] = middle;
                mesh->indices[cursor++] = polygon[i];
                mesh->indices[cursor++] = polygon[(i + 1) % length];
            }
        }
    free(polygon);
    mesh->segments = segments;
    mesh_memory[0] += 1;
    mesh_memory[1] += (double)mesh_allocated_bytes(mesh);
    return mesh;
}

int gm_mesh_retain(GmMesh *mesh) {
    if (!mesh || mesh->references == UINT32_MAX) return 0;
    ++mesh->references;
    return 1;
}

void gm_mesh_destroy(GmMesh *mesh) {
    if (!mesh || --mesh->references) return;
    if (mesh->segments) {
        mesh_memory[0] -= 1;
        mesh_memory[1] -= (double)mesh_allocated_bytes(mesh);
    }
    free(mesh->vertices); free(mesh->indices); free(mesh->locations); free(mesh);
}

float *gm_mesh_uv(const GmMesh *mesh, GmTilingScheme scheme, uint32_t z, uint32_t x, uint32_t y) {
    if (!mesh || (scheme != GM_EQUIRECTANGULAR && scheme != GM_WEB_MERCATOR) || z > 22) return NULL;
    double size = (double)(1u << z), columns = size * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    if (x >= columns || y >= size) return NULL;
    float *result = malloc(mesh->count * 2 * sizeof(float));
    if (!result) return NULL;
    double center = (x + 0.5) / columns * 360 - 180;
    double north[2], south[2];
    gm_tile_location(scheme, 0, y / size, north);
    gm_tile_location(scheme, 0, (y + 1) / size, south);
    // One longitude shift for the whole patch avoids an interpolation seam on
    // the opposite side of the world when an image touches the dateline.
    double shift = 360 * floor((mesh->longitude - center + 180) / 360);
    for (uint32_t i = 0; i < mesh->count; ++i) {
        double lng = mesh->locations[i] - shift, lat = mesh->locations[mesh->count + i];
        result[i] = (float)((lng + 180) / 360 * columns - x);
        // Geographic interpolation preserves the actual leaf coverage, including
        // Mercator's finite latitude limit. Projected Mercator v is nonlinear
        // and cannot be interpolated across triangles that reach a pole.
        result[mesh->count + i] = (float)((north[1] - lat) / (north[1] - south[1]));
    }
    return result;
}
