#include "terrain.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocations, frees, live;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    ++allocations;
    void *result = __real_malloc(bytes);
    if (result) ++live;
    return result;
}
void *__wrap_calloc(size_t count, size_t bytes) {
    ++allocations;
    void *result = __real_calloc(count, bytes);
    if (result) ++live;
    return result;
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    (void)pointer; (void)bytes; assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (pointer) { ++frees; assert(live); --live; }
    __real_free(pointer);
}
static GmTerrain *owner(unsigned size, unsigned kind) {
    unsigned count = size * size;
    float *values = calloc(count, sizeof(*values));
    uint8_t *mask = malloc(count); assert(values && mask);
    memset(mask, 1, count);
    if (kind == 1) for (unsigned i = 0; i < count; ++i) values[i] = 42;
    else values[count - 1] = 1000;
    if (kind == 2) mask[count - 1] = 0;
    const double bounds[4] = {0, 64, 64, 0};
    GmHeightGrid *grid = gm_height_grid_create(size, size, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, values, mask, count, NULL); assert(grid);
    free(values); free(mask);
    GmTerrain *terrain = gm_terrain_create(); assert(terrain);
    assert(gm_terrain_replace(terrain, grid));
    return terrain;
}
static GmTerrainRegion query(GmTerrain *terrain, const double *bounds) {
    unsigned before_allocations = allocations, before_frees = frees;
    GmTerrainRegion result = gm_terrain_region(terrain, bounds);
    assert(before_allocations == allocations && before_frees == frees);
    return result;
}
static void zero_memory(void) {
    const double *memory = gm_terrain_summary_memory();
    /* Historical peaks remain observable after the last live owner is freed. */
    for (unsigned i = 0; i < 4; ++i) assert(memory[i] == 0);
}
static void observation(void) {
    const double area[4] = {8, 56, 32, 32}, point[4] = {12, 52, 12, 52};
    double start[7]; memcpy(start, gm_terrain_summary_observe(-1), sizeof(start));
    for (unsigned i = 0; i < 7; ++i) assert(start[i] == 0);
    GmTerrain *terrain = owner(17, 0);
    GmTerrainRegion expected = query(terrain, area);
    assert(expected.minimum == 0 && expected.maximum == 0);
    assert(!memcmp(start, gm_terrain_summary_observe(-1), sizeof(start)));
    gm_terrain_summary_observe(1);
    GmTerrainRegion actual = query(terrain, area);
    assert(!memcmp(&expected, &actual, sizeof(expected)));
    assert(gm_terrain_summary_observe(-1)[2] == 49);
    unsigned before_allocations = allocations, before_frees = frees;
    for (unsigned i = 0; i < 10; ++i) { zero_memory(); gm_terrain_summary_observe(-1); }
    assert(allocations == before_allocations && frees == before_frees);
    assert(gm_terrain_summary_observe(-1)[2] == 49);
    query(terrain, point);
    gm_terrain_summary_observe(1);
    query(terrain, area);
    assert(gm_terrain_summary_observe(-1)[2] == 99);
    gm_terrain_summary_observe(0);
    query(terrain, area);
    gm_terrain_summary_observe(-1);
    query(terrain, area);
    assert(gm_terrain_summary_observe(-1)[2] == 99);
    gm_terrain_summary_reset_peaks(); zero_memory();
    query(terrain, area);
    assert(gm_terrain_summary_observe(-1)[2] == 99);
    gm_terrain_summary_observe(1);
    query(terrain, area);
    assert(gm_terrain_summary_observe(-1)[2] == 148);
    gm_terrain_summary_reset_peaks();
    assert(gm_terrain_summary_observe(-1)[2] == 148);
    gm_terrain_destroy(terrain);
    terrain = owner(17, 1);
    actual = query(terrain, area);
    assert(actual.maximum == 42);
    assert(gm_terrain_summary_observe(-1)[2] == 148);
    gm_terrain_destroy(terrain); zero_memory();
    terrain = owner(17, 2);
    const double missing[4] = {64, 0, 64, 0};
    query(terrain, missing);
    assert(gm_terrain_summary_observe(-1)[2] == 149);
    assert(gm_terrain_sample(terrain, 64, 0).status == GM_HEIGHT_NO_DATA);
    gm_terrain_destroy(terrain); zero_memory();
    const double *work = gm_terrain_summary_observe(-1);
    for (unsigned i = 0; i < 7; ++i) if (i != 2) assert(work[i] == 0);
    printf("{\"scenario\":\"observation\",\"querySamples\":%.0f,\"liveAllocations\":%u}\n", work[2], live);
}
static void baseline(void) {
    GmTerrain *terrain = owner(513, 0);
    const double area[4] = {1, 63, 8.875, 55.125}, larger[4] = {1, 63, 9, 55.125};
    gm_terrain_summary_observe(1);
    for (unsigned i = 0; i < 8; ++i) {
        GmTerrainRegion value = query(terrain, area);
        assert(value.minimum == 0 && value.maximum == 0 && value.discontinuity == 0);
    }
    double visits = gm_terrain_summary_observe(-1)[2];
    /* The frozen 3a baseline scanned all 4096 nodes. Valid constant blocks
     * with zero incoming differences answer partial support exactly. */
    assert(visits == 0);
    assert(gm_terrain_summary_observe(-1)[3] == 8 * 9);
    GmTerrainRegion coarse = query(terrain, larger);
    assert(coarse.maximum == 0 && gm_terrain_summary_observe(-1)[2] == visits);
    assert(gm_terrain_summary_observe(-1)[3] == 9 * 9);
    gm_terrain_destroy(terrain); zero_memory();
    assert(gm_terrain_summary_memory()[4] == 16200);
    printf("{\"scenario\":\"baseline\",\"repetitions\":8,\"supportNodes\":4096,\"querySamples\":%.0f,\"largerMaximum\":%.0f,\"liveAllocations\":%u}\n", visits, coarse.maximum, live);
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "baseline")) baseline();
    else assert(0);
    assert(live == 0);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
