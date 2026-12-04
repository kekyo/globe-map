#include <assert.h>
#include <float.h>
#include <math.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "core.h"

// Fault injection and logical-work checks stay in this host-only translation unit.
static int fail_after = -1, allocations, radial_normals;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
static void counted_normal(double longitude, double latitude, double *normal) {
    ++radial_normals; gm_normal(longitude, latitude, normal);
}
// Count the distinct lines covering both bounds of each visited branch.
// Averaging over possible line offsets makes the bound independent of malloc alignment.
static uint64_t branch_lines[2], branch_offsets[2];
static void trace_bounds(const void *left, const void *right, size_t bytes, const void *left_min, const void *right_min) {
    assert((uintptr_t)right_min - (uintptr_t)left_min == bytes / 6);
    unsigned level = bytes == 6 * sizeof(double);
    uintptr_t a = (uintptr_t)left, b = (uintptr_t)right;
    for (unsigned offset = 0; offset < 64; ++offset) {
        uintptr_t first_end = (a + offset + bytes - 1) / 64, second_start = (b + offset) / 64;
        branch_lines[level] += first_end - (a + offset) / 64 + 1 +
            (b + offset + bytes - 1) / 64 - second_start + 1 - (first_end == second_start);
    }
    branch_offsets[level] += 64;
}
#define GM_SURFACE_TRACE_BOUNDS trace_bounds
static uint32_t indexed_reads;
#define GM_SURFACE_TRACE_INDICES(address) (++indexed_reads)
#define malloc checked_malloc
#define calloc checked_calloc
#define gm_normal counted_normal
#include "../../native/surface.c"
#undef malloc
#undef calloc
#undef gm_normal

static GmMesh *mesh(double height, double y) {
    GmMesh *m = calloc(1, sizeof(GmMesh)); assert(m);
    m->count = 3; m->index_count = 3; m->references = 1;
    m->origin[0] = GM_RADIUS + height; m->origin[1] = y;
    m->vertices = calloc(24, sizeof(float)); m->indices = malloc(3 * sizeof(uint32_t));
    assert(m->vertices && m->indices);
    m->vertices[3] = -10; m->vertices[4] = 10; m->vertices[5] = 0;
    m->vertices[6] = -10; m->vertices[7] = -10; m->vertices[8] = 10;
    for (uint32_t i = 0; i < 3; ++i) m->indices[i] = i;
    return m;
}

static void scaling(void) {
    GmSurface *s = gm_surface_create(); assert(s);
    GmMesh *meshes[256];
    for (uint32_t i = 0; i < 256; ++i) meshes[i] = mesh(100, i * 100.0);
    const uint32_t sizes[3] = {1, 32, 256};
    const double *work = gm_surface_observe(1);
    for (uint32_t i = 0; i < 3; ++i) {
        assert(gm_surface_replace(s, meshes, sizes[i]));
        double candidates = work[1], visits = work[2] + work[10], boxes = work[28];
        const double *hit = gm_surface_sample(s, 0, 0); assert(hit && fabs(hit[4] - 100) < 1e-8);
        assert(work[1] - candidates <= 2);
        double entered = work[2] + work[10] - visits;
        assert(entered <= work[28] - boxes);
        if (sizes[i] > 1) assert(entered < work[28] - boxes);
    }
    gm_surface_destroy(s);
    for (uint32_t i = 0; i < 256; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }
}

static void sibling_bounds(void) {
    GmSurface *surface = gm_surface_create();
    GmMesh *patches[32];
    for (uint32_t i = 0; i < 32; ++i) {
        patches[i] = mesh(100, 0);
        patches[i]->index_count = 3 * 256;
        patches[i]->indices = realloc(patches[i]->indices, patches[i]->index_count * sizeof(uint32_t));
        assert(patches[i]->indices);
        for (uint32_t j = 0; j < patches[i]->index_count; ++j) patches[i]->indices[j] = j % 3;
    }
    assert(gm_surface_replace(surface, patches, 32));
    for (int i = -2; i <= 2; ++i) {
        double origin[] = {GM_RADIUS + 1000, i, 0}, direction[] = {-1, 0, 0};
        const double *hit = gm_surface_raycast(surface, origin, direction, 0, 2000);
        assert(hit && hit[3] == 900);
    }
    assert(branch_offsets[0] && branch_offsets[1]);
    fprintf(stderr, "sibling bounds, lines/branch: patch %.3f, upper %.3f\n",
        (double)branch_lines[0] / branch_offsets[0], (double)branch_lines[1] / branch_offsets[1]);
    assert(branch_lines[0] <= branch_offsets[0] * 2);
    assert(branch_lines[1] <= branch_offsets[1] * 3);
    gm_surface_destroy(surface);
    for (uint32_t i = 0; i < 32; ++i) gm_mesh_destroy(patches[i]);
}

static void stationary(void) {
    GmSurface *s = gm_surface_create(); GmMesh *m = mesh(100, 0); assert(gm_surface_replace(s, &m, 1));
    GmSurfaceLocation cache = {0};
    const double *hit = gm_surface_sample_cached(s, 0, 0, &cache); assert(hit);
    double saved[7]; memcpy(saved, hit, sizeof(saved));
    int normals = radial_normals;
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    assert(radial_normals == normals); assert(!memcmp(saved, cache.result, sizeof(saved)));
    assert(!gm_surface_sample_cached(s, 90, 0, &cache)); normals = radial_normals;
    assert(!gm_surface_sample_cached(s, 90, 0, &cache)); assert(radial_normals == normals);
    GmSurfaceLocation before = cache;
    assert(!gm_surface_sample_cached(s, NAN, 0, &cache)); assert(!memcmp(&cache, &before, sizeof(cache)));
    gm_surface_destroy(s); gm_mesh_destroy(m);
}

static void leaf_reads(void) {
    const uint32_t counts[] = {32, 65};
    const double *work = gm_surface_observe(1);
    for (unsigned test = 0; test < 2; ++test) {
        GmSurface *s = gm_surface_create();
        GmMesh *m = mesh(100, 0);
        m->index_count = 3 * counts[test];
        m->indices = realloc(m->indices, m->index_count * sizeof(uint32_t));
        assert(m->indices);
        for (uint32_t i = 0; i < m->index_count; ++i) m->indices[i] = i % 3;
        assert(gm_surface_replace(s, &m, 1));
        double origin[] = {GM_RADIUS + 1000, 0, 0}, ray[] = {-1, 0, 0};
        double previous = work[3];
        indexed_reads = 0;
        const double *hit = gm_surface_raycast(s, origin, ray, 0, 2000);
        assert(hit && hit[3] == 900 && work[3] - previous == counts[test]);
        // The 65-triangle tree exceeds its share for packed coordinates.
        assert(indexed_reads == (test ? counts[test] : 0));
        gm_surface_destroy(s); gm_mesh_destroy(m);
    }
}

static void changed_clusters(void) {
    GmSurface *surface = gm_surface_create();
    GmMesh *meshes[34];
    for (unsigned i = 0; i < 33; ++i) meshes[i] = mesh(100, i * 100.0);
    meshes[33] = mesh(300, 0);
    GmSurfaceLocation cache = {0};
    const double *work = gm_surface_observe(1);
    assert(gm_surface_replace(surface, meshes, 1));
    assert(fabs(gm_surface_sample_cached(surface, 0, 0, &cache)[4] - 100) < 1e-8);
    assert(gm_surface_replace(surface, meshes, 33));
    double before = work[27];
    assert(gm_surface_location_refresh(surface, &cache) == 0);
    assert(work[27] > before && work[27] - before < 16);
    assert(gm_surface_replace(surface, meshes, 1));
    before = work[27];
    assert(gm_surface_location_refresh(surface, &cache) == 0);
    assert(work[27] > before && work[27] - before < 16);
    assert(gm_surface_replace(surface, meshes, 34));
    assert(fabs(gm_surface_sample_cached(surface, 0, 0, &cache)[4] - 300) < 1e-8);
    assert(gm_surface_replace(surface, meshes, 1));
    assert(fabs(gm_surface_sample_cached(surface, 0, 0, &cache)[4] - 100) < 1e-8);
    gm_surface_destroy(surface);
    for (unsigned i = 0; i < 34; ++i) gm_mesh_destroy(meshes[i]);
}

static void local_changes(void) {
    GmSurface *s = gm_surface_create();
    GmMesh *meshes[3] = {mesh(100, 0), mesh(5000, 1000), mesh(200, 0)};
    assert(gm_surface_replace(s, meshes, 1));
    GmSurfaceLocation cache = {0}, missing = {0};
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    assert(!gm_surface_sample_cached(s, .001, 0, &missing));
    const double *work = gm_surface_observe(1);
    assert(gm_surface_replace(s, meshes, 2));
    double before[13]; memcpy(before, work, sizeof(before));
    int normals = radial_normals;
    assert(gm_surface_location_refresh(s, &cache) == 0);
    assert(gm_surface_location_refresh(s, &missing) == 0);
    assert(cache.generation == s->generation && missing.generation == s->generation);
    assert(radial_normals == normals && !memcmp(before, work, sizeof(before)));
    const double *direct = gm_surface_sample(s, 0, 0); assert(direct);
    for (uint32_t i = 0; i < 7; ++i) assert(fabs(cache.result[i] - direct[i]) < 1e-8);
    assert(gm_surface_replace(s, meshes, 1));
    assert(gm_surface_location_refresh(s, &cache) == 0);
    direct = gm_surface_sample(s, 0, 0); assert(direct && fabs(cache.result[3] - direct[3]) < 1e-8);
    assert(gm_surface_replace(s, meshes, 3));
    GmSurfaceLocation saved = cache;
    assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&saved, &cache, sizeof(cache)));
    assert(gm_surface_sample_cached(s, 0, 0, &cache)); assert(fabs(cache.result[4] - 200) < 1e-8);
    GmMesh *cover = mesh(300, (GM_RADIUS + 300) * tan(.001 * GM_RAD));
    assert(gm_surface_sample_cached(s, .001, 0, &missing) == NULL);
    GmMesh *next[2] = {meshes[0], cover}; assert(gm_surface_replace(s, next, 2));
    saved = missing;
    assert(gm_surface_location_refresh(s, &missing) == 1 && !memcmp(&saved, &missing, sizeof(saved)));
    assert(gm_surface_sample_cached(s, .001, 0, &missing));
    saved = cache; assert(gm_surface_location_refresh(NULL, &cache) == 1);
    assert(!memcmp(&saved, &cache, sizeof(saved)));
    gm_surface_clear(s); assert(gm_surface_location_refresh(s, &missing) == 1);
    gm_surface_destroy(s); gm_mesh_destroy(cover);
    for (uint32_t i = 0; i < 3; ++i) gm_mesh_destroy(meshes[i]);
}

static void allocation(void) {
    // Discover leaf-path sites, including the new margin and final upper allocation.
    int attempts = 0;
    for (int failure = -1; failure < attempts; ++failure) {
        GmSurface *s = gm_surface_create(); GmMesh *meshes[2] = {mesh(100, 0), mesh(200, 0)};
        assert(gm_surface_replace(s, meshes, 1));
        GmSurface saved = *s;
        SurfaceUpper upper = s->upper[0];
        allocations = 0; fail_after = failure < 0 ? INT_MAX : failure;
        int accepted = gm_surface_replace(s, meshes, 2);
        fail_after = -1;
        if (failure < 0) { assert(accepted && allocations > 0); attempts = allocations; }
        else {
            assert(!accepted);
            assert(!memcmp(&saved, s, sizeof(saved)) && !memcmp(&upper, s->upper, sizeof(upper)));
            assert(meshes[0]->references == 2 && meshes[1]->references == 1);
            const double *hit = gm_surface_sample(s, 0, 0); assert(hit && fabs(hit[4] - 100) < 1e-8);
            assert(gm_surface_replace(s, meshes, 2));
            hit = gm_surface_sample(s, 0, 0); assert(hit && fabs(hit[4] - 200) < 1e-8);
        }
        gm_surface_destroy(s);
        for (uint32_t i = 0; i < 2; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }
    }
    GmSurface *s = gm_surface_create(); GmMesh *m = mesh(100, 0);
    m->references = UINT32_MAX;
    assert(!gm_surface_replace(s, &m, 1)); assert(s->count == 0 && m->references == UINT32_MAX);
    m->references = 1; gm_surface_destroy(s); gm_mesh_destroy(m);
}

static void budget(void) {
    GmSurface *s = gm_surface_create(); GmMesh *meshes[2] = {mesh(100, 0), mesh(200, 0)};
    assert(gm_surface_replace(s, meshes, 1));
    SurfacePatch *retained = s->patches[0]; size_t bytes = retained->bytes;
    // Simulate already retained acceleration near the limit, without allocating
    // a 64 MiB fixture. Both exact-limit acceptance and rollback include the upper tree.
    size_t overhead = 2 * sizeof(SurfacePatch *) + 3 * sizeof(SurfaceUpper);
    retained->bytes = GM_SURFACE_BYTES - overhead - bytes + 1;
    GmSurface saved = *s;
    assert(!gm_surface_replace(s, meshes, 2)); assert(!memcmp(&saved, s, sizeof(saved)));
    assert(meshes[0]->references == 2 && meshes[1]->references == 1);
    --retained->bytes;
    assert(gm_surface_replace(s, meshes, 2)); assert(s->info[3] == GM_SURFACE_BYTES);
    retained->bytes = bytes;
    gm_surface_destroy(s); gm_mesh_destroy(meshes[0]); gm_mesh_destroy(meshes[1]);
}

static void ordering(void) {
    GmSurface *s = gm_surface_create(); GmMesh *meshes[3] = {mesh(100, 0), mesh(100, 0), mesh(300, 1000)};
    const double *work = gm_surface_observe(1);
    assert(gm_surface_replace(s, meshes, 3)); double builds = work[11];
    GmSurfaceLocation cache = {0}; assert(gm_surface_sample_cached(s, 0, 0, &cache));
    uint64_t identity = cache.patch_id; assert(cache.patch_index == 0);
    GmMesh *next[3] = {meshes[2], meshes[1], meshes[0]};
    assert(gm_surface_replace(s, next, 3)); assert(work[11] == builds);
    assert(s->changed_count == 0 && gm_surface_location_refresh(s, &cache) == 0);
    assert(cache.patch_id == identity && cache.patch_index == 2);
    GmSurfaceLocation fresh = {0}; assert(gm_surface_sample_cached(s, 0, 0, &fresh));
    assert(fresh.patch_index == 1);
    assert(gm_surface_replace(s, next, 3) && work[11] == builds);
    assert(gm_surface_replace(s, meshes, 2));
    assert(gm_surface_replace(s, next, 3));
    GmSurfaceLocation saved = cache;
    assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&saved, &cache, sizeof(cache)));
    gm_surface_destroy(s);
    s = gm_surface_create(); assert(gm_surface_replace(s, meshes, 1));
    assert(gm_surface_location_refresh(s, &cache) == 1);
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    gm_surface_destroy(s);
    for (uint32_t i = 0; i < 3; ++i) gm_mesh_destroy(meshes[i]);
}


// Keep the observation ABI synchronized with the retained-anchor work counters.
static void refresh_observation(void) {
    assert(sizeof(statistics) / sizeof(*statistics) == 29);
    double results[2][3][7];
    for (int enabled = 0; enabled <= 1; ++enabled) {
        const double *work = gm_surface_observe(enabled);
        GmSurface *s = gm_surface_create(); assert(s);
        GmMesh *meshes[4] = {mesh(100, 0), mesh(100, 1000), mesh(100, 2000), mesh(100, 3000)};
        assert(gm_surface_replace(s, meshes, 3));
        GmSurfaceLocation stationary_cache = {0}, moving_cache = {0};
        assert(gm_surface_sample_cached(s, 0, 0, &stationary_cache));
        assert(gm_surface_sample_cached(s, 0, 0, &moving_cache));
        double identity = work[26], boxes = work[27];
        GmMesh *next[3] = {meshes[2], meshes[3], meshes[0]};
        assert(gm_surface_replace(s, next, 3));
        assert(work[26] == identity && work[27] == boxes);
        assert(gm_surface_location_refresh(s, &stationary_cache) == 0);
        assert(stationary_cache.patch_index == 2 && fabs(stationary_cache.result[4] - 100) < 1e-8);
        assert(work[26] - identity == enabled && work[27] - boxes == enabled * 2);
        memcpy(results[enabled][0], stationary_cache.result, sizeof(stationary_cache.result));
        identity = work[26]; boxes = work[27];
        assert(gm_surface_location_refresh(s, &stationary_cache) == 0);
        assert(work[26] == identity && work[27] == boxes);
        // A separate stale cache reaches the moving-validation path directly.
        assert(gm_surface_sample_cached(s, .000001, 0, &moving_cache));
        assert(moving_cache.patch_index == 2 && moving_cache.triangle_reuses == 1);
        assert(work[26] - identity == enabled && work[27] - boxes == enabled * 2);
        memcpy(results[enabled][1], moving_cache.result, sizeof(moving_cache.result));
        identity = work[26]; boxes = work[27];
        assert(gm_surface_sample_cached(s, .000002, 0, &moving_cache));
        assert(work[26] - identity == enabled && work[27] == boxes);
        memcpy(results[enabled][2], moving_cache.result, sizeof(moving_cache.result));
        identity = work[26]; boxes = work[27];
        const double *direct = gm_surface_sample(s, .000002, 0);
        assert(direct && fabs(direct[4] - moving_cache.result[4]) < 1e-8);
        assert(work[26] == identity && work[27] == boxes);
        gm_surface_destroy(s);
        for (uint32_t i = 0; i < 4; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }
    }
    assert(!memcmp(results[0], results[1], sizeof(results[0])));
    gm_surface_observe(0);
}

static void retained_index(void) {
    const uint32_t sizes[2] = {32, 256};
    for (uint32_t size = 0; size < 2; ++size) {
        uint32_t count = sizes[size];
        for (int enabled = 0; enabled <= 1; ++enabled) {
            GmSurface *s = gm_surface_create(); assert(s);
            GmMesh *meshes[257], *next[256], *reversed[256];
            GmSurfaceLocation stationary[256] = {{0}}, moving[256] = {{0}};
            double longitude[256];
            const double *work = gm_surface_observe(enabled);
            for (uint32_t i = 0; i <= count; ++i) meshes[i] = mesh(100, i * 100.0);
            assert(gm_surface_replace(s, meshes, count));
            for (uint32_t i = 0; i + 1 < count; ++i) {
                longitude[i] = atan2(i * 100.0, GM_RADIUS + 100) / GM_RAD;
                assert(gm_surface_sample_cached(s, longitude[i], 0, stationary + i));
                assert(stationary[i].patch_index == i);
                moving[i] = stationary[i];
            }
            // Replace one distant member and reverse every retained member. All
            // retained old indices differ from their new indices for even counts.
            next[0] = meshes[count];
            for (uint32_t i = 1; i < count; ++i) next[i] = meshes[count - 1 - i];
            double identities = work[26], boxes = work[27];
            assert(gm_surface_replace(s, next, count));
            assert(work[26] == identities && work[27] == boxes && s->changed_count == 2);
            allocations = 0; fail_after = 0;
            for (uint32_t i = 0; i + 1 < count; ++i) {
                uint64_t identity = stationary[i].patch_id;
                assert(gm_surface_location_refresh(s, stationary + i) == 0);
                assert(stationary[i].patch_id == identity && stationary[i].patch_index == count - 1 - i);
                const double *direct = gm_surface_sample(s, longitude[i], 0); assert(direct);
                for (uint32_t axis = 0; axis < 7; ++axis) assert(fabs(direct[axis] - stationary[i].result[axis]) < 1e-8);
            }
            fail_after = -1; assert(allocations == 0);
            assert(work[26] - identities == enabled * (count - 1));
            assert(work[27] - boxes == enabled * 2 * (count - 1));
            identities = work[26]; boxes = work[27];
            // These caches have not been refreshed: exercise the moving path's
            // one-generation lookup, retaining its conservative competitor test.
            for (uint32_t i = 0; i + 1 < count; ++i) {
                assert(gm_surface_sample_cached(s, longitude[i] + .000001, 0, moving + i));
                assert(moving[i].patch_id == stationary[i].patch_id && moving[i].patch_index == count - 1 - i);
                assert(moving[i].triangle_reuses == 1 && moving[i].competitor_queries == 1);
                const double *direct = gm_surface_sample(s, longitude[i] + .000001, 0); assert(direct);
                for (uint32_t axis = 0; axis < 7; ++axis) assert(fabs(direct[axis] - moving[i].result[axis]) < 1e-8);
            }
            assert(work[26] - identities == enabled * (count - 1));
            assert(work[27] - boxes == enabled * 2 * (count - 1));

            for (uint32_t i = 0; i < count; ++i) reversed[i] = next[count - 1 - i];
            double builds = work[11]; identities = work[26]; boxes = work[27];
            assert(gm_surface_replace(s, reversed, count));
            assert(work[11] == builds && s->changed_count == 0);
            for (uint32_t i = 0; i + 1 < count; ++i) {
                assert(gm_surface_location_refresh(s, stationary + i) == 0);
                assert(stationary[i].patch_id == moving[i].patch_id && stationary[i].patch_index == i);
            }
            assert(work[26] - identities == enabled * (count - 1) && work[27] == boxes);
            // An identical replacement does not advance the generation or invalidate hints.
            identities = work[26]; uint64_t generation = s->generation;
            assert(gm_surface_replace(s, reversed, count) && s->generation == generation);
            for (uint32_t i = 0; i + 1 < count; ++i) assert(gm_surface_location_refresh(s, stationary + i) == 0);
            assert(work[26] == identities && work[27] == boxes);
            gm_surface_clear(s);
            assert(gm_surface_info(s)[1] == 0 && gm_surface_info(s)[2] == 0 && gm_surface_info(s)[3] == 0);
            gm_surface_destroy(s);
            for (uint32_t i = 0; i <= count; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }
        }
    }
    gm_surface_observe(0);
}

static void retained_index_boundaries(void) {
    const double *work = gm_surface_observe(1);
    GmSurface *s = gm_surface_create(), *other = gm_surface_create(); assert(s && other);
    GmMesh *meshes[5] = {mesh(100, 0), mesh(100, 1000), mesh(100, 2000), mesh(100, 3000), mesh(200, 0)};
    assert(gm_surface_replace(s, meshes, 3));
    GmSurfaceLocation cache = {0}, removed = {0};
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    double removed_lng = atan2(1000, GM_RADIUS + 100) / GM_RAD;
    assert(gm_surface_sample_cached(s, removed_lng, 0, &removed));
    GmSurfaceLocation initial = cache;
    GmMesh *next[3] = {meshes[2], meshes[3], meshes[0]};
    assert(gm_surface_replace(s, next, 3));
    const uint32_t hints[2] = {1, UINT32_MAX};
    for (uint32_t i = 0; i < 2; ++i) {
        cache = initial; cache.patch_index = hints[i];
        double comparisons = work[26];
        assert(gm_surface_location_refresh(s, &cache) == 0);
        assert(cache.patch_id == initial.patch_id && cache.patch_index == 2 && work[26] > comparisons + 1);
        cache = initial; cache.patch_index = hints[i];
        assert(gm_surface_sample_cached(s, .000001, 0, &cache));
        assert(cache.patch_id == initial.patch_id && cache.patch_index == 2 && cache.triangle_reuses == 1);
        const double *direct = gm_surface_sample(s, .000001, 0); assert(direct);
        for (uint32_t axis = 0; axis < 7; ++axis) assert(fabs(direct[axis] - cache.result[axis]) < 1e-8);
    }
    for (int fault = 0; fault < 2; ++fault) {
        cache = initial;
        if (fault) cache.triangle = UINT32_MAX; else cache.patch_id = UINT64_MAX;
        GmSurfaceLocation saved = cache;
        assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&cache, &saved, sizeof(cache)));
        assert(gm_surface_sample_cached(s, .000001, 0, &cache));
        assert(cache.patch_id == initial.patch_id && cache.patch_index == 2 && cache.searches == initial.searches + 1);
    }
    GmSurfaceLocation saved = removed;
    assert(gm_surface_location_refresh(s, &removed) == 1 && !memcmp(&removed, &saved, sizeof(saved)));
    assert(!gm_surface_sample_cached(s, removed_lng, 0, &removed));
    // A mapped retained triangle does not suppress a newly overlapping front patch.
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    GmMesh *front[3] = {meshes[0], meshes[4], meshes[2]};
    assert(gm_surface_replace(s, front, 3)); saved = cache;
    assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&cache, &saved, sizeof(cache)));
    assert(gm_surface_sample_cached(s, 0, 0, &cache) && fabs(cache.result[4] - 200) < 1e-8);
    assert(gm_surface_replace(other, front, 3)); saved = cache;
    assert(gm_surface_location_refresh(other, &cache) == 1 && !memcmp(&cache, &saved, sizeof(cache)));
    assert(gm_surface_sample_cached(other, 0, 0, &cache) && cache.surface_id == gm_surface_identity(other));
    cache = saved;
    assert(gm_surface_replace(s, next, 3)); assert(gm_surface_replace(s, front, 3)); saved = cache;
    assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&cache, &saved, sizeof(cache)));
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    gm_surface_clear(s); saved = cache;
    assert(gm_surface_location_refresh(s, &cache) == 1 && !memcmp(&cache, &saved, sizeof(cache)));
    assert(!gm_surface_sample_cached(s, 0, 0, &cache));
    assert(gm_surface_replace(s, meshes, 3));
    assert(gm_surface_sample_cached(s, 0, 0, &cache) && fabs(cache.result[4] - 100) < 1e-8);
    gm_surface_destroy(other); gm_surface_destroy(s);
    for (uint32_t i = 0; i < 5; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }

    // Seed a published reordered generation before every injected failure. A
    // failed next replacement must preserve that prior mapping, not just meshes.
    int attempts = 0;
    for (int failure = -1; failure < attempts; ++failure) {
        s = gm_surface_create(); assert(s);
        GmMesh *owned[4] = {mesh(100, 0), mesh(100, 1000), mesh(100, 2000), mesh(100, 3000)};
        assert(gm_surface_replace(s, owned, 3));
        GmSurfaceLocation anchor = {0}; assert(gm_surface_sample_cached(s, 0, 0, &anchor));
        GmMesh *reordered[3] = {owned[2], owned[1], owned[0]}, *candidate[3] = {owned[0], owned[3], owned[2]};
        assert(gm_surface_replace(s, reordered, 3));
        GmSurface committed = *s; SurfaceUpper upper[5]; memcpy(upper, s->upper, sizeof(upper));
        allocations = 0; fail_after = failure < 0 ? INT_MAX : failure;
        int accepted = gm_surface_replace(s, candidate, 3);
        fail_after = -1;
        if (failure < 0) { assert(accepted && allocations > 0); attempts = allocations; }
        else {
            assert(!accepted && !memcmp(&committed, s, sizeof(committed)) && !memcmp(upper, s->upper, sizeof(upper)));
            assert(owned[0]->references == 2 && owned[1]->references == 2 && owned[2]->references == 2 && owned[3]->references == 1);
            double comparisons = work[26];
            assert(gm_surface_location_refresh(s, &anchor) == 0 && anchor.patch_index == 2);
            assert(work[26] - comparisons == 1 && fabs(anchor.result[4] - 100) < 1e-8);
            assert(gm_surface_replace(s, candidate, 3));
            comparisons = work[26];
            assert(gm_surface_location_refresh(s, &anchor) == 0 && anchor.patch_index == 0);
            assert(work[26] - comparisons == 1 && fabs(anchor.result[4] - 100) < 1e-8);
        }
        gm_surface_destroy(s);
        for (uint32_t i = 0; i < 4; ++i) { assert(owned[i]->references == 1); gm_mesh_destroy(owned[i]); }
    }
    gm_surface_observe(0);
}

static void validation_reuse(void) {
    GmSurface *s = gm_surface_create();
    GmMesh *meshes[4] = {mesh(100, 0), mesh(100, 0), mesh(300, 1000), mesh(200, 0)};
    const double *work = gm_surface_observe(1);
    assert(gm_surface_replace(s, meshes, 3));
    assert(work[13] == 9 && work[14] == 27 && work[15] == 9);
    double committed[5]; memcpy(committed, gm_surface_info(s), sizeof(committed));
    GmSurfaceLocation cache = {0}; assert(gm_surface_sample_cached(s, 0, 0, &cache));
    double hit[7]; memcpy(hit, cache.result, sizeof(hit));
    uint64_t generation = cache.generation, patch = cache.patch_id;
    allocations = 0; fail_after = 0;
    assert(gm_surface_replace(s, meshes, 3));
    fail_after = -1; assert(allocations == 0);
    assert(work[13] == 9 && work[14] == 27 && work[15] == 9);
    assert(!memcmp(committed, gm_surface_info(s), sizeof(committed)));
    assert(gm_surface_location_refresh(s, &cache) == 0 && cache.generation == generation);
    assert(gm_surface_sample_cached(s, 0, 0, &cache) && !memcmp(hit, cache.result, sizeof(hit)));

    GmMesh *reordered[3] = {meshes[2], meshes[1], meshes[0]};
    double upper_builds = work[11];
    assert(gm_surface_replace(s, reordered, 3));
    assert(work[13] == 9 && work[14] == 27 && work[15] == 9 && work[11] == upper_builds);
    assert(gm_surface_info(s)[0] == committed[0] + 1);
    assert(!memcmp(committed + 1, gm_surface_info(s) + 1, 4 * sizeof(double)));
    assert(gm_surface_location_refresh(s, &cache) == 0);
    assert(cache.generation == generation + 1 && cache.patch_id == patch && cache.patch_index == 2);
    GmSurfaceLocation fresh = {0}; assert(gm_surface_sample_cached(s, 0, 0, &fresh));
    assert(fresh.patch_index == 1);

    GmMesh *mixed[2] = {meshes[0], meshes[3]};
    assert(gm_surface_replace(s, mixed, 2));
    assert(work[13] == 12 && work[14] == 36 && work[15] == 12);
    assert(gm_surface_info(s)[0] == committed[0] + 2);
    assert(gm_surface_location_refresh(s, &cache) == 1);
    assert(gm_surface_sample_cached(s, 0, 0, &cache) && fabs(cache.result[4] - 200) < 1e-8);
    assert(meshes[0]->references == 2 && meshes[1]->references == 1 && meshes[2]->references == 1 && meshes[3]->references == 2);
    gm_surface_destroy(s);
    for (uint32_t i = 0; i < 4; ++i) { assert(meshes[i]->references == 1); gm_mesh_destroy(meshes[i]); }
}

static void validation_boundaries(void) {
    GmSurface *s = gm_surface_create(), *other = gm_surface_create();
    GmMesh *good = mesh(100, 0), *candidate = mesh(200, 0);
    assert(gm_surface_replace(s, &good, 1));
    const double *work = gm_surface_observe(1);
    double committed[5]; memcpy(committed, gm_surface_info(s), sizeof(committed));
    GmSurfaceLocation cache = {0}; assert(gm_surface_sample_cached(s, 0, 0, &cache));
    GmSurfaceLocation committed_cache = cache;
    GmMesh *duplicate[2] = {good, good}, *mixed[2] = {good, candidate};
    assert(!gm_surface_replace(s, duplicate, 2));
    assert(!gm_surface_replace(s, &good, 257));
    assert(!gm_surface_replace(s, NULL, 1));
    assert(work[13] == 0 && work[14] == 0 && work[15] == 0);

    // Only this never-registered candidate is edited. No retained mesh content changes.
    candidate->count = 0; assert(!gm_surface_replace(s, mixed, 2)); candidate->count = 3;
    candidate->index_count = 2; assert(!gm_surface_replace(s, mixed, 2)); candidate->index_count = 3;
    candidate->index_count = (GM_SURFACE_TRIANGLES + 1) * 3;
    assert(!gm_surface_replace(s, mixed, 2)); candidate->index_count = 3;
    assert(work[13] == 0 && work[14] == 0 && work[15] == 0);
    candidate->origin[2] = NAN; assert(!gm_surface_replace(s, mixed, 2)); candidate->origin[2] = 0;
    assert(work[13] == 3 && work[14] == 0 && work[15] == 0);
    float saved_vertex = candidate->vertices[5]; candidate->vertices[5] = NAN;
    assert(!gm_surface_replace(s, mixed, 2)); candidate->vertices[5] = saved_vertex;
    assert(work[13] == 6 && work[14] == 6 && work[15] == 0);
    uint32_t saved_index = candidate->indices[1]; candidate->indices[1] = 3;
    assert(!gm_surface_replace(s, mixed, 2)); candidate->indices[1] = saved_index;
    assert(work[13] == 9 && work[14] == 15 && work[15] == 2);
    assert(!memcmp(committed, gm_surface_info(s), sizeof(committed)));
    assert(gm_surface_location_refresh(s, &cache) == 0 && !memcmp(&cache, &committed_cache, sizeof(cache)));
    const double *hit = gm_surface_sample(s, 0, 0); assert(hit && fabs(hit[4] - 100) < 1e-8);
    assert(good->references == 2 && candidate->references == 1);

    gm_surface_clear(s); assert(good->references == 1);
    assert(gm_surface_replace(s, &good, 1));
    assert(work[13] == 12 && work[14] == 24 && work[15] == 5);
    assert(gm_surface_replace(other, &good, 1));
    assert(work[13] == 15 && work[14] == 33 && work[15] == 8 && good->references == 3);
    gm_mesh_destroy(good); assert(good->references == 2);
    assert(gm_surface_replace(s, &good, 1));
    assert(work[13] == 15 && work[14] == 33 && work[15] == 8);
    gm_surface_destroy(s); assert(good->references == 1);
    // Other still retains good; its pointer remains live while a fresh owner validates it.
    s = gm_surface_create(); assert(gm_surface_replace(s, &good, 1));
    assert(work[13] == 18 && work[14] == 42 && work[15] == 11 && good->references == 2);
    gm_surface_destroy(other); assert(good->references == 1);
    gm_surface_destroy(s); // Final reference releases good; never dereference it again.
    gm_mesh_destroy(candidate);
}



// Availability is checked against the compiled recorder before reading its tail.
// The old24 placeholder is only a failing test expectation, never measured work.
static double invariant_evaluations(void) {
    size_t available = sizeof(statistics) / sizeof(*statistics);
    const double *work = gm_surface_observe(observing);
    return available >= 25 ? work[24] : 0;
}

// The accepted 25-counter predecessor remains callable. Missing construction
// work is only an assertion fallback; it is never recorded as observed zero.
static double invariant_build_evaluations(void) {
    size_t available = sizeof(statistics) / sizeof(*statistics);
    const double *work = gm_surface_observe(observing);
    return available >= 26 ? work[25] : 0;
}

static void query_invariants(void) {
    GmSurface *s = gm_surface_create();
    GmMesh *low = mesh(100, 0), *front = mesh(200, 6);
    gm_surface_observe(1); double build_before = invariant_build_evaluations();
    assert(s && gm_surface_replace(s, &low, 1));
    gm_surface_observe(0);
    double disabled = invariant_evaluations(), direct_hit[7];
    const double *hit = gm_surface_sample(s, 0, 0); assert(hit);
    memcpy(direct_hit, hit, sizeof(direct_hit));
    assert(invariant_evaluations() == disabled);
    const double *work = gm_surface_observe(1);
    assert(invariant_evaluations() == disabled);
    hit = gm_surface_sample(s, 0, 0); assert(hit && !memcmp(hit, direct_hit, sizeof(direct_hit)));
    assert(invariant_evaluations() == disabled);
    assert(invariant_build_evaluations() - build_before == 1);

    // The box admits this ray, but its intersection lies outside the triangle.
    // The query uses the prepared margin even for a failed intersection.
    double origin[3] = {GM_RADIUS + 1000, 9, 0}, direction[3] = {-1, 0, 0};
    double before = invariant_evaluations(), triangles = work[3];
    assert(!gm_surface_raycast(s, origin, direction, 0, 2000));
    assert(work[3] - triangles == 1 && invariant_evaluations() == before);

    GmSurfaceLocation cache = {0};
    before = invariant_evaluations();
    hit = gm_surface_sample_cached(s, 0, 0, &cache);
    assert(hit && !memcmp(hit, direct_hit, sizeof(direct_hit)));
    assert(invariant_evaluations() == before);
    before = invariant_evaluations(); triangles = work[3];
    hit = gm_surface_sample_cached(s, 0, 0, &cache);
    assert(hit && !memcmp(hit, direct_hit, sizeof(direct_hit)));
    assert(invariant_evaluations() == before && work[3] == triangles);
    double competitors = work[6];
    assert(gm_surface_sample_cached(s, .00001, 0, &cache));
    assert(invariant_evaluations() == before && work[6] - competitors == 1);
    before = invariant_evaluations();
    gm_surface_observe(0); assert(gm_surface_sample(s, 0, 0));
    assert(invariant_evaluations() == before);
    gm_surface_observe(1); assert(invariant_evaluations() == before);

    build_before = invariant_build_evaluations();
    GmMesh *both[2] = {low, front}; assert(gm_surface_replace(s, both, 2));
    assert(invariant_build_evaluations() - build_before == 1);
    // Compare the same moving query with observation disabled/enabled. The
    // previously cached low triangle is valid, but the front competitor wins.
    double moved_hit[7];
    gm_surface_observe(0); memset(&cache, 0, sizeof(cache));
    hit = gm_surface_sample_cached(s, 0, 0, &cache); assert(hit);
    double low_height = hit[4];
    hit = gm_surface_sample_cached(s, .00002, 0, &cache);
    assert(hit && hit[4] > low_height); memcpy(moved_hit, hit, sizeof(moved_hit));
    gm_surface_observe(1); memset(&cache, 0, sizeof(cache));
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    before = invariant_evaluations(); triangles = work[3]; competitors = work[6];
    hit = gm_surface_sample_cached(s, .00002, 0, &cache);
    assert(hit && !memcmp(hit, moved_hit, sizeof(moved_hit)));
    assert(invariant_evaluations() == before && work[3] - triangles == 2);
    assert(work[6] - competitors == 1);
    build_before = invariant_build_evaluations();
    assert(gm_surface_replace(s, both, 2));
    GmMesh *reverse[2] = {front, low}; assert(gm_surface_replace(s, reverse, 2));
    assert(invariant_build_evaluations() == build_before);
    gm_surface_clear(s); assert(gm_surface_replace(s, both, 2));
    assert(invariant_build_evaluations() - build_before == 2);
    GmSurface *other = gm_surface_create(); assert(other);
    assert(gm_surface_replace(other, both, 2));
    assert(invariant_build_evaluations() - build_before == 4);
    gm_surface_destroy(other);
    gm_surface_destroy(s); assert(low->references == 1 && front->references == 1);
    gm_mesh_destroy(low); gm_mesh_destroy(front);
}

static void query_invariant_misses(void) {
    GmSurface *s = gm_surface_create(); GmMesh *valid = mesh(100, 0), *line = mesh(100, 0);
    // Modify only an unregistered caller-owned fixture. Its three vertices are collinear.
    line->vertices[3] = -10; line->vertices[4] = 0; line->vertices[5] = 10;
    line->vertices[6] = 0; line->vertices[7] = 0; line->vertices[8] = 0;
    assert(s && gm_surface_replace(s, &valid, 1));
    const double *work = gm_surface_observe(1);
    double before = invariant_evaluations(), triangles = work[3];
    double origin[3] = {GM_RADIUS + 100, -100, 0}, parallel[3] = {0, 1, 0};
    assert(!gm_surface_raycast(s, origin, parallel, 0, 200));
    assert(work[3] - triangles == 1 && invariant_evaluations() == before);
    assert(gm_surface_replace(s, &line, 1));
    origin[0] = GM_RADIUS + 1000; origin[1] = 0;
    double direction[3] = {-1, 0, 0}; triangles = work[3];
    assert(!gm_surface_raycast(s, origin, direction, 0, 2000));
    assert(work[3] - triangles == 1 && invariant_evaluations() == before);
    gm_surface_destroy(s); assert(valid->references == 1 && line->references == 1);
    gm_mesh_destroy(valid); gm_mesh_destroy(line);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "scaling")) scaling();
    else if (!strcmp(argv[1], "sibling-bounds")) sibling_bounds();
    else if (!strcmp(argv[1], "stationary")) stationary();
    else if (!strcmp(argv[1], "leaf-reads")) leaf_reads();
    else if (!strcmp(argv[1], "changed-clusters")) changed_clusters();
    else if (!strcmp(argv[1], "local")) local_changes();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "budget")) budget();
    else if (!strcmp(argv[1], "ordering")) ordering();
    else if (!strcmp(argv[1], "validation-reuse")) { validation_reuse(); refresh_observation(); }
    else if (!strcmp(argv[1], "retained-index")) retained_index();
    else if (!strcmp(argv[1], "retained-index-boundaries")) retained_index_boundaries();
    else if (!strcmp(argv[1], "validation-boundaries")) validation_boundaries();
    else if (!strcmp(argv[1], "query-invariants")) query_invariants();
    else if (!strcmp(argv[1], "query-invariant-misses")) query_invariant_misses();
    else return 2;
    puts("ok"); return 0;
}
