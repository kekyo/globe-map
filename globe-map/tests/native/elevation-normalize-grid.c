#include "elevation-normalize.h"
#include "elevation-samples-internal.h"
/* Private model inclusion is used only for reference-exhaustion fixtures. */
#include "../../native/elevation-model.c"
#include <assert.h>
#include <float.h>
#include <stdio.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[96];
/* Linker malloc wrappers are outside the compiler's ordinary malloc model. */
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
static unsigned actual_failures, accounting_checks;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; ++actual_failures; return NULL; }
    void *pointer = __real_malloc(bytes); if (!pointer) return NULL;
    for (unsigned i = 0; i < 96; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 96; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes; allocations[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
static void accounted(void) {
    assert(gm_elevation_memory()[6] + gm_elevation_model_memory()[5] == (double)live_bytes);
    ++accounting_checks;
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_elevation_model_memory()[i] == 0);
}
static uint32_t bits(float value) { uint32_t out; memcpy(&out, &value, 4); return out; }
static const double region[] = {-1, 1, 1, -1};
static GmElevationSamples *raw(uint32_t width, uint32_t height, const float *values, const uint8_t *mask) {
    GmElevationSamples *s = gm_elevation_samples_build(width, height); assert(s);
    for (uint32_t i = 0; i < width * height; ++i)
        gm_elevation_samples_put(s, i, values ? values[i] : 1, !mask || mask[i]);
    gm_elevation_samples_finish(s); accounted(); return s;
}
static GmElevationModel *model(uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds, const float *values, const uint8_t *mask) {
    GmElevationModel *m = gm_elevation_model_create(width, height, scheme, location, halo, bounds); assert(m);
    uint32_t count = (uint32_t)gm_elevation_model_info(m)[4];
    for (uint32_t i = 0; i < count; ++i) {
        gm_elevation_model_input_values(m)[i] = values ? values[i] : 10;
        gm_elevation_model_input_mask(m)[i] = mask ? mask[i] : 1;
    }
    int status; do status = gm_elevation_model_step(m, 4096); while (!status);
    assert(status == 1); accounted(); return m;
}
static GmElevationModel *constant(float value) {
    return model(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region, &value, NULL);
}
static GmElevationNormalize *simple(GmElevationSamples *s, GmElevationModel *m, double minimum, double maximum) {
    const double *info = gm_elevation_samples_info(s);
    return gm_elevation_normalize_grid_create(s, (uint32_t)info[0], (uint32_t)info[1],
        GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region, minimum, maximum, m);
}
static int finish(GmElevationNormalize *job, uint32_t budget) {
    int status;
    do {
        const double *p = gm_elevation_normalize_info(job); double before = p[3] + p[4];
        status = gm_elevation_normalize_step(job, budget); p = gm_elevation_normalize_info(job);
        assert(p[3] + p[4] - before <= budget && (status || p[3] + p[4] > before));
        assert(p[4] <= p[3] && p[3] - p[4] <= 1); accounted();
    } while (!status);
    assert(gm_elevation_normalize_step(job, budget) == status); return status;
}
static void dateline(void) {
    GmElevationSamples *s = raw(3, 2, (float[]){100, 100, 100, 100, -5, 0}, (uint8_t[]){1, 1, 1, 1, 1, 0});
    GmElevationModel *m = model(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0,
        (double[]){-190 + 360, 10, -170 + 360, 0}, (float[]){20, 40, 10, 30}, NULL);
    GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 3, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, (double[]){170, 10, 190, 0}, -10, 100, m); assert(job);
    assert(gm_elevation_normalize_info(job)[8] == 0 && gm_elevation_normalize_info(job)[9] == 140);
    assert(finish(job, 3) == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && result != s);
    assert(!memcmp(gm_elevation_samples_values(result), (float[]){120, 130, 140, 110, 15, 0}, 24));
    assert(!memcmp(gm_elevation_samples_mask(result), (uint8_t[]){1, 1, 1, 1, 1, 0}, 6));
    assert(gm_elevation_samples_values(s)[1] == 100 && gm_elevation_model_values(m)[1] == 40);
    gm_elevation_samples_release(result); gm_elevation_normalize_destroy(job);
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    s = raw(2, 1, (float[]){1, 1}, NULL);
    m = model(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0,
        (double[]){170, 1, 190, -1}, (float[]){10, 30, 10, 30}, NULL);
    job = gm_elevation_normalize_grid_create(s, 2, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS,
        0, (double[]){-180, 1, -170, -1}, 1, 1, m); assert(job && finish(job, 1) == 1);
    result = gm_elevation_normalize_take(job);
    assert(!memcmp(gm_elevation_samples_values(result), (float[]){23.5f, 28.5f}, 8));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); gm_elevation_samples_release(result); empty();
}
static void geometry(void) {
    for (unsigned rs = 0; rs < 2; ++rs) for (unsigned rl = 0; rl < 2; ++rl)
    for (unsigned rh = 0; rh < 2; ++rh) for (unsigned ms = 0; ms < 2; ++ms)
    for (unsigned ml = 0; ml < 2; ++ml) for (unsigned mh = 0; mh < 3; ++mh) {
        uint32_t width = 2 + 2 * rh; GmElevationSamples *s = raw(width, width, NULL, NULL);
        GmElevationModel *m = model(2, 2, (GmTilingScheme)ms, (GmHeightLocation)ml, mh,
            (double[]){-100, 60, 100, -60}, NULL, NULL);
        GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 2, 2, (GmTilingScheme)rs,
            (GmHeightLocation)rl, rh, region, 1, 1, m); assert(job && finish(job, 5) == 1);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result);
        for (uint32_t i = 0; i < width * width; ++i) assert(gm_elevation_samples_values(result)[i] == 11);
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); gm_elevation_samples_release(result); empty();
    }
    GmElevationSamples *s = raw(2, 2, NULL, NULL); GmElevationModel *m = constant(10);
    int before = attempts;
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 2, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 1, 4, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, UINT32_MAX, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, 99, GM_HEIGHT_NODES, 0, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR, 99, 0, region, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, NULL, 1, 1, m));
    const double bad[][4] = {{180, 1, 181, 0}, {-181, 1, 0, 0}, {0, 0, 1, 0}, {0, 1, 361, 0}, {0, 91, 1, 0}, {NAN, 1, 1, 0}};
    for (unsigned i = 0; i < sizeof(bad)/sizeof(*bad); ++i)
        assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bad[i], 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0,
        (double[]){0, 86, 1, 0}, 1, 1, m));
    assert(!gm_elevation_normalize_grid_create(NULL, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, region, 1, 1, m));
    assert(!simple(s, NULL, 1, 1));
    assert(!simple(s, m, NAN, 1) && !simple(s, m, 2, 1));
    assert(!simple(s, m, -6378147, -6378147));
    assert(!simple(s, m, 0, (double)FLT_MAX + 0x1p103));
    assert(attempts == before);
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    /* Half-cell edge weights use the stored halo, rather than clamping to the
       interior. Nonconstant offsets make row order and halo placement visible. */
    const float values[] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    s = raw(2, 2, NULL, NULL);
    m = model(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 1, region, values, NULL);
    GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, region, 1, 1, m); assert(job && finish(job, 3) == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    assert(result && !memcmp(gm_elevation_samples_values(result), (float[]){4.5f, 6.5f, 12.5f, 14.5f}, 16));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result);
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    s = gm_elevation_samples_build(2, 2); assert(s);
    m = gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, region); assert(m);
    before = attempts;
    assert(!gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, region, 1, 1, m) && attempts == before);
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
}
static void signedzero(void) {
    for (unsigned negative = 0; negative < 2; ++negative) {
        GmElevationSamples *s = raw(3, 1, (float[]){-0.0f, 0, -0.0f}, (uint8_t[]){1, 1, 0});
        GmElevationModel *m = constant(negative ? -0.0f : 0.0f);
        GmElevationNormalize *job = simple(s, m, -0.0, -0.0); assert(job);
        const double *p = gm_elevation_normalize_info(job);
        assert(!!signbit(p[8]) == negative && !!signbit(p[9]) == negative);
        assert(finish(job, 1) == 1 && gm_elevation_normalize_info(job)[7] == 0);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && result != s);
        for (unsigned i = 0; i < 3; ++i) assert(!bits(gm_elevation_samples_values(result)[i]));
        assert(bits(gm_elevation_samples_values(s)[0]) == 0x80000000u);
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); gm_elevation_samples_release(result); empty();
    }
}
static void offsets(void) {
    const float values[] = {10000000, FLT_MAX, -10000000};
    for (unsigned i = 0; i < 3; ++i) {
        GmElevationSamples *s = raw(1, 1, values + i, NULL); GmElevationModel *m = constant(-values[i]);
        GmElevationNormalize *job = simple(s, m, values[i], values[i]); assert(job && finish(job, 1) == 1);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && !bits(gm_elevation_samples_values(result)[0]));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); gm_elevation_samples_release(result); empty();
    }
}
static void errors(void) {
    const float offsets[] = {.01f, .02f};
    for (unsigned i = 0; i < 2; ++i) {
        GmElevationSamples *s = raw(1, 1, (float[]){1000000}, NULL); GmElevationModel *m = constant(offsets[i]);
        GmElevationNormalize *job = simple(s, m, 1000000, 1000000); assert(job);
        assert(finish(job, 1) == (i ? -1 : 1));
        GmElevationSamples *result = gm_elevation_normalize_take(job);
        assert((result != NULL) == !i); if (result) assert(gm_elevation_samples_values(result)[0] == 1000000);
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); gm_elevation_samples_release(result); empty();
    }
    const float invalid[] = {43, NAN, INFINITY}; const int statuses[] = {-7, -1, -7};
    for (unsigned i = 0; i < 3; ++i) {
        GmElevationSamples *s = raw(1, 1, invalid + i, NULL); GmElevationModel *m = constant(10);
        GmElevationNormalize *job = simple(s, m, 0, 42); assert(job && finish(job, 1) == statuses[i]);
        assert(!gm_elevation_normalize_take(job)); gm_elevation_normalize_destroy(job);
        gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    }
    /* One double ULP above the drawing maximum rounds back within the allowed
       relative error. A quarter Float32 ULP already loses too much precision. */
    GmElevationSamples *s = raw(1, 1, (float[]){FLT_MAX/2}, NULL); GmElevationModel *m = constant(0x1p75f);
    GmElevationNormalize *job = simple(s, m, FLT_MAX/2, FLT_MAX/2); assert(job && finish(job, 1) == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && gm_elevation_samples_values(result)[0] == FLT_MAX/2);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_model_release(m);
    for (int exponent = 101; exponent <= 102; ++exponent) {
        m = constant(exponent == 101 ? 0x1p101f : 0x1p102f);
        job = simple(s, m, FLT_MAX/2, FLT_MAX/2); assert(job && finish(job, 1) == -1);
        gm_elevation_normalize_destroy(job); gm_elevation_model_release(m);
    }
    gm_elevation_samples_release(s); empty();
}
static void coverage(void) {
    GmElevationModel *m = model(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, region,
        (float[]){10, NAN, NAN, NAN}, (uint8_t[]){1, 0, 0, 0});
    for (unsigned position = 0; position < 3; ++position) {
        GmElevationSamples *s = raw(2, 2, NULL, (uint8_t[]){position != 2, position == 1, 0, 0});
        GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 2, 2, GM_EQUIRECTANGULAR,
            GM_HEIGHT_NODES, 0, position == 2 ? (double[]){10, 20, 20, 10} : region, 1, 1, m);
        assert(job && finish(job, 1) == (position == 1 ? -6 : 1));
        GmElevationSamples *result = gm_elevation_normalize_take(job);
        if (result) assert(gm_elevation_samples_values(result)[0] == (position == 2 ? 0 : 11));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_samples_release(result); accounted();
    }
    GmElevationSamples *s = raw(1, 1, NULL, NULL);
    GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 1, 1, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, 0, (double[]){10, 20, 20, 10}, 1, 1, m); assert(job && finish(job, 1) == -5);
    gm_elevation_normalize_destroy(job); gm_elevation_model_release(m);
    m = model(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region, (float[]){NAN}, (uint8_t[]){0});
    assert(!simple(s, m, 1, 1));
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
}
static void degenerate(void) {
    GmElevationSamples *s = raw(1, 1, NULL, NULL);
    const double thin[] = {0, 1e-322, 1, 0};
    GmElevationModel *m = model(2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0, thin, NULL, NULL);
    GmElevationNormalize *job = gm_elevation_normalize_grid_create(s, 1, 1, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, 0, thin, 1, 1, m); assert(job && finish(job, 1) == 1);
    assert(gm_elevation_normalize_info(job)[8] == 11 && gm_elevation_normalize_info(job)[9] == 11);
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    assert(result && gm_elevation_samples_values(result)[0] == 1);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_samples_release(result); gm_elevation_model_release(m); empty();
    s = raw(2, 2, NULL, NULL);
    const double edge[] = {0, 85.0511287798066, 1, 0};
    m = model(2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0, edge, NULL, NULL);
    job = gm_elevation_normalize_grid_create(s, 2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0, edge, 1, 1, m); assert(job);
    /* libm may choose a different final ulp from V8. This host check follows
       its actual inverse and still requires unsnapped geographic coverage. */
    double latitude = atan(sinh(asinh(tan(edge[1] * 3.141592653589793 / 180)))) * 180 / 3.141592653589793;
    assert(finish(job, 1) == (latitude > edge[1] ? -5 : 1));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
}
static void budgets(void) {
    for (uint32_t budget = 1; budget <= 9; ++budget) {
        GmElevationSamples *s = raw(3, 1, (float[]){1, -0.0f, 0}, (uint8_t[]){1, 1, 0}); GmElevationModel *m = constant(10);
        GmElevationNormalize *job = simple(s, m, 0, 1); assert(job);
        double initial[10]; memcpy(initial, gm_elevation_normalize_info(job), sizeof(initial));
        assert(!gm_elevation_normalize_take(job));
        assert(gm_elevation_normalize_step(job, 0) == -4 && !memcmp(initial, gm_elevation_normalize_info(job), sizeof(initial)));
        assert(finish(job, budget) == 1);
        const double *p = gm_elevation_normalize_info(job); assert(p[3] == 3 && p[4] == 3 && p[7] == 0);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && !gm_elevation_normalize_take(job));
        assert(gm_elevation_normalize_step(job, budget) == -4);
        assert(!memcmp(gm_elevation_samples_values(result), (float[]){11, 10, 0}, 12));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    }
}
static void cancellation(void) {
    for (unsigned stop = 0; stop <= 7; ++stop) {
        GmElevationSamples *s = raw(3, 1, (float[]){42, -0.0f, 7}, NULL); GmElevationModel *m = constant(10);
        size_t baseline = live_bytes;
        GmElevationNormalize *job = simple(s, m, 0, 42); assert(job);
        for (unsigned i = 0; i < stop; ++i) if (gm_elevation_normalize_step(job, 1)) break;
        gm_elevation_normalize_destroy(job);
        assert(live_bytes == baseline && gm_elevation_samples_info(s)[7] == 1 && gm_elevation_model_info(m)[17] == 1);
        assert(gm_elevation_samples_values(s)[0] == 42 && bits(gm_elevation_samples_values(s)[1]) == 0x80000000u);
        gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    }
}
static void saturation(void) {
    GmElevationSamples *s = raw(1, 1, NULL, NULL); GmElevationModel *m = constant(10); int before = attempts;
    s->references = UINT32_MAX; assert(!simple(s, m, 1, 1) && m->references == 1); s->references = 1;
    m->references = UINT32_MAX; assert(!simple(s, m, 1, 1) && s->references == 1); m->references = 1;
    assert(attempts == before);
    GmElevationNormalize *job = simple(s, m, 1, 1); assert(job && finish(job, 1) == 1);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
}
static void allocation(void) {
    gm_elevation_observe(1); gm_elevation_model_observe(1);
    for (int failure = 0; failure < 4; ++failure) {
        GmElevationSamples *s = raw(1, 1, (float[]){42}, NULL); GmElevationModel *m = constant(10);
        size_t baseline = live_bytes; failures = 0; fail_at = attempts + failure;
        gm_elevation_reset_peaks(); gm_elevation_model_reset_peaks(); peak_bytes = live_bytes;
        GmElevationNormalize *job = simple(s, m, 42, 42);
        if (job) { assert(finish(job, 1) == -3 && !gm_elevation_normalize_take(job)); gm_elevation_normalize_destroy(job); }
        assert(failures == 1 && live_bytes == baseline && gm_elevation_samples_info(s)[7] == 1 && gm_elevation_model_info(m)[17] == 1);
        assert(gm_elevation_samples_values(s)[0] == 42 && gm_elevation_model_values(m)[0] == 10);
        assert(gm_elevation_memory()[7] + gm_elevation_model_memory()[5] == (double)peak_bytes);
        accounted(); fail_at = -1;
        job = simple(s, m, 42, 42); assert(job && finish(job, 1) == 1);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && gm_elevation_samples_values(result)[0] == 52);
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    }
    assert(actual_failures == 4);
}
static void accounting(void) {
    gm_elevation_observe(1); gm_elevation_model_observe(1);
    GmElevationSamples *s = raw(2, 1, (float[]){42, 0}, (uint8_t[]){1, 0}); GmElevationModel *m = constant(10);
    double work[8]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    double model_work_before[6]; memcpy(model_work_before, gm_elevation_model_observe(-1), sizeof(model_work_before));
    GmElevationNormalize *job = simple(s, m, 0, 42); assert(job);
    assert(gm_elevation_samples_info(s)[7] == 2 && gm_elevation_model_info(m)[17] == 2);
    gm_elevation_samples_release(s); gm_elevation_model_release(m);
    assert(gm_elevation_normalize_step(job, 1) == 0 && gm_elevation_normalize_info(job)[3] == 1 && gm_elevation_normalize_info(job)[4] == 0);
    int before = attempts; fail_at = before;
    assert(finish(job, 1) == 1 && attempts == before); fail_at = -1;
    assert(gm_elevation_model_memory()[5] == 0 && gm_elevation_memory()[1] == 1);
    for (unsigned i = 0; i < 4; ++i) assert(gm_elevation_observe(-1)[i] == work[i]);
    for (unsigned i = 0; i < 4; ++i) assert(gm_elevation_model_observe(-1)[i] == model_work_before[i]);
    double before_getters[8]; memcpy(before_getters, gm_elevation_observe(-1), sizeof(before_getters));
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    gm_elevation_normalize_info(job); gm_elevation_memory(); gm_elevation_model_memory();
    assert(attempts == before && !memcmp(before_getters, gm_elevation_observe(-1), sizeof(before_getters)));
    gm_elevation_normalize_destroy(job); assert(result && gm_elevation_samples_values(result)[0] == 52);
    gm_elevation_samples_release(result); empty();
}
static void limits(void) {
    GmElevationSamples *s = raw(1024, 1024, NULL, NULL); GmElevationModel *m = constant(10);
    GmElevationNormalize *job = simple(s, m, 1, 1); assert(job && finish(job, 16385) == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result);
    const double *p = gm_elevation_normalize_info(job); assert(p[2] == 1048576 && p[3] == p[2] && p[4] == p[2]);
    assert(gm_elevation_samples_values(result)[0] == 11 && gm_elevation_samples_values(result)[1048575] == 11);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
    s = raw(1024, 1024, NULL, NULL); m = constant(10); int before = attempts;
    assert(!gm_elevation_normalize_grid_create(s, 1024, 1024, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, 1, region, 1, 1, m) && attempts == before);
    gm_elevation_samples_release(s); gm_elevation_model_release(m); empty();
}
static void bounds_query(void) {
    gm_elevation_observe(1); gm_elevation_model_observe(1);
    GmElevationSamples *s = raw(1, 1, NULL, NULL);
    const double declarations[][2] = {
        {-0.0, -0.0}, {0.1, 0.3}, {-6378136.75, 100},
        {1, FLT_MAX}, {1, (double)FLT_MAX + 0x1p102},
        {1, (double)FLT_MAX + 0x1p103}, {-6378137, 0},
        {2, 1}, {NAN, 1}, {0, INFINITY}
    };
    for (unsigned i = 0; i < sizeof(declarations) / sizeof(*declarations); ++i) {
        int before = attempts;
        const double *p = gm_elevation_normalize_bounds(declarations[i][0], declarations[i][1], NULL);
        assert(attempts == before);
        double saved[2]; if (p) memcpy(saved, p, sizeof(saved));
        GmElevationNormalize *job = gm_elevation_normalize_create(s, declarations[i][0], declarations[i][1]);
        assert((p != NULL) == (job != NULL));
        if (job) assert(!memcmp(saved, gm_elevation_normalize_info(job) + 8, sizeof(saved)));
        gm_elevation_normalize_destroy(job);
    }
    gm_elevation_samples_release(s);
    GmElevationModel *m = constant(-0.0f);
    double work[6]; memcpy(work, gm_elevation_model_observe(-1), sizeof(work));
    int before = attempts; fail_at = before;
    const double *p = gm_elevation_normalize_bounds(-0.0, -0.0, m);
    assert(p && signbit(p[0]) && signbit(p[1]));
    m->references = UINT32_MAX;
    assert(gm_elevation_normalize_bounds(-0.0, -0.0, m) && m->references == UINT32_MAX);
    m->references = 1;
    double saved[2]; memcpy(saved, p, sizeof(saved));
    assert(!gm_elevation_normalize_bounds(2, 1, m) && !memcmp(saved, p, sizeof(saved)));
    assert(attempts == before && !memcmp(work, gm_elevation_model_observe(-1), sizeof(work)));
    fail_at = -1;
    gm_elevation_model_release(m);
    m = constant(10000000);
    p = gm_elevation_normalize_bounds(-10000000, -10000000, m);
    assert(p && p[0] == 0 && p[1] == 0);
    s = raw(1, 1, NULL, NULL);
    GmElevationNormalize *job = simple(s, m, -10000000, -10000000);
    assert(job && !memcmp(p, gm_elevation_normalize_info(job) + 8, 16));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(s);
    gm_elevation_model_release(m);
    m = model(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region,
        (float[]){NAN}, (uint8_t[]){0});
    assert(!gm_elevation_normalize_bounds(0, 1, m)); gm_elevation_model_release(m);
    m = gm_elevation_model_create(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, region);
    assert(m && !gm_elevation_normalize_bounds(0, 1, m)); gm_elevation_model_release(m);
    empty();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "dateline")) dateline();
    else if (!strcmp(argv[1], "geometry")) geometry();
    else if (!strcmp(argv[1], "signedzero")) signedzero();
    else if (!strcmp(argv[1], "offsets")) offsets();
    else if (!strcmp(argv[1], "errors")) errors();
    else if (!strcmp(argv[1], "coverage")) coverage();
    else if (!strcmp(argv[1], "degenerate")) degenerate();
    else if (!strcmp(argv[1], "budgets")) budgets();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "saturation")) saturation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "accounting")) accounting();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "bounds")) bounds_query();
    else assert(0);
    empty();
    if (getenv("GM_NORMALIZE_GRID_REPORT")) printf("{\"scenario\":\"%s\",\"actualFailures\":%u,\"accountingChecks\":%u,\"finalBytes\":%zu}\n", argv[1], actual_failures, accounting_checks, (size_t)live_bytes);
    else puts("ok");
    return 0;
}
