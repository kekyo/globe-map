// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "geometry.h"
#include "terrain.h"
#include "selection-regions.h"
#include <float.h>
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

typedef struct GeometrySharedMesh GeometrySharedMesh;
struct GeometrySharedMesh {
    GeometrySharedMesh *next;
    GmMesh *mesh;
    double height;
    uint32_t z, x, y, grid, uses, lengths[4];
    size_t bytes;
    uint32_t cuts[];
};
struct GmGeometryPool {
    uint32_t references;
    GeometrySharedMesh *entries;
};

struct GmGeometry {
    GmGeometryPool *pool;
    double height;
    uint32_t follows, count, last_identity;
    GmSelection *selection;
    GmSelectionRegions *regions;
    GmEdges *edges;
    GmGeometryPatch *patches;
    GmGeometryPatch *recent;
    GmEdges *recent_edges;
    uint32_t recent_count;
    GmSurface *surface;
    uint64_t terrain_identity;
    double terrain_revision;
    int prepared, surface_dirty;
    double info[8];
};

#if UINTPTR_MAX == UINT32_MAX
typedef char geometry_patch_stride[(sizeof(GmGeometryPatch) == 96) ? 1 : -1];
typedef char geometry_patch_origin[(offsetof(GmGeometryPatch, origin) == 40) ? 1 : -1];
typedef char geometry_patch_bounds[(offsetof(GmGeometryPatch, bounds) == 64) ? 1 : -1];
#endif

static int geometry_observing;
static double geometry_work[11], geometry_memory[4];

GmGeometryPool *gm_geometry_pool_create(void) {
    GmGeometryPool *pool = calloc(1, sizeof(*pool));
    if (!pool) return NULL;
    pool->references = 1;
    geometry_memory[1] += (double)sizeof(*pool);
    return pool;
}

void gm_geometry_pool_destroy(GmGeometryPool *pool) {
    if (!pool || --pool->references) return;
    // Each entry has a geometry lease, and each geometry retains this pool.
    // Therefore the final pool reference cannot have live entries.
    geometry_memory[1] -= (double)sizeof(*pool);
    free(pool);
}

static void geometry_release_mesh(GmGeometry *g, GmMesh *mesh) {
    if (g->pool) {
        GeometrySharedMesh **slot = &g->pool->entries;
        while ((*slot)->mesh != mesh) slot = &(*slot)->next;
        GeometrySharedMesh *entry = *slot;
        if (!--entry->uses) {
            *slot = entry->next;
            geometry_memory[1] -= (double)entry->bytes;
            free(entry);
        }
    }
    // Remove the live key before releasing the mesh, so address reuse cannot
    // match a retired entry. Packet/GPU leases may still retain the payload.
    gm_mesh_destroy(mesh);
}

static GmMesh *geometry_acquire_mesh(GmGeometry *g, GmTile tile, uint32_t grid,
    const GmEdges *edges, uint32_t index, const GmTerrain *ground, int *status) {
    const uint32_t *offsets = edges->offsets + index * 4;
    if (g->pool) {
        for (GeometrySharedMesh *entry = g->pool->entries; entry; entry = entry->next) {
            if (geometry_observing) geometry_work[8] += 1;
            if (entry->height != g->height || entry->z != tile.z || entry->x != tile.x
                || entry->y != tile.y || entry->grid != grid) continue;
            uint32_t cursor = 0;
            int same = 1;
            for (uint32_t side = 0; side < 4 && same; ++side) {
                uint32_t length = offsets[side + 1] - offsets[side];
                if (geometry_observing) geometry_work[9] += 1;
                if (entry->lengths[side] != length) { same = 0; break; }
                for (uint32_t cut = 0; cut < length; ++cut) {
                    if (geometry_observing) geometry_work[9] += 1;
                    if (entry->cuts[cursor + cut] != edges->cuts[offsets[side] + cut]) {
                        same = 0; break;
                    }
                }
                cursor += length;
            }
            if (!same) continue;
            if (entry->uses == UINT32_MAX || !gm_mesh_retain(entry->mesh)) {
                *status = GM_GEOMETRY_CAPACITY;
                return NULL;
            }
            ++entry->uses;
            if (geometry_observing) geometry_work[4] += 1;
            return entry->mesh;
        }
    }
    GeometrySharedMesh *entry = NULL;
    if (g->pool) {
        uint32_t cuts = offsets[4] - offsets[0];
        if (cuts && sizeof(uint32_t) > (SIZE_MAX - sizeof(*entry)) / cuts) {
            *status = GM_GEOMETRY_CAPACITY;
            return NULL;
        }
        size_t bytes = sizeof(*entry) + (size_t)cuts * sizeof(uint32_t);
        entry = malloc(bytes);
        if (!entry) return NULL;
        *entry = (GeometrySharedMesh){.height = g->height, .z = tile.z,
            .x = tile.x, .y = tile.y, .grid = grid, .uses = 1, .bytes = bytes};
        for (uint32_t side = 0; side < 4; ++side)
            entry->lengths[side] = offsets[side + 1] - offsets[side];
        if (cuts) memcpy(entry->cuts, edges->cuts + offsets[0], (size_t)cuts * sizeof(uint32_t));
    }
    GmMesh *mesh = gm_mesh_create(GM_EQUIRECTANGULAR, tile.z, tile.x, tile.y,
        grid, edges, index, g->height, ground);
    if (!mesh) { free(entry); return NULL; }
    if (entry) {
        entry->mesh = mesh;
        entry->next = g->pool->entries;
        g->pool->entries = entry;
        geometry_memory[1] += (double)entry->bytes;
    }
    if (geometry_observing) geometry_work[3] += 1;
    return mesh;
}

static size_t geometry_edge_bytes(const GmEdges *edges) {
    if (!edges) return 0;
    uint32_t cuts = edges->offsets[edges->count * 4];
    return sizeof(*edges) + (size_t)(edges->count * 4 + 1) * sizeof(uint32_t)
        + (size_t)(cuts ? cuts : 1) * sizeof(uint32_t);
}

static size_t geometry_exclusive(const GmGeometry *g) {
    return sizeof(*g) + (g->selection ? sizeof(*g->selection) : 0)
        + (g->regions ? sizeof(*g->regions) : 0)
        + geometry_edge_bytes(g->edges) + geometry_edge_bytes(g->recent_edges)
        + (size_t)(g->count + g->recent_count) * sizeof(GmGeometryPatch);
}

static size_t geometry_mesh_bytes(const GmMesh *mesh) {
    return sizeof(*mesh) + (size_t)mesh->count * (GM_RASTER_PLANES * sizeof(float) + 2 * sizeof(double))
        + (size_t)mesh->index_count * sizeof(uint32_t);
}

static void geometry_account(GmGeometry *g, int direction) {
    geometry_memory[1] += direction * (double)geometry_exclusive(g);
    geometry_memory[2] += direction * g->info[6];
    geometry_memory[3] += direction * g->info[7];
}

static void geometry_refresh(GmGeometry *g) {
    memset(g->info, 0, sizeof(g->info));
    g->info[0] = g->count;
    for (uint32_t i = 0; i < g->count; ++i) {
        g->info[1] += g->patches[i].vertex_count;
        g->info[2] += g->patches[i].index_count;
        g->info[6] += (double)geometry_mesh_bytes(g->patches[i].mesh);
    }
    for (uint32_t i = 0; i < g->recent_count; ++i)
        if (g->recent[i].mesh) g->info[6] += (double)geometry_mesh_bytes(g->recent[i].mesh);
    if (g->selection) {
        g->info[3] = g->selection->count;
        g->info[4] = g->selection->split_count;
        g->info[5] = g->selection->limited;
    }
    if (g->surface) g->info[7] = gm_surface_info(g->surface)[3];
}

static int geometry_positive(double value) { return isfinite(value) && value > 0; }

static int geometry_camera_valid(const GmCamera *camera) {
    if (!camera) return 0;
    for (uint32_t i = 0; i < 5; ++i) if (!isfinite(camera->view[i])) return 0;
    for (uint32_t i = 0; i < 4; ++i) if (!geometry_positive(camera->viewport[i])) return 0;
    const double *vectors[] = {camera->normal, camera->right, camera->up, camera->back,
        camera->tangent_up, camera->eye};
    for (uint32_t i = 0; i < sizeof(vectors) / sizeof(*vectors); ++i)
        for (uint32_t j = 0; j < 3; ++j) if (!isfinite(vectors[i][j])) return 0;
    return geometry_positive(camera->clip[0]) && geometry_positive(camera->clip[1])
        && camera->clip[1] > camera->clip[0] && geometry_positive(camera->fov);
}

GmGeometry *gm_geometry_create(double height_meters, uint32_t follows_terrain) {
    double radius = GM_RADIUS + height_meters;
    if (!isfinite(height_meters) || radius <= 0 || radius > FLT_MAX / 2 || follows_terrain > 1) return NULL;
    GmGeometry *g = calloc(1, sizeof(*g));
    if (!g) return NULL;
    g->height = height_meters; g->follows = follows_terrain; g->surface_dirty = 1;
    geometry_memory[0] += 1; geometry_account(g, 1);
    return g;
}

GmGeometry *gm_geometry_create_shared(double height_meters, GmGeometryPool *pool) {
    if (!pool || pool->references == UINT32_MAX) return NULL;
    GmGeometry *g = gm_geometry_create(height_meters, 0);
    if (!g) return NULL;
    ++pool->references;
    g->pool = pool;
    return g;
}

int gm_geometry_select(GmGeometry *g, GmCamera *camera, double dpr, double error,
                      double density, const GmTerrain *terrain) {
    if (!g || !geometry_camera_valid(camera) || !geometry_positive(dpr)
        || !geometry_positive(error) || !geometry_positive(density)) return GM_GEOMETRY_INVALID;
    if (geometry_observing) geometry_work[0] += 1;
    const GmTile *previous = g->selection ? g->selection->splits : NULL;
    uint32_t count = g->selection ? g->selection->split_count : 0;
    int active = terrain && gm_terrain_info(terrain)[1] != 0;
    int follows = g->follows && active;
    GmSelectionRegions *regions = follows ? g->regions : NULL;
    if (follows) {
        uint64_t identity = gm_terrain_identity(terrain);
        double revision = gm_terrain_info(terrain)[0];
        if (!regions) regions = calloc(1, sizeof(*regions));
        if (regions && (regions->identity != identity || regions->revision != revision)) {
            if (regions->identity) memset(regions->slots, 0, sizeof(regions->slots));
            regions->identity = identity; regions->revision = revision;
        }
    }
    GmSelection *next = gm_select_geometry(camera, dpr, error, density, previous, count,
        g->height, active ? terrain : NULL, follows, regions);
    if (!next) {
        if (regions != g->regions) free(regions);
        return GM_GEOMETRY_ALLOCATION;
    }
    geometry_account(g, -1); free(g->selection); g->selection = next;
    if (regions != g->regions) { free(g->regions); g->regions = regions; }
    geometry_refresh(g); geometry_account(g, 1);
    if (geometry_observing) geometry_work[1] += next->count;
    return GM_GEOMETRY_OK;
}

static int geometry_address(const GmGeometryPatch *p, GmTile tile, uint32_t grid) {
    if (geometry_observing) geometry_work[8] += 1;
    return p->z == tile.z && p->x == tile.x && p->y == tile.y && p->grid == grid;
}

static int geometry_same_selection(const GmGeometry *g, uint32_t count) {
    if (!g->prepared || count != g->count) return 0;
    for (uint32_t i = 0; i < count; ++i)
        if (!geometry_address(g->patches + i, g->selection->tiles[i], g->selection->grids[i])) return 0;
    return 1;
}

static int geometry_same_edges(const GmEdges *a, uint32_t ai, const GmEdges *b, uint32_t bi) {
    for (uint32_t side = 0; side < 4; ++side) {
        uint32_t start = a->offsets[ai * 4 + side], end = a->offsets[ai * 4 + side + 1];
        uint32_t other = b->offsets[bi * 4 + side], other_end = b->offsets[bi * 4 + side + 1];
        if (geometry_observing) geometry_work[9] += 1;
        if (end - start != other_end - other) return 0;
        for (uint32_t j = 0; j < end - start; ++j) {
            if (geometry_observing) geometry_work[9] += 1;
            if (a->cuts[start + j] != b->cuts[other + j]) return 0;
        }
    }
    return 1;
}

static int geometry_contains(const GmGeometryPatch *patches, uint32_t count, const GmMesh *mesh) {
    for (uint32_t i = 0; i < count; ++i) if (patches[i].mesh == mesh) return 1;
    return 0;
}

static void geometry_surface_clear(GmSurface *surface) {
    if (surface && gm_surface_info(surface)[1] != 0) {
        if (geometry_observing) geometry_work[7] += 1;
        gm_surface_clear(surface);
    }
}

static void forget_recent_geometry(GmGeometry *g) {
    for (uint32_t i = 0; i < g->recent_count; ++i)
        if (g->recent[i].mesh) gm_mesh_destroy(g->recent[i].mesh);
    free(g->recent); gm_edges_destroy(g->recent_edges);
    g->recent = NULL; g->recent_edges = NULL; g->recent_count = 0;
}

int gm_geometry_prepare(GmGeometry *g, const GmTerrain *terrain) {
    if (!g) return GM_GEOMETRY_INVALID;
    int active = g->follows && terrain && gm_terrain_info(terrain)[1] != 0;
    const GmTerrain *ground = active ? terrain : NULL;
    uint64_t identity = gm_terrain_identity(ground);
    double revision = ground ? gm_terrain_info(ground)[0] : 0;
    if (!isfinite(revision) || revision < 0) return GM_GEOMETRY_INVALID;
    uint32_t count = g->selection ? g->selection->count : 0;
    int same_selection = geometry_same_selection(g, count);
    if (same_selection && !g->surface_dirty && identity == g->terrain_identity
        && revision == g->terrain_revision) {
        if (geometry_observing) geometry_work[5] += 1;
        return GM_GEOMETRY_OK;
    }
    GmEdges *edges = same_selection ? g->edges : NULL;
    if (!same_selection && count) {
        if (geometry_observing) geometry_work[2] += 1;
        edges = gm_edges_create_levels(GM_EQUIRECTANGULAR, g->selection->tiles, count, g->selection->grids);
        if (!edges) return GM_GEOMETRY_ALLOCATION;
    }
    GmGeometryPatch *next = count ? calloc(count, sizeof(*next)) : NULL;
    if (count && !next) {
        if (edges != g->edges) gm_edges_destroy(edges);
        return GM_GEOMETRY_ALLOCATION;
    }
    // Acquired references include pool hits; both kinds roll back on failure.
    uint8_t created[256] = {0};
    uint8_t keep[256] = {0};
    GmMesh *meshes[256], *previous_meshes[256] = {0};
    uint32_t last = g->last_identity;
    int status = GM_GEOMETRY_ALLOCATION, changed = count != g->count;
    GmSurface *surface = g->surface;
    int navigation = active && g->prepared && !g->surface_dirty && !same_selection &&
        g->count && count && g->terrain_identity == identity && g->terrain_revision == revision;
    for (uint32_t i = 0; i < count; ++i) {
        GmTile tile = g->selection->tiles[i]; uint32_t grid = g->selection->grids[i];
        const GmGeometryPatch *reuse = NULL;
        for (uint32_t j = 0; j < g->count; ++j) {
            const GmGeometryPatch *old = g->patches + j;
            if (!geometry_address(old, tile, grid) || !geometry_same_edges(edges, i, g->edges, j)) continue;
            int unchanged = identity == g->terrain_identity;
            if (unchanged && ground && revision != g->terrain_revision) {
                if (geometry_observing) geometry_work[10] += 1;
                unchanged = !gm_terrain_region_changed(ground, g->terrain_revision, old->bounds);
                if (!unchanged) previous_meshes[i] = old->mesh;
            }
            if (unchanged) reuse = old;
            break;
        }
        if (!reuse && navigation) {
            for (uint32_t j = 0; j < g->recent_count; ++j) {
                GmGeometryPatch *old = g->recent + j;
                if (!old->mesh || !geometry_address(old, tile, grid) ||
                    !geometry_same_edges(edges, i, g->recent_edges, j)) continue;
                if (last == UINT32_MAX || !gm_mesh_retain(old->mesh)) { status = GM_GEOMETRY_CAPACITY; goto failure; }
                next[i] = *old; next[i].identity = ++last;
                created[i] = 1; reuse = next + i;
                break;
            }
        }
        if (reuse) {
            next[i] = *reuse;
            if (geometry_observing) geometry_work[4] += 1;
        } else {
            if (last == UINT32_MAX) { status = GM_GEOMETRY_CAPACITY; goto failure; }
            GmMesh *mesh = geometry_acquire_mesh(g, tile, grid, edges, i, ground, &status);
            if (!mesh) goto failure;
            created[i] = 1;
            next[i] = (GmGeometryPatch){.identity = ++last, .mesh = mesh,
                .z = tile.z, .x = tile.x, .y = tile.y, .grid = grid,
                .vertex_count = mesh->count, .index_count = mesh->index_count,
                .vertices = mesh->vertices, .indices = mesh->indices};
            memcpy(next[i].origin, mesh->origin, sizeof(mesh->origin));
            double rows = (double)(1u << tile.z);
            gm_tile_location(GM_EQUIRECTANGULAR, tile.x / (rows * 2), tile.y / rows, next[i].bounds);
            gm_tile_location(GM_EQUIRECTANGULAR, (tile.x + 1) / (rows * 2), (tile.y + 1) / rows, next[i].bounds + 2);
        }
        meshes[i] = next[i].mesh;
        if (i >= g->count || next[i].identity != g->patches[i].identity) changed = 1;
    }
    size_t budget = 16u * 1024u * 1024u;
    size_t keys = geometry_edge_bytes(g->edges) + (size_t)g->count * sizeof(GmGeometryPatch);
    int cache_previous = 0;
    if (navigation && keys < budget) {
        budget -= keys;
        for (uint32_t i = 0; i < g->count; ++i) {
            GmMesh *mesh = g->patches[i].mesh;
            size_t bytes = geometry_mesh_bytes(mesh);
            if (bytes <= budget && !geometry_contains(next, count, mesh)) {
                keep[i] = 1; cache_previous = 1; budget -= bytes;
            }
        }
    }
    if (active) {
        if (!surface) { surface = gm_surface_create(); if (!surface) goto failure; }
        if (changed || g->surface_dirty) {
            // Candidate creation and capacity validation precede the only surface
            // publication. Everything following its success is a no-fail exchange.
            for (uint32_t i = 0; i < count; ++i)
                if (meshes[i]->references == UINT32_MAX) { status = GM_GEOMETRY_CAPACITY; goto failure; }
            if (geometry_observing) geometry_work[6] += 1;
            if (!gm_surface_replace_cached(surface, meshes, count, cache_previous ? keep : NULL, previous_meshes)) goto failure;
        }
    }
    geometry_account(g, -1);
    if (!active) geometry_surface_clear(surface);
    forget_recent_geometry(g);
    if (!cache_previous) gm_surface_forget_recent(surface);
    for (uint32_t i = 0; i < g->count; ++i) {
        if (keep[i]) continue;
        if (!geometry_contains(next, count, g->patches[i].mesh)) geometry_release_mesh(g, g->patches[i].mesh);
        if (cache_previous) g->patches[i].mesh = NULL;
    }
    if (cache_previous) {
        g->recent = g->patches; g->recent_count = g->count; g->recent_edges = g->edges;
    }
    if (changed) { if (!cache_previous) free(g->patches); g->patches = next; }
    else free(next);
    if (!cache_previous && g->edges != edges) gm_edges_destroy(g->edges);
    g->edges = edges; g->count = count; g->surface = surface; g->last_identity = last;
    // Advance observation even when reusing a mesh, before bounded journal entries expire.
    g->terrain_identity = identity; g->terrain_revision = revision;
    g->prepared = 1; g->surface_dirty = 0;
    geometry_refresh(g); geometry_account(g, 1);
    if (!changed && geometry_observing) geometry_work[5] += 1;
    return changed ? GM_GEOMETRY_CHANGED : GM_GEOMETRY_OK;
failure:
    if (surface != g->surface) gm_surface_destroy(surface);
    for (uint32_t i = 0; i < count; ++i) if (created[i]) geometry_release_mesh(g, next[i].mesh);
    free(next);
    if (edges != g->edges) gm_edges_destroy(edges);
    return status;
}

const double *gm_geometry_info(const GmGeometry *g) { return g ? g->info : NULL; }
const GmGeometryPatch *gm_geometry_patches(const GmGeometry *g) { return g ? g->patches : NULL; }
GmSurface *gm_geometry_surface(const GmGeometry *g) { return g ? g->surface : NULL; }

void gm_geometry_reset_splits(GmGeometry *g) {
    if (g && g->selection) { g->selection->split_count = 0; g->info[4] = 0; }
}

void gm_geometry_lose(GmGeometry *g) {
    if (!g) return;
    geometry_account(g, -1);
    free(g->regions); g->regions = NULL;
    forget_recent_geometry(g); gm_surface_forget_recent(g->surface);
    for (uint32_t i = 0; i < g->count; ++i) geometry_release_mesh(g, g->patches[i].mesh);
    free(g->patches); g->patches = NULL; g->count = 0;
    gm_edges_destroy(g->edges); g->edges = NULL;
    g->prepared = 0; g->surface_dirty = 1;
    gm_geometry_reset_splits(g); geometry_refresh(g); geometry_account(g, 1);
}

void gm_geometry_invalidate_surface(GmGeometry *g) {
    if (!g) return;
    geometry_account(g, -1); forget_recent_geometry(g); geometry_surface_clear(g->surface); g->surface_dirty = 1;
    geometry_refresh(g); geometry_account(g, 1);
}

void gm_geometry_destroy(GmGeometry *g) {
    if (!g) return;
    geometry_account(g, -1); geometry_memory[0] -= 1;
    forget_recent_geometry(g);
    for (uint32_t i = 0; i < g->count; ++i) geometry_release_mesh(g, g->patches[i].mesh);
    free(g->patches); gm_edges_destroy(g->edges); free(g->selection); free(g->regions);
    gm_surface_destroy(g->surface); gm_geometry_pool_destroy(g->pool); free(g);
}

const double *gm_geometry_observe(int enabled) { geometry_observing = !!enabled; return geometry_work; }
const double *gm_geometry_memory(void) { return geometry_memory; }
