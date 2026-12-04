#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "core.h"

// Same bounded linker-wrapper pattern as tests/native/geometry.c. The table
// allocates nothing and tracks actual successful pointers, including fixtures.
typedef struct { void *pointer; size_t bytes; } Allocation;
typedef struct {
    size_t baseline, current, peak, attempts, requested, allocated, failed_requested;
    uint32_t failed_requests, injected_failures;
} Window;
static Allocation tracked[32768];
static size_t live_bytes, live_pointers, peak_pointers;
static int window_active, fail_after = -1;
static Window window, reported;
static uint32_t failure_sites, built_before_rollback;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);

static void *remember(void *pointer, size_t bytes) {
    if (!pointer) {
        if (window_active) { window.failed_requested += bytes; ++window.failed_requests; }
        return NULL;
    }
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (!tracked[i].pointer) {
            tracked[i] = (Allocation){pointer, bytes}; live_bytes += bytes; ++live_pointers;
            if (live_pointers > peak_pointers) peak_pointers = live_pointers;
            if (window_active) {
                window.allocated += bytes;
                if (live_bytes > window.peak) window.peak = live_bytes;
            }
            return pointer;
        }
    assert(0); return NULL;
}
static int reject(size_t bytes) {
    if (!window_active) return 0;
    size_t attempt = window.attempts++;
    window.requested += bytes;
    int rejected = fail_after >= 0 && attempt == (size_t)fail_after;
    if (rejected) ++window.injected_failures;
    return rejected;
}
void *__wrap_malloc(size_t bytes) {
    return remember(reject(bytes) ? NULL : __real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    assert(!count || bytes <= SIZE_MAX / count);
    size_t total = count * bytes;
    return remember(reject(total) ? NULL : __real_calloc(count, bytes), total);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (tracked[i].pointer == pointer) {
            live_bytes -= tracked[i].bytes; --live_pointers;
            tracked[i] = (Allocation){0}; __real_free(pointer); return;
        }
    assert(0);
}
static size_t allocation_bytes(const void *pointer) {
    assert(pointer);
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (tracked[i].pointer == pointer) return tracked[i].bytes;
    assert(0); return 0;
}
// Small rollback fixtures only: preserve all existing user allocations without
// naming a private field absent on the RED predecessor. This static storage is
// outside the tracked allocation window and is not a measured ownership value.
static Allocation saved_allocations[128];
static size_t saved_offsets[128], saved_count, saved_length;
static unsigned char saved_allocation_bytes[65536];
static void save_live_allocations(void) {
    saved_count = saved_length = 0;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i) if (tracked[i].pointer) {
        assert(saved_count < sizeof(saved_allocations) / sizeof(*saved_allocations));
        assert(tracked[i].bytes <= sizeof(saved_allocation_bytes) - saved_length);
        saved_allocations[saved_count] = tracked[i]; saved_offsets[saved_count++] = saved_length;
        memcpy(saved_allocation_bytes + saved_length, tracked[i].pointer, tracked[i].bytes);
        saved_length += tracked[i].bytes;
    }
    assert(saved_count == live_pointers && saved_length == live_bytes);
}
static void assert_live_allocations_unchanged(void) {
    assert(saved_count == live_pointers && saved_length == live_bytes);
    for (size_t i = 0; i < saved_count; ++i) {
        assert(allocation_bytes(saved_allocations[i].pointer) == saved_allocations[i].bytes);
        assert(!memcmp(saved_allocation_bytes + saved_offsets[i], saved_allocations[i].pointer, saved_allocations[i].bytes));
    }
}

static void begin_window(int failure) {
    assert(!window_active);
    window = (Window){0}; window.baseline = window.peak = live_bytes;
    fail_after = failure; window_active = 1;
}
static Window end_window(void) {
    assert(window_active); window.current = live_bytes;
    window_active = 0; fail_after = -1; return window;
}

// Make allocator calls in this translation unit explicit so the compiler sees
// the tracker side effects. Separately linked native code uses the same wrappers
// through --wrap; the private types below do not introduce a production ABI.
#define malloc __wrap_malloc
#define calloc __wrap_calloc
#define free __wrap_free
#include "../../native/surface.c"

static int build_work_available(void) { return sizeof(statistics) / sizeof(*statistics) >= 20; }
static void build_work(double out[4]) {
    const double *values = gm_surface_observe(observing);
    size_t available = sizeof(statistics) / sizeof(*statistics);
    // Missing fields become a failing test expectation, never an out-of-bounds
    // read. Report output uses null, not these test-only placeholder zeros.
    for (size_t i = 0; i < 4; ++i) out[i] = 16 + i < available ? values[16 + i] : 0;
}
static GmMesh *fixture_mesh(double height, uint32_t triangles) {
    GmMesh *m = calloc(1, sizeof(GmMesh)); assert(m && triangles);
    m->count = 3; m->index_count = triangles * 3; m->references = 1;
    m->origin[0] = GM_RADIUS + height;
    m->vertices = calloc(24, sizeof(float)); m->indices = malloc(m->index_count * sizeof(uint32_t));
    assert(m->vertices && m->indices);
    m->vertices[3] = -10; m->vertices[4] = 10;
    m->vertices[6] = -10; m->vertices[7] = -10; m->vertices[8] = 10;
    for (uint32_t i = 0; i < m->index_count; ++i) m->indices[i] = i % 3;
    return m;
}
static void assert_hit(GmSurface *s, double height) {
    const double *direct = gm_surface_sample(s, 0, 0); assert(direct);
    double saved[7]; memcpy(saved, direct, sizeof(saved));
    assert(fabs(saved[4] - height) < 1e-8);
    GmSurfaceLocation cache = {0};
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    assert(!memcmp(saved, cache.result, sizeof(saved)));
    assert(gm_surface_sample_cached(s, 0, 0, &cache));
    assert(!memcmp(saved, cache.result, sizeof(saved)));
}
static void empty(void) {
    assert(live_bytes == 0 && live_pointers == 0);
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i) assert(!tracked[i].pointer);
}
static size_t patch_bytes(const SurfacePatch *patch) {
    size_t bytes = allocation_bytes(patch) + allocation_bytes(patch->nodes) + allocation_bytes(patch->triangles);
    // Count the required array charge without naming a field absent in the RED predecessor.
    // The tracker current/peak checks below establish actual unique ownership.
    bytes += patch->triangle_count * sizeof(double);
    assert(bytes == patch->bytes); return bytes;
}
static size_t acceleration_bytes(const GmSurface *s) {
    size_t bytes = allocation_bytes(s->patches) + allocation_bytes(s->upper);
    for (uint32_t i = 0; i < s->count; ++i) bytes += patch_bytes(s->patches[i]);
    assert((double)bytes == s->info[3]); return bytes;
}

// New fields are read only if present. Missing fields are test-only zero
// placeholders for a behavior RED; printed evidence remains unavailable/null.
static void cache_work(double out[3]) {
    const double *values = gm_surface_observe(observing);
    size_t available = sizeof(statistics) / sizeof(*statistics);
    for (size_t i = 0; i < 3; ++i) out[i] = 20 + i < available ? values[20 + i] : 0;
}
static size_t observed_record_bytes;
static uint32_t failed_scratch_requests, failed_margin_requests;
static double invariant_build_work(void) {
    size_t available = sizeof(statistics) / sizeof(*statistics);
    const double *values = gm_surface_observe(observing);
    return available >= 26 ? values[25] : 0; // Assertion fallback only.
}
static size_t larger(size_t a, size_t b) { return a > b ? a : b; }

static void work(void) {
    GmSurface *s = gm_surface_create();
    GmMesh *leaf = fixture_mesh(100, 1), *multi = fixture_mesh(200, 17);
    double zero[4], before[4], after[4], cache_before[3], cache_after[3]; build_work(zero);
    gm_surface_observe(0);
    assert(gm_surface_replace(s, &leaf, 1)); assert_hit(s, 100);
    build_work(after); assert(!memcmp(zero, after, sizeof(zero)));
    gm_surface_clear(s); gm_surface_observe(1);
    build_work(before); cache_work(cache_before);
    double invariant_before = invariant_build_work();
    assert(!memcmp(zero, before, sizeof(zero)));
    begin_window(-1); assert(gm_surface_replace(s, &leaf, 1)); reported = end_window();
    build_work(after); cache_work(cache_after);
    assert(invariant_build_work() - invariant_before == 1);
    assert(after[0] - before[0] == 1 && after[1] == before[1]);
    assert(after[2] - before[2] == 9 && after[3] - before[3] == 1);
    assert(!memcmp(cache_before, cache_after, sizeof(cache_before)));
    assert_hit(s, 100); build_work(before); assert(!memcmp(before, after, sizeof(before)));
    assert(gm_surface_replace(s, &leaf, 1)); build_work(before); assert(!memcmp(before, after, sizeof(before)));
    GmMesh *mixed[2] = {leaf, multi};
    assert(gm_surface_replace(s, mixed, 2)); build_work(after); cache_work(cache_after);
    // Each triangle supplies one box and all three centroids once, including
    // triangles revisited by the median tree; cached reads add no source work.
    assert(after[0] - before[0] == 17 && after[1] - before[1] == 51);
    assert(after[2] - before[2] == 153 && after[3] == before[3]);
    assert(cache_after[0] - cache_before[0] == 1 && cache_after[1] == cache_before[1]);
    assert(cache_after[2] > cache_before[2]); assert_hit(s, 200);
    assert(invariant_build_work() - invariant_before == 18);
    double query_before = statistics[24]; assert_hit(s, 200);
    assert(statistics[24] == query_before);
    memcpy(before, after, sizeof(before)); memcpy(cache_before, cache_after, sizeof(cache_before));
    GmMesh *reordered[2] = {multi, leaf};
    assert(gm_surface_replace(s, reordered, 2)); assert(gm_surface_replace(s, reordered, 2));
    build_work(after); cache_work(cache_after);
    assert(!memcmp(before, after, sizeof(before)) && !memcmp(cache_before, cache_after, sizeof(cache_before)));
    assert_hit(s, 200);
    gm_surface_observe(0); gm_surface_clear(s);
    assert(gm_surface_replace(s, &leaf, 1)); assert_hit(s, 100);
    build_work(after); cache_work(cache_after);
    assert(!memcmp(before, after, sizeof(before)) && !memcmp(cache_before, cache_after, sizeof(cache_before)));
    gm_surface_observe(1); build_work(after); cache_work(cache_after);
    assert(!memcmp(before, after, sizeof(before)) && !memcmp(cache_before, cache_after, sizeof(cache_before)));
    gm_surface_destroy(s); gm_mesh_destroy(leaf); gm_mesh_destroy(multi); empty();
}

static void ownership(void) {
    GmMesh *meshes[3] = {fixture_mesh(100, 1), fixture_mesh(200, 17), fixture_mesh(300, 17)};
    size_t payload = live_bytes;
    GmSurface *s = gm_surface_create(); assert(s);
    size_t fixed = payload + allocation_bytes(s);
    assert(live_bytes == fixed); gm_surface_observe(1);
    assert(gm_surface_replace(s, meshes, 1));
    size_t old_charge = acceleration_bytes(s), current = live_bytes;
    assert(current == fixed + old_charge);
    SurfacePatch *retained = s->patches[0]; size_t shared = patch_bytes(retained);
    double before[3], after[3]; cache_work(before);
    begin_window(-1); assert(gm_surface_replace(s, meshes, 3)); reported = end_window(); cache_work(after);
    assert(after[0] - before[0] == 2 && after[1] == before[1]);
    size_t scratch = (size_t)(after[2] - before[2]) / 2;
    assert(scratch && after[2] - before[2] == (double)(2 * scratch));
    observed_record_bytes = scratch / 17; assert(observed_record_bytes * 17 == scratch);
    size_t new_charge = acceleration_bytes(s), new_upper = allocation_bytes(s->upper);
    assert(s->patches[0] == retained && reported.current == fixed + new_charge);
    size_t before_commit = fixed + old_charge + new_charge - shared;
    // Only one scratch array is live. The upper allocation occurs after both are freed.
    // The last patch margin is allocated only after its scratch is released.
    size_t last_margin = meshes[2]->index_count / 3 * sizeof(double);
    assert(reported.peak == larger(before_commit, before_commit - new_upper - last_margin + scratch));
    assert(reported.peak > reported.current);
    assert(reported.failed_requests == 0 && reported.allocated == reported.requested);
    for (uint32_t i = 0; i < 3; ++i) assert(meshes[i]->references == 2);
    assert_hit(s, 300);
    gm_surface_clear(s); assert(live_bytes == fixed && s->info[3] == 0);
    for (uint32_t i = 0; i < 3; ++i) assert(meshes[i]->references == 1);
    gm_surface_destroy(s); assert(live_bytes == payload);
    for (uint32_t i = 0; i < 3; ++i) gm_mesh_destroy(meshes[i]);
    empty();
}

static void rollback(void) {
    // Discover successful replacement attempts; do not hard-code the fault sites
    // when each new cached patch requests temporary records and one permanent margin array.
    gm_surface_observe(1);
    GmSurface *s = gm_surface_create();
    GmMesh *meshes[3] = {fixture_mesh(100, 1), fixture_mesh(200, 17), fixture_mesh(300, 17)};
    assert(gm_surface_replace(s, meshes, 1));
    double discovery_before[3], discovery_after[3]; cache_work(discovery_before);
    begin_window(-1); assert(gm_surface_replace(s, meshes, 3)); Window success = end_window();
    cache_work(discovery_after);
    size_t scratch = (size_t)(discovery_after[2] - discovery_before[2]) / 2;
    assert(scratch && discovery_after[2] - discovery_before[2] == (double)(2 * scratch));
    failure_sites = (uint32_t)success.attempts; assert(failure_sites > 0);
    gm_surface_destroy(s);
    for (uint32_t i = 0; i < 3; ++i) gm_mesh_destroy(meshes[i]);
    empty();
    gm_surface_observe(1);
    for (uint32_t failure = 0; failure < failure_sites; ++failure) {
        s = gm_surface_create();
        for (uint32_t i = 0; i < 3; ++i) meshes[i] = fixture_mesh(100 + 100 * i, i ? 17 : 1);
        assert(gm_surface_replace(s, meshes, 1));
        GmSurfaceLocation cache = {0}; assert(gm_surface_sample_cached(s, 0, 0, &cache));
        GmSurfaceLocation saved_cache = cache;
        GmSurface saved; memcpy(&saved, s, sizeof(saved));
        SurfaceUpper saved_upper; memcpy(&saved_upper, s->upper, sizeof(saved_upper));
        size_t current = live_bytes;
        double before[4], after[4], cb[3], ca[3]; build_work(before); cache_work(cb);
        save_live_allocations();
        begin_window((int)failure); assert(!gm_surface_replace(s, meshes, 3)); Window failed = end_window();
        assert_live_allocations_unchanged();
        if (failed.peak > reported.peak) reported = failed;
        if (failed.failed_requested == 17 * sizeof(double)) ++failed_margin_requests;
        assert(failed.current == current && failed.injected_failures == 1 && failed.failed_requests == 1);
        assert(failed.failed_requested > 0 && failed.requested == failed.allocated + failed.failed_requested);
        assert(!memcmp(&saved, s, sizeof(saved)) && !memcmp(&saved_upper, s->upper, sizeof(saved_upper)));
        assert(meshes[0]->references == 2 && meshes[1]->references == 1 && meshes[2]->references == 1);
        assert(!gm_surface_location_refresh(s, &cache) && !memcmp(&cache, &saved_cache, sizeof(cache)));
        build_work(after); cache_work(ca);
        double built = ca[0] - cb[0];
        assert(built >= 0 && built <= 2 && ca[1] == cb[1] && ca[2] >= cb[2]);
        assert(after[0] - before[0] == 17 * built && after[1] - before[1] == 51 * built);
        assert(after[2] - before[2] == 153 * built && after[3] == before[3]);
        double requested_scratch = ca[2] - cb[2];
        if (requested_scratch > built * (double)scratch) {
            ++failed_scratch_requests;
            assert(requested_scratch == (built + 1) * (double)scratch);
            assert(failed.failed_requested == scratch);
        } else assert(requested_scratch == built * (double)scratch);
        if (built) ++built_before_rollback;
        assert_hit(s, 100);
        assert(gm_surface_replace(s, meshes, 3)); assert_hit(s, 300);
        gm_surface_destroy(s);
        for (uint32_t i = 0; i < 3; ++i) gm_mesh_destroy(meshes[i]);
        empty();
    }
    assert(built_before_rollback > 0 && failed_scratch_requests == 2);
    assert(failed_margin_requests == 2);
}

// Obtain the real successful scratch request through the existing observation
// facade. No guessed record layout or fixed byte count appears in this test.
static void probe_patch(size_t *charge, size_t *scratch) {
    GmSurface *s = gm_surface_create(); GmMesh *m = fixture_mesh(200, 17);
    gm_surface_observe(1); double before[3], after[3]; cache_work(before);
    assert(gm_surface_replace(s, &m, 1)); cache_work(after);
    assert(after[0] - before[0] == 1 && after[2] > before[2]);
    *scratch = (size_t)(after[2] - before[2]); *charge = patch_bytes(s->patches[0]);
    observed_record_bytes = *scratch / 17; assert(observed_record_bytes * 17 == *scratch);
    gm_surface_destroy(s); gm_mesh_destroy(m); empty();
}

static void budget(void) {
    size_t charge, scratch; probe_patch(&charge, &scratch);
    assert(scratch > 1 && scratch < GM_SURFACE_BYTES);
    for (uint32_t order = 0; order < 2; ++order) for (uint32_t boundary = 0; boundary < 4; ++boundary) {
        GmSurface *s = gm_surface_create();
        GmMesh *leaf = fixture_mesh(100, 1), *multi = fixture_mesh(200, 17);
        assert(gm_surface_replace(s, &leaf, 1)); SurfacePatch *retained = s->patches[0];
        size_t actual = retained->bytes, tracked_before = live_bytes;
        size_t old_containers = allocation_bytes(s->patches) + allocation_bytes(s->upper);
        size_t overhead = 2 * sizeof(SurfacePatch *) + 3 * sizeof(SurfaceUpper);
        size_t candidate = boundary == 0 ? GM_SURFACE_BYTES - scratch :
            boundary == 1 ? GM_SURFACE_BYTES - scratch + 1 : GM_SURFACE_BYTES + (boundary == 3);
        // Synthetic logical charge only: real heap ownership stays separately tracked.
        retained->bytes = candidate - overhead - charge;
        GmSurface saved; memcpy(&saved, s, sizeof(saved));
        GmMesh *meshes[2] = {order ? multi : leaf, order ? leaf : multi};
        double before[4], after[4], cb[3], ca[3]; build_work(before); cache_work(cb);
        begin_window(-1); int accepted = gm_surface_replace(s, meshes, 2); reported = end_window();
        build_work(after); cache_work(ca);
        if (boundary == 3) {
            assert(!accepted && !memcmp(&saved, s, sizeof(saved)));
            assert(reported.attempts == 0 && live_bytes == tracked_before);
            assert(!memcmp(before, after, sizeof(before)) && !memcmp(cb, ca, sizeof(cb)));
            assert(leaf->references == 2 && multi->references == 1); assert_hit(s, 100);
        } else {
            assert(accepted && s->info[3] == (double)candidate); assert_hit(s, 200);
            assert(leaf->references == 2 && multi->references == 2);
            if (boundary == 0) {
                assert(after[0] - before[0] == 17 && after[1] - before[1] == 51);
                assert(after[2] - before[2] == 153 && after[3] == before[3]);
                assert(ca[0] - cb[0] == 1 && ca[1] == cb[1] && ca[2] - cb[2] == (double)scratch);
            } else {
                assert(after[0] - before[0] == 43 && after[1] > before[1]);
                assert(after[2] - before[2] == 9 * 43 + 3 * (after[1] - before[1]));
                assert(after[3] - before[3] == 1 && ca[0] == cb[0]);
                assert(ca[1] - cb[1] == 1 && ca[2] == cb[2]);
            }
            // Charge inflation is never mistaken for an actual allocation.
            size_t tracked_after = tracked_before - old_containers;
            tracked_after += overhead + charge;
            assert(live_bytes == tracked_after);
        }
        retained->bytes = actual;
        gm_surface_destroy(s); gm_mesh_destroy(leaf); gm_mesh_destroy(multi); empty();
    }
}

static void fallback_faults(void) {
    size_t charge, scratch; probe_patch(&charge, &scratch);
    uint32_t attempts = 0;
    // The first iteration discovers the fallback path's actual allocation sites.
    for (int failure = -1; failure < (int)attempts; ++failure) {
        GmSurface *s = gm_surface_create();
        GmMesh *meshes[2] = {fixture_mesh(100, 1), fixture_mesh(200, 17)};
        assert(gm_surface_replace(s, meshes, 1)); SurfacePatch *retained = s->patches[0];
        size_t actual = retained->bytes;
        retained->bytes = GM_SURFACE_BYTES - (2 * sizeof(SurfacePatch *) + 3 * sizeof(SurfaceUpper)) - charge;
        GmSurface saved; memcpy(&saved, s, sizeof(saved));
        SurfaceUpper upper = *s->upper; size_t current = live_bytes;
        double before[4], after[4], cb[3], ca[3]; build_work(before); cache_work(cb);
        save_live_allocations();
        begin_window(failure); int accepted = gm_surface_replace(s, meshes, 2); Window trial = end_window();
        if (!accepted) assert_live_allocations_unchanged();
        build_work(after); cache_work(ca);
        assert(ca[0] == cb[0] && ca[2] == cb[2]);
        if (failure < 0) {
            assert(accepted && trial.attempts > 0); attempts = (uint32_t)trial.attempts;
            assert(s->info[3] == GM_SURFACE_BYTES); assert_hit(s, 200);
        } else {
            assert(!accepted && trial.current == current && trial.injected_failures == 1);
            assert(trial.failed_requests == 1 && trial.failed_requested > 0);
            assert(trial.requested == trial.allocated + trial.failed_requested);
            assert(!memcmp(&saved, s, sizeof(saved)) && !memcmp(&upper, s->upper, sizeof(upper)));
            assert(meshes[0]->references == 2 && meshes[1]->references == 1); assert_hit(s, 100);
        }
        double built = after[3] - before[3]; assert(built == 0 || built == 1);
        assert(ca[1] - cb[1] == built && after[0] - before[0] == 43 * built);
        assert(after[2] - before[2] == 9 * 43 * built + 3 * (after[1] - before[1]));
        if (built) assert(after[1] > before[1]);
        else assert(after[1] == before[1]);
        if (!accepted) { assert(gm_surface_replace(s, meshes, 2)); assert_hit(s, 200); }
        retained->bytes = actual;
        gm_surface_destroy(s); gm_mesh_destroy(meshes[0]); gm_mesh_destroy(meshes[1]); empty();
    }
}

static GmMesh *irregular_mesh(uint32_t mode) {
    uint32_t triangles = 17, vertices = triangles * 3;
    GmMesh *m = calloc(1, sizeof(GmMesh)); assert(m);
    m->count = vertices; m->index_count = vertices; m->references = 1;
    m->origin[0] = GM_RADIUS + 100;
    m->vertices = calloc((size_t)vertices * 8, sizeof(float));
    m->indices = malloc((size_t)vertices * sizeof(uint32_t)); assert(m->vertices && m->indices);
    for (uint32_t i = 0; i < triangles; ++i) for (uint32_t c = 0; c < 3; ++c) {
        uint32_t v = i * 3 + c; m->indices[v] = v;
        m->vertices[v] = mode == 1 ? ((i + c) % 2 ? -0.0f : 0.0f) :
            mode == 3 ? -0.0f : mode == 4 ? 0.0f :
            mode == 5 ? (i % 2 ? -0.0f : 0.0f) : -(float)(i % 3);
        m->vertices[vertices + v] = (c == 0 ? -10.0f : c == 1 ? 10.0f : 0.0f) + (float)(i % 5) - 2;
        m->vertices[2 * vertices + v] = (c == 2 ? 10.0f : -10.0f) + (float)(i % 7) - 3;
    }
    if (mode == 2) { m->vertices[vertices + 48] = FLT_MAX / 32; m->vertices[2 * vertices + 49] = -FLT_MAX / 32; }
    return m;
}

static void equivalence(void) {
    gm_surface_observe(1);
    for (uint32_t mode = 0; mode < 6; ++mode) {
        GmSurface *s = gm_surface_create(); GmMesh *m = irregular_mesh(mode);
        double cached_before[3], cached_after[3]; cache_work(cached_before);
        double uncached_before = statistics[19];
        size_t available = sizeof(statistics) / sizeof(*statistics);
        double zero_before = available >= 24 ? statistics[23] : 0;
        assert(gm_surface_replace(s, &m, 1)); SurfacePatch *patch = s->patches[0];
        cache_work(cached_after);
        SurfacePatch reference = {0}; reference.mesh = m; reference.triangle_count = patch->triangle_count;
        size_t node_bytes = allocation_bytes(patch->nodes), order_bytes = patch->triangle_count * sizeof(uint32_t);
        reference.nodes = calloc(1, node_bytes); reference.triangles = malloc(order_bytes);
        assert(reference.nodes && reference.triangles);
        for (uint32_t i = 0; i < reference.triangle_count; ++i) reference.triangles[i] = i;
        // Original uncached implementation, with no cached function imported or called.
        gm_surface_observe(0);
        reference.node_count = 1;
        build_node(&reference, 0, 0, reference.triangle_count);
        gm_surface_observe(1);
        assert(reference.node_count == patch->node_count);
        assert(!memcmp(reference.triangles, patch->triangles, order_bytes));
        for (uint32_t i = 0; i < patch->node_count; ++i) {
            const SurfaceNode *a = patch->nodes + i, *b = reference.nodes + i;
            assert(!memcmp(&a->bounds, &b->bounds, sizeof(a->bounds)));
            assert(a->first == b->first && a->count == b->count);
        }
        double extent = 0;
        for (int axis = 0; axis < 3; ++axis)
            extent = fmax(extent, fmax(fabs(reference.nodes[0].bounds.root.minimum[axis]), fabs(reference.nodes[0].bounds.root.maximum[axis])));
        reference.tolerance = 2 * FLT_EPSILON * extent + 16 * DBL_EPSILON * GM_RADIUS;
        assert(!memcmp(&reference.tolerance, &patch->tolerance, sizeof(double)));
        double origin[3] = {GM_RADIUS + 1000, 0, 0}, direction[3] = {-1, 0, 0};
        const double *hit = gm_surface_raycast(s, origin, direction, 0, 2000); assert(hit);
        double expected[7]; memcpy(expected, hit, sizeof(expected));
        SurfacePatch saved = *patch;
        patch->nodes = reference.nodes; patch->triangles = reference.triangles; patch->tolerance = reference.tolerance;
        hit = gm_surface_raycast(s, origin, direction, 0, 2000); assert(hit && !memcmp(expected, hit, sizeof(expected)));
        *patch = saved;
        int mixed_zeros = mode == 1 || mode == 5;
        // Mixed signs in one axis retain the original reduction, including its
        // zero bits. Single-sign zeros and signs in different axes stay cached.
        assert(cached_after[0] - cached_before[0] == !mixed_zeros);
        assert(cached_after[1] == cached_before[1] && cached_after[2] > cached_before[2]);
        assert(statistics[19] - uncached_before == mixed_zeros);
        double zero_after = available >= 24 ? statistics[23] : 0;
        assert(zero_after - zero_before == mixed_zeros);
        free(reference.nodes); free(reference.triangles);
        gm_surface_destroy(s); gm_mesh_destroy(m); empty();
    }
    GmSurface *s = gm_surface_create(); GmMesh *ties[2] = {fixture_mesh(100, 17), fixture_mesh(100, 17)};
    assert(gm_surface_replace(s, ties, 2)); GmSurfaceLocation cached = {0};
    assert(gm_surface_sample_cached(s, 0, 0, &cached) && cached.patch_index == 0);
    uint64_t identity = cached.patch_id; GmMesh *reverse[2] = {ties[1], ties[0]};
    assert(gm_surface_replace(s, reverse, 2));
    assert(!gm_surface_location_refresh(s, &cached) && cached.patch_id == identity && cached.patch_index == 1);
    GmSurfaceLocation fresh = {0}; assert(gm_surface_sample_cached(s, 0, 0, &fresh) && fresh.patch_index == 0);
    gm_surface_destroy(s); gm_mesh_destroy(ties[0]); gm_mesh_destroy(ties[1]); empty();
}

static void triangle_limit(void) {
    GmSurface *s = gm_surface_create();
    GmMesh *limit = fixture_mesh(100, GM_SURFACE_TRIANGLES), *extra = fixture_mesh(200, 1);
    gm_surface_observe(1);
    double cb[3], ca[3]; cache_work(cb);
    double invariant_before = invariant_build_work(), uncached_before = statistics[19];
    begin_window(-1);
    assert(gm_surface_replace(s, &limit, 1)); reported = end_window();
    cache_work(ca);
    assert(ca[0] == cb[0] && ca[1] - cb[1] == 1 && ca[2] == cb[2]);
    assert(statistics[19] - uncached_before == 1);
    assert(invariant_build_work() - invariant_before == GM_SURFACE_TRIANGLES);
    size_t scratch = (size_t)GM_SURFACE_TRIANGLES * sizeof(BuildRecord);
    assert(scratch > GM_SURFACE_BYTES - (size_t)s->info[3]);
    assert(acceleration_bytes(s) == (size_t)s->info[3]);
    assert(s->info[2] == GM_SURFACE_TRIANGLES && s->info[3] <= GM_SURFACE_BYTES);
    assert_hit(s, 100); size_t current = live_bytes; GmSurface saved; memcpy(&saved, s, sizeof(saved));
    GmMesh *over[2] = {limit, extra}; assert(!gm_surface_replace(s, over, 2));
    assert(current == live_bytes && !memcmp(&saved, s, sizeof(saved)));
    assert(limit->references == 2 && extra->references == 1);
    gm_surface_destroy(s); gm_mesh_destroy(limit); gm_mesh_destroy(extra); empty();
}

int main(int argc, char **argv) {
    assert(argc == 2); empty();
    if (!strcmp(argv[1], "work")) work();
    else if (!strcmp(argv[1], "ownership")) ownership();
    else if (!strcmp(argv[1], "rollback")) rollback();
    else if (!strcmp(argv[1], "budget")) { budget(); fallback_faults(); }
    else if (!strcmp(argv[1], "equivalence")) equivalence();
    else if (!strcmp(argv[1], "triangle-limit")) triangle_limit();
    else return 2;
    empty();
    printf("{\"status\":\"ok\",\"scenario\":\"%s\",\"sizes\":{\"surface\":%zu,\"patch\":%zu,\"node\":%zu,\"upper\":%zu,\"pointer\":%zu},", argv[1], sizeof(GmSurface), sizeof(SurfacePatch), sizeof(SurfaceNode), sizeof(SurfaceUpper), sizeof(SurfacePatch *));
    printf("\"window\":{\"baseline\":%zu,\"current\":%zu,\"peak\":%zu,\"attempts\":%zu,\"requested\":%zu,\"allocated\":%zu,\"failedRequested\":%zu,\"failedRequests\":%u},", reported.baseline, reported.current, reported.peak, reported.attempts, reported.requested, reported.allocated, reported.failed_requested, reported.failed_requests);
    printf("\"finalBytes\":%zu,\"finalPointers\":%zu,\"peakPointers\":%zu,\"failureSites\":%u,\"builtBeforeRollback\":%u,\"observedScratchBytesPerTriangle\":%zu,\"buildWorkAvailable\":%s,\"buildWork\":", live_bytes, live_pointers, peak_pointers, failure_sites, built_before_rollback, observed_record_bytes, build_work_available() ? "true" : "false");
    if (build_work_available()) { double values[4]; build_work(values); printf("[%.0f,%.0f,%.0f,%.0f]", values[0], values[1], values[2], values[3]); }
    else printf("null");
    int available = sizeof(statistics) / sizeof(*statistics) >= 23;
    printf(",\"cacheWorkAvailable\":%s,\"cacheWork\":", available ? "true" : "false");
    if (available) { double values[3]; cache_work(values); printf("[%.0f,%.0f,%.0f]", values[0], values[1], values[2]); }
    else printf("null");
    int invariant_available = sizeof(statistics) / sizeof(*statistics) >= 26;
    printf(",\"invariantBuildWorkAvailable\":%s,\"invariantBuildWork\":", invariant_available ? "true" : "false");
    if (invariant_available) printf("%.0f", invariant_build_work()); else printf("null");
    printf(",\"failedMarginRequests\":%u", failed_margin_requests);
    puts("}"); return 0;
}
