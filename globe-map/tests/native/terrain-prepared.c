#include "terrain-prepared.h"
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

static const double bounds[4] = {0, 90, 90, 0};
static const uint32_t queries[7][4] = {
    {1, 1, 2, 0}, {1, 1, 3, 0}, {1, 0, 1, 0}, {1, 2, 4, 0},
    {1, 2, 4, 1}, {2, 0, 0, 0}, {1, 22, 8388607, 4194303}
};
static unsigned prepare_sites, apply_sites, identified_sites;
static double old_logical_bytes, candidate_reference_bytes;
static void empty(void) {
    assert(live_bytes == 0);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    ++checks;
}
static GmTerrain *owner(void) {
    GmTerrain *result = gm_terrain_create(); assert(result); return result;
}
static GmElevationSamples *decoded(const char *text) {
    uint32_t length = (uint32_t)strlen(text);
    GmElevationTxt *txt = gm_elevation_txt_create(2, 2, length); assert(txt);
    memcpy(gm_elevation_txt_input(txt), text, length);
    assert(gm_elevation_txt_step(txt, UINT32_MAX, UINT32_MAX) == 1);
    GmElevationSamples *result = gm_elevation_txt_take(txt); assert(result);
    gm_elevation_txt_destroy(txt); return result;
}
static GmHeightGrid *copied(const double *b, float value) {
    const float values[4] = {value, value, value, value};
    const uint8_t mask[4] = {1, 1, 1, 1};
    GmHeightGrid *grid = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, b, values, mask, 4, NULL);
    assert(grid); return grid;
}
static void entry(GmTerrainInput *input, uint32_t key, uint32_t parent,
    uint32_t level, GmHeightGrid *grid, const double *b) {
    memset(input, 0, sizeof(*input));
    input->key = key; input->parent = parent; input->level = level; input->grid = grid;
    memcpy(input->bounds, b, sizeof(input->bounds));
}
typedef struct {
    uint32_t xyz[192], count;
    double bounds[256];
    GmElevationSamples *samples[64];
} Rows;
static void add(Rows *rows, uint32_t z, uint32_t x, uint32_t y, GmElevationSamples *samples) {
    assert(rows->count < 64 && z <= 22);
    uint32_t i = rows->count++, scale = 1u << z;
    rows->xyz[3 * i] = z; rows->xyz[3 * i + 1] = x; rows->xyz[3 * i + 2] = y;
    rows->bounds[4 * i] = (double)x / (2 * scale) * 360 - 180;
    rows->bounds[4 * i + 1] = 90 - (double)y / scale * 180;
    rows->bounds[4 * i + 2] = (double)(x + 1) / (2 * scale) * 360 - 180;
    rows->bounds[4 * i + 3] = 90 - (double)(y + 1) / scale * 180;
    rows->samples[i] = samples;
}
static GmElevationTiles *tiles(const Rows *rows, uint32_t side, GmHeightLocation location) {
    GmElevationTiles *result = gm_elevation_tiles_create(NULL, side, side, GM_EQUIRECTANGULAR,
        location, rows->xyz, rows->bounds, rows->samples, rows->count);
    assert(result); return result;
}
static void finish(GmElevationTiles *tiles) {
    int status;
    do { status = gm_elevation_tiles_step(tiles, UINT32_MAX); } while (!status);
    assert(status == 1);
}
static GmTerrainPrepared *prepare(const Rows *rows, uint32_t side, GmHeightLocation location) {
    GmElevationTiles *source = tiles(rows, side, location); finish(source);
    GmTerrainPrepared *result = gm_terrain_prepared_create(source, bounds); assert(result);
    gm_elevation_tiles_destroy(source); return result;
}
static GmTerrainPrepared *one(GmElevationSamples *samples) {
    Rows rows = {0}; add(&rows, 1, 2, 0, samples);
    return prepare(&rows, 2, GM_HEIGHT_NODES);
}
static void sample(GmTerrain *terrain, double x, double y, GmHeightStatus status, double height) {
    GmTerrainSample result = gm_terrain_sample(terrain, x, y);
    if (result.status != status || result.height != height)
        fprintf(stderr, "sample %.17g/%.17g: actual %u/%.17g expected %u/%.17g\n",
            x, y, (unsigned)result.status, result.height, (unsigned)status, height);
    assert(result.status == status && result.height == height);
    assert(gm_terrain_status(terrain, x, y) == status); ++checks;
}
typedef struct {
    double info[10], grids[4], samples[7];
    uint32_t keys[7];
    uint64_t identity;
    size_t bytes;
    GmTerrainSample sample;
    int geometry[2], status[2];
} Snapshot;
static Snapshot snapshot(GmTerrain *terrain) {
    Snapshot result;
    memcpy(result.info, gm_terrain_info(terrain), sizeof(result.info));
    memcpy(result.grids, gm_height_grid_memory(), sizeof(result.grids));
    memcpy(result.samples, gm_elevation_memory(), sizeof(result.samples));
    for (unsigned i = 0; i < 7; ++i) result.keys[i] = gm_terrain_entry_key(terrain,
        queries[i][0], queries[i][1], queries[i][2], queries[i][3]);
    result.identity = gm_terrain_identity(terrain); result.bytes = live_bytes;
    result.sample = gm_terrain_sample(terrain, 45, 45);
    for (unsigned i = 0; i < 2; ++i) {
        double since = i ? result.info[0] : fmax(0, result.info[0] - 1);
        result.geometry[i] = gm_terrain_region_changed(terrain, since, bounds);
        result.status[i] = gm_terrain_status_region_changed(terrain, since, bounds);
    }
    return result;
}
static void unchanged(GmTerrain *terrain, const Snapshot *before) {
    Snapshot after = snapshot(terrain);
    assert(!memcmp(before->info, after.info, sizeof(after.info)));
    assert(!memcmp(before->grids, after.grids, sizeof(after.grids)));
    assert(!memcmp(before->samples, after.samples, sizeof(after.samples)));
    assert(!memcmp(before->keys, after.keys, sizeof(after.keys)));
    assert(!memcmp(before->geometry, after.geometry, sizeof(after.geometry)));
    assert(!memcmp(before->status, after.status, sizeof(after.status)));
    assert(before->identity == after.identity && before->bytes == after.bytes);
    assert(before->sample.status == after.sample.status && before->sample.height == after.sample.height);
    assert(before->sample.longitude_gradient == after.sample.longitude_gradient);
    assert(before->sample.latitude_gradient == after.sample.latitude_gradient); ++checks;
}
static double accept(GmTerrain *terrain, GmTerrainPrepared *prepared,
    uint32_t same, uint32_t retain, double next, double min, double max) {
    double old[6]; memcpy(old, gm_terrain_prepared_info(prepared), sizeof(old));
    double output = -123;
    assert(gm_terrain_prepared_apply(terrain, prepared, same, retain, next, min, max, &output));
    const double *info = gm_terrain_prepared_info(prepared);
    assert(info[0] == old[0] && info[4] == old[4] && info[5] == 1);
    assert(info[1] == 0 && info[2] == 0 && info[3] == 0);
    ++admitted; ++checks; return output;
}
static void reject(GmTerrain *terrain, GmTerrainPrepared *prepared,
    uint32_t same, uint32_t retain, double next, double min, double max) {
    Snapshot before = snapshot(terrain);
    double old[6]; memcpy(old, gm_terrain_prepared_info(prepared), sizeof(old));
    double output = -123;
    assert(!gm_terrain_prepared_apply(terrain, prepared, same, retain, next, min, max, &output));
    assert(output == -123 && !memcmp(old, gm_terrain_prepared_info(prepared), sizeof(old)));
    unchanged(terrain, &before); ++rejected;
}
static void identify(GmTerrain *terrain, GmTerrainInput *inputs, uint32_t *ids,
    uint32_t count, uint32_t retain, double min, double max) {
    unsigned char saved[sizeof(GmTerrainInput) * 256]; uint32_t saved_ids[1024];
    assert(count <= 256);
    if (count) { memcpy(saved, inputs, count * sizeof(*inputs)); memcpy(saved_ids, ids, count * 16); }
    assert(gm_terrain_replace_identified_entries(terrain, inputs, ids, count, retain, min, max));
    if (count) { assert(!memcmp(saved, inputs, count * sizeof(*inputs))); assert(!memcmp(saved_ids, ids, count * 16)); }
    ++admitted; ++checks;
}
static void reject_ids(GmTerrain *terrain, GmTerrainInput *inputs, const uint32_t *ids, uint32_t count) {
    Snapshot before = snapshot(terrain);
    assert(!gm_terrain_replace_identified_entries(terrain, inputs, ids, count, 0, 0, 100));
    unchanged(terrain, &before); ++rejected;
}
static void identified(void) {
    GmTerrain *terrain = owner(); GmTerrainInput input;
    entry(&input, 7, 0, 1, copied(bounds, 42), bounds);
    uint32_t id[4] = {1, 1, 2, 0}; identify(terrain, &input, id, 1, 0, 0, 100);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 7);
    input.key = 90; input.grid = NULL; input.bounds[0] = NAN; id[2] = 3;
    sample(terrain, 45, 45, GM_HEIGHT_VALID, 42);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 7);
    entry(&input, 7, 0, 1, NULL, bounds); id[2] = 2;
    identify(terrain, &input, id, 1, 1, 0, 100);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    assert(gm_terrain_replace_entries(terrain, &input, 1, 1, 0, 100));
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 0);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    gm_terrain_destroy(terrain); empty();
}
static void prepared(void) {
    for (unsigned location = 0; location < 2; ++location) {
        GmElevationSamples *samples = decoded("42,42\n42,42");
        Rows rows = {0}; add(&rows, 1, 2, 0, samples);
        GmElevationTiles *source = tiles(&rows, 2, (GmHeightLocation)location); finish(source);
        const double ignored[4] = {NAN, NAN, NAN, NAN};
        double owner_bytes = gm_elevation_memory()[5], grid_bytes = gm_height_grid_memory()[1];
        GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, ignored); assert(candidate);
        const double *info = gm_terrain_prepared_info(candidate);
        uint32_t cells = location ? 36 : 4;
        assert(info[0] == 1 && info[1] == 1 && info[2] == cells && info[3] == cells * 5 && info[5] == 0);
        assert(gm_elevation_memory()[5] - owner_bytes == info[4]);
        assert(gm_height_grid_memory()[1] > grid_bytes);
        gm_elevation_tiles_destroy(source); gm_elevation_samples_release(samples);
        GmTerrain *terrain = owner();
        assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2);
        assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 1);
        sample(terrain, 45, 45, GM_HEIGHT_VALID, 42);
        reject(terrain, candidate, 1, 1, 2, 0, 100);
        gm_terrain_prepared_destroy(candidate);
        sample(terrain, 45, 45, GM_HEIGHT_VALID, 42);
        gm_terrain_destroy(terrain); empty();
    }
}
static void invalid_ids(void) {
    GmTerrain *terrain = owner(); GmTerrainInput inputs[2];
    entry(inputs, 1, 0, 0, NULL, bounds);
    uint32_t ids[8] = {1, 1, 2, 0}; identify(terrain, inputs, ids, 1, 0, 0, 100);
    const uint32_t invalid[][4] = {{3,0,0,0},{0,1,0,0},{2,0,1,0},{2,0,0,1},
        {1,23,0,0},{1,0,2,0},{1,0,0,1},{1,22,8388608,0},{1,22,0,4194304}};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        reject_ids(terrain, inputs, invalid[i], 1);
        assert(!gm_terrain_entry_key(terrain, invalid[i][0], invalid[i][1], invalid[i][2], invalid[i][3]));
    }
    reject_ids(terrain, inputs, NULL, 1);
    entry(inputs + 1, 2, 1, 1, NULL, bounds);
    memcpy(ids + 4, ids, 16); reject_ids(terrain, inputs, ids, 2);
    ids[0] = ids[4] = 2; memset(ids + 1, 0, 12); memset(ids + 5, 0, 12);
    reject_ids(terrain, inputs, ids, 2);
    memset(ids, 0, sizeof(ids)); identify(terrain, inputs, ids, 2, 0, 0, 100);
    assert(gm_terrain_entry_key(terrain, 0, 0, 0, 0) == 0);
    ids[0] = 1; ids[1] = 22; ids[2] = 8388607; ids[3] = 4194303;
    identify(terrain, inputs, ids, 1, 0, 0, 100);
    assert(gm_terrain_entry_key(terrain, 1, 22, 8388607, 4194303) == 1);
    assert(!gm_terrain_entry_key(NULL, 1, 22, 8388607, 4194303));
    gm_terrain_destroy(terrain); empty();
}
static void array_bridge(void) {
    GmTerrain *terrain = owner(); GmTerrainInput input;
    uint32_t id[4] = {1, 1, 2, 0};
    entry(&input, 7, 0, 1, copied(bounds, 42), bounds);
    identify(terrain, &input, id, 1, 0, 0, 100);
    GmTerrainPrepared *candidate = one(NULL);
    assert(accept(terrain, candidate, 1, 1, 8, 0, 100) == 8);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 7);
    gm_terrain_prepared_destroy(candidate);
    uint32_t record[4] = {7, 0, 1, 0};
    assert(gm_terrain_replace_identified_set(terrain, record, bounds, id, 1, 1, 0, 100)); ++admitted;
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    Snapshot before = snapshot(terrain); const uint32_t invalid[4] = {2, 1, 0, 0};
    assert(!gm_terrain_replace_identified_set(terrain, record, bounds, invalid, 1, 1, 0, 100));
    unchanged(terrain, &before); ++rejected;
    candidate = one(NULL);
    assert(accept(terrain, candidate, 0, 1, 8, 0, 100) == 9);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 8);
    sample(terrain, 45, 45, GM_HEIGHT_NO_DATA, 0);
    gm_terrain_prepared_destroy(candidate);
    assert(gm_terrain_replace_set(terrain, record, bounds, 1, 0, 0, 100));
    assert(!gm_terrain_entry_key(terrain, 1, 1, 2, 0));
    gm_terrain_destroy(terrain); empty();
}
static void coverage(void) {
    Rows rows = {0}; GmElevationTiles *source = tiles(&rows, 2, GM_HEIGHT_NODES); finish(source);
    assert(!gm_terrain_prepared_create(source, NULL));
    const double invalid[][4] = {{0,0,1,0},{180,1,181,0},{0,91,1,0},{0,1,1,-91},{0,1,361,0},{NAN,1,2,0}};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i)
        assert(!gm_terrain_prepared_create(source, invalid[i]));
    GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, bounds); assert(candidate);
    gm_elevation_tiles_destroy(source);
    const double *info = gm_terrain_prepared_info(candidate);
    assert(info[0] == 1 && info[1] == 0 && info[3] == 0);
    GmTerrain *terrain = owner();
    assert(accept(terrain, candidate, 0, 1, 1, -100, 200) == 2);
    assert(gm_terrain_entry_key(terrain, 2, 0, 0, 0) == 1);
    assert(gm_terrain_info(terrain)[1] == 1 && gm_terrain_info(terrain)[6] == 1);
    assert(gm_terrain_info(terrain)[8] == -100 && gm_terrain_info(terrain)[9] == 200);
    sample(terrain, 45, 45, GM_HEIGHT_NO_DATA, 0);
    sample(terrain, -90, -45, GM_HEIGHT_OUTSIDE, 0);
    gm_terrain_prepared_destroy(candidate);
    GmTerrainInput input; uint32_t id[4] = {2, 0, 0, 0};
    entry(&input, 1, 0, 0, copied(bounds, 42), bounds); identify(terrain, &input, id, 1, 1, -100, 200);
    candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 1, 1, 2, -100, 200) == 2);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42); gm_terrain_prepared_destroy(candidate);
    identify(terrain, NULL, NULL, 0, 0, -100, 200);
    assert(gm_terrain_info(terrain)[1] == 1 && gm_terrain_info(terrain)[6] == 0);
    assert(!gm_terrain_entry_key(terrain, 2, 0, 0, 0));
    sample(terrain, 45, 45, GM_HEIGHT_OUTSIDE, 0);
    gm_terrain_clear(terrain); sample(terrain, 45, 45, GM_HEIGHT_BASE, 0);
    candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2);
    gm_terrain_prepared_destroy(candidate); gm_terrain_destroy(terrain); empty();
}
static void stale(void) {
    GmElevationSamples *samples = decoded("42,42\n42,42");
    GmTerrain *terrain = owner(); GmTerrainPrepared *candidate = one(samples);
    assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    gm_elevation_samples_release(samples);
    Rows no_rows = {0};
    GmTerrainPrepared *pending_delete = prepare(&no_rows, 2, GM_HEIGHT_NODES);
    candidate = one(NULL);
    assert(accept(terrain, candidate, 1, 1, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    /* A pending candidate carries definitions, not keys frozen before another acceptance. */
    candidate = one(NULL);
    assert(accept(terrain, pending_delete, 1, 1, 2, 0, 100) == 3);
    gm_terrain_prepared_destroy(pending_delete);
    assert(!gm_terrain_entry_key(terrain, 1, 1, 2, 0));
    reject(terrain, candidate, 1, 1, 2, 0, 100);
    assert(accept(terrain, candidate, 1, 1, 3, 0, 100) == 4);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 3);
    sample(terrain, 45, 45, GM_HEIGHT_NO_DATA, 0);
    gm_terrain_prepared_destroy(candidate);
    candidate = one(NULL);
    GmTerrainInput input; uint32_t id[4] = {1, 1, 2, 0};
    entry(&input, 50, 0, 1, copied(bounds, 70), bounds);
    identify(terrain, &input, id, 1, 0, 0, 100);
    assert(accept(terrain, candidate, 1, 1, 51, 0, 100) == 51);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 50);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 70);
    gm_terrain_prepared_destroy(candidate); gm_terrain_destroy(terrain); empty();
}
static void counter(void) {
    GmTerrain *terrain = owner(); GmTerrainPrepared *candidate = one(NULL);
    const double invalid[] = {0, -1, 1.5, NAN, INFINITY, 4294967297.0};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i)
        reject(terrain, candidate, 0, 1, invalid[i], 0, 100);
    reject(terrain, candidate, 2, 1, 1, 0, 100);
    reject(terrain, candidate, 0, 2, 1, 0, 100);
    reject(terrain, candidate, 0, 1, 1, NAN, 100);
    Snapshot before = snapshot(terrain); double output = -123;
    assert(!gm_terrain_prepared_apply(terrain, candidate, 0, 1, 1, 0, 100, NULL));
    assert(!gm_terrain_prepared_apply(NULL, candidate, 0, 1, 1, 0, 100, &output));
    assert(!gm_terrain_prepared_apply(terrain, NULL, 0, 1, 1, 0, 100, &output));
    unchanged(terrain, &before); assert(output == -123);
    GmTerrainInput input; uint32_t id[4] = {0};
    entry(&input, 7, 0, 1, copied(bounds, 42), bounds); identify(terrain, &input, id, 1, 0, 0, 100);
    reject(terrain, candidate, 1, 1, 7, 0, 100);
    assert(accept(terrain, candidate, 1, 1, 8, 0, 100) == 9);
    assert(gm_terrain_entry_key(terrain, 1, 1, 2, 0) == 8);
    sample(terrain, 45, 45, GM_HEIGHT_NO_DATA, 0); gm_terrain_prepared_destroy(candidate);
    gm_terrain_clear(terrain);
    candidate = one(NULL);
    assert(accept(terrain, candidate, 0, 0, UINT32_MAX, 0, 100) == 4294967296.0);
    gm_terrain_prepared_destroy(candidate);
    candidate = one(NULL);
    assert(accept(terrain, candidate, 1, 1, 4294967296.0, 0, 100) == 4294967296.0);
    gm_terrain_prepared_destroy(candidate);
    Rows other = {0}; add(&other, 1, 3, 0, NULL);
    candidate = prepare(&other, 2, GM_HEIGHT_NODES);
    reject(terrain, candidate, 1, 1, 4294967296.0, 0, 100);
    gm_terrain_prepared_destroy(candidate);
    gm_terrain_destroy(terrain);
    /* The caller's historical high-water can remain above every current key. */
    terrain = owner();
    GmTerrainInput initial[2]; uint32_t initial_ids[8] = {1, 1, 2, 0, 1, 1, 3, 0};
    entry(initial, 1, 0, 1, NULL, bounds);
    entry(initial + 1, 100, 0, 1, NULL, other.bounds);
    identify(terrain, initial, initial_ids, 2, 0, 0, 100);
    entry(&input, 1, 0, 1, NULL, bounds); id[0] = 1; id[1] = 1; id[2] = 2;
    identify(terrain, &input, id, 1, 0, 0, 100);
    candidate = prepare(&other, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 1, 1, 101, 0, 100) == 102);
    assert(gm_terrain_entry_key(terrain, 1, 1, 3, 0) == 101);
    gm_terrain_prepared_destroy(candidate); gm_terrain_destroy(terrain); empty();
}
static void parent(void) {
    GmElevationSamples *ten = decoded("10,10\n10,10"), *hundred = decoded("100,100\n100,100");
    Rows rows = {0}; add(&rows, 2, 4, 0, NULL); add(&rows, 0, 1, 0, ten); add(&rows, 1, 2, 0, hundred);
    GmTerrain *terrain = owner(); GmTerrainPrepared *candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 4); gm_terrain_prepared_destroy(candidate);
    assert(gm_terrain_entry_key(terrain, 1, 2, 4, 0) == 1);
    sample(terrain, 22.5, 67.5, GM_HEIGHT_PARENT, 100);
    Rows reordered = {0}; add(&reordered, 1, 2, 0, NULL); add(&reordered, 2, 4, 0, NULL); add(&reordered, 0, 1, 0, ten);
    candidate = prepare(&reordered, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 1, 1, 4, 0, 100) == 4); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 22.5, 67.5, GM_HEIGHT_PARENT_PREVIOUS, 100);
    Rows nearer_removed = {0}; add(&nearer_removed, 0, 1, 0, ten); add(&nearer_removed, 2, 4, 0, NULL);
    candidate = prepare(&nearer_removed, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 1, 1, 4, 0, 100) == 4); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 22.5, 67.5, GM_HEIGHT_PARENT, 10);
    gm_elevation_samples_release(ten); gm_elevation_samples_release(hundred);
    gm_terrain_destroy(terrain); empty();
}
static void missing(void) {
    GmTerrain *terrain = owner(); GmElevationSamples *valid = decoded("42,42\n42,42"),
        *missing = decoded("e,e\ne,e"), *partial = decoded("70,e\ne,e");
    GmTerrainPrepared *candidate = one(valid);
    assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    candidate = one(missing); assert(gm_terrain_prepared_info(candidate)[1] == 1 && gm_terrain_prepared_info(candidate)[2] == 0);
    reject(terrain, candidate, 1, 1, 2, 100, 200);
    assert(accept(terrain, candidate, 1, 1, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 45, 45, GM_HEIGHT_PREVIOUS, 42);
    candidate = one(partial); assert(accept(terrain, candidate, 1, 1, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 0, 90, GM_HEIGHT_VALID, 70); sample(terrain, 90, 0, GM_HEIGHT_PREVIOUS, 42);
    candidate = one(NULL); assert(accept(terrain, candidate, 1, 1, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 0, 90, GM_HEIGHT_PREVIOUS, 70); sample(terrain, 90, 0, GM_HEIGHT_NO_DATA, 0);
    candidate = one(missing); assert(accept(terrain, candidate, 1, 0, 2, 100, 200) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 45, 45, GM_HEIGHT_NO_DATA, 0);
    gm_elevation_samples_release(valid); gm_elevation_samples_release(missing); gm_elevation_samples_release(partial);
    gm_terrain_destroy(terrain); empty();
}
static void exact_bounds(void) {
    GmElevationSamples *samples = decoded("42,42\n42,42");
    Rows rows = {0}; add(&rows, 2, 4, 1, samples);
    GmTerrain *terrain = owner(); GmTerrainPrepared *candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    rows.bounds[1] = nextafter(rows.bounds[1], INFINITY);
    candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    reject(terrain, candidate, 1, 1, 2, 0, 100);
    assert(accept(terrain, candidate, 1, 0, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    rows.bounds[0] = -0.0;
    candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    reject(terrain, candidate, 1, 1, 2, 0, 100);
    assert(accept(terrain, candidate, 1, 0, 2, 0, 100) == 2); gm_terrain_prepared_destroy(candidate);
    sample(terrain, 20, 20, GM_HEIGHT_VALID, 42);
    gm_elevation_samples_release(samples); gm_terrain_destroy(terrain); empty();
}
static void invalid_state(void) {
    GmElevationSamples *samples = decoded("42,42\n42,42"); Rows rows = {0}; add(&rows, 1, 2, 0, samples);
    GmElevationTiles *source = tiles(&rows, 2, GM_HEIGHT_NODES);
    assert(!gm_terrain_prepared_create(NULL, bounds));
    assert(!gm_terrain_prepared_create(source, bounds));
    finish(source); GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
    gm_terrain_prepared_destroy(candidate); gm_elevation_tiles_destroy(source);
    rows.bounds[0] = 0; rows.bounds[1] = 1; rows.bounds[2] = nextafter(0, 1); rows.bounds[3] = 0;
    source = tiles(&rows, 2, GM_HEIGHT_NODES);
    assert(gm_elevation_tiles_step(source, UINT32_MAX) == -3);
    size_t before = live_bytes;
    assert(!gm_terrain_prepared_create(source, bounds)); assert(live_bytes == before);
    assert(!gm_terrain_prepared_info(NULL)); gm_terrain_prepared_destroy(NULL);
    gm_elevation_tiles_destroy(source); gm_elevation_samples_release(samples); empty();
}
static void count_limit(void) {
    GmTerrain *terrain = owner(); GmTerrainInput inputs[256]; uint32_t ids[1024];
    for (unsigned i = 0; i < 256; ++i) {
        double b[4] = {(double)i - 128, 1, (double)i - 127, 0};
        entry(inputs + i, i + 1, 0, 0, NULL, b);
        ids[4 * i] = 1; ids[4 * i + 1] = 8; ids[4 * i + 2] = i; ids[4 * i + 3] = 0;
    }
    identify(terrain, inputs, ids, 256, 0, 0, 100);
    assert(gm_terrain_entry_key(terrain, 1, 8, 255, 0) == 256);
    reject_ids(terrain, inputs, ids, 257); gm_terrain_destroy(terrain);
    Rows rows = {0}; GmElevationSamples *samples = decoded("42,42\n42,42");
    for (unsigned i = 0; i < 64; ++i) add(&rows, 6, 64 + i, 32, samples);
    GmTerrainPrepared *candidate = prepare(&rows, 2, GM_HEIGHT_NODES);
    assert(gm_terrain_prepared_info(candidate)[0] == 64 && gm_terrain_prepared_info(candidate)[1] == 64);
    gm_elevation_samples_release(samples); terrain = owner();
    assert(accept(terrain, candidate, 0, 0, 1, 0, 100) == 65);
    assert(gm_terrain_entry_key(terrain, 1, 6, 127, 32) == 64);
    gm_terrain_prepared_destroy(candidate); gm_terrain_destroy(terrain); empty();
}
static GmElevationSamples *uniform(uint32_t side) {
    uint32_t count = side * side, length = count * 2 - 1;
    GmElevationTxt *txt = gm_elevation_txt_create(side, side, length); assert(txt);
    uint8_t *bytes = gm_elevation_txt_input(txt);
    for (uint32_t i = 0; i < count; ++i) {
        bytes[2 * i] = '1';
        if (i + 1 < count) bytes[2 * i + 1] = (i + 1) % side ? ',' : '\n';
    }
    assert(gm_elevation_txt_step(txt, UINT32_MAX, UINT32_MAX) == 1);
    GmElevationSamples *result = gm_elevation_txt_take(txt); assert(result);
    gm_elevation_txt_destroy(txt); return result;
}
static void capacity(void) {
    GmElevationSamples *raw = uniform(1024), *slots[9] = {NULL}; slots[4] = raw;
    GmElevationHalo *halo = gm_elevation_halo_create(slots); assert(halo);
    gm_elevation_samples_release(raw);
    assert(gm_elevation_halo_step(halo, UINT32_MAX) == 1);
    GmElevationSamples *large = gm_elevation_halo_take(halo); assert(large);
    gm_elevation_halo_destroy(halo);
    GmElevationSamples *small = uniform(256);
    Rows rows = {0}; GmTerrainInput inputs[12]; uint32_t ids[48];
    for (unsigned i = 0; i < 12; ++i) {
        add(&rows, 4, 16 + i, 8, small);
        GmHeightGrid *grid = gm_height_grid_from_samples(large, 1024, 1024,
            GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 2, rows.bounds + 4 * i);
        assert(grid); entry(inputs + i, i + 1, 0, 4, grid, rows.bounds + 4 * i);
        ids[4 * i] = 1; ids[4 * i + 1] = 4; ids[4 * i + 2] = 16 + i; ids[4 * i + 3] = 8;
    }
    GmTerrain *terrain = owner(); identify(terrain, inputs, ids, 12, 0, 0, 1);
    old_logical_bytes = gm_terrain_info(terrain)[5];
    assert(old_logical_bytes < 64 * 1024 * 1024);
    gm_elevation_samples_release(large);
    GmElevationTiles *source = tiles(&rows, 256, GM_HEIGHT_CELL_CENTERS); finish(source);
    /* Planned current Tiles fit 24 MiB; adding twelve large previous grids does not fit 64 MiB. */
    assert(gm_elevation_tiles_info(source)[17] < 24 * 1024 * 1024);
    GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
    candidate_reference_bytes = gm_terrain_prepared_info(candidate)[3];
    assert(candidate_reference_bytes == 12 * 260 * 260 * 5);
    assert(old_logical_bytes + candidate_reference_bytes > 64 * 1024 * 1024);
    gm_elevation_tiles_destroy(source); gm_elevation_samples_release(small);
    reject(terrain, candidate, 1, 1, 13, 0, 1);
    assert(gm_terrain_entry_key(terrain, 1, 4, 16, 8) == 1);
    sample(terrain, 5.625, -5.625, GM_HEIGHT_VALID, 1);
    assert(accept(terrain, candidate, 1, 0, 13, 0, 1) == 13);
    assert(gm_terrain_info(terrain)[7] == 0);
    sample(terrain, 5.625, -5.625, GM_HEIGHT_VALID, 1);
    gm_terrain_prepared_destroy(candidate); gm_terrain_destroy(terrain); empty();
}
static void allocation(void) {
    GmElevationSamples *samples = decoded("42,42\n42,42"); Rows rows = {0};
    for (unsigned i = 0; i < 3; ++i) add(&rows, 2, 4 + i, 1, samples);
    GmElevationTiles *source = tiles(&rows, 2, GM_HEIGHT_NODES); finish(source);
    unsigned calls = allocation_calls;
    GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
    prepare_sites = allocation_calls - calls; gm_terrain_prepared_destroy(candidate);
    assert(prepare_sites == 4);
    for (unsigned i = 1; i <= prepare_sites; ++i) {
        size_t bytes = live_bytes; double memory[7], grids[4], state[20];
        memcpy(memory, gm_elevation_memory(), sizeof(memory)); memcpy(grids, gm_height_grid_memory(), sizeof(grids));
        memcpy(state, gm_elevation_tiles_info(source), sizeof(state));
        fail_after = i; assert(!gm_terrain_prepared_create(source, NULL)); assert(!fail_after);
        assert(bytes == live_bytes && !memcmp(memory, gm_elevation_memory(), sizeof(memory)));
        assert(!memcmp(grids, gm_height_grid_memory(), sizeof(grids)));
        assert(!memcmp(state, gm_elevation_tiles_info(source), sizeof(state))); ++checks;
    }
    candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
    GmTerrain *terrain = owner();
    calls = allocation_calls; fail_after = 1; reject(terrain, candidate, 0, 0, 1, 0, 100);
    apply_sites = allocation_calls - calls; assert(apply_sites == 1);
    assert(accept(terrain, candidate, 0, 0, 1, 0, 100) == 4); gm_terrain_prepared_destroy(candidate);
    GmTerrainInput input; uint32_t id[4] = {1, 1, 2, 0}; entry(&input, 4, 0, 1, copied(bounds, 70), bounds);
    calls = allocation_calls; fail_after = 1; reject_ids(terrain, &input, id, 1);
    identified_sites = allocation_calls - calls; assert(identified_sites == 1);
    GmTerrain *other = owner(); identify(other, &input, id, 1, 0, 0, 100);
    sample(other, 45, 45, GM_HEIGHT_VALID, 70);
    gm_terrain_destroy(other); gm_terrain_destroy(terrain);
    gm_elevation_tiles_destroy(source); gm_elevation_samples_release(samples); empty();
}
static void observation(void) {
    for (int enabled = 0; enabled <= 1; ++enabled) {
        gm_elevation_observe(enabled); gm_terrain_observe(enabled);
        GmElevationSamples *samples = decoded("42,42\n42,42"); Rows rows = {0}; add(&rows, 1, 2, 0, samples);
        GmElevationTiles *source = tiles(&rows, 2, GM_HEIGHT_NODES); finish(source);
        double work[11]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
        double tile_state[20]; memcpy(tile_state, gm_elevation_tiles_info(source), sizeof(tile_state));
        GmTerrainPrepared *candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
        assert(!memcmp(work, gm_elevation_observe(-1), 5 * sizeof(double)));
        if (!enabled) assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)));
        assert(!memcmp(tile_state, gm_elevation_tiles_info(source), sizeof(tile_state)));
        GmTerrain *terrain = owner(); memcpy(work, gm_elevation_observe(-1), sizeof(work));
        assert(accept(terrain, candidate, 0, 1, 1, 0, 100) == 2);
        assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)));
        gm_terrain_prepared_destroy(candidate);
        double revision = gm_terrain_info(terrain)[0];
        candidate = gm_terrain_prepared_create(source, NULL); assert(candidate);
        assert(accept(terrain, candidate, 1, 0, 2, 0, 100) == 2);
        assert(!gm_terrain_region_changed(terrain, revision, bounds));
        assert(!gm_terrain_status_region_changed(terrain, revision, bounds));
        gm_terrain_prepared_destroy(candidate);
        gm_elevation_tiles_destroy(source); gm_elevation_samples_release(samples);
        sample(terrain, 45, 45, GM_HEIGHT_VALID, 42);
        gm_terrain_destroy(terrain); empty();
    }
}

int main(int argc, char **argv) {
    assert(argc == 2); gm_elevation_observe(1); gm_terrain_observe(1);
    if (!strcmp(argv[1], "identified")) identified();
    else if (!strcmp(argv[1], "prepared")) prepared();
    else if (!strcmp(argv[1], "invalid-ids")) invalid_ids();
    else if (!strcmp(argv[1], "array-bridge")) array_bridge();
    else if (!strcmp(argv[1], "coverage")) coverage();
    else if (!strcmp(argv[1], "stale")) stale();
    else if (!strcmp(argv[1], "counter")) counter();
    else if (!strcmp(argv[1], "parent")) parent();
    else if (!strcmp(argv[1], "missing")) missing();
    else if (!strcmp(argv[1], "bounds")) exact_bounds();
    else if (!strcmp(argv[1], "invalid-state")) invalid_state();
    else if (!strcmp(argv[1], "count")) count_limit();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "observation")) observation();
    else assert(0);
    empty();
    printf("{\"scenario\":\"%s\",\"currentBytes\":%zu,\"peakBytes\":%zu,\"checks\":%u,\"admitted\":%u,"
        "\"rejected\":%u,\"allocationCalls\":%u,\"refusals\":%u,\"faultSites\":[%u,%u,%u],"
        "\"oldLogicalBytes\":%.0f,\"candidateReferenceBytes\":%.0f}\n",
        argv[1], live_bytes, peak_bytes, checks, admitted, rejected, allocation_calls, refusals, prepare_sites, apply_sites,
        identified_sites, old_logical_bytes, candidate_reference_bytes);
    return 0;
}
