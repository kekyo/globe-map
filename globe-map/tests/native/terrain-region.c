#include "terrain.h"
#include "elevation-txt.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* Observe real public owners, not private grid fields or the summary algorithm. */
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[4096];
static volatile size_t live_bytes, peak_bytes;
static volatile unsigned allocation_calls, free_calls, fail_after;
static unsigned fixtures, queries, sample_pairs, outside_samples;
static double observed_jump, residual, discontinuity;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static int refuse(void) {
    ++allocation_calls;
    return fail_after && !--fail_after;
}
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 4096; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes};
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
    (void)pointer; (void)bytes; assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    ++free_calls;
    for (unsigned i = 0; i < 4096; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        allocations[i].pointer = NULL;
        __real_free(pointer); return;
    }
    assert(0);
}
static void empty(void) {
    assert(live_bytes == 0);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    for (unsigned i = 0; i < 2; ++i) assert(gm_mesh_memory()[i] == 0);
    ++fixtures;
}
static GmTerrainRegion region(GmTerrain *terrain, const double *bounds) {
    unsigned before_allocations = allocation_calls, before_frees = free_calls;
    GmTerrainRegion result = gm_terrain_region(terrain, bounds);
    assert(before_allocations == allocation_calls && before_frees == free_calls);
    assert(isfinite(result.minimum) && isfinite(result.maximum));
    assert(result.minimum <= result.maximum && result.discontinuity >= 0);
    ++queries; return result;
}
static void jump_bound(GmTerrainRegion r) {
    assert(r.maximum > r.minimum);
    assert(r.discontinuity == r.maximum - r.minimum);
}
static void sample_difference(GmTerrain *terrain, GmTerrainRegion r, const double *bounds) {
    double latitude = (bounds[1] + bounds[3]) / 2;
    GmTerrainSample a = gm_terrain_sample(terrain, bounds[0], latitude);
    GmTerrainSample b = gm_terrain_sample(terrain, bounds[2], latitude);
    assert(a.status == GM_HEIGHT_VALID || a.status == GM_HEIGHT_OUTSIDE);
    assert(b.status == GM_HEIGHT_VALID || b.status == GM_HEIGHT_OUTSIDE);
    double jump = fabs(a.height - b.height);
    double bound = fmin(r.maximum - r.minimum,
        r.longitude_slope * (bounds[2] - bounds[0]) * GM_RAD + r.discontinuity);
    /* Coordinate normalization and bilinear sums round at the contributor
     * scale, even when the resulting height is near zero. This arithmetic
     * tolerance is unrelated to the 100 m coverage transitions. */
    double scale = fmax(fmax(fabs(r.minimum), fabs(r.maximum)),
        fmax(fabs(a.height), fabs(b.height)));
    double rounding = 32 * DBL_EPSILON * (1 + scale);
    if (a.height < r.minimum - rounding || a.height > r.maximum + rounding ||
        b.height < r.minimum - rounding || b.height > r.maximum + rounding)
        fprintf(stderr, "sample envelope: longitude=[%.17g,%.17g] latitude=%.17g heights=[%.17g,%.17g] range=[%.17g,%.17g]\n",
            bounds[0], bounds[2], latitude, a.height, b.height, r.minimum, r.maximum);
    assert(a.height >= r.minimum - rounding && a.height <= r.maximum + rounding);
    assert(b.height >= r.minimum - rounding && b.height <= r.maximum + rounding);
    if (jump > bound + rounding)
        fprintf(stderr, "sample bound: longitude=[%.17g,%.17g] latitude=%.17g heights=[%.17g,%.17g] statuses=[%u,%u] jump=%.17g residual=%.17g rounding=%.17g\n",
            bounds[0], bounds[2], latitude, a.height, b.height,
            (unsigned)a.status, (unsigned)b.status, jump, bound, rounding);
    assert(jump <= bound + rounding);
    outside_samples += (a.status == GM_HEIGHT_OUTSIDE) + (b.status == GM_HEIGHT_OUTSIDE);
    observed_jump = fmax(observed_jump, jump);
    ++sample_pairs;
}
static GmHeightGrid *constant(GmTilingScheme scheme, const double *bounds, float value) {
    const float values[4] = {value, value, value, value};
    const uint8_t mask[4] = {1, 1, 1, 1};
    GmHeightGrid *grid = gm_height_grid_create(2, 2, scheme, GM_HEIGHT_NODES,
        0, bounds, values, mask, 4, NULL);
    assert(grid); return grid;
}
static GmTerrain *single(GmHeightGrid *grid, const double *bounds, double minimum, double maximum) {
    GmTerrain *terrain = gm_terrain_create(); assert(terrain && grid);
    GmTerrainInput input = {1, 0, 0, grid, {0, 0, 0, 0}};
    memcpy(input.bounds, bounds, sizeof(input.bounds));
    assert(gm_terrain_replace_entries(terrain, &input, 1, 0, minimum, maximum));
    return terrain;
}
static void sample_value(GmTerrain *terrain, double longitude, double latitude,
    double height, GmHeightStatus status) {
    GmTerrainSample value = gm_terrain_sample(terrain, longitude, latitude);
    assert(value.height == height && value.status == status);
    assert(gm_terrain_status(terrain, longitude, latitude) == status);
}
static GmTerrain *seam_owner(void) {
    const double bounds[4] = {-180, 1, 180, -1};
    const float values[6] = {-100, 0, 100, -100, 0, 100};
    const uint8_t mask[6] = {1, 1, 1, 1, 1, 1};
    GmHeightGrid *grid = gm_height_grid_create(3, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, values, mask, 6, NULL);
    return single(grid, bounds, -100, 100);
}
static GmTerrain *parent_owner(float parent_value, float child_value, GmTilingScheme scheme) {
    const double parent_bounds[4] = {-2, 2, 2, -2}, child_bounds[4] = {0, 1, 1, 0};
    GmTerrain *terrain = gm_terrain_create(); assert(terrain);
    GmTerrainInput inputs[2] = {
        {1, 0, 0, constant(scheme, parent_bounds, parent_value), {-2, 2, 2, -2}},
        {2, 1, 1, constant(scheme, child_bounds, child_value), {0, 1, 1, 0}},
    };
    assert(gm_terrain_replace_entries(terrain, inputs, 2, 0, -300, 300));
    return terrain;
}
static void original_counterexample(int seam) {
    GmTerrain *terrain = seam ? seam_owner() : parent_owner(-100, 100, GM_EQUIRECTANGULAR);
    const double seam_query[4] = {170, 0.5, 190, -0.5};
    const double parent_query[4] = {-0.25, 0.75, 0.25, 0.25};
    double left = seam ? 179.999 : -0.001, right = seam ? 180.001 : 0.001;
    double latitude = seam ? 0 : 0.5;
    GmTerrainRegion r = region(terrain, seam ? seam_query : parent_query);
    GmTerrainSample a = gm_terrain_sample(terrain, left, latitude);
    GmTerrainSample b = gm_terrain_sample(terrain, right, latitude);
    assert(a.status == GM_HEIGHT_VALID && b.status == GM_HEIGHT_VALID);
    observed_jump = fabs(a.height - b.height);
    residual = fmin(r.maximum - r.minimum,
        (r.longitude_slope + r.latitude_slope) * (right - left) * GM_RAD + r.discontinuity);
    discontinuity = r.discontinuity;
    gm_terrain_destroy(terrain); empty();
}

/* Rows vary so equality of only one latitude cannot prove a whole seam safe.
 * pattern 0: ramp; 1: constant; 2: matching endpoint contributors;
 * 3: a mismatched final interior row; 4: equal means but unequal contributors. */
static GmHeightGrid *periodic_grid(GmTilingScheme scheme, GmHeightLocation location,
    unsigned halo, double west, unsigned pattern, double *bounds) {
    const unsigned width = 4, height = 3, stride = width + 2 * halo, rows = height + 2 * halo;
    float values[64]; uint8_t mask[64];
    assert(stride * rows <= 64);
    bounds[0] = west; bounds[1] = scheme == GM_WEB_MERCATOR ? 85 : 90;
    bounds[2] = west + 360; bounds[3] = -bounds[1];
    for (unsigned y = 0; y < rows; ++y) {
        for (unsigned x = 0; x < stride; ++x) {
            values[y * stride + x] = pattern == 1 ? 100 : (float)(20 * x + y);
            mask[y * stride + x] = 1;
        }
        if (pattern >= 2) {
            if (location == GM_HEIGHT_NODES || !halo) {
                unsigned left = halo, right = halo + width - 1;
                values[y * stride + left] = values[y * stride + right] = (float)(20 + y);
                if (pattern == 3 && y == halo + height - 1) values[y * stride + right] += 50;
            } else {
                unsigned left = halo - 1, right = halo + width - 1;
                values[y * stride + left] = values[y * stride + right] = (float)(20 + y);
                values[y * stride + left + 1] = values[y * stride + right + 1] = (float)(40 + y);
                if (pattern == 3 && y == halo + height - 1) values[y * stride + right] += 50;
                if (pattern == 4) {
                    values[y * stride + right] += 5;
                    values[y * stride + right + 1] -= 5;
                }
            }
        }
    }
    GmHeightGrid *grid = gm_height_grid_create(width, height, scheme, location,
        halo, bounds, values, mask, stride * rows, NULL);
    assert(grid); return grid;
}
static void periodic(void) {
    const double west_values[] = {-180, -179.993, -0.1, 0, 0.1, 30, 152.002, 152.007, 170, 179.999};
    for (unsigned scheme = 0; scheme < 2; ++scheme)
    for (unsigned location = 0; location < 2; ++location)
    for (unsigned halo = 0; halo <= 2; ++halo)
    for (unsigned w = 0; w < sizeof(west_values) / sizeof(*west_values); ++w) {
        double bounds[4];
        GmHeightGrid *grid = periodic_grid((GmTilingScheme)scheme, (GmHeightLocation)location,
            halo, west_values[w], 0, bounds);
        GmTerrain *terrain = single(grid, bounds, -1000, 1000);
        for (int shift = -1; shift <= 1; ++shift) {
            const double seam = west_values[w] + 360 * shift;
            const double queries[][4] = {
                {seam - 1, 80, seam + 1, 79},
                {seam - 1, 80, seam, 79},
                {seam, 80, seam + 1, 79},
                {seam, 80, seam + 360, 79},
                {nextafter(seam, -INFINITY), 80, nextafter(seam, INFINITY), 79},
            };
            for (unsigned q = 0; q < sizeof(queries) / sizeof(*queries); ++q) {
                GmTerrainRegion r = region(terrain, queries[q]);
                if (r.discontinuity != r.maximum - r.minimum)
                    fprintf(stderr, "periodic bound: scheme=%u location=%u halo=%u west=%.17g shift=%d query=%u [%.17g,%.17g] discontinuity=%.17g range=%.17g\n",
                        scheme, location, halo, west_values[w], shift, q,
                        queries[q][0], queries[q][2], r.discontinuity, r.maximum - r.minimum);
                if (r.maximum == r.minimum) {
                    /* A tiny OUTSIDE gap or clamped zero-valued cell can have
                     * no height range. Verify its actual surface instead of
                     * requiring the old whole-grid range. */
                    assert(r.minimum == 0 && r.discontinuity == 0);
                    double longitude = queries[q][0];
                    for (unsigned p = 0; p < 3; ++p) {
                        if (q != 4) longitude = queries[q][0] + (queries[q][2] - queries[q][0]) * p / 2;
                        for (unsigned y = 0; y < 3; ++y) {
                            double latitude = queries[q][3] + (queries[q][1] - queries[q][3]) * y / 2;
                            GmTerrainSample sample = gm_terrain_sample(terrain, longitude, latitude);
                            assert(sample.height == 0);
                            assert(sample.status == GM_HEIGHT_OUTSIDE || sample.status == GM_HEIGHT_VALID);
                        }
                        if (q == 4) longitude = nextafter(longitude, INFINITY);
                    }
                } else jump_bound(r);
                sample_difference(terrain, r, queries[q]);
            }
            double left = seam;
            for (unsigned i = 0; i < 32; ++i) left = nextafter(left, -INFINITY);
            for (unsigned i = 0; i < 64; ++i) {
                double right = nextafter(left, INFINITY);
                const double line[4] = {left, 79.5, right, 79.5};
                sample_difference(terrain, region(terrain, line), line);
                left = right;
            }
            const double inside[4] = {seam + 10, 80, seam + 20, 79};
            assert(region(terrain, inside).discontinuity == 0);
            const double point[4] = {seam, 80, seam, 80};
            assert(region(terrain, point).discontinuity == 0);
        }
        gm_terrain_destroy(terrain); empty();
    }
}
static void continuous(void) {
    const double west_values[] = {-0.1, -179.993, 30, 152.002, 152.007, 179.999};
    for (unsigned scheme = 0; scheme < 2; ++scheme)
    for (unsigned location = 0; location < 2; ++location)
    for (unsigned halo = 0; halo <= 2; ++halo)
    for (unsigned w = 0; w < sizeof(west_values) / sizeof(*west_values); ++w)
    for (unsigned pattern = 1; pattern <= 4; ++pattern) {
        if (pattern == 4 && (location == GM_HEIGHT_NODES || !halo)) continue;
        double bounds[4];
        GmHeightGrid *grid = periodic_grid((GmTilingScheme)scheme, (GmHeightLocation)location,
            halo, west_values[w], pattern, bounds);
        GmTerrain *terrain = single(grid, bounds, -1000, 1000);
        const double query[4] = {west_values[w] - 1, 84, west_values[w] + 1, -84};
        GmTerrainRegion r = region(terrain, query);
        /* These two fractional west values have observed coverage gaps under
         * the unchanged sampler. Matching endpoint values alone are insufficient. */
        if (pattern <= 2 && west_values[w] != -0.1 && west_values[w] != 152.002)
            assert(r.discontinuity == 0);
        else jump_bound(r);
        if (pattern == 1) {
            GmTerrainSample sample = gm_terrain_sample(terrain, west_values[w], 0);
            assert(sample.height == 100 && sample.longitude_gradient == 0 && sample.latitude_gradient == 0);
        }
        for (int shift = -1; shift <= 1; ++shift) {
            double seam = west_values[w] + 360 * shift;
            const double endpoints[][2] = {
                {seam - 1, seam}, {seam, seam + 1},
                {nextafter(seam, -INFINITY), nextafter(seam, INFINITY)},
            };
            for (unsigned p = 0; p < sizeof(endpoints) / sizeof(*endpoints); ++p) {
                const double line[4] = {endpoints[p][0], 0, endpoints[p][1], 0};
                sample_difference(terrain, region(terrain, line), line);
            }
            double left = seam;
            for (unsigned i = 0; i < 32; ++i) left = nextafter(left, -INFINITY);
            for (unsigned i = 0; i < 64; ++i) {
                double right = nextafter(left, INFINITY);
                const double line[4] = {left, 0, right, 0};
                sample_difference(terrain, region(terrain, line), line);
                left = right;
            }
            const double inside[4] = {seam + 10, 0, seam + 20, 0};
            assert(region(terrain, inside).discontinuity == 0);
        }
        gm_terrain_destroy(terrain); empty();
    }
    /* One cell without a halo clamps both endpoints to the very same sample. */
    const double bounds[4] = {30, 80, 390, -80};
    const float value = 100; const uint8_t mask = 1;
    GmTerrain *terrain = single(gm_height_grid_create(1, 1, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, 0, bounds, &value, &mask, 1, NULL), bounds, 100, 100);
    const double query[4] = {29, 80, 31, -80};
    assert(region(terrain, query).discontinuity == 0);
    sample_value(terrain, 30, 80, 100, GM_HEIGHT_VALID);
    gm_terrain_destroy(terrain); empty();
}
static void hierarchy(void) {
    const float pairs[][2] = {{-100, 100}, {100, -100}, {100, 200}, {-100, -200}, {0, 100}, {100, 100}};
    const double query[4] = {-0.25, 0.75, 0.25, 0.25};
    for (unsigned scheme = 0; scheme < 2; ++scheme)
    for (unsigned i = 0; i < sizeof(pairs) / sizeof(*pairs); ++i) {
        GmTerrain *terrain = parent_owner(pairs[i][0], pairs[i][1], (GmTilingScheme)scheme);
        GmTerrainRegion r = region(terrain, query);
        assert(r.discontinuity >= fabs((double)pairs[i][0] - pairs[i][1]));
        jump_bound(r);
        sample_value(terrain, -0.125, 0.5, pairs[i][0], GM_HEIGHT_VALID);
        sample_value(terrain, 0.125, 0.5, pairs[i][1], GM_HEIGHT_VALID);
        gm_terrain_destroy(terrain); empty();
    }
    const double bounds[4] = {0, 1, 1, 0};
    GmTerrain *terrain = single(constant(GM_EQUIRECTANGULAR, bounds, -100), bounds, -100, -100);
    jump_bound(region(terrain, query));
    sample_value(terrain, -0.125, 0.5, 0, GM_HEIGHT_OUTSIDE);
    gm_terrain_destroy(terrain); empty();
}
static void history(void) {
    GmTerrain *terrain = parent_owner(-100, 100, GM_EQUIRECTANGULAR);
    const double parent_bounds[4] = {-2, 2, 2, -2};
    GmTerrainInput next[2] = {
        {1, 0, 0, constant(GM_EQUIRECTANGULAR, parent_bounds, -100), {-2, 2, 2, -2}},
        {2, 1, 1, NULL, {0, 1, 1, 0}},
    };
    assert(gm_terrain_replace_entries(terrain, next, 2, 1, -300, 300));
    const double query[4] = {-0.25, 0.75, 0.25, 0.25};
    GmTerrainRegion r = region(terrain, query);
    assert(r.minimum == -300 && r.maximum == 300 && r.discontinuity == 600);
    sample_value(terrain, 0.125, 0.5, 100, GM_HEIGHT_PREVIOUS);
    gm_terrain_destroy(terrain); empty();

    terrain = gm_terrain_create(); assert(terrain);
    next[0].grid = constant(GM_EQUIRECTANGULAR, parent_bounds, -100);
    assert(gm_terrain_replace_entries(terrain, next, 2, 0, -300, 300));
    sample_value(terrain, 0.125, 0.5, -100, GM_HEIGHT_PARENT);
    jump_bound(region(terrain, query));
    next[0].grid = NULL;
    assert(gm_terrain_replace_entries(terrain, next, 2, 1, -300, 300));
    sample_value(terrain, 0.125, 0.5, -100, GM_HEIGHT_PARENT_PREVIOUS);
    jump_bound(region(terrain, query));
    gm_terrain_destroy(terrain); empty();

    terrain = seam_owner();
    GmTerrainInput absent = {1, 0, 0, NULL, {-180, 1, 180, -1}};
    assert(gm_terrain_replace_entries(terrain, &absent, 1, 1, -300, 300));
    const double seam_query[4] = {179, 0.5, 181, -0.5};
    r = region(terrain, seam_query);
    assert(r.minimum == -300 && r.maximum == 300 && r.discontinuity == 600);
    sample_value(terrain, 180, 0, 100, GM_HEIGHT_PREVIOUS);
    gm_terrain_destroy(terrain); empty();
}
static void missing(void) {
    const double bounds[4] = {-180, 1, 180, -1};
    const float values[6] = {-100, NAN, 100, -100, NAN, 100};
    const uint8_t mask[6] = {1, 0, 1, 1, 0, 1};
    GmTerrain *terrain = single(gm_height_grid_create(3, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, values, mask, 6, NULL), bounds, -300, 300);
    const double query[4] = {-1, 0.5, 1, -0.5};
    GmTerrainRegion r = region(terrain, query);
    assert(r.minimum == -300 && r.maximum == 300 && r.discontinuity == 600);
    sample_value(terrain, -180, 0, -100, GM_HEIGHT_VALID);
    sample_value(terrain, 0, 0, 0, GM_HEIGHT_NO_DATA);
    gm_terrain_destroy(terrain); empty();

    terrain = gm_terrain_create(); assert(terrain);
    GmTerrainInput absent = {1, 0, 0, NULL, {-180, 1, 180, -1}};
    assert(gm_terrain_replace_entries(terrain, &absent, 1, 0, -300, 300));
    jump_bound(region(terrain, query));
    sample_value(terrain, 0, 0, 0, GM_HEIGHT_NO_DATA);
    gm_terrain_destroy(terrain); empty();
}
static void clones(void) {
    const char *text = "-100,0,100\n-100,0,100";
    GmElevationTxt *job = gm_elevation_txt_create(3, 2, (uint32_t)strlen(text)); assert(job);
    memcpy(gm_elevation_txt_input(job), text, strlen(text));
    int state;
    do { state = gm_elevation_txt_step(job, UINT32_MAX, UINT32_MAX); } while (!state);
    assert(state == 1);
    GmElevationSamples *samples = gm_elevation_txt_take(job); assert(samples);
    gm_elevation_txt_destroy(job);
    const double bounds[4] = {-180, 1, 180, -1};
    GmHeightGrid *original = gm_height_grid_from_samples(samples, 3, 2,
        GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds); assert(original);
    gm_elevation_samples_release(samples);
    size_t live = live_bytes;
    fail_after = 1;
    assert(!gm_height_grid_clone_shared(original));
    assert(live_bytes == live);
    unsigned allocations_before = allocation_calls;
    GmHeightGrid *clone = gm_height_grid_clone_shared(original); assert(clone);
    assert(allocation_calls == allocations_before + 1);
    assert(gm_elevation_samples_info(samples)[7] == 2);
    gm_height_grid_destroy(original);
    GmTerrain *terrain = single(clone, bounds, -100, 100);
    const double query[4] = {179, 0.5, 181, -0.5};
    jump_bound(region(terrain, query));
    sample_value(terrain, 180, 0, 100, GM_HEIGHT_VALID);
    double revision = gm_terrain_info(terrain)[0];
    GmHeightGrid *candidate = gm_height_grid_clone_shared(clone); assert(candidate);
    GmTerrainInput input = {1, 0, 0, candidate, {-180, 1, 180, -1}};
    fail_after = 1;
    assert(!gm_terrain_replace_entries(terrain, &input, 1, 1, -100, 100));
    assert(gm_terrain_info(terrain)[0] == revision);
    jump_bound(region(terrain, query));
    assert(gm_terrain_replace_entries(terrain, &input, 1, 1, -100, 100));
    jump_bound(region(terrain, query));
    gm_terrain_destroy(terrain); empty();
}
static double elapsed(clock_t start) {
    clock_t end = clock(); assert(start != (clock_t)-1 && end != (clock_t)-1 && end >= start);
    return (double)(end - start) / CLOCKS_PER_SEC;
}
static void local_region(int missing) {
    float values[17 * 17] = {0};
    uint8_t mask[17 * 17]; memset(mask, 1, sizeof(mask));
    if (missing) mask[17 * 17 - 1] = 0;
    else values[17 * 17 - 1] = 1000;
    const double bounds[4] = {0, 1, 1, 0};
    GmTerrain *terrain = single(gm_height_grid_create(17, 17, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, values, mask, 17 * 17, NULL), bounds, -200, 3000);
    const double query[4] = {0.0625, 0.9375, 0.1875, 0.8125};
    sample_value(terrain, query[0], query[1], 0, GM_HEIGHT_VALID);
    sample_value(terrain, query[2], query[1], 0, GM_HEIGHT_VALID);
    sample_value(terrain, query[0], query[3], 0, GM_HEIGHT_VALID);
    sample_value(terrain, query[2], query[3], 0, GM_HEIGHT_VALID);
    sample_value(terrain, 0.125, 0.875, 0, GM_HEIGHT_VALID);
    GmTerrainRegion r = region(terrain, query);
    if (r.minimum != 0 || r.maximum != 0 || r.longitude_slope != 0 ||
        r.latitude_slope != 0 || r.discontinuity != 0)
        fprintf(stderr, "local %s: VALID flat samples=0, range=[%.17g,%.17g] slopes=[%.17g,%.17g] discontinuity=%.17g\n",
            missing ? "missing" : "spike", r.minimum, r.maximum,
            r.longitude_slope, r.latitude_slope, r.discontinuity);
    assert(r.minimum == 0 && r.maximum == 0);
    assert(r.longitude_slope == 0 && r.latitude_slope == 0 && r.discontinuity == 0);
    gm_terrain_destroy(terrain); empty();
}
/* Enumerate basis-function support independently of the production rectangle
 * indexing. A node contributes only where its tent weight is strictly positive. */
static GmTerrainRegion support_reference(unsigned width, unsigned height,
    GmTilingScheme scheme, GmHeightLocation location, unsigned halo,
    const double *bounds, const float *values, const uint8_t *mask,
    const double *query) {
    unsigned stride = width + 2 * halo, rows = height + 2 * halo;
    uint8_t *needed = calloc((size_t)stride * rows, 1); assert(needed);
    double columns = width - (location == GM_HEIGHT_NODES);
    double lines = height - (location == GM_HEIGHT_NODES);
    double north = scheme == GM_WEB_MERCATOR ? asinh(tan(bounds[1] * GM_RAD)) : bounds[1];
    double south = scheme == GM_WEB_MERCATOR ? asinh(tan(bounds[3] * GM_RAD)) : bounds[3];
    double qnorth = scheme == GM_WEB_MERCATOR ? asinh(tan(query[1] * GM_RAD)) : query[1];
    double qsouth = scheme == GM_WEB_MERCATOR ? asinh(tan(query[3] * GM_RAD)) : query[3];
    double x0 = (query[0] - bounds[0]) / (bounds[2] - bounds[0]) * columns;
    double x1 = (query[2] - bounds[0]) / (bounds[2] - bounds[0]) * columns;
    double y0 = (north - qnorth) / (north - south) * lines;
    double y1 = (north - qsouth) / (north - south) * lines;
    double offset = location == GM_HEIGHT_CELL_CENTERS ? 0.5 : 0;
    for (unsigned y = 0; y < rows; ++y) for (unsigned x = 0; x < stride; ++x) {
        double px = (double)x - halo + offset, py = (double)y - halo + offset;
        double left = x ? px - 1 : -INFINITY, right = x + 1 < stride ? px + 1 : INFINITY;
        double top = y ? py - 1 : -INFINITY, bottom = y + 1 < rows ? py + 1 : INFINITY;
        needed[y * stride + x] = x1 > left && x0 < right && y1 > top && y0 < bottom;
    }
    GmTerrainRegion expected = {0, 0, 0, 0, 0}; int missing = 0;
    for (unsigned y = 0; y < rows; ++y) for (unsigned x = 0; x < stride; ++x) {
        unsigned i = y * stride + x;
        if (!needed[i]) continue;
        if (!mask[i]) { missing = 1; continue; }
        expected.minimum = fmin(expected.minimum, values[i]);
        expected.maximum = fmax(expected.maximum, values[i]);
        if (x && needed[i - 1] && mask[i - 1])
            expected.longitude_slope = fmax(expected.longitude_slope, fabs((double)values[i] - values[i - 1]));
        if (y && needed[i - stride] && mask[i - stride])
            expected.latitude_slope = fmax(expected.latitude_slope, fabs((double)values[i] - values[i - stride]));
    }
    expected.longitude_slope *= columns / ((bounds[2] - bounds[0]) * GM_RAD);
    expected.latitude_slope *= lines / (north - south);
    expected.latitude_slope /= scheme == GM_WEB_MERCATOR
        ? cos(fmax(fabs(query[1]), fabs(query[3])) * GM_RAD) : GM_RAD;
    if (missing) {
        expected.minimum = fmin(expected.minimum, -200);
        expected.maximum = fmax(expected.maximum, 3000);
        expected.discontinuity = expected.maximum - expected.minimum;
    }
    free(needed);
    return expected;
}
static void local_sample_envelope(GmTerrain *terrain, GmTerrainRegion r, const double *bounds) {
    double previous_height = 0, previous_longitude = 0, previous_latitude = 0;
    for (unsigned y = 0; y <= 4; ++y) for (unsigned x = 0; x <= 4; ++x) {
        double longitude = bounds[0] + (bounds[2] - bounds[0]) * x / 4;
        double latitude = bounds[1] + (bounds[3] - bounds[1]) * y / 4;
        GmTerrainSample sample = gm_terrain_sample(terrain, longitude, latitude);
        assert(sample.status == gm_terrain_status(terrain, longitude, latitude));
        double scale = fmax(fmax(fabs(r.minimum), fabs(r.maximum)), fabs(sample.height));
        double rounding = 32 * DBL_EPSILON * (1 + scale);
        assert(sample.height >= r.minimum - rounding && sample.height <= r.maximum + rounding);
        if (x || y) {
            double bound = fmin(r.maximum - r.minimum,
                (r.longitude_slope * fabs(longitude - previous_longitude) +
                 r.latitude_slope * fabs(latitude - previous_latitude)) * GM_RAD + r.discontinuity);
            assert(fabs(sample.height - previous_height) <= bound + rounding);
            ++sample_pairs;
        }
        previous_height = sample.height; previous_longitude = longitude; previous_latitude = latitude;
    }
}
static void local_reference(void) {
    const unsigned width = 7, height = 6;
    const double bounds[4] = {20, 70, 44, -50};
    const double boxes[][4] = {{25, 55, 29, 45}, {32, 5, 36, -5}, {20, 70, 22, 65}};
    for (unsigned scheme = 0; scheme < 2; ++scheme)
    for (unsigned location = 0; location < 2; ++location)
    for (unsigned halo = 0; halo <= 2; ++halo)
    for (unsigned pattern = 0; pattern < 4; ++pattern) {
        unsigned stride = width + 2 * halo, rows = height + 2 * halo, count = stride * rows;
        float values[256]; uint8_t mask[256]; assert(count <= 256);
        for (unsigned y = 0; y < rows; ++y) for (unsigned x = 0; x < stride; ++x) {
            values[y * stride + x] = pattern ? 0 : (float)((int)(x % 4) * 7 - 14 + 3 * (int)y);
            mask[y * stride + x] = 1;
        }
        if (pattern == 1) values[count - 1] = 1000;
        if (pattern == 2) mask[count - 1] = 0;
        if (pattern == 3) mask[(halo + 1) * stride + halo + 1] = 0;
        GmTerrain *terrain = single(gm_height_grid_create(width, height, (GmTilingScheme)scheme,
            (GmHeightLocation)location, halo, bounds, values, mask, count, NULL), bounds, -200, 3000);
        for (unsigned q = 0; q < sizeof(boxes) / sizeof(*boxes); ++q) {
            GmTerrainRegion expected = support_reference(width, height, (GmTilingScheme)scheme,
                (GmHeightLocation)location, halo, bounds, values, mask, boxes[q]);
            GmTerrainRegion actual = region(terrain, boxes[q]);
            double a[] = {actual.minimum, actual.maximum, actual.longitude_slope, actual.latitude_slope, actual.discontinuity};
            double e[] = {expected.minimum, expected.maximum, expected.longitude_slope, expected.latitude_slope, expected.discontinuity};
            for (unsigned i = 0; i < 5; ++i) {
                /* Integer fixture extrema and jump spans are exact. Only the
                 * equivalent slope formulas change multiplication/division order. */
                double rounding = i == 2 || i == 3
                    ? 32 * DBL_EPSILON * (1 + fmax(fabs(a[i]), fabs(e[i]))) : 0;
                if (fabs(a[i] - e[i]) > rounding)
                    fprintf(stderr, "local reference: scheme=%u location=%u halo=%u pattern=%u query=%u field=%u actual=%.17g expected=%.17g\n",
                        scheme, location, halo, pattern, q, i, a[i], e[i]);
                assert(fabs(a[i] - e[i]) <= rounding);
            }
            local_sample_envelope(terrain, actual, boxes[q]);
        }
        gm_terrain_destroy(terrain); empty();
    }
}
static void local_zero_weight(void) {
    for (unsigned scheme = 0; scheme < 2; ++scheme) {
        const double bounds[4] = {0, 1, 1, -1};
        const float values[9] = {NAN, NAN, NAN, NAN, 0, NAN, NAN, NAN, NAN};
        const uint8_t mask[9] = {0, 0, 0, 0, 1, 0, 0, 0, 0};
        GmTerrain *terrain = single(gm_height_grid_create(3, 3, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, bounds, values, mask, 9, NULL), bounds, -200, 3000);
        const double point[4] = {0.5, 0, 0.5, 0};
        sample_value(terrain, 0.5, 0, 0, GM_HEIGHT_VALID);
        GmTerrainRegion r = region(terrain, point);
        assert(r.minimum == 0 && r.maximum == 0 && r.discontinuity == 0);
        double adjacent = nextafter(0.5, INFINITY);
        const double line[4] = {0.5, 0, adjacent, 0};
        sample_value(terrain, adjacent, 0, 0, GM_HEIGHT_NO_DATA);
        r = region(terrain, line);
        assert(r.minimum == -200 && r.maximum == 3000 && r.discontinuity == 3200);
        gm_terrain_destroy(terrain); empty();
    }
}
static void local_budget(void) {
    float values[65 * 65] = {0}; uint8_t mask[65 * 65]; memset(mask, 1, sizeof(mask));
    values[65 * 65 - 1] = 1000;
    const double bounds[4] = {0, 64, 64, 0};
    GmTerrain *terrain = single(gm_height_grid_create(65, 65, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, values, mask, 65 * 65, NULL), bounds, -200, 3000);
    const double boxes[][4] = {{0, 64, 62, 0}, {0, 64, 63, 1}, {0, 64, 63, 0}};
    for (unsigned i = 0; i < 3; ++i) {
        GmTerrainRegion r = region(terrain, boxes[i]);
        assert(r.minimum == 0 && r.maximum == 0 && r.longitude_slope == 0 && r.latitude_slope == 0);
        local_sample_envelope(terrain, r, boxes[i]);
    }
    gm_terrain_destroy(terrain); empty();
}
static void local_dateline(void) {
    for (unsigned scheme = 0; scheme < 2; ++scheme) {
        const double bounds[4] = {170, 40, 190, -40};
        float values[9 * 5]; uint8_t mask[9 * 5];
        for (unsigned y = 0; y < 5; ++y) for (unsigned x = 0; x < 9; ++x) {
            values[y * 9 + x] = (float)(x * 10 + y); mask[y * 9 + x] = 1;
        }
        GmTerrain *terrain = single(gm_height_grid_create(9, 5, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, bounds, values, mask, 45, NULL), bounds, -200, 3000);
        const double query[4] = {-178, 10, -174, -10}, image[4] = {182, 10, 186, -10};
        GmTerrainRegion expected = support_reference(9, 5, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, bounds, values, mask, image);
        GmTerrainRegion r = region(terrain, query);
        assert(r.minimum == expected.minimum && r.maximum == expected.maximum && r.discontinuity == 0);
        assert(fabs(r.longitude_slope - expected.longitude_slope) <=
            32 * DBL_EPSILON * (1 + fmax(fabs(r.longitude_slope), fabs(expected.longitude_slope))));
        assert(fabs(r.latitude_slope - expected.latitude_slope) <=
            32 * DBL_EPSILON * (1 + fmax(fabs(r.latitude_slope), fabs(expected.latitude_slope))));
        local_sample_envelope(terrain, r, query);
        gm_terrain_destroy(terrain); empty();

        const double full_bounds[4] = {30, 40, 390, -40};
        float full_values[17 * 5]; uint8_t full_mask[17 * 5];
        for (unsigned y = 0; y < 5; ++y) for (unsigned x = 0; x < 17; ++x) {
            full_values[y * 17 + x] = (float)(x * 10 + y); full_mask[y * 17 + x] = 1;
        }
        terrain = single(gm_height_grid_create(17, 5, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, full_bounds, full_values, full_mask, 85, NULL), full_bounds, -200, 3000);
        const double crossing[4] = {389, 10, 391, -10};
        const double east_strip[4] = {389, 10, 390, -10}, west_strip[4] = {30, 10, 31, -10};
        GmTerrainRegion east = support_reference(17, 5, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, full_bounds, full_values, full_mask, east_strip);
        GmTerrainRegion west = support_reference(17, 5, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, full_bounds, full_values, full_mask, west_strip);
        r = region(terrain, crossing);
        assert(r.minimum == fmin(east.minimum, west.minimum));
        assert(r.maximum == fmax(east.maximum, west.maximum));
        assert(r.discontinuity == r.maximum - r.minimum);
        local_sample_envelope(terrain, r, crossing);
        gm_terrain_destroy(terrain); empty();
    }
}
static void local_history(unsigned size) {
    const double parent_bounds[4] = {0, 1, 1, 0}, child_bounds[4] = {0, 1, 0.5, 0.5};
    unsigned count=size*size;
    float *values=calloc(count,sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask); memset(mask,1,count);
    values[count - 1] = 1000;
    for (unsigned scheme = 0; scheme < 2; ++scheme) {
        GmTerrain *terrain = gm_terrain_create(); assert(terrain);
        GmTerrainInput inputs[2] = {
            {1, 0, 0, gm_height_grid_create(size, size, (GmTilingScheme)scheme,
                GM_HEIGHT_NODES, 0, parent_bounds, values, mask, count, NULL), {0, 1, 1, 0}},
            {2, 1, 1, constant((GmTilingScheme)scheme, child_bounds, 20), {0, 1, 0.5, 0.5}},
        };
        assert(inputs[0].grid && gm_terrain_replace_entries(terrain, inputs, 2, 0, -200, 3000));
        const double query[4] = {0.0625, 0.9375, 0.1875, 0.8125};
        sample_value(terrain, 0.125, 0.875, 20, GM_HEIGHT_VALID);
        GmTerrainRegion r = region(terrain, query);
        assert(r.minimum == 0 && r.maximum == 20 && r.longitude_slope == 0 && r.latitude_slope == 0 && r.discontinuity == 0);
        float *next_values=calloc(count,sizeof(float)); uint8_t *next_mask=malloc(count); assert(next_values && next_mask); memset(next_mask,1,count);
        next_mask[count - 1] = 0;
        inputs[0].grid = gm_height_grid_create(size, size, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, parent_bounds, values, mask, count, NULL);
        inputs[1].grid = gm_height_grid_create(size, size, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, child_bounds, next_values, next_mask, count, NULL);
        assert(inputs[0].grid && inputs[1].grid && gm_terrain_replace_entries(terrain, inputs, 2, 1, -200, 3000));
        sample_value(terrain, 0.125, 0.875, 0, GM_HEIGHT_VALID);
        r = region(terrain, query);
        assert(r.minimum == 0 && r.maximum == 20 && r.discontinuity == 0);
        inputs[0].grid = gm_height_grid_create(size, size, (GmTilingScheme)scheme,
            GM_HEIGHT_NODES, 0, parent_bounds, values, mask, count, NULL);
        inputs[1].grid = NULL;
        assert(inputs[0].grid && gm_terrain_replace_entries(terrain, inputs, 2, 1, -200, 3000));
        sample_value(terrain, 0.125, 0.875, 0, GM_HEIGHT_PREVIOUS);
        r = region(terrain, query);
        assert(r.minimum == -200 && r.maximum == 3000 && r.discontinuity == 3200);
        gm_terrain_destroy(terrain); free(next_values); free(next_mask);
    }
    free(values); free(mask); empty();
}
static void local_partial_boundary(void) {
    const double cases[][3] = {
        {-0.1, 20, 359.90000000000003},
        {-0.1, 359, -360.09999999999997},
        {30, 0.1, -330},
    };
    for (unsigned scheme = 0; scheme < 2; ++scheme)
    for (unsigned i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        double west = cases[i][0], left = cases[i][2], right = nextafter(left, INFINITY);
        const double bounds[4] = {west, 85, west + cases[i][1], -85};
        GmTerrain *terrain = single(constant((GmTilingScheme)scheme, bounds, 100), bounds, 100, 100);
        GmTerrainSample a = gm_terrain_sample(terrain, left, 0), b = gm_terrain_sample(terrain, right, 0);
        assert(a.status == GM_HEIGHT_OUTSIDE && a.height == 0);
        assert(b.status == GM_HEIGHT_VALID && fabs(b.height - 100) <=
            32 * DBL_EPSILON * (1 + fmax(fabs(b.height), 100)));
        const double query[4] = {left, 0, right, 0};
        GmTerrainRegion r = region(terrain, query);
        sample_difference(terrain, r, query);
        assert(r.minimum == 0 && r.maximum == 100 && r.discontinuity == 100);
        gm_terrain_destroy(terrain); empty();
    }
}
static void summary_local(unsigned missing, unsigned work_only) {
    const unsigned size=513, count=size*size;
    float *values=calloc(count,sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask);
    memset(mask,1,count);
    if(missing) mask[count-1]=0; else values[count-1]=1000;
    const double bounds[4]={0,64,64,0}, aligned[4]={4,60,11.875,52.125}, large[4]={4,60,19.875,44.125};
    GmTerrain *terrain=single(gm_height_grid_create(size,size,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,
        bounds,values,mask,count, NULL),bounds,-200,3000); free(values); free(mask);
    gm_terrain_summary_observe(1);
    double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
    if(work_only) {
        for(unsigned i=0;i<8;++i) { GmTerrainRegion r=region(terrain,aligned); assert(r.maximum==0 && r.discontinuity==0); }
        assert(gm_terrain_summary_observe(-1)[2]-before[2]==0);
        assert(gm_terrain_summary_observe(-1)[3]-before[3]==32);
    } else {
        GmTerrainRegion r=region(terrain,large);
        assert(r.minimum==0 && r.maximum==0 && r.longitude_slope==0 && r.latitude_slope==0 && r.discontinuity==0);
        assert(gm_terrain_summary_observe(-1)[2]-before[2]==0 && gm_terrain_summary_observe(-1)[3]-before[3]==16);
        local_sample_envelope(terrain,r,large);
    }
    gm_terrain_destroy(terrain); empty();
}
static void summary_reference(void) {
    const unsigned width=65,height=65;
    const double bounds[4]={20,70,44,-50};
    const double boxes[][4]={{20,70,44,-50},{20,70,43.625,-48.125},{25,55,29,45},{25,55,40,-35},{32,5,36,-5},{20,70,22,65}};
    for(unsigned scheme=0;scheme<2;++scheme)
    for(unsigned location=0;location<2;++location)
    for(unsigned halo=0;halo<=2;++halo)
    for(unsigned pattern=0;pattern<4;++pattern) {
        unsigned stride=width+2*halo, rows=height+2*halo, count=stride*rows;
        float *values=malloc(count*sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask);
        for(unsigned y=0;y<rows;++y) for(unsigned x=0;x<stride;++x) {
            values[y*stride+x]=(float)((int)(x%17)*7-50+3*(int)y)/8; mask[y*stride+x]=1;
        }
        if(pattern==1) values[count-1]=1000;
        if(pattern==2) { mask[count-1]=0; values[count-1]=NAN; }
        if(pattern==3) { mask[32*stride+32]=0; values[32*stride+32]=NAN; }
        GmTerrain *terrain=single(gm_height_grid_create(width,height,(GmTilingScheme)scheme,
            (GmHeightLocation)location,halo,bounds,values,mask,count, NULL),bounds,-200,3000);
        for(unsigned q=0;q<sizeof(boxes)/sizeof(*boxes);++q) {
            GmTerrainRegion expected=support_reference(width,height,(GmTilingScheme)scheme,
                (GmHeightLocation)location,halo,bounds,values,mask,boxes[q]);
            GmTerrainRegion actual=region(terrain,boxes[q]);
            double a[]={actual.minimum,actual.maximum,actual.longitude_slope,actual.latitude_slope,actual.discontinuity};
            double e[]={expected.minimum,expected.maximum,expected.longitude_slope,expected.latitude_slope,expected.discontinuity};
            for(unsigned i=0;i<5;++i) {
                double rounding=i==2||i==3?32*DBL_EPSILON*(1+fmax(fabs(a[i]),fabs(e[i]))):0;
                if(fabs(a[i]-e[i])>rounding) fprintf(stderr,"summary reference: scheme=%u location=%u halo=%u pattern=%u query=%u field=%u actual=%.17g expected=%.17g\n",scheme,location,halo,pattern,q,i,a[i],e[i]);
                assert(fabs(a[i]-e[i])<=rounding);
            }
            local_sample_envelope(terrain,actual,boxes[q]);
        }
        gm_terrain_destroy(terrain); free(values); free(mask); empty();
    }
}
static void summary_incoming(void) {
    const unsigned size=97,count=size*size;
    const double bounds[4]={0,48,96,-48};
    for(unsigned axis=0;axis<2;++axis) {
        float *values=calloc(count,sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask); memset(mask,1,count);
        if(axis) for(unsigned x=0;x<size;++x) values[31*size+x]=1000;
        else for(unsigned y=0;y<size;++y) values[y*size+31]=1000;
        GmTerrain *terrain=single(gm_height_grid_create(size,size,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,
            bounds,values,mask,count, NULL),bounds,-200,3000);
        const double boxes[][4]={{32,16,63,-15},{31,17,63,-15},{32,16,64,-16},{32,16,32,16},{31,17,50,-2}};
        for(unsigned i=0;i<sizeof(boxes)/sizeof(*boxes);++i) {
            GmTerrainRegion r=region(terrain,boxes[i]);
            GmTerrainRegion e=support_reference(size,size,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds,values,mask,boxes[i]);
            assert(r.minimum==e.minimum && r.maximum==e.maximum && r.discontinuity==e.discontinuity);
            assert(fabs(r.longitude_slope-e.longitude_slope)<=32*DBL_EPSILON*(1+e.longitude_slope));
            assert(fabs(r.latitude_slope-e.latitude_slope)<=32*DBL_EPSILON*(1+e.latitude_slope));
        }
        double point[4]={32,16,32,16};
        GmTerrainRegion exact=region(terrain,point); assert(exact.maximum==0 && exact.longitude_slope==0 && exact.latitude_slope==0);
        if(axis) point[1]=nextafter(point[1],INFINITY); else point[0]=nextafter(point[0],-INFINITY);
        GmTerrainRegion adjacent=region(terrain,point); assert(adjacent.maximum==1000);
        gm_terrain_destroy(terrain); free(values); free(mask); empty();
    }
}
static void summary_boundary_budget(void) {
    const unsigned size=1024,count=size*size;
    const double bounds[4]={0,90,128,-38};
    /* Exact binary center coordinates select 16 columns and 256/257 rows. */
    const double boxes[][4]={{1.5/8,90-32.5/8,16.5/8,90-287.5/8},{1.5/8,90-32.5/8,16.5/8,90-288.5/8}};
    for(unsigned pattern=0;pattern<3;++pattern) {
        float *values=calloc(count,sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask); memset(mask,1,count);
        /* Every touched block is nonconstant outside the exact query, so the
         * boundary budget exercises actual scans even with constant shortcuts. */
        for(unsigned by=1;by<=9;++by) values[(by*32+8)*size+30]=50;
        values[count-1]=1000;
        if(pattern==1) mask[40*size+30]=0;
        if(pattern==2) mask[count-1]=0;
        GmTerrain *terrain=single(gm_height_grid_create(size,size,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,0,
            bounds,values,mask,count, NULL),bounds,-200,3000); free(values); free(mask);
        gm_terrain_summary_observe(1);
        for(unsigned i=0;i<2;++i) {
            double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
            GmTerrainRegion r=region(terrain,boxes[i]);
            int coarse_missing=i && pattern==1;
            assert(r.minimum==(coarse_missing?-200:0) && r.maximum==(coarse_missing?3000:i?50:0));
            assert(r.discontinuity==(coarse_missing?3200:0));
            assert(gm_terrain_summary_observe(-1)[2]-before[2]==(i?0:4096));
            assert(gm_terrain_summary_observe(-1)[3]-before[3]==(i?9:0));
            local_sample_envelope(terrain,r,boxes[i]);
        }
        gm_terrain_destroy(terrain); empty();
    }
}
static void summary_partial_missing(void) {
    const unsigned size=65,count=size*size;
    const double bounds[4]={0,1,1,-1}, point[4]={0.5,0,0.5,0};
    for(unsigned scheme=0;scheme<2;++scheme)
    for(int value=-100;value<=100;value+=100) {
        float *values=malloc(count*sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask);
        for(unsigned i=0;i<count;++i) { values[i]=(float)value; mask[i]=1; }
        values[32*size+33]=NAN; mask[32*size+33]=0;
        GmTerrain *terrain=single(gm_height_grid_create(size,size,(GmTilingScheme)scheme,GM_HEIGHT_NODES,0,
            bounds,values,mask,count, NULL),bounds,-200,3000); free(values); free(mask);
        sample_value(terrain,0.5,0,value,GM_HEIGHT_VALID);
        GmTerrainRegion r=region(terrain,point);
        assert(r.minimum==fmin(0,value) && r.maximum==fmax(0,value) && r.discontinuity==0);
        const double valid[4]={0.125,0.75,0.25,0.5};
        gm_terrain_summary_observe(1);
        double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
        r=region(terrain,valid);
        assert(r.minimum==fmin(0,value) && r.maximum==fmax(0,value) && r.discontinuity==0);
        assert(r.longitude_slope==0 && r.latitude_slope==0);
        assert(gm_terrain_summary_observe(-1)[2]==before[2] && gm_terrain_summary_observe(-1)[3]-before[3]==1);
        double adjacent=nextafter(0.5,INFINITY), line[4]={0.5,0,adjacent,0};
        sample_value(terrain,adjacent,0,0,GM_HEIGHT_NO_DATA);
        r=region(terrain,line);
        assert(r.minimum==-200 && r.maximum==3000 && r.discontinuity==3200);
        gm_terrain_destroy(terrain); empty();
    }
}
static void summary_dateline(void) {
    const unsigned width=257,height=65,count=width*height;
    const double bounds[4]={30,40,390,-40}, query[4]={340,40,440,-40};
    const double east[4]={340,40,390,-40},west[4]={30,40,80,-40};
    for(unsigned scheme=0;scheme<2;++scheme) {
        float *values=malloc(count*sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask);
        for(unsigned y=0;y<height;++y) for(unsigned x=0;x<width;++x) { values[y*width+x]=(float)(10*x+y); mask[y*width+x]=1; }
        GmTerrain *terrain=single(gm_height_grid_create(width,height,(GmTilingScheme)scheme,GM_HEIGHT_NODES,0,
            bounds,values,mask,count, NULL),bounds,-200,3000);
        GmTerrainRegion a=support_reference(width,height,(GmTilingScheme)scheme,GM_HEIGHT_NODES,0,bounds,values,mask,east);
        GmTerrainRegion b=support_reference(width,height,(GmTilingScheme)scheme,GM_HEIGHT_NODES,0,bounds,values,mask,west);
        gm_terrain_summary_observe(1); double before=gm_terrain_summary_observe(-1)[3];
        GmTerrainRegion r=region(terrain,query);
        assert(r.minimum==fmin(a.minimum,b.minimum) && r.maximum==fmax(a.maximum,b.maximum));
        assert(r.discontinuity==r.maximum-r.minimum && gm_terrain_summary_observe(-1)[3]>before);
        local_sample_envelope(terrain,r,query);
        gm_terrain_destroy(terrain); free(values); free(mask); empty();
    }
}
static void summary_thin(void) {
    const unsigned count=1048576;
    float *values=calloc(count,sizeof(float)); uint8_t *mask=malloc(count); assert(values && mask); memset(mask,1,count); values[count-1]=1000;
    const double bounds[4]={0,1,1,0};
    GmTerrain *terrain=single(gm_height_grid_create(1,count,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,0,
        bounds,values,mask,count, NULL),bounds,-200,3000); free(values); free(mask);
    const double local[4]={0,1-32.5/count,1,1-95.5/count};
    gm_terrain_summary_observe(1); double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
    GmTerrainRegion r=region(terrain,local); assert(r.maximum==0 && r.discontinuity==0);
    assert(gm_terrain_summary_observe(-1)[2]==before[2] && gm_terrain_summary_observe(-1)[3]-before[3]==2);
    r=region(terrain,bounds); assert(r.maximum==1000);
    assert(gm_terrain_summary_observe(-1)[2]==before[2] && gm_terrain_summary_observe(-1)[3]-before[3]==32770);
    gm_terrain_destroy(terrain); empty();
}
/* Lighting uses one additional stored node for the finite-difference normals.
 * This envelope must neither mutate the ordinary height bounds nor allocate. */
static GmTerrainRegion lighting_region(GmTerrain *terrain, const double *bounds) {
    GmTerrainRegion height_before = region(terrain, bounds);
    double longitude = (bounds[0] + bounds[2]) / 2, latitude = (bounds[1] + bounds[3]) / 2;
    GmTerrainSample before = gm_terrain_sample(terrain, longitude, latitude);
    unsigned allocations_before = allocation_calls, frees_before = free_calls;
    GmTerrainRegion result = gm_terrain_lighting_region(terrain, bounds);
    assert(allocation_calls == allocations_before && free_calls == frees_before);
    GmTerrainRegion height_after = region(terrain, bounds);
    assert(height_before.minimum == height_after.minimum && height_before.maximum == height_after.maximum);
    assert(height_before.longitude_slope == height_after.longitude_slope && height_before.latitude_slope == height_after.latitude_slope);
    assert(height_before.discontinuity == height_after.discontinuity);
    GmTerrainSample after = gm_terrain_sample(terrain, longitude, latitude);
    assert(before.height == after.height && before.longitude_gradient == after.longitude_gradient);
    assert(before.latitude_gradient == after.latitude_gradient && before.status == after.status);
    assert(isfinite(result.minimum) && isfinite(result.maximum));
    assert(result.minimum <= result.maximum && result.longitude_slope >= 0 && result.latitude_slope >= 0);
    ++queries; return result;
}
static double lighting_latitude(GmTilingScheme scheme, unsigned size, double row) {
    double value = (size - 1 - row) * GM_RAD;
    return scheme == GM_EQUIRECTANGULAR ? value / GM_RAD : atan(sinh(value)) / GM_RAD;
}
static GmTerrain *lighting_owner(unsigned size, unsigned halo, GmTilingScheme scheme,
    unsigned axis, unsigned transition, int uniform) {
    /* The largest input is 65x65; fixture storage is outside the tracked owners. */
    float values[65 * 65]; uint8_t mask[65 * 65];
    unsigned stride = size + 2 * halo; assert(stride <= 65);
    for (unsigned y = 0; y < stride; ++y) for (unsigned x = 0; x < stride; ++x) {
        values[y * stride + x] = uniform || (axis ? y : x) >= transition ? 100 : 0;
        mask[y * stride + x] = 1;
    }
    double bounds[4] = {0, lighting_latitude(scheme, size, 0), size - 1, 0};
    return single(gm_height_grid_create(size, size, scheme, GM_HEIGHT_NODES, halo,
        bounds, values, mask, stride * stride, NULL), bounds, 0, 100);
}
static void lighting_support(void) {
    /* Expanding fractional coordinates before rounding can lose the next node
     * at a power-of-two ULP boundary: nextafter(31,+inf)+1 rounds to 32. */
    for (unsigned axis = 0; axis < 2; ++axis) {
        float values[35 * 35] = {0}; uint8_t mask[35 * 35]; memset(mask, 1, sizeof(mask));
        for (unsigned y = 0; y < 35; ++y) for (unsigned x = 0; x < 35; ++x)
            if ((axis ? y : x) == 33) values[y * 35 + x] = 100;
        const double bounds[4] = {0, 0, 34, -34};
        GmTerrain *terrain = single(gm_height_grid_create(35, 35, GM_EQUIRECTANGULAR,
            GM_HEIGHT_NODES, 0, bounds, values, mask, 35 * 35, NULL), bounds, 0, 100);
        double query[4] = {axis ? 1.25 : 31, axis ? -31 : -1.25,
            axis ? 1.75 : nextafter(31, INFINITY), axis ? nextafter(-31, -INFINITY) : -1.75};
        GmTerrainRegion height = region(terrain, query), light = lighting_region(terrain, query);
        GmTerrainSample edge = gm_terrain_sample(terrain, query[2], query[3]);
        assert(height.minimum == 0 && height.maximum == 0 && edge.height == 0);
        assert(axis ? edge.latitude_gradient < 0 : edge.longitude_gradient > 0);
        if (light.maximum != 100)
            fprintf(stderr, "lighting one-node rounding: axis=%u query=[%.17g,%.17g,%.17g,%.17g] heightMaximum=%.17g gradient=[%.17g,%.17g] lightingMaximum=%.17g expected=100\n",
                axis, query[0], query[1], query[2], query[3], height.maximum,
                edge.longitude_gradient, edge.latitude_gradient, light.maximum);
        assert(light.minimum == 0 && light.maximum == 100);
        assert(axis ? light.latitude_slope > 0 : light.longitude_slope > 0);
        gm_terrain_destroy(terrain); empty();
    }
    for (unsigned scheme = 0; scheme < 2; ++scheme) for (unsigned axis = 0; axis < 2; ++axis) {
        GmTerrain *terrain = lighting_owner(9, 0, (GmTilingScheme)scheme, axis, 6, 0);
        double query[4] = {axis ? 2.25 : 4.25,
            lighting_latitude((GmTilingScheme)scheme, 9, axis ? 4.25 : 2.25),
            axis ? 2.75 : 4.75, lighting_latitude((GmTilingScheme)scheme, 9, axis ? 4.75 : 2.75)};
        GmTerrainRegion height = region(terrain, query), light = lighting_region(terrain, query);
        assert(height.minimum == 0 && height.maximum == 0 && height.longitude_slope == 0 && height.latitude_slope == 0);
        GmTerrainSample sample = gm_terrain_sample(terrain, (query[0] + query[2]) / 2, (query[1] + query[3]) / 2);
        assert(sample.height == 0 && sample.status == GM_HEIGHT_VALID);
        assert(axis ? sample.latitude_gradient < 0 : sample.longitude_gradient > 0);
        assert(light.minimum == 0 && light.maximum == 100 && light.discontinuity == 0);
        assert(axis ? light.latitude_slope > 0 && light.longitude_slope == 0
                    : light.longitude_slope > 0 && light.latitude_slope == 0);
        for (int shift = -1; shift <= 1; shift += 2) {
            double shifted[4] = {query[0] + shift * 360, query[1], query[2] + shift * 360, query[3]};
            GmTerrainRegion wrapped = lighting_region(terrain, shifted);
            assert(wrapped.minimum == light.minimum && wrapped.maximum == light.maximum);
            assert(wrapped.longitude_slope == light.longitude_slope && wrapped.latitude_slope == light.latitude_slope);
            assert(wrapped.discontinuity == light.discontinuity);
        }
        /* Two nodes away must not leak into this one-node support. */
        double distant[4] = {axis ? 2.25 : 3.25,
            lighting_latitude((GmTilingScheme)scheme, 9, axis ? 3.25 : 2.25),
            axis ? 2.75 : 3.75, lighting_latitude((GmTilingScheme)scheme, 9, axis ? 3.75 : 2.75)};
        GmTerrainRegion flat = lighting_region(terrain, distant);
        assert(flat.minimum == 0 && flat.maximum == 0 && flat.longitude_slope == 0 && flat.latitude_slope == 0);
        /* Querying the extra envelope cannot change completed mesh normals. */
        GmMesh *before = gm_mesh_create(GM_EQUIRECTANGULAR, 5, 32, 15, 7, NULL, 0, 0, terrain); assert(before);
        (void)lighting_region(terrain, query);
        GmMesh *after = gm_mesh_create(GM_EQUIRECTANGULAR, 5, 32, 15, 7, NULL, 0, 0, terrain); assert(after);
        assert(before->count == after->count && before->index_count == after->index_count);
        assert(!memcmp(before->vertices, after->vertices, before->count * GM_RASTER_PLANES * sizeof(float)));
        assert(!memcmp(before->indices, after->indices, before->index_count * sizeof(uint32_t)));
        gm_mesh_destroy(before); gm_mesh_destroy(after); gm_terrain_destroy(terrain); empty();
    }
    /* Halo samples influence boundary normals without extending height coverage. */
    for (unsigned axis = 0; axis < 2; ++axis) {
        GmTerrain *terrain = lighting_owner(5, 1, GM_EQUIRECTANGULAR, axis, 6, 0);
        double query[4] = {axis ? 1.25 : 3.25, axis ? 0.75 : 2.75,
                          axis ? 1.75 : 3.75, axis ? 0.25 : 2.25};
        GmTerrainRegion height = region(terrain, query), light = lighting_region(terrain, query);
        assert(height.maximum == 0 && height.longitude_slope == 0 && height.latitude_slope == 0);
        assert(light.maximum == 100 && light.discontinuity == 0);
        assert(axis ? light.latitude_slope > 0 : light.longitude_slope > 0);
        gm_terrain_destroy(terrain); empty();
    }
    for (unsigned size = 64; size <= 65; ++size) {
        GmTerrain *terrain = lighting_owner(size, 0, GM_EQUIRECTANGULAR, 0, 35, 0);
        double query[4] = {33.25, size - 1 - 2.25, 33.75, size - 1 - 2.75};
        assert(region(terrain, query).maximum == 0);
        GmTerrainRegion light = lighting_region(terrain, query);
        assert(light.maximum == 100 && light.longitude_slope > 0 && light.latitude_slope == 0);
        double whole[4] = {0, size - 1, size - 1, 0};
        gm_terrain_summary_observe(1);
        double before[7]; memcpy(before, gm_terrain_summary_observe(-1), sizeof(before));
        unsigned before_allocations = allocation_calls, before_frees = free_calls;
        light = gm_terrain_lighting_region(terrain, whole);
        assert(allocation_calls == before_allocations && free_calls == before_frees);
        ++queries;
        assert(light.maximum == 100 && light.longitude_slope > 0);
        const double *work = gm_terrain_summary_observe(-1);
        assert(size == 64 ? work[2] > before[2] : work[3] > before[3]);
        gm_terrain_destroy(terrain); empty();
        terrain = lighting_owner(size, 0, GM_EQUIRECTANGULAR, 0, 0, 1);
        light = lighting_region(terrain, query);
        assert(light.minimum == 0 && light.maximum == 100);
        assert(light.longitude_slope == 0 && light.latitude_slope == 0 && light.discontinuity == 0);
        gm_terrain_destroy(terrain); empty();
    }
}
static void selection(const char *name, unsigned scenario) {
    GmTerrain *terrain;
    double longitude = 0.125, latitude = 0.875;
    clock_t build_start = clock();
    if (scenario >= 3) {
        terrain = scenario == 3 ? seam_owner() : parent_owner(-100, 100, GM_EQUIRECTANGULAR);
        longitude = scenario == 3 ? 180 : 0; latitude = scenario == 3 ? 0 : 0.5;
    } else {
        float values[17 * 17] = {0}; uint8_t mask[17 * 17]; memset(mask, 1, sizeof(mask));
        if (scenario == 1) values[17 * 17 - 1] = 1000;
        if (scenario == 2) mask[17 * 17 - 1] = 0;
        const double bounds[4] = {0, 1, 1, 0};
        terrain = single(gm_height_grid_create(17, 17, GM_EQUIRECTANGULAR,
            GM_HEIGHT_NODES, 0, bounds, values, mask, 17 * 17, NULL), bounds, -200, 3000);
    }
    double construction_seconds = elapsed(build_start);
    GmCamera *camera = gm_camera_create(longitude, latitude, 20000, 0, 0, 1000, 800, 45); assert(camera);
    clock_t select_start = clock();
    GmSelection *selected = gm_select(camera, GM_EQUIRECTANGULAR, 256, 0, 14,
        1, 0.075, 1, NULL, 0, 0, terrain, 1, NULL); assert(selected && selected->count);
    double selection_seconds = elapsed(select_start);
    clock_t mesh_start = clock();
    GmEdges *edges = gm_edges_create_levels(GM_EQUIRECTANGULAR, selected->tiles, selected->count, selected->grids); assert(edges);
    unsigned vertices = 0, triangles = 0;
    /* This peak measures sequential mesh creation, not simultaneous surface residency. */
    for (unsigned i = 0; i < selected->count; ++i) {
        GmTile tile = selected->tiles[i];
        GmMesh *mesh = gm_mesh_create(GM_EQUIRECTANGULAR, tile.z, tile.x, tile.y,
            selected->grids[i], edges, i, 0, terrain); assert(mesh);
        vertices += mesh->count; triangles += mesh->index_count / 3;
        gm_mesh_destroy(mesh);
    }
    double mesh_seconds = elapsed(mesh_start);
    assert(selected->count <= 256 && vertices <= 262144 && triangles <= 1048576);
    assert(gm_terrain_info(terrain)[5] <= 64 * 1024 * 1024);
    if (scenario >= 3) assert(selected->limited);
    printf("{\"name\":\"%s\",\"tiles\":%u,\"limited\":%u,\"vertices\":%u,\"triangles\":%u,"
        "\"errorPixels\":0.075,\"logicalTerrainBytes\":%.17g,\"peakRequestedBytes\":%zu,"
        "\"cpuSeconds\":{\"construction\":%.9g,\"selection\":%.9g,\"mesh\":%.9g}}",
        name, selected->count, selected->limited, vertices, triangles, gm_terrain_info(terrain)[5],
        (size_t)peak_bytes, construction_seconds, selection_seconds, mesh_seconds);
    gm_edges_destroy(edges); free(selected); gm_camera_destroy(camera); gm_terrain_destroy(terrain); empty();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "seam")) original_counterexample(1);
    else if (!strcmp(argv[1], "parent")) original_counterexample(0);
    else if (!strcmp(argv[1], "periodic")) periodic();
    else if (!strcmp(argv[1], "continuous")) continuous();
    else if (!strcmp(argv[1], "hierarchy")) hierarchy();
    else if (!strcmp(argv[1], "history")) history();
    else if (!strcmp(argv[1], "missing")) missing();
    else if (!strcmp(argv[1], "clones")) clones();
    else if (!strcmp(argv[1], "local-spike")) local_region(0);
    else if (!strcmp(argv[1], "local-missing")) local_region(1);
    else if (!strcmp(argv[1], "local-reference")) local_reference();
    else if (!strcmp(argv[1], "local-zero-weight")) local_zero_weight();
    else if (!strcmp(argv[1], "local-budget")) local_budget();
    else if (!strcmp(argv[1], "local-dateline")) local_dateline();
    else if (!strcmp(argv[1], "local-history")) local_history(17);
    else if (!strcmp(argv[1], "local-partial-boundary")) local_partial_boundary();
    else if (!strcmp(argv[1], "summary-spike")) summary_local(0,0);
    else if (!strcmp(argv[1], "summary-missing")) summary_local(1,0);
    else if (!strcmp(argv[1], "summary-work")) summary_local(0,1);
    else if (!strcmp(argv[1], "summary-reference")) summary_reference();
    else if (!strcmp(argv[1], "summary-incoming")) summary_incoming();
    else if (!strcmp(argv[1], "summary-boundary-budget")) summary_boundary_budget();
    else if (!strcmp(argv[1], "summary-partial-missing")) summary_partial_missing();
    else if (!strcmp(argv[1], "summary-dateline")) summary_dateline();
    else if (!strcmp(argv[1], "summary-thin")) summary_thin();
    else if (!strcmp(argv[1], "summary-history")) local_history(513);
    else if (!strcmp(argv[1], "lighting-support")) lighting_support();
    else if (!strcmp(argv[1], "selection")) {
        printf("{\"scenario\":\"selection\",\"cases\":[");
        const char *names[] = {"flat", "remote-spike", "remote-missing", "seam-boundary", "parent-boundary"};
        for (unsigned i = 0; i < 5; ++i) {
            if (i) putchar(',');
            peak_bytes = 0; selection(names[i], i);
        }
        printf("],\"currentBytes\":%zu,\"fixtures\":%u}\n", (size_t)live_bytes, fixtures);
        return 0;
    } else assert(0);
    printf("{\"scenario\":\"%s\",\"observedJump\":%.17g,\"residual\":%.17g,"
        "\"discontinuity\":%.17g,\"currentBytes\":%zu,\"peakRequestedBytes\":%zu,"
        "\"fixtures\":%u,\"allocationFreeRegionQueries\":%u,\"samplePairs\":%u,\"outsideSamples\":%u}\n",
        argv[1], observed_jump, residual, discontinuity, (size_t)live_bytes, (size_t)peak_bytes,
        fixtures, queries, sample_pairs, outside_samples);
    return 0;
}
