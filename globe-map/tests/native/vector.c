#include "vector.h"
#include <assert.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static int fail_at = -1, attempts;
static size_t sorted_records;
void __real_qsort(void *base, size_t count, size_t width, int (*compare)(const void *, const void *));
void __wrap_qsort(void *base, size_t count, size_t width, int (*compare)(const void *, const void *)) {
    sorted_records += count;
    __real_qsort(base, count, width, compare);
}
void *__real_realloc(void *pointer, size_t bytes);
void *__wrap_realloc(void *pointer, size_t bytes) {
    if (attempts++ == fail_at) return NULL;
    return __real_realloc(pointer, bytes);
}

static GmVector *prepare_region(void) {
    const double coordinates[] = {
        -4, 100, NAN, 300, 100, NAN, 300, 500, NAN, -4, 500, NAN, -4, 100, NAN
    };
    const uint32_t path[] = {0, 1, 0, 5};
    const uint8_t edges[] = {1, 1, 1, 0, 0};
    GmVector *owner = gm_vector_create(5, 1);
    if (!owner) return NULL;
    GmVectorOutput *output = gm_vector_output_create();
    if (!output) goto failed;
    assert(gm_vector_project(owner, 4, 8, 6, 1024));
    memcpy(gm_vector_coordinates(owner), coordinates, sizeof(coordinates));
    memcpy(gm_vector_paths(owner), path, sizeof(path));
    uint8_t *flags = gm_vector_edge_flags(owner);
    if (!flags || !gm_vector_metadata(owner, 12)) goto failed;
    memcpy(flags, edges, sizeof(edges));
    if (gm_vector_build(owner, 1) < 0 || gm_vector_select(owner, output, 0, 45, 22.5, 0, 1) < 0)
        goto failed;
    gm_vector_output_destroy(output);
    return owner;
failed:
    gm_vector_output_destroy(output);
    gm_vector_destroy(owner);
    return NULL;
}

static void check_dense_index(void) {
    const uint32_t count = 64 * 64;
    GmVector *owner = gm_vector_create(count * 2, count);
    assert(owner);
    double *coordinates = gm_vector_coordinates(owner);
    uint32_t *paths = gm_vector_paths(owner);
    for (uint32_t i = 0; i < count; ++i) {
        // Interleave distant cells and include repeated centres on each axis.
        uint32_t cell = (i * 149) % count;
        double x = (cell % 64) / 8.0 + .02, y = (cell / 64) / 8.0 + .02;
        double endpoints[] = {x, y, NAN, x + .04, y, NAN};
        uint32_t path[] = {cell, 0, 2 * i, 2};
        memcpy(coordinates + i * 6, endpoints, sizeof(endpoints));
        memcpy(paths + i * 4, path, sizeof(path));
    }
    sorted_records = 0;
    assert(gm_vector_build(owner, count) == 1);
    // Source coordinates, line segments and their spatial index fit in 768 KiB.
    // The result packet is allocated separately on the first selection.
    assert(gm_vector_observe(0)[0] <= 768 * 1024);
    GmVectorOutput *output = gm_vector_output_create();
    assert(output);
    assert(gm_vector_select(owner, output, 0, 8, 8, 0, 0) == (int)count);
    assert(gm_vector_select(owner, output, 3, 4, 1, 0, 0) == 64);
    const float *packet = gm_vector_packet(output);
    uint8_t seen[64] = {0};
    for (uint32_t i = 0; i < 64; ++i) {
        uint32_t id = (uint32_t)packet[16 * i + 10], x = id % 64, y = id / 64;
        assert(x >= 24 && x < 32 && y >= 24 && y < 32);
        uint32_t local = (y - 24) * 8 + x - 24;
        assert(!seen[local]);
        seen[local] = 1;
    }
    // A balanced index can find both halves without fully sorting each successive level.
    assert(sorted_records <= count);
    gm_vector_output_destroy(output);
    gm_vector_destroy(owner);
    assert(gm_vector_observe(0)[0] == 0);
}

int main(void) {
    GmVector *resident = prepare_region();
    assert(resident);
    const int allocations = attempts;
    assert(allocations > 5);
    GmVectorOutput *output = gm_vector_output_create();
    assert(output);
    assert(gm_vector_select(resident, output, 0, 45, 22.5, 0, 1) == 3);
    assert(gm_vector_select(resident, output, 0, 45, 22.5, 0, 3) > 0);
    assert(gm_vector_select(resident, output, 90, 45, 22.5, 0, 3) == 0);
    const double baseline = gm_vector_observe(0)[0];
    assert(baseline > 0);

    // Each allocation boundary must unwind the candidate without invalidating the resident owner.
    for (int allocation = 0; allocation < allocations; ++allocation) {
        attempts = 0;
        fail_at = allocation;
        assert(!prepare_region());
        fail_at = -1;
        assert(gm_vector_observe(0)[0] == baseline);
        assert(gm_vector_select(resident, output, 0, 45, 22.5, 0, 1) == 3);
    }
    gm_vector_destroy(resident);
    gm_vector_output_destroy(output);
    assert(gm_vector_observe(0)[0] == 0);
    check_dense_index();
    return 0;
}
