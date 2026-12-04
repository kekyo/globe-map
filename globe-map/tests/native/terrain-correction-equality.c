#include "terrain.h"
#include "elevation-samples-internal.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation ledger[256];
/* Linker wrappers update these outside the compiler's malloc side-effect model. */
static volatile size_t actual_live, actual_peak;
static volatile unsigned allocation_calls, free_calls;
static unsigned comparisons, zero_cell_comparisons, accounting_checks;
static int observation_enabled = 1;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 256; ++i) if (!ledger[i].pointer) {
        ledger[i] = (Allocation){pointer, bytes}; actual_live += bytes;
        if (actual_live > actual_peak) actual_peak = actual_live;
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    ++allocation_calls; return remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    ++allocation_calls; assert(!count || bytes <= SIZE_MAX / count);
    return remember(__real_calloc(count, bytes), count * bytes);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    (void)pointer; (void)bytes; ++allocation_calls;
    /* None of the fixture setup APIs needs realloc; catch an unexpected call. */
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    ++free_calls;
    for (unsigned i = 0; i < 256; ++i) if (ledger[i].pointer == pointer) {
        actual_live -= ledger[i].bytes; ledger[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
/* The terrain wire uses Wasm32 pointers. Private access only attaches the real
   host pointer after public admission of a missing entry, and snapshots private
   owners for non-mutation/accounting assertions. Comparisons use the public ABI. */
#include "../../native/terrain.c"

static const double bounds[4] = {0, 2, 2, 0};
static GmTerrain *terrains[32];
static void accounted(void) {
    size_t owner_bytes = 0;
    for (unsigned i = 0; i < 32; ++i) if (terrains[i])
        owner_bytes += sizeof(GmTerrain) + terrains[i]->count * sizeof(TerrainEntry);
    const double *grids = gm_height_grid_memory(), *samples = gm_elevation_memory();
    const double *summary = gm_terrain_summary_memory();
    assert(grids[1] + grids[2] + samples[6] + summary[3] + owner_bytes == (double)actual_live);
    ++accounting_checks;
}
static GmTerrain *new_terrain(void) {
    GmTerrain *terrain = gm_terrain_create(); assert(terrain);
    for (unsigned i = 0; i < 32; ++i) if (!terrains[i]) {
        terrains[i] = terrain; return terrain;
    }
    assert(0); return NULL;
}
static void destroy(GmTerrain *terrain) {
    for (unsigned i = 0; i < 32; ++i) if (terrains[i] == terrain) {
        terrains[i] = NULL; gm_terrain_destroy(terrain); accounted(); return;
    }
    assert(0);
}
static void set_current(GmTerrain *terrain, GmHeightGrid *grid) {
    assert(grid && terrain->count == 1 && !terrain->entries[0].current);
    terrain->entries[0].current = grid; grid->owner = terrain;
    terrain->info[2] = grid->minimum; terrain->info[3] = grid->maximum;
    terrain->info[4] += grid->valid_count; terrain->info[5] += grid->allocated_bytes;
}
static GmTerrain *attach(GmHeightGrid *grid) {
    assert(grid);
    GmTerrain *terrain = new_terrain();
    const uint32_t record[4] = {1, 0, 0, 0};
    assert(gm_terrain_replace_set(terrain, record, grid->bounds, 1, 0, grid->minimum, grid->maximum));
    set_current(terrain, grid); accounted();
    return terrain;
}
static GmHeightGrid *legacy(const float *values, const uint8_t *mask) {
    GmHeightGrid *grid = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0,
        bounds, values, mask, 4, NULL); assert(grid); return grid;
}
static GmHeightGrid *copied(void) {
    return legacy((float[]){10, 20, 30, 40}, (uint8_t[]){1, 1, 1, 1});
}
static GmElevationSamples *samples(const float *values, const uint8_t *mask) {
    GmElevationSamples *result = gm_elevation_samples_build(2, 2); assert(result);
    for (uint32_t i = 0; i < 4; ++i) gm_elevation_samples_put(result, i, values[i], mask[i]);
    gm_elevation_samples_finish(result); return result;
}
static GmHeightGrid *shared(GmElevationSamples *input) {
    GmHeightGrid *result = gm_height_grid_from_samples(input, 2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds); assert(result); return result;
}
static uint64_t payload_hash(const GmTerrain *terrain) {
    uint64_t hash = UINT64_C(14695981039346656037);
    if (!terrain) return hash;
    for (uint32_t i = 0; i < terrain->count; ++i) {
        const GmHeightGrid *grids[] = {terrain->entries[i].current, terrain->entries[i].previous};
        for (unsigned j = 0; j < 2; ++j) if (grids[j]) {
            const uint8_t *bytes = (const uint8_t *)grids[j]->values;
            for (size_t k = 0; k < grids[j]->count * sizeof(float); ++k)
                hash = (hash ^ bytes[k]) * UINT64_C(1099511628211);
            for (uint32_t k = 0; k < grids[j]->count; ++k)
                hash = (hash ^ grids[j]->mask[k]) * UINT64_C(1099511628211);
        }
    }
    return hash;
}
static void compare(const GmTerrain *a, const GmTerrain *b, int expected, uint32_t cells) {
    const GmTerrain saved_a = a ? *a : (GmTerrain){0}, saved_b = b ? *b : (GmTerrain){0};
    TerrainEntry entries_a[2], entries_b[2];
    if (a) { assert(a->count <= 2); if (a->count) memcpy(entries_a, a->entries, a->count * sizeof(*entries_a)); }
    if (b) { assert(b->count <= 2); if (b->count) memcpy(entries_b, b->entries, b->count * sizeof(*entries_b)); }
    const GmHeightGrid *grids[8]; GmHeightGrid saved_grids[8]; unsigned grid_count = 0;
    const GmTerrain *owners[] = {a, b};
    for (unsigned i = 0; i < 2; ++i) if (owners[i]) {
        for (uint32_t j = 0; j < owners[i]->count; ++j) {
            const GmHeightGrid *pair[] = {owners[i]->entries[j].current, owners[i]->entries[j].previous};
            for (unsigned k = 0; k < 2; ++k) if (pair[k]) {
                grids[grid_count] = pair[k]; saved_grids[grid_count++] = *pair[k];
            }
        }
    }
    uint64_t hash_a = payload_hash(a), hash_b = payload_hash(b);
    double grid_memory_before[4], samples_before[8], work[5];
    memcpy(grid_memory_before, gm_height_grid_memory(), sizeof(grid_memory_before));
    memcpy(samples_before, gm_elevation_memory(), sizeof(samples_before));
    memcpy(work, gm_terrain_observe(observation_enabled), sizeof(work));
    unsigned allocations = allocation_calls, frees = free_calls;
    size_t live = actual_live;
    assert(gm_terrain_correction_equal(a, b) == expected);
    assert(allocation_calls == allocations && free_calls == frees && actual_live == live);
    const double *after = gm_terrain_observe(observation_enabled);
    for (unsigned i = 0; i < 4; ++i) assert(after[i] == work[i]);
    assert(after[4] - work[4] == (observation_enabled ? cells : 0));
    assert(!memcmp(grid_memory_before, gm_height_grid_memory(), sizeof(grid_memory_before)));
    assert(!memcmp(samples_before, gm_elevation_memory(), sizeof(samples_before)));
    if (a) {
        assert(!memcmp(&saved_a, a, sizeof(*a)));
        if (a->count) assert(!memcmp(entries_a, a->entries, a->count * sizeof(*entries_a)));
    }
    if (b) {
        assert(!memcmp(&saved_b, b, sizeof(*b)));
        if (b->count) assert(!memcmp(entries_b, b->entries, b->count * sizeof(*entries_b)));
    }
    for (unsigned i = 0; i < grid_count; ++i) assert(!memcmp(grids[i], saved_grids + i, sizeof(*grids[i])));
    assert(hash_a == payload_hash(a) && hash_b == payload_hash(b));
    ++comparisons; if (!cells) ++zero_cell_comparisons; accounted();
}
static void lifecycle(void) {
    GmTerrain *a = attach(copied()), *b = attach(copied());
    compare(a, b, 1, 4); compare(b, a, 1, 4); compare(a, a, 1, 0);
    assert(gm_terrain_sample(a, 1, 1).height == 25);
    assert(gm_terrain_sample(b, 1, 1).height == 25);
    destroy(a); destroy(b);
}
static void metadata(void) {
    GmElevationSamples *source = samples((float[]){10, 20, 30, 40}, (uint8_t[]){1, 1, 1, 1});
    GmTerrain *a = attach(shared(source));
    const struct { uint32_t width, height, halo; GmTilingScheme scheme; GmHeightLocation location; double bounds[4]; } cases[] = {
        {1,4,0,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,{0,2,2,0}},
        {4,1,0,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,{0,2,2,0}},
        {2,2,0,GM_WEB_MERCATOR,GM_HEIGHT_NODES,{0,2,2,0}},
        {2,2,0,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,{0,2,2,0}},
        {2,2,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{-1,2,2,0}},
        {2,2,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{0,3,2,0}},
        {2,2,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{0,2,3,0}},
        {2,2,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{0,2,2,-1}},
    };
    for (unsigned i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        GmHeightGrid *grid = gm_height_grid_create(cases[i].width, cases[i].height,
            cases[i].scheme, cases[i].location, cases[i].halo, cases[i].bounds,
            (float[]){10,20,30,40}, (uint8_t[]){1,1,1,1}, 4, NULL);
        GmTerrain *b = attach(grid); compare(a, b, 0, 0); compare(b, a, 0, 0); destroy(b);
    }
    for (unsigned axis = 0; axis < 2; ++axis) {
        GmTerrain *larger = attach(gm_height_grid_create(axis ? 2 : 3, axis ? 3 : 2,
            GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds,
            (float[]){10,20,30,40,50,60}, (uint8_t[]){1,1,1,1,1,1}, 6, NULL));
        compare(a, larger, 0, 0); destroy(larger);
    }
    for (unsigned variant = 0; variant < 3; ++variant) {
        GmTerrain *altered = attach(gm_height_grid_from_samples(source, 2, 2,
            variant == 0 ? GM_WEB_MERCATOR : GM_EQUIRECTANGULAR,
            variant == 1 ? GM_HEIGHT_CELL_CENTERS : GM_HEIGHT_NODES, 0,
            variant == 2 ? (double[]){0,3,2,0} : bounds));
        compare(a, altered, 0, 0); destroy(altered);
    }
    GmHeightGrid *zero_bounds = gm_height_grid_from_samples(source, 2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, (double[]){-0.0, 2, 2, -0.0});
    GmTerrain *zero = attach(zero_bounds); compare(a, zero, 1, 0); destroy(zero);
    float sixteen[16]; uint8_t valid[16];
    for (unsigned i = 0; i < 16; ++i) { sixteen[i] = (float)i; valid[i] = 1; }
    GmTerrain *halo = attach(gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES,
        1, bounds, sixteen, valid, 16, NULL));
    compare(a, halo, 0, 0); destroy(halo);
    gm_elevation_samples_release(source); destroy(a);
}
static void payload(void) {
    const uint8_t mask[4] = {1, 0, 0, 1};
    const uint32_t original[4] = {0, 0x7fc00001, 0x80000000, 0x42280000};
    float values[4]; memcpy(values, original, sizeof(values));
    GmTerrain *a = attach(legacy(values, mask));
    const uint32_t nan_words[] = {0x7fc00002, 0x7f800001, 0xffc12345, 0xff800001};
    for (unsigned i = 0; i < sizeof(nan_words) / sizeof(*nan_words); ++i) {
        uint32_t words[4]; memcpy(words, original, sizeof(words)); words[1] = nan_words[i];
        memcpy(values, words, sizeof(values));
        GmTerrain *b = attach(legacy(values, mask)); compare(a, b, 1, 4); destroy(b);
    }
    const struct { unsigned index; uint32_t word; } changed[] = {
        {0, 0x80000000}, {1, 0x7f800000}, {1, 0xff800000}, {1, 0},
        {2, 0}, {2, 0x3f800000}, {3, 0x422c0000},
    };
    for (unsigned i = 0; i < sizeof(changed) / sizeof(*changed); ++i) {
        uint32_t words[4]; memcpy(words, original, sizeof(words)); words[changed[i].index] = changed[i].word;
        memcpy(values, words, sizeof(values));
        GmTerrain *b = attach(legacy(values, mask));
        compare(a, b, 0, changed[i].index + 1); compare(b, a, 0, changed[i].index + 1); destroy(b);
    }
    memcpy(values, original, sizeof(values));
    GmTerrain *masked = attach(legacy(values, (uint8_t[]){1,0,0,0}));
    compare(a, masked, 0, 4); destroy(masked); destroy(a);
}
static void mixed(void) {
    float values[] = {-0.0f, 0, 2, 4}; uint8_t mask[] = {1,0,1,1};
    GmElevationSamples *source = samples(values, mask), *independent = samples(values, mask);
    GmTerrain *a = attach(shared(source)), *b = attach(shared(source));
    GmTerrain *c = attach(shared(independent)), *d = attach(legacy(values, mask));
    compare(a, b, 1, 0); compare(a, c, 1, 4); compare(a, d, 1, 4); compare(d, a, 1, 4);
    assert(gm_elevation_samples_info(source)[7] == 3);
    values[1] = -0.0f;
    GmTerrain *different = attach(legacy(values, mask));
    compare(a, different, 0, 2); destroy(different);
    gm_elevation_samples_release(source); gm_elevation_samples_release(independent);
    destroy(b); compare(a, c, 1, 4); destroy(a); destroy(c); destroy(d);
    memset(values, 0, sizeof(values)); memset(mask, 0, sizeof(mask));
    GmElevationSamples *missing = samples(values, mask);
    GmTerrain *empty_a = attach(shared(missing)), *empty_b = attach(legacy(values, mask));
    compare(empty_a, empty_b, 1, 4);
    values[0] = -0.0f;
    GmTerrain *empty_different = attach(legacy(values, mask));
    compare(empty_a, empty_different, 0, 1);
    gm_elevation_samples_release(missing); destroy(empty_a); destroy(empty_b); destroy(empty_different);
}
static void invalid(void) {
    GmTerrain *valid = attach(copied()), *empty = new_terrain(), *missing = new_terrain();
    const uint32_t record[4] = {1,0,0,0};
    assert(gm_terrain_replace_set(missing, record, bounds, 1, 0, 0, 0));
    GmTerrain *multiple = new_terrain();
    const uint32_t records[8] = {1,0,0,0,2,0,0,0};
    const double regions[8] = {0,2,1,0,1,2,2,0};
    assert(gm_terrain_replace_set(multiple, records, regions, 2, 0, 0, 0));
    for (unsigned i = 0; i < 2; ++i) {
        GmHeightGrid *grid = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES,
            0, regions + i * 4, (float[]){10,20,30,40}, (uint8_t[]){1,1,1,1}, 4, NULL); assert(grid);
        multiple->entries[i].current = grid; grid->owner = multiple;
        multiple->info[4] += grid->valid_count; multiple->info[5] += grid->allocated_bytes;
    }
    multiple->info[2] = 10; multiple->info[3] = 40;
    GmTerrain *previous = attach(copied());
    assert(gm_terrain_replace_set(previous, record, bounds, 1, 1, 10, 40));
    assert(previous->entries[0].previous && !previous->entries[0].current);
    set_current(previous, copied());
    const GmTerrain *invalids[] = {NULL, empty, missing, multiple, previous};
    for (unsigned i = 0; i < sizeof(invalids) / sizeof(*invalids); ++i) {
        compare(invalids[i], valid, -1, 0); compare(valid, invalids[i], -1, 0);
        compare(invalids[i], invalids[i], -1, 0);
    }
    destroy(previous); destroy(multiple); destroy(missing); destroy(empty); destroy(valid);
}
static void lifetime(void) {
    GmElevationSamples *source = samples((float[]){10,20,30,40}, (uint8_t[]){1,1,1,1});
    GmHeightGrid *original = shared(source), *cloned = gm_height_grid_clone_shared(original); assert(cloned);
    GmTerrain *a = attach(original), *b = attach(cloned), *c = attach(copied());
    gm_elevation_samples_release(source);
    compare(a, b, 1, 0); compare(b, c, 1, 4);
    destroy(a); compare(b, c, 1, 4);
    assert(gm_terrain_sample(b, 1, 1).height == 25);
    assert(gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 1);
    destroy(b); assert(gm_elevation_memory()[6] == 0); destroy(c);
}
static void observation(void) {
    GmTerrain *a = attach(copied()), *b = attach(copied());
    for (unsigned i = 0; i < 4; ++i) {
        observation_enabled = i & 1;
        compare(a, b, 1, 4); compare(a, a, 1, 0);
        assert(gm_terrain_sample(a, 1, 1).height == 25);
    }
    destroy(a); destroy(b);
}
static void limits(void) {
    GmElevationSamples *source = gm_elevation_samples_build_grid(1024, 1024, 2);
    GmElevationSamples *other = gm_elevation_samples_build_grid(1024, 1024, 2);
    assert(source && other);
    const uint32_t count = 1028u * 1028u;
    for (uint32_t i = 0; i < count; ++i) {
        float value = (float)(i % 127);
        gm_elevation_samples_put(source, i, value, 1);
        gm_elevation_samples_put(other, i, value + (i == count - 1 ? 1 : 0), 1);
    }
    gm_elevation_samples_finish(source); gm_elevation_samples_finish(other);
    GmHeightGrid *grid = gm_height_grid_from_samples(source, 1024, 1024,
        GM_WEB_MERCATOR, GM_HEIGHT_CELL_CENTERS, 2, bounds); assert(grid);
    GmTerrain *a = attach(grid), *b = attach(gm_height_grid_clone_shared(grid));
    GmTerrain *c = attach(gm_height_grid_from_samples(other, 1024, 1024,
        GM_WEB_MERCATOR, GM_HEIGHT_CELL_CENTERS, 2, bounds));
    GmTerrain *d = attach(gm_height_grid_create(1024, 1024, GM_WEB_MERCATOR,
        GM_HEIGHT_CELL_CENTERS, 2, bounds, gm_elevation_samples_values(source), gm_elevation_samples_mask(source), count, NULL));
    gm_elevation_samples_release(source); gm_elevation_samples_release(other);
    compare(a, b, 1, 0); compare(a, c, 0, count); compare(a, d, 1, count);
    destroy(a); compare(b, d, 1, count); destroy(b); destroy(c); destroy(d);
}
int main(int argc, char **argv) {
    assert(argc == 2);
    gm_elevation_observe(1); gm_terrain_observe(1);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "metadata")) metadata();
    else if (!strcmp(argv[1], "payload")) payload();
    else if (!strcmp(argv[1], "mixed")) mixed();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "lifetime")) lifetime();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "limits")) limits();
    else return 2;
    accounted(); assert(!actual_live);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    printf("{\"scenario\":\"%s\",\"currentBytes\":%zu,\"peakBytes\":%zu,"
        "\"comparisons\":%u,\"zeroCellComparisons\":%u,\"accountingChecks\":%u,"
        "\"comparedSamples\":%.0f}\n", argv[1], actual_live, actual_peak, comparisons,
        zero_cell_comparisons, accounting_checks, gm_terrain_observe(observation_enabled)[4]);
    return 0;
}
