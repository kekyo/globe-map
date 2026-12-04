#include "terrain.h"
#include "elevation-txt.h"
#include "elevation-halo.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Exercise real public owners without exposing or editing their private layout. */
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[4096];
/* Linker callbacks mutate these outside the compiler's malloc side-effect model. */
static volatile size_t live_bytes, peak_bytes;
static volatile unsigned allocation_calls, fail_after, refusals;
static unsigned checks, rejected, admitted;
static int wide_pointer;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static int refuse(void) {
    ++allocation_calls;
    if (fail_after && !--fail_after) { ++refusals; return 1; }
    return 0;
}
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 4096; ++i) if (!allocations[i].pointer) {
        allocations[i].pointer = pointer; allocations[i].bytes = bytes;
        live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    return refuse() ? NULL : remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    assert(!count || bytes <= SIZE_MAX / count);
    return refuse() ? NULL : remember(__real_calloc(count, bytes), count * bytes);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    (void)pointer; (void)bytes;
    /* None of the public fixture APIs requires realloc. */
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 4096; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        allocations[i].pointer = NULL; allocations[i].bytes = 0;
        __real_free(pointer); return;
    }
    assert(0);
}

static const double bounds[4] = {0, 2, 2, 0};
static const double queries[3][4] = {{1, 1, 1, 1}, {0, 2, 2, 0}, {100, 20, 101, 19}};
static void empty(void) {
    assert(live_bytes == 0);
    const double *grids = gm_height_grid_memory(), *samples = gm_elevation_memory();
    for (unsigned i = 0; i < 4; ++i) assert(grids[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(samples[i] == 0);
    ++checks;
}
static GmTerrain *owner(void) {
    GmTerrain *terrain = gm_terrain_create(); assert(terrain);
    assert(gm_terrain_identity(terrain) != 0); return terrain;
}
static GmHeightGrid *copied(const double *b, float value, const uint8_t *mask) {
    const float values[4] = {value, value, value, value};
    const uint8_t valid[4] = {1, 1, 1, 1};
    GmHeightGrid *grid = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, b, values, mask ? mask : valid, 4, NULL);
    assert(grid); return grid;
}
static GmElevationSamples *decoded(const char *text) {
    uint32_t length = (uint32_t)strlen(text);
    GmElevationTxt *job = gm_elevation_txt_create(2, 2, length); assert(job);
    memcpy(gm_elevation_txt_input(job), text, length);
    int status;
    do { status = gm_elevation_txt_step(job, UINT32_MAX, UINT32_MAX); } while (!status);
    assert(status == 1);
    GmElevationSamples *samples = gm_elevation_txt_take(job); assert(samples);
    gm_elevation_txt_destroy(job); return samples;
}
static GmHeightGrid *shared(GmElevationSamples *samples, const double *b) {
    GmHeightGrid *grid = gm_height_grid_from_samples(samples, 2, 2,
        GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, b);
    assert(grid); return grid;
}
static void entry(GmTerrainInput *input, uint32_t key, uint32_t parent,
    uint32_t level, GmHeightGrid *grid, const double *b) {
    /* Initialize padding too: snapshots below compare actual input bytes. */
    memset(input, 0, sizeof(*input));
    input->key = key; input->parent = parent; input->level = level; input->grid = grid;
    memcpy(input->bounds, b, sizeof(input->bounds));
}
static void sample(GmTerrain *terrain, double longitude, double latitude,
    GmHeightStatus status, double height) {
    GmTerrainSample result = gm_terrain_sample(terrain, longitude, latitude);
    assert(result.status == status && result.height == height);
    assert(gm_terrain_status(terrain, longitude, latitude) == status);
    ++checks;
}
static void accept(GmTerrain *terrain, const GmTerrainInput *inputs, uint32_t count,
    uint32_t retain, double minimum, double maximum) {
    unsigned char saved[sizeof(GmTerrainInput) * 256];
    assert(count <= 256);
    if (count) memcpy(saved, inputs, count * sizeof(*inputs));
    assert(gm_terrain_replace_entries(terrain, inputs, count, retain, minimum, maximum));
    if (count) assert(!memcmp(saved, inputs, count * sizeof(*inputs)));
    ++admitted; ++checks;
}

typedef struct {
    double info[10], grids[4], samples[7];
    GmTerrainSample sample;
    uint64_t identity;
    size_t live;
    int geometry[3][3], status[3][3];
} Snapshot;
static Snapshot snapshot(GmTerrain *terrain) {
    Snapshot result;
    memcpy(result.info, gm_terrain_info(terrain), sizeof(result.info));
    memcpy(result.grids, gm_height_grid_memory(), sizeof(result.grids));
    memcpy(result.samples, gm_elevation_memory(), sizeof(result.samples));
    result.identity = gm_terrain_identity(terrain); result.live = live_bytes;
    result.sample = gm_terrain_sample(terrain, 1, 1);
    double revisions[3] = {0, fmax(0, result.info[0] - 1), result.info[0]};
    for (unsigned i = 0; i < 3; ++i) for (unsigned j = 0; j < 3; ++j) {
        result.geometry[i][j] = gm_terrain_region_changed(terrain, revisions[i], queries[j]);
        result.status[i][j] = gm_terrain_status_region_changed(terrain, revisions[i], queries[j]);
    }
    return result;
}
static void unchanged(GmTerrain *terrain, const Snapshot *before) {
    Snapshot after = snapshot(terrain);
    assert(!memcmp(before->info, after.info, sizeof(after.info)));
    assert(!memcmp(before->grids, after.grids, sizeof(after.grids)));
    assert(!memcmp(before->samples, after.samples, sizeof(after.samples)));
    assert(!memcmp(before->geometry, after.geometry, sizeof(after.geometry)));
    assert(!memcmp(before->status, after.status, sizeof(after.status)));
    assert(before->identity == after.identity && before->live == after.live);
    assert(before->sample.height == after.sample.height && before->sample.status == after.sample.status);
    assert(before->sample.longitude_gradient == after.sample.longitude_gradient);
    assert(before->sample.latitude_gradient == after.sample.latitude_gradient);
    ++checks;
}
static void reject(GmTerrain *terrain, const GmTerrainInput *inputs, uint32_t count,
    uint32_t retain, double minimum, double maximum) {
    Snapshot before = snapshot(terrain);
    unsigned char saved[sizeof(GmTerrainInput) * 256];
    if (inputs && count <= 256) memcpy(saved, inputs, count * sizeof(*inputs));
    assert(!gm_terrain_replace_entries(terrain, inputs, count, retain, minimum, maximum));
    if (inputs && count <= 256) assert(!memcmp(saved, inputs, count * sizeof(*inputs)));
    unchanged(terrain, &before); ++rejected;
}

/* Public admission must preserve real host pointers, not only Wasm32 words. */
static void single(void) {
    GmTerrain *terrain = owner();
    GmHeightGrid *grid = copied(bounds, 42, NULL);
    assert(sizeof(void *) == 8);
    /* The JS runner requires a high address on normal/ASan heaps. Valgrind may
       deliberately allocate below 4 GiB; it still checks the same public calls. */
    wide_pointer = (uintptr_t)grid > UINT32_MAX;
    assert(gm_terrain_replace(terrain, grid)); ++admitted;
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 42);
    /* Transferred descriptors remain owned even if the former caller destroys them. */
    gm_height_grid_destroy(grid);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 42);
    GmElevationSamples *samples = decoded("70,70\n70,70");
    GmHeightGrid *next = shared(samples, bounds);
    assert(gm_terrain_replace(terrain, next)); ++admitted;
    gm_elevation_samples_release(samples);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    assert(gm_terrain_info(terrain)[7] == 0);
    assert(!gm_terrain_replace(NULL, next) && !gm_terrain_replace(terrain, NULL));
    assert(!gm_terrain_replace(terrain, next));
    gm_terrain_destroy(terrain); empty();
}
static void typed(void) {
    GmTerrain *terrain = owner();
    const uint64_t identity = gm_terrain_identity(terrain);
    GmTerrainInput input;
    entry(&input, 5, 0, 3, copied(bounds, 70, NULL), bounds);
    unsigned calls = allocation_calls;
    accept(terrain, &input, 1, 0, 0, 100);
    assert(allocation_calls == calls + 1);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    sample(terrain, 20, 20, GM_HEIGHT_OUTSIDE, 0);
    assert(gm_terrain_info(terrain)[0] == 1 && gm_terrain_info(terrain)[4] == 4);
    assert(gm_terrain_info(terrain)[8] == 0 && gm_terrain_info(terrain)[9] == 100);
    assert(gm_terrain_identity(terrain) == identity);
    Snapshot accepted = snapshot(terrain);
    input.key = 999; input.parent = 999; input.level = 28; input.grid = NULL;
    for (unsigned i = 0; i < 4; ++i) input.bounds[i] = NAN;
    unchanged(terrain, &accepted);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    gm_terrain_clear(terrain);
    sample(terrain, 1, 1, GM_HEIGHT_BASE, 0);
    assert(gm_terrain_info(terrain)[0] == 2 && gm_terrain_info(terrain)[5] == 0);
    Snapshot before = snapshot(terrain);
    gm_terrain_clear(terrain); unchanged(terrain, &before);
    assert(gm_terrain_identity(terrain) == identity);
    gm_terrain_destroy(terrain); empty();
}
static void shared_lifetime(void) {
    GmElevationSamples *samples = decoded("10,20\n30,40");
    GmHeightGrid *first = shared(samples, bounds);
    GmHeightGrid *second = gm_height_grid_clone_shared(first); assert(second);
    assert(gm_elevation_samples_info(samples)[7] == 3);
    GmTerrain *a = owner(), *b = owner();
    GmTerrainInput input;
    entry(&input, 1, 0, 0, first, bounds); accept(a, &input, 1, 0, 0, 40);
    entry(&input, 2, 0, 0, second, bounds); accept(b, &input, 1, 0, 0, 40);
    assert(gm_elevation_samples_info(samples)[7] == 3);
    assert(gm_elevation_memory()[1] == 1 && gm_height_grid_memory()[2] == 0);
    gm_elevation_samples_release(samples);
    gm_terrain_destroy(a);
    sample(b, 1, 1, GM_HEIGHT_VALID, 25);
    assert(gm_elevation_memory()[2] == 1);
    gm_terrain_destroy(b); empty();
}
static void history(void) {
    GmTerrain *terrain = owner();
    GmTerrainInput input;
    entry(&input, 9, 0, 1, copied(bounds, 100, NULL), bounds);
    accept(terrain, &input, 1, 1, 0, 400);
    entry(&input, 9, 0, 1, copied(bounds, 200, NULL), bounds);
    accept(terrain, &input, 1, 1, 0, 400);
    assert(gm_terrain_info(terrain)[7] == 1 && gm_height_grid_memory()[0] == 2);
    entry(&input, 9, 0, 1, NULL, bounds); accept(terrain, &input, 1, 1, 0, 400);
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 200);
    assert(gm_height_grid_memory()[0] == 1);
    const uint8_t missing[4] = {0, 0, 0, 0}, partial[4] = {1, 0, 0, 0};
    entry(&input, 9, 0, 1, copied(bounds, 300, missing), bounds);
    accept(terrain, &input, 1, 1, 0, 400);
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 200);
    entry(&input, 9, 0, 1, copied(bounds, 300, partial), bounds);
    accept(terrain, &input, 1, 1, 0, 400);
    sample(terrain, 0, 2, GM_HEIGHT_VALID, 300);
    sample(terrain, 2, 0, GM_HEIGHT_PREVIOUS, 200);
    entry(&input, 9, 0, 1, NULL, bounds); accept(terrain, &input, 1, 1, 0, 400);
    sample(terrain, 0, 2, GM_HEIGHT_PREVIOUS, 300);
    /* Only the newest valid grid is retained: older valid cells do not reappear. */
    sample(terrain, 2, 0, GM_HEIGHT_NO_DATA, 0);
    assert(gm_height_grid_memory()[0] == 1);
    accept(terrain, NULL, 0, 1, 0, 400);
    sample(terrain, 1, 1, GM_HEIGHT_OUTSIDE, 0);
    accept(terrain, &input, 1, 1, 0, 400);
    sample(terrain, 0, 2, GM_HEIGHT_NO_DATA, 0);
    gm_terrain_destroy(terrain); empty();
}
static void parent(void) {
    const double outer[4] = {0, 4, 4, 0}, child[4] = {0, 1, 1, 0};
    GmTerrain *terrain = owner(); GmTerrainInput inputs[3];
    entry(inputs, 1, 0, 0, copied(outer, 10, NULL), outer);
    entry(inputs + 1, 2, 1, 1, copied(bounds, 100, NULL), bounds);
    entry(inputs + 2, 3, 2, 2, NULL, child);
    accept(terrain, inputs, 3, 1, 0, 400);
    sample(terrain, 0.5, 0.5, GM_HEIGHT_PARENT, 100);
    entry(inputs, 1, 0, 0, copied(outer, 20, NULL), outer);
    entry(inputs + 1, 2, 1, 1, NULL, bounds);
    const uint8_t partial[4] = {1, 0, 0, 0};
    entry(inputs + 2, 3, 2, 2, copied(child, 300, partial), child);
    accept(terrain, inputs, 3, 1, 0, 400);
    sample(terrain, 0, 1, GM_HEIGHT_VALID, 300);
    sample(terrain, 0.5, 0.5, GM_HEIGHT_PARENT_PREVIOUS, 100);
    sample(terrain, 3, 3, GM_HEIGHT_VALID, 20);
    /* Reordering and selecting a different valid parent preserve the child's own history. */
    entry(inputs, 3, 1, 2, NULL, child);
    entry(inputs + 1, 1, 0, 0, NULL, outer);
    accept(terrain, inputs, 2, 1, 0, 400);
    sample(terrain, 0, 1, GM_HEIGHT_PREVIOUS, 300);
    sample(terrain, 0.5, 0.5, GM_HEIGHT_PARENT_PREVIOUS, 20);
    gm_terrain_destroy(terrain); empty();
}
static void atomic(void) {
    GmTerrain *terrain = owner(); GmTerrainInput inputs[2];
    entry(inputs, 1, 0, 0, copied(bounds, 42, NULL), bounds);
    accept(terrain, inputs, 1, 0, 0, 100);
    GmHeightGrid *accepted = inputs[0].grid, *candidate = copied(bounds, 70, NULL);
    entry(inputs, 2, 0, 0, candidate, bounds);
    reject(terrain, inputs, 1, 0, 0, 69);
    reject(terrain, inputs, 1, 0, 71, 100);
    reject(terrain, inputs, 1, 2, 0, 100);
    reject(terrain, inputs, 1, 0, NAN, 100);
    reject(terrain, inputs, 1, 0, 0, INFINITY);
    reject(terrain, inputs, 1, 0, 100, 0);
    reject(terrain, inputs, 1, 0, -GM_RADIUS, 100);
    reject(terrain, inputs, 1, 0, 0, FLT_MAX);
    reject(terrain, NULL, 1, 0, 0, 100);
    reject(terrain, NULL, UINT32_MAX, 0, 0, 100);
    inputs[0].key = 0; reject(terrain, inputs, 1, 0, 0, 100);
    inputs[0].key = 2; inputs[0].parent = 2; reject(terrain, inputs, 1, 0, 0, 100);
    inputs[0].parent = 3; reject(terrain, inputs, 1, 0, 0, 100);
    inputs[0].parent = 0; inputs[0].level = 28; reject(terrain, inputs, 1, 0, 0, 100);
    inputs[0].level = 0;
    entry(inputs + 1, 2, 0, 0, NULL, bounds); reject(terrain, inputs, 2, 0, 0, 100);
    inputs[1].key = 3; inputs[1].grid = candidate; reject(terrain, inputs, 2, 0, 0, 100);
    inputs[1].grid = NULL; reject(terrain, inputs, 2, 0, 0, 100);
    inputs[1].parent = 2; reject(terrain, inputs, 2, 0, 0, 100);
    inputs[1].level = 1; inputs[1].bounds[2] = 3; reject(terrain, inputs, 2, 0, 0, 100);
    inputs[0].grid = accepted; reject(terrain, inputs, 1, 0, 0, 100);
    inputs[0].grid = candidate;
    assert(!gm_terrain_replace_entries(NULL, inputs, 1, 0, 0, 100));
    /* A rejected candidate is still transferable, and previous state remains readable. */
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 42);
    GmTerrain *second = owner(); accept(second, inputs, 1, 0, 0, 100);
    sample(second, 1, 1, GM_HEIGHT_VALID, 70);
    gm_terrain_destroy(second); gm_terrain_destroy(terrain); empty();
}
static void exact_bounds(void) {
    GmTerrain *terrain = owner(); GmTerrainInput input;
    GmHeightGrid *grid = copied(bounds, 42, NULL);
    entry(&input, 1, 0, 2, grid, bounds);
    input.bounds[1] = nextafter(bounds[1], INFINITY);
    reject(terrain, &input, 1, 0, 0, 100);
    input.bounds[1] = bounds[1]; input.bounds[0] = -0.0;
    reject(terrain, &input, 1, 0, 0, 100);
    input.bounds[0] = 0; accept(terrain, &input, 1, 0, 0, 100);
    entry(&input, 1, 0, 2, NULL, bounds);
    input.bounds[1] = nextafter(bounds[1], INFINITY);
    reject(terrain, &input, 1, 1, 0, 100);
    input.bounds[1] = bounds[1]; input.bounds[0] = -0.0;
    reject(terrain, &input, 1, 1, 0, 100);
    input.bounds[0] = 0; input.level = 3;
    reject(terrain, &input, 1, 1, 0, 100);
    input.level = 2; input.bounds[1] = nextafter(bounds[1], INFINITY);
    /* This candidate agrees with its input; only the retained old coverage differs. */
    GmHeightGrid *changed = copied(input.bounds, 70, NULL);
    input.grid = changed;
    reject(terrain, &input, 1, 1, 0, 100);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 42);
    accept(terrain, &input, 1, 0, 0, 100);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    gm_terrain_destroy(terrain); empty();
}
static void wire(void) {
    GmTerrain *terrain = owner(); GmTerrainInput input;
    entry(&input, 7, 0, 2, copied(bounds, 42, NULL), bounds);
    accept(terrain, &input, 1, 0, 0, 100);
    /* The wire remains a Wasm32 transport. Missing pointers are portable on host. */
    const uint32_t records[4] = {7, 0, 2, 0};
    unsigned calls = allocation_calls;
    assert(gm_terrain_replace_set(terrain, records, bounds, 1, 1, 0, 100)); ++admitted;
    assert(allocation_calls == calls + 1);
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 42);
    entry(&input, 7, 0, 2, NULL, bounds); accept(terrain, &input, 1, 1, 0, 100);
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 42);
    double mismatched[4]; memcpy(mismatched, bounds, sizeof(bounds));
    mismatched[1] = nextafter(bounds[1], INFINITY);
    Snapshot before = snapshot(terrain);
    assert(!gm_terrain_replace_set(terrain, records, mismatched, 1, 1, 0, 100));
    unchanged(terrain, &before); ++rejected;
    assert(gm_terrain_replace_set(terrain, records, bounds, 1, 0, 0, 100)); ++admitted;
    sample(terrain, 1, 1, GM_HEIGHT_NO_DATA, 0);
    entry(&input, 7, 0, 2, copied(bounds, 70, NULL), bounds);
    accept(terrain, &input, 1, 1, 0, 100);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    assert(gm_terrain_info(terrain)[7] == 0);
    assert(gm_terrain_replace_set(terrain, NULL, NULL, 0, 0, 0, 100)); ++admitted;
    accept(terrain, NULL, 0, 0, 0, 100);
    assert(gm_terrain_info(terrain)[1] == 1 && gm_terrain_info(terrain)[6] == 0);
    sample(terrain, 1, 1, GM_HEIGHT_OUTSIDE, 0);
    gm_terrain_clear(terrain); sample(terrain, 1, 1, GM_HEIGHT_BASE, 0);
    gm_terrain_destroy(terrain); empty();
}
static void journal(void) {
    GmTerrain *terrain = owner(); GmTerrainInput input;
    GmElevationSamples *samples = decoded("42,42\n42,42");
    entry(&input, 1, 0, 0, shared(samples, bounds), bounds);
    accept(terrain, &input, 1, 0, 0, 100);
    double revision = gm_terrain_info(terrain)[0];
    GmHeightGrid *clone = gm_height_grid_clone_shared(input.grid); assert(clone);
    entry(&input, 1, 0, 0, clone, bounds); accept(terrain, &input, 1, 0, 0, 100);
    assert(!gm_terrain_region_changed(terrain, revision, bounds));
    assert(!gm_terrain_status_region_changed(terrain, revision, bounds));
    revision = gm_terrain_info(terrain)[0];
    entry(&input, 1, 0, 0, copied(bounds, 70, NULL), bounds);
    accept(terrain, &input, 1, 0, 0, 100);
    assert(gm_terrain_region_changed(terrain, revision, bounds));
    assert(!gm_terrain_status_region_changed(terrain, revision, bounds));
    assert(!gm_terrain_region_changed(terrain, revision, queries[2]));
    revision = gm_terrain_info(terrain)[0];
    entry(&input, 1, 0, 0, NULL, bounds); accept(terrain, &input, 1, 1, 0, 100);
    assert(!gm_terrain_region_changed(terrain, revision, bounds));
    assert(gm_terrain_status_region_changed(terrain, revision, bounds));
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 70);
    revision = gm_terrain_info(terrain)[0];
    gm_terrain_clear(terrain);
    assert(gm_terrain_region_changed(terrain, revision, bounds));
    assert(gm_terrain_status_region_changed(terrain, revision, bounds));
    gm_terrain_destroy(terrain); gm_elevation_samples_release(samples); empty();
}
static void count_limit(void) {
    GmTerrain *terrain = owner(); GmTerrainInput inputs[256];
    for (uint32_t i = 0; i < 256; ++i) {
        double b[4] = {(double)i - 128, 1, (double)i - 127, 0};
        entry(inputs + i, i + 1, 0, 0, NULL, b);
    }
    accept(terrain, inputs, 256, 0, -100, 100);
    assert(gm_terrain_info(terrain)[6] == 256);
    sample(terrain, 1, 0.5, GM_HEIGHT_NO_DATA, 0);
    unsigned calls = allocation_calls;
    reject(terrain, inputs, 257, 0, -100, 100);
    assert(allocation_calls == calls);
    gm_terrain_destroy(terrain); empty();
}
static GmElevationSamples *maximum_halo(void) {
    const uint32_t side = 1024, count = side * side, length = count * 2 - 1;
    GmElevationTxt *txt = gm_elevation_txt_create(side, side, length); assert(txt);
    uint8_t *bytes = gm_elevation_txt_input(txt);
    for (uint32_t i = 0; i < count; ++i) {
        bytes[2 * i] = '1';
        if (i + 1 < count) bytes[2 * i + 1] = (i + 1) % side ? ',' : '\n';
    }
    assert(gm_elevation_txt_step(txt, UINT32_MAX, UINT32_MAX) == 1);
    GmElevationSamples *raw = gm_elevation_txt_take(txt); assert(raw);
    gm_elevation_txt_destroy(txt);
    GmElevationSamples *slots[9] = {NULL}; slots[4] = raw;
    GmElevationHalo *halo = gm_elevation_halo_create(slots); assert(halo);
    gm_elevation_samples_release(raw);
    assert(gm_elevation_halo_step(halo, UINT32_MAX) == 1);
    GmElevationSamples *result = gm_elevation_halo_take(halo); assert(result);
    gm_elevation_halo_destroy(halo);
    assert(gm_elevation_samples_info(result)[2] == 1056784);
    return result;
}
static void capacity(void) {
    GmElevationSamples *samples = maximum_halo();
    GmTerrain *terrain = owner(); GmTerrainInput inputs[13];
    for (unsigned i = 0; i < 13; ++i) {
        double b[4] = {(double)i, 1, (double)i + 1, 0};
        GmHeightGrid *grid = gm_height_grid_from_samples(samples, 1024, 1024,
            GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 2, b);
        assert(grid); entry(inputs + i, i + 1, 0, 0, grid, b);
    }
    assert(gm_elevation_samples_info(samples)[7] == 14);
    reject(terrain, inputs, 13, 0, 0, 1);
    assert(gm_elevation_samples_info(samples)[7] == 14);
    gm_height_grid_destroy(inputs[12].grid); inputs[12].grid = NULL;
    accept(terrain, inputs, 12, 0, 0, 1);
    assert(gm_terrain_info(terrain)[5] <= 64 * 1024 * 1024);
    assert(gm_terrain_info(terrain)[4] == 12 * 1056784);
    sample(terrain, 0.5, 0.5, GM_HEIGHT_VALID, 1);
    GmHeightGrid *candidate = gm_height_grid_clone_shared(inputs[0].grid); assert(candidate);
    for (unsigned i = 0; i < 12; ++i) inputs[i].grid = i ? NULL : candidate;
    /* One new current plus twelve retained descriptors exceeds the same logical cap. */
    reject(terrain, inputs, 12, 1, 0, 1);
    gm_height_grid_destroy(candidate);
    for (unsigned i = 0; i < 12; ++i) inputs[i].grid = NULL;
    accept(terrain, inputs, 12, 1, 0, 1);
    assert(gm_terrain_info(terrain)[7] == 12);
    gm_elevation_samples_release(samples);
    sample(terrain, 0.5, 0.5, GM_HEIGHT_PREVIOUS, 1);
    gm_terrain_destroy(terrain); empty();
}
static void allocation(void) {
    fail_after = 1; assert(!gm_terrain_create()); empty();
    GmTerrain *terrain = owner(); GmTerrainInput input;
    entry(&input, 1, 0, 0, copied(bounds, 42, NULL), bounds);
    accept(terrain, &input, 1, 0, 0, 100);
    GmElevationSamples *samples = decoded("70,70\n70,70");
    GmHeightGrid *grid = shared(samples, bounds);
    entry(&input, 1, 0, 0, grid, bounds);
    unsigned calls = allocation_calls;
    fail_after = 1; reject(terrain, &input, 1, 1, 0, 100);
    assert(allocation_calls == calls + 1 && !fail_after);
    assert(gm_elevation_samples_info(samples)[7] == 2);
    accept(terrain, &input, 1, 1, 0, 100);
    sample(terrain, 1, 1, GM_HEIGHT_VALID, 70);
    const uint32_t wire[4] = {1, 0, 0, 0};
    Snapshot before = snapshot(terrain);
    fail_after = 1;
    assert(!gm_terrain_replace_set(terrain, wire, bounds, 1, 1, 0, 100));
    unchanged(terrain, &before); ++rejected;
    assert(gm_terrain_replace_set(terrain, wire, bounds, 1, 1, 0, 100)); ++admitted;
    sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 70);
    /* Empty acceptance, clear and destruction do not allocate. */
    calls = allocation_calls;
    accept(terrain, NULL, 0, 0, 0, 100);
    gm_terrain_clear(terrain); gm_terrain_destroy(terrain);
    gm_elevation_samples_release(samples);
    assert(allocation_calls == calls && refusals == 3); empty();
}
static void observation(void) {
    for (int enabled = 0; enabled <= 1; ++enabled) {
        gm_elevation_observe(enabled); gm_terrain_observe(enabled);
        GmElevationSamples *samples = decoded("42,42\n42,42");
        GmTerrain *terrain = owner(); GmTerrainInput input;
        entry(&input, 1, 0, 0, shared(samples, bounds), bounds);
        double work[11]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
        unsigned calls = allocation_calls;
        accept(terrain, &input, 1, 0, 0, 100);
        assert(allocation_calls == calls + 1);
        assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)));
        assert(gm_elevation_samples_info(samples)[7] == 2);
        double bytes = gm_height_grid_memory()[3];
        entry(&input, 1, 0, 0, NULL, bounds);
        accept(terrain, &input, 1, 1, 0, 100);
        assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)));
        assert(gm_elevation_samples_info(samples)[7] == 2);
        assert(gm_height_grid_memory()[3] == bytes);
        sample(terrain, 1, 1, GM_HEIGHT_PREVIOUS, 42);
        gm_elevation_samples_release(samples);
        gm_terrain_destroy(terrain); empty();
    }
}

int main(int argc, char **argv) {
    assert(argc == 2);
    gm_elevation_observe(1); gm_terrain_observe(1);
    if (!strcmp(argv[1], "single")) single();
    else if (!strcmp(argv[1], "typed")) typed();
    else if (!strcmp(argv[1], "shared")) shared_lifetime();
    else if (!strcmp(argv[1], "history")) history();
    else if (!strcmp(argv[1], "parent")) parent();
    else if (!strcmp(argv[1], "atomic")) atomic();
    else if (!strcmp(argv[1], "bounds")) exact_bounds();
    else if (!strcmp(argv[1], "wire")) wire();
    else if (!strcmp(argv[1], "journal")) journal();
    else if (!strcmp(argv[1], "count")) count_limit();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "observation")) observation();
    else assert(0);
    empty();
    printf("{\"scenario\":\"%s\",\"currentBytes\":%zu,\"peakBytes\":%zu,\"pointerBits\":%zu,"
        "\"checks\":%u,\"admitted\":%u,\"rejected\":%u,\"allocationCalls\":%u,\"refusals\":%u,\"widePointer\":%d}\n",
        argv[1], live_bytes, peak_bytes, sizeof(void *) * 8, checks, admitted, rejected, allocation_calls, refusals, wide_pointer);
    return 0;
}
