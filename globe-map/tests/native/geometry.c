#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "geometry.h"
#include "terrain.h"

// All production malloc/calloc/free calls are linked through this bounded host
// tracker. It adds no allocations of its own and also covers child-owner scratch.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[32768];
static size_t live_bytes, peak_bytes;
static int fail_after = -1, attempts, injected_failures;
static uint32_t canonical_pairs, canonical_shared_vertices;
// GCC can combine the two trigonometric calls for one geographic angle.
static unsigned angle_calls;
double __real_sin(double radians);
double __real_cos(double radians);
void __real_sincos(double radians, double *sine, double *cosine);
double __wrap_sin(double radians) { ++angle_calls; return __real_sin(radians); }
double __wrap_cos(double radians) { ++angle_calls; return __real_cos(radians); }
void __wrap_sincos(double radians, double *sine, double *cosine) {
    ++angle_calls; __real_sincos(radians, sine, cosine);
}
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (!tracked[i].pointer) {
            tracked[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
            if (live_bytes > peak_bytes) peak_bytes = live_bytes;
            return pointer;
        }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    int reject = attempts++ == fail_after;
    if (reject) ++injected_failures;
    return reject ? NULL : remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    int reject = attempts++ == fail_after;
    if (reject) ++injected_failures;
    assert(!count || bytes <= SIZE_MAX / count);
    return reject ? NULL : remember(__real_calloc(count, bytes), count * bytes);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (tracked[i].pointer == pointer) {
            live_bytes -= tracked[i].bytes; tracked[i] = (Allocation){0};
            __real_free(pointer); return;
        }
    assert(0);
}

// Make same-translation-unit allocator effects visible to the optimizer, while
// retaining linker wrappers for separately compiled child modules.
#define malloc __wrap_malloc
#define calloc __wrap_calloc
#define free __wrap_free
// Private access is only used for arithmetic exhaustion fixtures added below.
#include "../../native/geometry.c"
// Terrain's input wire contains 32-bit pointers. Host fixtures register missing
// entries through the public API, then attach the actual host grid pointer.
#include "../../native/terrain.c"
#undef malloc
#undef calloc
#undef free

static GmCamera *camera(void) {
    GmCamera *value = gm_camera_create(0, 0, 12000000, 0, 0, 800, 600, 45);
    assert(value); return value;
}
static GmTerrain *terrain(double height) {
    GmTerrain *value = gm_terrain_create(); assert(value);
    float samples[4] = {(float)height, (float)height, (float)height, (float)height};
    uint8_t mask[4] = {1,1,1,1}; double bounds[4] = {-180,90,180,-90};
    GmHeightGrid *grid = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, samples, mask, 4, NULL);
    uint32_t record[4] = {1,0,0,0};
    assert(grid && gm_terrain_replace_set(value, record, bounds, 1, 0, height, height));
    value->entries[0].current = grid; grid->owner = value;
    value->info[2] = value->info[3] = height; value->info[4] = 4;
    value->info[5] += grid->allocated_bytes;
    return value;
}
static void empty(void) {
    assert(live_bytes == 0);
    const double *memory = gm_geometry_memory();
    for (int i = 0; i < 4; ++i) assert(memory[i] == 0);
    memory = gm_mesh_memory(); assert(memory[0] == 0 && memory[1] == 0);
}
static void parity(void) {
    GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(250, 0); assert(g);
    GmSelection *reference = gm_select(view, GM_EQUIRECTANGULAR, 256, 0, 22,
        1, 16, 1, NULL, 0, 250, NULL, 0, NULL); assert(reference);
    assert(gm_geometry_select(g, view, 1, 16, 1, NULL) == 0);
    assert(gm_geometry_prepare(g, NULL) == GM_GEOMETRY_CHANGED);
    const double *info = gm_geometry_info(g);
    assert(info[0] == reference->count && info[3] == reference->count);
    assert(info[4] == reference->split_count && info[5] == reference->limited);
    const GmGeometryPatch *patches = gm_geometry_patches(g);
    GmEdges *edges = gm_edges_create_levels(GM_EQUIRECTANGULAR, reference->tiles,
        reference->count, reference->grids); assert(edges);
    uint32_t vertices = 0, indices = 0;
    for (uint32_t i = 0; i < reference->count; ++i) {
        const GmGeometryPatch *p = patches + i; GmTile tile = reference->tiles[i];
        assert(p->identity && p->z == tile.z && p->x == tile.x && p->y == tile.y);
        assert(p->grid == reference->grids[i]);
        GmMesh *m = gm_mesh_create(GM_EQUIRECTANGULAR, tile.z, tile.x, tile.y,
            reference->grids[i], edges, i, 250, NULL); assert(m);
        assert(p->vertex_count == m->count && p->index_count == m->index_count);
        assert(!memcmp(p->origin, m->origin, sizeof(m->origin)));
        assert(!memcmp(p->vertices, m->vertices, m->count * GM_RASTER_PLANES * sizeof(float)));
        assert(!memcmp(p->indices, m->indices, m->index_count * sizeof(uint32_t)));
        vertices += m->count; indices += m->index_count; gm_mesh_destroy(m);
    }
    assert(info[1] == vertices && info[2] == indices && info[6] > 0 && info[7] == 0);
    assert(gm_geometry_surface(g) == NULL);
    gm_edges_destroy(edges); free(reference); gm_geometry_destroy(g); gm_camera_destroy(view);
}
static void reuse(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100); GmGeometry *g = gm_geometry_create(0, 1);
    assert(g && gm_geometry_select(g, view, 1, 16, 1, t) == 0);
    const double *work = gm_geometry_observe(1);
    assert(gm_geometry_prepare(g, t) == 1);
    const GmGeometryPatch *before = gm_geometry_patches(g);
    GmMesh *mesh = before[0].mesh; uint32_t identity = before[0].identity;
    double saved[11]; memcpy(saved, work, sizeof(saved)); int allocations = attempts;
    assert(gm_geometry_prepare(g, t) == 0);
    assert(gm_geometry_patches(g) == before && before[0].mesh == mesh && before[0].identity == identity);
    assert(attempts == allocations && work[2] == saved[2] && work[3] == saved[3]);
    assert(work[5] == saved[5] + 1);
    gm_geometry_observe(0); memcpy(saved, work, sizeof(saved));
    assert(gm_geometry_prepare(g, t) == 0 && !memcmp(saved, work, sizeof(saved)));
    gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view);
}
static void revisit(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100);
    GmGeometry *g = gm_geometry_create(0, 1);
    assert(g && !gm_geometry_select(g, view, 1, 16, 1, t));
    g->selection->count = 1;
    g->selection->grids[0] = 2;
    g->selection->tiles[0] = (GmTile){5, 32, 16};
    assert(gm_geometry_prepare(g, t) == 1);
    const double *work = gm_geometry_observe(1), *surface_work = gm_surface_observe(1);
    double original = gm_surface_sample(g->surface, 2, -2)[4];
    g->selection->tiles[0].x++;
    assert(gm_geometry_prepare(g, t) == 1 && !gm_surface_sample(g->surface, 2, -2));
    double meshes = work[3], nodes = surface_work[9];
    g->selection->tiles[0].x--;
    assert(gm_geometry_prepare(g, t) == 1 && gm_surface_sample(g->surface, 2, -2)[4] == original);
    assert(work[3] == meshes && surface_work[9] == nodes);
    // A new terrain generation disallows resurrection, even on a familiar tile.
    ++t->info[0]; changed_world(t, t->info[0]);
    g->selection->tiles[0].x++;
    assert(gm_geometry_prepare(g, t) == 1);
    assert(work[3] > meshes && surface_work[9] > nodes);
    gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view);
}

static void lifecycle(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100); GmGeometry *g = gm_geometry_create(0, 1);
    assert(g && !gm_geometry_select(g, view, 1, 16, 1, t) && gm_geometry_prepare(g, t) == 1);
    GmSurface *surface = gm_geometry_surface(g); assert(surface && gm_surface_info(surface)[1] > 0);
    GmMesh *retained = gm_geometry_patches(g)[0].mesh; assert(gm_mesh_retain(retained));
    uint32_t identity = gm_geometry_patches(g)[0].identity;
    double surface_before[5]; memcpy(surface_before, gm_surface_info(surface), sizeof(surface_before));
    gm_geometry_lose(g);
    assert(gm_geometry_info(g)[0] == 0 && gm_geometry_info(g)[4] == 0);
    assert(gm_geometry_surface(g) == surface);
    assert(!memcmp(surface_before, gm_surface_info(surface), sizeof(surface_before)));
    assert(gm_geometry_prepare(g, t) == 1 && gm_geometry_patches(g)[0].identity > identity);
    GmMesh *current = gm_geometry_patches(g)[0].mesh;
    gm_geometry_invalidate_surface(g); assert(gm_surface_info(surface)[1] == 0);
    assert(gm_geometry_patches(g)[0].mesh == current);
    assert(gm_geometry_prepare(g, t) == 0 && gm_surface_info(surface)[1] > 0);
    gm_geometry_destroy(g); assert(retained->references == 1);
    assert(gm_mesh_memory()[0] == 1 && gm_mesh_memory()[1] > 0);
    gm_mesh_destroy(retained); gm_terrain_destroy(t); gm_camera_destroy(view);
}
static void allocation(void) {
    int failures = 0;
    for (int site = 0; site < 1000; ++site) {
        GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(0, 1); GmTerrain *t = terrain(100);
        assert(g && !gm_geometry_select(g, view, 1, 16, 1, NULL));
        assert(gm_geometry_prepare(g, NULL) == 1);
        double before[8]; memcpy(before, gm_geometry_info(g), sizeof(before));
        const GmGeometryPatch *patches = gm_geometry_patches(g);
        size_t bytes = live_bytes; double mesh_bytes = gm_mesh_memory()[1];
        attempts = 0; fail_after = site;
        int result = gm_geometry_prepare(g, t); fail_after = -1;
        if (result < 0) {
            ++failures; assert(result == GM_GEOMETRY_ALLOCATION || result == GM_GEOMETRY_CAPACITY);
            assert(gm_geometry_patches(g) == patches && gm_geometry_surface(g) == NULL);
            assert(!memcmp(before, gm_geometry_info(g), sizeof(before)));
            assert(live_bytes == bytes && gm_mesh_memory()[1] == mesh_bytes);
            assert(gm_geometry_prepare(g, t) == 1);
        }
        gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view); empty();
        if (result >= 0) break;
        assert(site < 999);
    }
    assert(failures > 10 && peak_bytes > 0);
}
static void invalid(void) {
    assert(!gm_geometry_create(NAN, 0) && !gm_geometry_create(-GM_RADIUS, 0));
    assert(!gm_geometry_create(DBL_MAX, 0) && !gm_geometry_create(0, 2));
    GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(0, 0); assert(g);
    assert(!gm_geometry_prepare(g, NULL) && gm_geometry_patches(g) == NULL);
    assert(gm_geometry_prepare(NULL, NULL) == GM_GEOMETRY_INVALID);
    assert(gm_geometry_select(g, NULL, 1, 1, 1, NULL) == GM_GEOMETRY_INVALID);
    const double invalid_values[] = {0, -1, NAN, INFINITY};
    for (uint32_t i = 0; i < sizeof(invalid_values) / sizeof(*invalid_values); ++i) {
        assert(gm_geometry_select(g, view, invalid_values[i], 1, 1, NULL) == GM_GEOMETRY_INVALID);
        assert(gm_geometry_select(g, view, 1, invalid_values[i], 1, NULL) == GM_GEOMETRY_INVALID);
        assert(gm_geometry_select(g, view, 1, 1, invalid_values[i], NULL) == GM_GEOMETRY_INVALID);
    }
    assert(gm_geometry_info(g)[0] == 0 && gm_geometry_info(g)[3] == 0);
    gm_geometry_destroy(g); gm_camera_destroy(view);
}

static GmTerrain *local_terrain(void) {
    GmTerrain *value = gm_terrain_create(); assert(value);
    uint32_t records[8] = {1,0,0,0,2,0,0,0};
    double bounds[8] = {-30,10,-20,-10,20,10,30,-10};
    assert(gm_terrain_replace_set(value, records, bounds, 2, 0, 0, 100));
    for (uint32_t i = 0; i < 2; ++i) {
        float values[9] = {10,10,10,10,10,10,10,10,10}; uint8_t mask[9]; memset(mask, 1, sizeof(mask));
        GmHeightGrid *grid = gm_height_grid_create(3, 3, GM_EQUIRECTANGULAR,
            GM_HEIGHT_NODES, 0, bounds + i * 4, values, mask, 9, NULL); assert(grid);
        grid->owner = value; value->entries[i].current = grid;
        value->info[5] += grid->allocated_bytes;
    }
    value->info[2] = value->info[3] = 10; value->info[4] = 18;
    return value;
}
static void local(void) {
    GmCamera *view = camera(); GmTerrain *t = local_terrain();
    GmGeometry *g = gm_geometry_create(0, 1); assert(g);
    assert(!gm_geometry_select(g, view, 1, .075, 1, t));
    assert(gm_geometry_prepare(g, t) == 1 && g->count > 4);
    GmGeometryPatch before[256]; memcpy(before, g->patches, g->count * sizeof(*before));
    const double *work = gm_geometry_observe(1); double created = work[3];
    // A new provenance revision with identical samples has no geometry journal entry.
    t->info[0] += 1;
    assert(!gm_geometry_prepare(g, t) && work[3] == created);
    GmHeightGrid *left = t->entries[0].current;
    // This private host fixture owns a legacy copy. Mutate it only to simulate
    // a local update without passing 64-bit host pointers through Wasm32 records.
    assert(!left->samples);
    for (uint32_t i = 0; i < left->count; ++i) ((float *)left->values)[i] = 20;
    left->minimum = left->maximum = 20; t->info[3] = 20; t->info[0] += 1;
    changed_region(&t->geometry, left->bounds, t->info[0]);
    uint32_t changed = 0, reused = 0;
    assert(gm_geometry_prepare(g, t) == 1);
    for (uint32_t i = 0; i < g->count; ++i) {
        int intersects = !(before[i].bounds[0] > -20 || before[i].bounds[2] < -30
            || before[i].bounds[1] < -10 || before[i].bounds[3] > 10);
        if (intersects) { ++changed; assert(g->patches[i].mesh != before[i].mesh); }
        else { ++reused; assert(g->patches[i].identity == before[i].identity && g->patches[i].mesh == before[i].mesh); }
    }
    assert(changed && reused && work[3] - created == changed && work[10] > 0);
    // Observing unrelated revisions advances the cache beyond bounded-journal eviction.
    const double outside[4] = {150,5,151,4}; created = work[3];
    for (uint32_t i = 0; i < 520; ++i) {
        t->info[0] += 1; changed_region(&t->geometry, outside, t->info[0]);
        assert(!gm_geometry_prepare(g, t));
    }
    assert(work[3] == created);
    // Skipping the same bounded history conservatively rebuilds every cached patch.
    for (uint32_t i = 0; i < 520; ++i) {
        t->info[0] += 1; changed_region(&t->geometry, outside, t->info[0]);
    }
    assert(gm_geometry_prepare(g, t) == 1 && work[3] - created == g->count);
    GmTerrain *replacement = local_terrain(); created = work[3];
    gm_terrain_destroy(t); // The geometry must not retain a terrain pointer.
    assert(gm_geometry_prepare(g, replacement) == 1 && work[3] - created == g->count);
    gm_geometry_destroy(g); gm_terrain_destroy(replacement); gm_camera_destroy(view);
}
static void ordering(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100);
    GmGeometry *g = gm_geometry_create(0, 1); assert(g);
    assert(!gm_geometry_select(g, view, 1, 16, 1, t) && gm_geometry_prepare(g, t) == 1);
    uint32_t count = g->count; assert(count > 1);
    GmGeometryPatch before[256]; memcpy(before, g->patches, count * sizeof(*before));
    GmSelection *selected = g->selection;
    for (uint32_t i = 0; i < count / 2; ++i) {
        GmTile tile = selected->tiles[i]; selected->tiles[i] = selected->tiles[count - 1 - i];
        selected->tiles[count - 1 - i] = tile;
        uint32_t grid = selected->grids[i]; selected->grids[i] = selected->grids[count - 1 - i];
        selected->grids[count - 1 - i] = grid;
    }
    const double *work = gm_geometry_observe(1); double created = work[3];
    const double *surface_work = gm_surface_observe(1); double upper = surface_work[11];
    assert(gm_geometry_prepare(g, t) == 1 && work[3] == created && surface_work[11] == upper);
    for (uint32_t i = 0; i < count; ++i) {
        assert(g->patches[i].identity == before[count - 1 - i].identity);
        assert(g->patches[i].mesh == before[count - 1 - i].mesh);
    }
    assert(!gm_geometry_prepare(g, t));
    gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view);
}
static void capacity(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100); GmGeometry *g = gm_geometry_create(0, 1);
    assert(g && !gm_geometry_select(g, view, 1, 16, 1, NULL) && gm_geometry_prepare(g, NULL) == 1);
    GmGeometryPatch *patches = g->patches; double before[8]; memcpy(before, g->info, sizeof(before));
    uint32_t last = g->last_identity; g->last_identity = UINT32_MAX - g->count + 1;
    size_t bytes = live_bytes;
    assert(gm_geometry_prepare(g, t) == GM_GEOMETRY_CAPACITY);
    assert(g->patches == patches && !memcmp(before, g->info, sizeof(before)) && live_bytes == bytes);
    g->last_identity = UINT32_MAX - g->count;
    assert(gm_geometry_prepare(g, t) == 1 && g->last_identity == UINT32_MAX);
    assert(!gm_geometry_prepare(g, t));
    gm_geometry_invalidate_surface(g); patches = g->patches; memcpy(before, g->info, sizeof(before));
    uint32_t references = patches[0].mesh->references; patches[0].mesh->references = UINT32_MAX;
    bytes = live_bytes;
    assert(gm_geometry_prepare(g, t) == GM_GEOMETRY_CAPACITY && live_bytes == bytes);
    assert(g->patches == patches && !memcmp(before, g->info, sizeof(before)));
    patches[0].mesh->references = references;
    assert(!gm_geometry_prepare(g, t));
    g->last_identity = last;
    gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view);
}
static void selection_allocation(void) {
    attempts = 0; fail_after = 0; assert(!gm_geometry_create(0, 0)); fail_after = -1; empty();
    GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(0, 0); assert(g);
    assert(!gm_geometry_select(g, view, 1, 16, 1, NULL) && gm_geometry_prepare(g, NULL) == 1);
    GmSelection before = *g->selection; const GmGeometryPatch *patches = g->patches;
    double info[8]; memcpy(info, g->info, sizeof(info)); size_t bytes = live_bytes;
    gm_camera_update(view, 30, 10, 10000000, 5, 0, 800, 600, 45);
    attempts = 0; fail_after = 0;
    assert(gm_geometry_select(g, view, 1, 16, 1, NULL) == GM_GEOMETRY_ALLOCATION); fail_after = -1;
    assert(!memcmp(&before, g->selection, sizeof(before)) && g->patches == patches);
    assert(!memcmp(info, g->info, sizeof(info)) && live_bytes == bytes);
    assert(!gm_geometry_select(g, view, 1, 16, 1, NULL) && gm_geometry_prepare(g, NULL) >= 0);
    gm_geometry_destroy(g); gm_camera_destroy(view);
}
static void surface_allocation(void) {
    int failures = 0;
    for (int site = 0; site < 1000; ++site) {
        GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(0, 1);
        GmTerrain *t = terrain(100), *next = terrain(200);
        assert(g && !gm_geometry_select(g, view, 1, 16, 1, t) && gm_geometry_prepare(g, t) == 1);
        double info[8], surface[5]; memcpy(info, g->info, sizeof(info));
        memcpy(surface, gm_surface_info(g->surface), sizeof(surface));
        GmGeometryPatch *patches = g->patches; size_t bytes = live_bytes;
        uint64_t identity = g->terrain_identity; uint32_t last = g->last_identity;
        attempts = 0; fail_after = site;
        int result = gm_geometry_prepare(g, next); fail_after = -1;
        if (result < 0) {
            ++failures;
            assert(g->patches == patches && g->terrain_identity == identity && g->last_identity == last);
            assert(!memcmp(info, g->info, sizeof(info)) && !memcmp(surface, gm_surface_info(g->surface), sizeof(surface)));
            assert(live_bytes == bytes && gm_geometry_prepare(g, next) == 1);
        }
        gm_geometry_destroy(g); gm_terrain_destroy(t); gm_terrain_destroy(next); gm_camera_destroy(view); empty();
        if (result >= 0) break;
        assert(site < 999);
    }
    assert(failures > 10);
}
static void initial_allocation(void) {
    int failures = 0;
    for (int site = 0; site < 1000; ++site) {
        GmCamera *view = camera(); GmGeometry *g = gm_geometry_create(0, 1); GmTerrain *t = terrain(100);
        assert(g && !gm_geometry_select(g, view, 1, 16, 1, t));
        // Include nonempty cuts so both edge temporary arrays and retained cuts
        // are exercised before the initial mesh/surface publication.
        g->selection->count = 2;
        g->selection->tiles[0] = (GmTile){3,7,3}; g->selection->tiles[1] = (GmTile){3,8,3};
        g->selection->grids[0] = 5; g->selection->grids[1] = 6;
        g->info[3] = 2;
        double info[8], memory[4]; memcpy(info, g->info, sizeof(info));
        memcpy(memory, gm_geometry_memory(), sizeof(memory)); size_t bytes = live_bytes;
        GmSelection *selection = g->selection;
        attempts = 0; fail_after = site;
        int result = gm_geometry_prepare(g, t); fail_after = -1;
        if (result < 0) {
            ++failures;
            assert(g->selection == selection && !g->patches && !g->surface && !g->edges);
            assert(!g->last_identity && !memcmp(info, g->info, sizeof(info)));
            assert(!memcmp(memory, gm_geometry_memory(), sizeof(memory)) && live_bytes == bytes);
            assert(!gm_mesh_memory()[0] && !gm_mesh_memory()[1]);
            assert(gm_geometry_prepare(g, t) == 1);
        }
        gm_geometry_destroy(g); gm_terrain_destroy(t); gm_camera_destroy(view); empty();
        if (result >= 0) break;
        assert(site < 999);
    }
    assert(failures > 20);
}
static void memory(void) {
    // The reserved flag uses existing padding: all prior mesh offsets and size stay fixed.
    typedef struct { double origin[3]; uint32_t count, index_count; float *vertices;
        uint32_t *indices; double *locations; double longitude; uint32_t references; } PreviousMesh;
    assert(sizeof(PreviousMesh) == sizeof(GmMesh));
    assert(offsetof(PreviousMesh, references) == offsetof(GmMesh, references));
    assert(offsetof(PreviousMesh, locations) == offsetof(GmMesh, locations));
    GmMesh *handmade = calloc(1, sizeof(*handmade)); assert(handmade); handmade->references = 1;
    gm_mesh_destroy(handmade); assert(gm_mesh_memory()[0] == 0);
    for (int site = 0; site < 5; ++site) {
        attempts = 0; fail_after = site;
        assert(!gm_mesh_create(GM_EQUIRECTANGULAR, 1, 1, 0, 3, NULL, 0, 0, NULL));
        fail_after = -1; empty();
    }
    GmCamera *view = camera(); size_t camera_bytes = live_bytes;
    GmGeometry *g = gm_geometry_create(0, 0); assert(g);
    assert(!gm_geometry_select(g, view, 1, 16, 1, NULL) && gm_geometry_prepare(g, NULL) == 1);
    const double *physical = gm_mesh_memory(), *owned = gm_geometry_memory();
    assert(owned[0] == 1 && owned[1] + physical[1] == (double)(live_bytes - camera_bytes));
    assert(owned[2] == physical[1] && owned[3] == 0);
    GmMesh *retained = g->patches[0].mesh; double bytes = physical[1];
    assert(gm_mesh_retain(retained) && physical[1] == bytes);
    int attempts_before = attempts; gm_geometry_observe(0); gm_geometry_memory(); gm_geometry_info(g); gm_geometry_patches(g);
    assert(attempts == attempts_before);
    gm_geometry_destroy(g); assert(owned[0] == 0 && owned[1] == 0 && owned[2] == 0);
    assert(physical[0] == 1 && physical[1] == (double)geometry_mesh_bytes(retained));
    gm_mesh_destroy(retained); gm_camera_destroy(view);
}
static void seams(void) {
    GmCamera *view = camera(); GmTerrain *t = terrain(100);
    GmGeometry *ground = gm_geometry_create(0, 1), *shell = gm_geometry_create(0, 0);
    assert(ground && shell && !gm_geometry_select(ground, view, 1, 16, 1, t));
    // A deterministic mixed-level neighboring selection exercises connectivity
    // independently of changing camera thresholds. Selection itself is tested in parity.
    GmTile tiles[2] = {{3,7,3},{3,8,3}}; uint32_t grids[2] = {5,6};
    ground->selection->count = 2;
    memcpy(ground->selection->tiles, tiles, sizeof(tiles));
    memcpy(ground->selection->grids, grids, sizeof(grids));
    assert(gm_geometry_prepare(ground, t) == 1);
    GmEdges *edges = gm_edges_create_levels(GM_EQUIRECTANGULAR, tiles, 2, grids); assert(edges);
    assert(edges->offsets[8] > 0);
    for (uint32_t i = 0; i < 2; ++i) {
        const GmGeometryPatch *p = ground->patches + i;
        GmMesh *m = gm_mesh_create(GM_EQUIRECTANGULAR, tiles[i].z, tiles[i].x, tiles[i].y,
            grids[i], edges, i, 0, t); assert(m);
        assert(p->vertex_count == m->count && p->index_count == m->index_count);
        assert(!memcmp(p->vertices, m->vertices, (size_t)m->count * GM_RASTER_PLANES * sizeof(float)));
        assert(!memcmp(p->indices, m->indices, (size_t)m->index_count * sizeof(uint32_t)));
        assert(!memcmp(p->origin, m->origin, sizeof(m->origin)));
        gm_mesh_destroy(m);
    }
    gm_edges_destroy(edges);
    assert(!gm_geometry_select(shell, view, 1, 16, 1, t) && gm_geometry_prepare(shell, t) == 1);
    assert(gm_geometry_surface(shell) == NULL && gm_geometry_surface(ground) != NULL);
    const GmGeometryPatch *p = shell->patches;
    double radius = hypot(hypot(p->origin[0], p->origin[1]), p->origin[2]);
    assert(fabs(radius - GM_RADIUS) < 1e-8);
    p = ground->patches;
    radius = hypot(hypot(p->origin[0], p->origin[1]), p->origin[2]);
    assert(fabs(radius - GM_RADIUS - 100) < 1e-8);
    GmMesh *saved = shell->patches[0].mesh;
    gm_terrain_clear(t);
    assert(!gm_geometry_prepare(shell, t) && shell->patches[0].mesh == saved);
    assert(gm_geometry_prepare(ground, t) == 1 && gm_surface_info(gm_geometry_surface(ground))[1] == 0);
    gm_geometry_destroy(ground); gm_geometry_destroy(shell); gm_terrain_destroy(t); gm_camera_destroy(view);
}
static void canonical_world(void) {
    GmTerrain *ground = terrain(1000);
    uint32_t matched = 0;
    for (int projection = 0; projection < 2; ++projection) {
        GmTilingScheme scheme = projection ? GM_EQUIRECTANGULAR : GM_WEB_MERCATOR;
        uint32_t columns = projection ? 16 : 8;
        for (int boundary = 0; boundary < 3; ++boundary) {
            GmTile tiles[2] = {{3, columns / 2 - 1, boundary == 2 ? 0 : 3},
                               {3, columns / 2, boundary == 2 ? 0 : 3}};
            if (boundary == 1) { tiles[0].x = columns - 1; tiles[1].x = 0; }
            uint32_t grids[2] = {5, 6};
            GmEdges *edges = gm_edges_create_levels(scheme, tiles, 2, grids); assert(edges);
            for (int elevated = 0; elevated < 2; ++elevated) {
                GmMesh *meshes[2];
                for (uint32_t n = 0; n < 2; ++n) {
                    meshes[n] = gm_mesh_create(scheme, tiles[n].z, tiles[n].x, tiles[n].y,
                        grids[n], edges, n, 250, elevated ? ground : NULL);
                    assert(meshes[n]);
                }
                assert(memcmp(meshes[0]->origin, meshes[1]->origin, sizeof(meshes[0]->origin)));
                // The GPU must receive a canonical world representation in addition
                // to the unchanged local positions used by the surface BVH.
                assert(GM_RASTER_PLANES == 14);
                for (uint32_t n = 0; n < 2; ++n) {
                    const GmMesh *m = meshes[n];
                    for (uint32_t i = 0; i < m->count; ++i) {
                        double lng = m->locations[i], lat = m->locations[m->count + i], normal[3];
                        gm_normal(lng, lat, normal);
                        if (lat == 90 || lat == -90) { normal[0] = normal[1] = 0; normal[2] = lat > 0 ? 1 : -1; }
                        double radius = GM_RADIUS + (elevated ? gm_terrain_sample(ground, lng, lat).height : 250);
                        for (uint32_t axis = 0; axis < 3; ++axis) {
                            double world = normal[axis] * radius;
                            float local = (float)(world - m->origin[axis]), high = (float)world;
                            float low = (float)(world - high);
                            assert(!memcmp(m->vertices + axis * m->count + i, &local, sizeof(float)));
                            float expected_normal = (float)normal[axis];
                            assert(!memcmp(m->vertices + (5 + axis) * m->count + i, &expected_normal, sizeof(float)));
                            assert(!memcmp(m->vertices + (8 + axis) * m->count + i, &high, sizeof(float)));
                            assert(!memcmp(m->vertices + (11 + axis) * m->count + i, &low, sizeof(float)));
                            assert(fabs((double)high + low - world) < 1e-7);
                        }
                        // Original UVs and normals keep their prior planes and values.
                        assert(m->vertices[3 * m->count + i] >= 0 && m->vertices[3 * m->count + i] <= 1);
                        assert(m->vertices[4 * m->count + i] >= 0 && m->vertices[4 * m->count + i] <= 1);
                    }
                }
                uint32_t common = 0;
                const GmMesh *a = meshes[0], *b = meshes[1];
                for (uint32_t i = 0; i < a->count; ++i) for (uint32_t j = 0; j < b->count; ++j) {
                    double latitude = a->locations[a->count + i];
                    if (latitude != b->locations[b->count + j]) continue;
                    if (fabs(latitude) != 90 && gm_wrap(a->locations[i]) != gm_wrap(b->locations[j])) continue;
                    for (uint32_t plane = 8; plane < 14; ++plane)
                        assert(!memcmp(a->vertices + plane * a->count + i,
                            b->vertices + plane * b->count + j, sizeof(float)));
                    ++common;
                }
                assert(common >= 9); matched += common;
                ++canonical_pairs; canonical_shared_vertices += common;
                gm_mesh_destroy(meshes[0]); gm_mesh_destroy(meshes[1]);
            }
            gm_edges_destroy(edges);
        }
    }
    assert(matched >= 108);
    gm_terrain_destroy(ground);
}

// These supplement the existing-engine RED cases after the shared API is built.
// They do not treat an unavailable baseline API as meaningful RED evidence.
static void sharing_selection(GmGeometry *g, GmCamera *view, const GmTile *tiles,
    const uint32_t *grids, uint32_t count) {
    assert(gm_geometry_select(g, view, 1, 16, 1, NULL) == 0);
    g->selection->count = count;
    memcpy(g->selection->tiles, tiles, (size_t)count * sizeof(*tiles));
    memcpy(g->selection->grids, grids, (size_t)count * sizeof(*grids));
}
static void sharing_account(size_t fixed) {
    // All live allocations here are camera, geometry/pool keys, or unique meshes.
    // Reference byte sums must not be added to the unique mesh payload total.
    assert(gm_geometry_memory()[1] + gm_mesh_memory()[1] == (double)(live_bytes - fixed));
}
static void sharing_keys(void) {
    GmCamera *view = camera(); size_t fixed = live_bytes;
    GmGeometryPool *pool = gm_geometry_pool_create(); assert(pool);
    GmGeometry *a = gm_geometry_create_shared(250, pool), *b = gm_geometry_create_shared(250, pool);
    GmGeometry *c = gm_geometry_create_shared(250, pool), *d = gm_geometry_create_shared(251, pool);
    assert(a && b && c && d);
    GmTile tiles[2] = {{3,7,3},{3,8,3}};
    uint32_t mixed[2] = {5,6}, flat[2] = {5,5};
    sharing_selection(a, view, tiles, mixed, 2);
    assert(gm_geometry_prepare(a, NULL) == 1 && a->edges->offsets[8] > 0);
    double payload = gm_mesh_memory()[1];
    sharing_selection(b, view, tiles, mixed, 2);
    assert(gm_geometry_prepare(b, NULL) == 1);
    assert(a->selection != b->selection && a->patches != b->patches);
    for (uint32_t i = 0; i < 2; ++i) assert(a->patches[i].mesh == b->patches[i].mesh);
    assert(gm_mesh_memory()[0] == 2 && gm_mesh_memory()[1] == payload);
    assert(gm_geometry_memory()[2] == a->info[6] + b->info[6]);
    sharing_selection(c, view, tiles, flat, 2);
    assert(gm_geometry_prepare(c, NULL) == 1);
    assert(c->patches[0].grid == a->patches[0].grid);
    assert(c->patches[0].mesh != a->patches[0].mesh); // Same address/grid, different ordered edge cuts.
    sharing_selection(d, view, tiles, mixed, 2);
    assert(gm_geometry_prepare(d, NULL) == 1 && d->patches[0].mesh != a->patches[0].mesh);
    sharing_account(fixed);
    GmMesh *saved = b->patches[0].mesh;
    gm_geometry_lose(a); // Frees the original owner's edges; the pool owns its key.
    assert(b->patches[0].mesh == saved);
    assert(gm_geometry_prepare(a, NULL) == 1 && a->patches[0].mesh == saved);
    sharing_account(fixed);
    gm_geometry_pool_destroy(pool); // Geometry leases keep the scope alive.
    gm_geometry_destroy(a); gm_geometry_destroy(c); gm_geometry_destroy(d);
    assert(b->patches[0].mesh == saved);
    gm_geometry_destroy(b); gm_camera_destroy(view);
}
static void sharing_equal(GmGeometry *a, GmGeometry *reference) {
    assert(a->selection->count == reference->selection->count);
    assert(a->selection->split_count == reference->selection->split_count);
    assert(a->selection->limited == reference->selection->limited);
    assert(!memcmp(a->selection->tiles, reference->selection->tiles, a->selection->count * sizeof(GmTile)));
    assert(!memcmp(a->selection->grids, reference->selection->grids, a->selection->count * sizeof(uint32_t)));
    assert(!memcmp(a->selection->splits, reference->selection->splits, a->selection->split_count * sizeof(GmTile)));
    assert(a->count == reference->count);
    for (uint32_t i = 0; i < a->count; ++i) {
        GmGeometryPatch *p = a->patches + i, *r = reference->patches + i;
        assert(p->identity == r->identity && p->z == r->z && p->x == r->x && p->y == r->y && p->grid == r->grid);
        assert(p->vertex_count == r->vertex_count && p->index_count == r->index_count);
        assert(!memcmp(p->origin, r->origin, sizeof(p->origin)));
        assert(!memcmp(p->vertices, r->vertices, (size_t)p->vertex_count * GM_RASTER_PLANES * sizeof(float)));
        assert(!memcmp(p->indices, r->indices, (size_t)p->index_count * sizeof(uint32_t)));
        assert(!memcmp(p->mesh->locations, r->mesh->locations, (size_t)p->vertex_count * 2 * sizeof(double)));
    }
}
static void sharing_history(void) {
    GmCamera *view = camera();
    GmGeometryPool *pool = gm_geometry_pool_create(); assert(pool);
    GmGeometry *a = gm_geometry_create_shared(250, pool), *b = gm_geometry_create_shared(250, pool);
    GmGeometry *ra = gm_geometry_create(250, 0), *rb = gm_geometry_create(250, 0);
    assert(a && b && ra && rb);
    for (uint32_t step = 0; step < 3; ++step) {
        gm_camera_update(view, step * 15, step * 5, 12000000 - step * 1000000, step * 3, 0, 800, 600, 45);
        assert(!gm_geometry_select(a, view, 1, 16, 1, NULL));
        assert(!gm_geometry_select(ra, view, 1, 16, 1, NULL));
        assert(gm_geometry_prepare(a, NULL) >= 0 && gm_geometry_prepare(ra, NULL) >= 0);
        sharing_equal(a, ra);
        if (step) {
            // Later participation and a different quality preserve this owner's
            // independently computed history instead of adopting a leader's state.
            assert(!gm_geometry_select(b, view, 1, 8, 2, NULL));
            assert(!gm_geometry_select(rb, view, 1, 8, 2, NULL));
            assert(gm_geometry_prepare(b, NULL) >= 0 && gm_geometry_prepare(rb, NULL) >= 0);
            sharing_equal(b, rb);
        }
    }
    gm_geometry_destroy(a); gm_geometry_destroy(b); gm_geometry_destroy(ra); gm_geometry_destroy(rb);
    gm_geometry_pool_destroy(pool); gm_camera_destroy(view);
}
static void sharing_lifecycle(void) {
    GmCamera *view = camera(); size_t fixed = live_bytes;
    fail_after = attempts;
    assert(!gm_geometry_pool_create()); fail_after = -1;
    assert(live_bytes == fixed && geometry_memory[1] == 0);
    GmGeometryPool *pool = gm_geometry_pool_create(); assert(pool);
    size_t scoped = live_bytes;
    fail_after = attempts;
    assert(!gm_geometry_create_shared(0, pool)); fail_after = -1;
    assert(live_bytes == scoped && pool->references == 1);
    pool->references = UINT32_MAX;
    assert(!gm_geometry_create_shared(0, pool) && live_bytes == scoped);
    pool->references = 1;
    GmGeometry *a = gm_geometry_create_shared(0, pool), *b = gm_geometry_create_shared(-0.0, pool);
    assert(a && b);
    GmTile tile = {3,7,3}; uint32_t grid = 4;
    sharing_selection(a, view, &tile, &grid, 1);
    sharing_selection(b, view, &tile, &grid, 1);
    assert(gm_geometry_prepare(a, NULL) == 1);
    GmMesh *mesh = a->patches[0].mesh;
    uint32_t references = mesh->references;
    mesh->references = UINT32_MAX;
    double before[8]; memcpy(before, b->info, sizeof(before)); size_t bytes = live_bytes;
    assert(gm_geometry_prepare(b, NULL) == GM_GEOMETRY_CAPACITY);
    assert(!b->patches && !memcmp(before, b->info, sizeof(before)) && live_bytes == bytes);
    mesh->references = references;
    uint32_t uses = pool->entries->uses; pool->entries->uses = UINT32_MAX;
    assert(gm_geometry_prepare(b, NULL) == GM_GEOMETRY_CAPACITY && live_bytes == bytes);
    pool->entries->uses = uses;
    assert(gm_geometry_prepare(b, NULL) == 1 && b->patches[0].mesh == mesh);
    const GmGeometryPatch *patches = a->patches; references = mesh->references;
    assert(!gm_geometry_prepare(a, NULL) && a->patches == patches && mesh->references == references);
    sharing_account(fixed);
    assert(gm_mesh_retain(mesh)); // A packet/GPU lease can outlive all geometry entries.
    gm_geometry_destroy(a); gm_geometry_destroy(b);
    assert(pool->entries == NULL && gm_geometry_memory()[1] == sizeof(*pool));
    gm_geometry_pool_destroy(pool);
    assert(gm_geometry_memory()[1] == 0 && gm_mesh_memory()[0] == 1 && mesh->references == 1);
    gm_mesh_destroy(mesh); gm_camera_destroy(view);
}
static void sharing_allocation(void) {
    int failures = 0, complete = 0;
    for (int site = 0; site < 1000; ++site) {
        GmCamera *view = camera();
        GmGeometryPool *pool = gm_geometry_pool_create(); assert(pool);
        GmGeometry *a = gm_geometry_create_shared(250, pool), *b = gm_geometry_create_shared(250, pool);
        assert(a && b);
        GmTile donor = {3,7,3}, old = {3,0,0}, next[3] = {{3,0,0},{3,7,3},{3,12,5}};
        uint32_t grid = 4, grids[3] = {4,4,4};
        sharing_selection(a, view, &donor, &grid, 1);
        sharing_selection(b, view, &old, &grid, 1);
        assert(gm_geometry_prepare(a, NULL) == 1 && gm_geometry_prepare(b, NULL) == 1);
        sharing_selection(b, view, next, grids, 3);
        const GmGeometryPatch *saved = b->patches;
        GmMesh *old_mesh = saved[0].mesh, *donor_mesh = a->patches[0].mesh;
        uint32_t references = donor_mesh->references;
        float vertices[1024]; uint32_t indices[1024]; double info[8], memory[4];
        assert(old_mesh->count * GM_RASTER_PLANES <= 1024 && old_mesh->index_count <= 1024);
        memcpy(vertices, old_mesh->vertices, old_mesh->count * GM_RASTER_PLANES * sizeof(float));
        memcpy(indices, old_mesh->indices, old_mesh->index_count * sizeof(uint32_t));
        memcpy(info, b->info, sizeof(info)); memcpy(memory, geometry_memory, sizeof(memory));
        size_t bytes = live_bytes; int injected = injected_failures;
        fail_after = attempts + site;
        int result = gm_geometry_prepare(b, NULL);
        fail_after = -1;
        if (result < 0) {
            ++failures;
            assert(injected_failures == injected + 1 && result == GM_GEOMETRY_ALLOCATION);
            assert(b->patches == saved && b->patches[0].mesh == old_mesh && live_bytes == bytes);
            assert(!memcmp(info, b->info, sizeof(info)) && !memcmp(memory, geometry_memory, sizeof(memory)));
            assert(donor_mesh->references == references);
            assert(!memcmp(vertices, old_mesh->vertices, old_mesh->count * GM_RASTER_PLANES * sizeof(float)));
            assert(!memcmp(indices, old_mesh->indices, old_mesh->index_count * sizeof(uint32_t)));
            assert(gm_geometry_prepare(b, NULL) == 1);
        } else {
            assert(injected_failures == injected);
            complete = 1;
        }
        assert(b->patches[0].mesh == old_mesh && b->patches[1].mesh == donor_mesh);
        gm_geometry_destroy(a); gm_geometry_destroy(b); gm_geometry_pool_destroy(pool); gm_camera_destroy(view);
        empty();
        if (complete) break;
    }
    assert(failures > 0 && complete);
}

static void grid_angles(void) {
    const uint32_t segments = 32;
    angle_calls = 0;
    GmMesh *m = gm_mesh_create(GM_EQUIRECTANGULAR, 10, 1025, 513, 15, NULL, 0, 40, NULL);
    assert(m && m->count > 2000);
    // Both the corner grid and the cell centres have only O(segments) distinct angles.
    assert(angle_calls > 0 && angle_calls <= 10 * (segments + 1));
    gm_mesh_destroy(m);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "parity")) parity();
    else if (!strcmp(argv[1], "reuse")) reuse();
    else if (!strcmp(argv[1], "revisit")) revisit();
    else if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "local")) local();
    else if (!strcmp(argv[1], "ordering")) ordering();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else if (!strcmp(argv[1], "selection-allocation")) selection_allocation();
    else if (!strcmp(argv[1], "surface-allocation")) surface_allocation();
    else if (!strcmp(argv[1], "memory")) memory();
    else if (!strcmp(argv[1], "seams")) seams();
    else if (!strcmp(argv[1], "canonical-world")) canonical_world();
    else if (!strcmp(argv[1], "grid-angles")) grid_angles();
    else if (!strcmp(argv[1], "initial-allocation")) initial_allocation();
    else if (!strcmp(argv[1], "sharing-keys")) sharing_keys();
    else if (!strcmp(argv[1], "sharing-history")) sharing_history();
    else if (!strcmp(argv[1], "sharing-lifecycle")) sharing_lifecycle();
    else if (!strcmp(argv[1], "sharing-allocation")) sharing_allocation();
    else return 2;
    empty();
    if (getenv("GM_GEOMETRY_REPORT"))
        fprintf(stderr, "{\"scenario\":\"%s\",\"injectedFailures\":%d,\"currentBytes\":%zu,\"peakRequestedBytes\":%zu,\"geometrySize\":%zu,\"selectionSize\":%zu,\"descriptorSize\":%zu,\"meshSize\":%zu,\"canonicalPairs\":%u,\"canonicalSharedVertices\":%u}\n",
            argv[1], injected_failures, live_bytes, peak_bytes, sizeof(GmGeometry),
            sizeof(GmSelection), sizeof(GmGeometryPatch), sizeof(GmMesh), canonical_pairs, canonical_shared_vertices);
    puts("ok"); return 0;
}
