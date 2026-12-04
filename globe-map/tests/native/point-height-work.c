#include "points.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Count the actual trigonometric direction evaluations; fault injection remains
// confined to this owner so every rejected reserve can be checked atomically.
static unsigned normals;
static void counted_normal(double longitude, double latitude, double *output) {
    ++normals; gm_normal(longitude, latitude, output);
}
static int fail_after = -1, allocations;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
static void *checked_realloc(void *pointer, size_t bytes) { return reject_allocation() ? NULL : realloc(pointer, bytes); }
#define gm_normal counted_normal
#define malloc checked_malloc
#define calloc checked_calloc
#define realloc checked_realloc
#include "points.c"
#undef gm_normal
#undef malloc
#undef calloc
#undef realloc

int main(int argc, char **argv) {
    (void)checked_malloc; (void)checked_realloc;
    assert(argc == 2);
    if (!strcmp(argv[1], "vertical")) {
        GmPoints *points = gm_points_create(); assert(points);
        uint32_t handle = 9999;
        double coordinates[] = {12, 34, 50};
        assert(gm_points_put(points, coordinates, &handle, 1));
        points->revision = UINT32_MAX - 1;
        GmPointPlacement placement = {2, 1, 0, 0};
        assert(gm_points_set_placement(points, handle, &placement));
        uint32_t block = handle / GM_POINT_BLOCK_SIZE;
        assert(gm_points_block_revisions(points)[block] == UINT32_MAX);
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        assert(gm_points_block_revisions(points)[block] == (uint64_t)UINT32_MAX + 1);
        assert(gm_points_positions(points)[handle].rendered_height == 50);
        normals = 0; coordinates[2] = 75;
        assert(gm_points_put(points, coordinates, &handle, 1));
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        assert(gm_points_positions(points)[handle].rendered_height == 75);
        assert(normals == 0);
        const double *bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 75 && bounds[1] == 75 && bounds[2] == 1);
        gm_points_destroy(points);
    } else if (!strcmp(argv[1], "stride")) {
        GmPoints *points = gm_points_create(); assert(points);
        uint32_t handles[] = {7, 11};
        // Each plane has two live values followed by two values that must not be read.
        double coordinates[] = {10, 20, -1000, -1001, 30, 40, -1002, -1003,
            50, 60, -1004, -1005};
        assert(gm_points_put_strided(points, coordinates, handles, 2, 4));
        const GmPointPosition *positions = gm_points_positions(points);
        assert(positions[7].coordinates[0] == 10 && positions[7].coordinates[1] == 30 && positions[7].coordinates[2] == 50);
        assert(positions[11].coordinates[0] == 20 && positions[11].coordinates[1] == 40 && positions[11].coordinates[2] == 60);
        assert(!gm_points_put_strided(points, coordinates, handles, 2, 1));
        gm_points_destroy(points);
    } else if (!strcmp(argv[1], "sparse")) {
        GmPoints *points = gm_points_create(); assert(points);
        uint32_t count = 10000;
        uint32_t *handles = malloc(count * sizeof(uint32_t));
        double *coordinates = calloc(count * 3, sizeof(double));
        assert(handles && coordinates);
        for (uint32_t i = 0; i < count; ++i) { handles[i] = i; coordinates[count * 2 + i] = i; }
        assert(gm_points_put(points, coordinates, handles, count));
        GmPointPlacement placement = {2, 1, 0, 0};
        for (uint32_t i = 0; i < count; ++i) assert(gm_points_set_placement(points, i, &placement));
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        gm_points_remove(points, handles, count - 1);
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        const double *bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 9999 && bounds[1] == 9999 && bounds[2] == 1);
        const double *observed = gm_points_observe(1);
        double before[8]; memcpy(before, observed, sizeof(before));
        double update[] = {0, 0, 75};
        assert(gm_points_put(points, update, handles + count - 1, 1));
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 75 && bounds[1] == 75 && bounds[2] == 1);
        assert(observed[0] - before[0] == 1 && observed[1] - before[1] == 1);
        assert(observed[3] - before[3] == 0 && observed[4] - before[4] == 256);
        gm_points_destroy(points); free(handles); free(coordinates);
    } else if (!strcmp(argv[1], "bounds")) {
        GmPoints *points = gm_points_create(); assert(points);
        uint32_t handles[] = {0, 256, 511, 9999};
        double coordinates[] = {0, 1, 2, 3, 0, 1, 2, 3, -100, 500, 50, 1000};
        assert(gm_points_put(points, coordinates, handles, 4));
        const double *bounds = gm_points_height_bounds(points);
        assert(bounds[0] == -100 && bounds[1] == 1000 && bounds[2] == 4);
        gm_points_remove(points, handles + 3, 1);
        double update[] = {0, 0, 100}; assert(gm_points_put(points, update, handles, 1));
        bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 50 && bounds[1] == 500 && bounds[2] == 3);
        GmPointPlacement placement = {1, 0, 0, 0};
        assert(gm_points_set_placement(points, handles[1], &placement));
        assert(gm_points_set_placement(points, handles[2], &placement));
        gm_points_remove(points, handles + 1, 1);
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 0 && bounds[1] == 100 && bounds[2] == 2);
        assert(gm_points_put(points, update, handles + 1, 1));
        assert(gm_points_set_placement(points, handles[1], &placement));
        placement = (GmPointPlacement){0, 1, 0, 0};
        assert(gm_points_set_placement(points, handles[2], &placement));
        gm_points_resolve_heights(points, NULL, NULL, NULL);
        bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 0 && bounds[1] == 100 && bounds[2] == 3);
        gm_points_remove(points, handles, 4);
        bounds = gm_points_height_bounds(points);
        assert(bounds[0] == 0 && bounds[1] == 0 && bounds[2] == 0);
        gm_points_destroy(points);
    } else if (!strcmp(argv[1], "allocation")) {
        unsigned failures = 0;
        for (int failure = 0; failure < 12; ++failure) {
            fail_after = -1;
            GmPoints *points = gm_points_create(); assert(points);
            uint32_t handle = 0; double coordinates[] = {12, 34, 50};
            assert(gm_points_put(points, coordinates, &handle, 1));
            GmPointPlacement placement = {2, 1, 0, 0};
            assert(gm_points_set_placement(points, handle, &placement));
            gm_points_resolve_heights(points, NULL, NULL, NULL);
            GmPointPosition before = gm_points_positions(points)[0];
            double bounds[3]; memcpy(bounds, gm_points_height_bounds(points), sizeof(bounds));
            uint32_t capacity = gm_points_capacity(points);
            uint64_t revision = gm_points_revision(points);
            fail_after = failure; allocations = 0;
            int accepted = gm_points_reserve(points, capacity + 1);
            fail_after = -1;
            if (!accepted) {
                ++failures;
                assert(gm_points_capacity(points) == capacity);
                assert(gm_points_revision(points) == revision);
                assert(!memcmp(&before, gm_points_positions(points), sizeof(before)));
                assert(!memcmp(bounds, gm_points_height_bounds(points), sizeof(bounds)));
            }
            coordinates[2] = 75;
            assert(gm_points_put(points, coordinates, &handle, 1));
            gm_points_resolve_heights(points, NULL, NULL, NULL);
            assert(gm_points_height_bounds(points)[0] == 75);
            gm_points_destroy(points);
        }
        assert(failures == 3);
    } else return 2;
    puts("ok"); return 0;
}
