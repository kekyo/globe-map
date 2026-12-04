#include "elevation-normalize.h"
/* Internal construction permits exact Float32 boundary and saturation fixtures;
   public callers can only supply completed immutable sample handles. */
#include "elevation-samples-internal.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[64];
/* Linker wrappers are invisible to the compiler's standard malloc model. */
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
static unsigned rejected_allocations, accounting_checks;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; ++rejected_allocations; return NULL; }
    void *pointer = __real_malloc(bytes);
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 64; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes};
        live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 64; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        allocations[i] = (Allocation){0}; __real_free(pointer); return;
    }
    assert(0);
}
static uint32_t bits(float value) { uint32_t result; memcpy(&result, &value, 4); return result; }
static void accounted(void) {
    const double *m = gm_elevation_memory();
    assert(m[3] + m[4] + m[5] == m[6] && m[6] == (double)live_bytes);
    ++accounting_checks;
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static GmElevationSamples *samples(const float *values, const uint8_t *mask, uint32_t count) {
    GmElevationSamples *s = gm_elevation_samples_build(count, 1); assert(s);
    for (uint32_t i = 0; i < count; ++i)
        gm_elevation_samples_put(s, i, values[i], !mask || mask[i]);
    gm_elevation_samples_finish(s); accounted(); return s;
}
static int finish(GmElevationNormalize *job, uint32_t budget) {
    int status;
    do {
        const double *p = gm_elevation_normalize_info(job);
        double before = p[3] + p[4];
        status = gm_elevation_normalize_step(job, budget);
        p = gm_elevation_normalize_info(job);
        assert(p[3] + p[4] - before <= budget);
        assert(status || p[3] + p[4] > before);
        accounted();
    } while (!status);
    assert(gm_elevation_normalize_step(job, budget) == status);
    return status;
}
static void lifecycle(void) {
    GmElevationSamples *raw = samples((float[]){42, 0, 7}, (uint8_t[]){1, 0, 1}, 3);
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 42); assert(job);
    assert(gm_elevation_samples_info(raw)[7] == 2 && !gm_elevation_normalize_take(job));
    assert(!memcmp(gm_elevation_normalize_info(job), (double[]){3, 1, 3, 0, 0, 0, 0, 0, 0, 42}, 80));
    gm_elevation_samples_release(raw);
    assert(finish(job, 1) == 1);
    int before = attempts;
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    assert(result == raw && !gm_elevation_normalize_take(job) && attempts == before);
    assert(gm_elevation_normalize_step(job, 1) == -4);
    assert(gm_elevation_normalize_info(job)[6] == 1 && gm_elevation_normalize_info(job)[7] == 1);
    gm_elevation_normalize_destroy(job);
    assert(gm_elevation_samples_info(result)[7] == 1);
    assert(gm_elevation_samples_values(result)[0] == 42 && gm_elevation_samples_values(result)[2] == 7);
    gm_elevation_samples_release(result); empty();
    assert(!gm_elevation_normalize_create(NULL, 0, 1));
    assert(!gm_elevation_normalize_info(NULL) && !gm_elevation_normalize_take(NULL));
    assert(gm_elevation_normalize_step(NULL, 1) == -4);
    gm_elevation_normalize_destroy(NULL); empty();
}
static void sharing(void) {
    const float values[] = {0, -1, .01f, 42, 0};
    const uint8_t mask[] = {1, 1, 1, 1, 0};
    GmElevationSamples *raw = samples(values, mask, 5);
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, -1, 42); assert(job);
    size_t held = live_bytes;
    int before = attempts;
    fail_at = before;
    assert(finish(job, 2) == 1 && attempts == before && live_bytes == held);
    const double *p = gm_elevation_normalize_info(job);
    assert(p[3] == 5 && p[4] == 0 && p[7] == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    assert(result == raw && attempts == before && !failures);
    assert(!memcmp(gm_elevation_samples_values(result), values, sizeof(values)));
    assert(!memcmp(gm_elevation_samples_mask(result), mask, sizeof(mask)));
    fail_at = -1;
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw);
    assert(gm_elevation_samples_info(result)[7] == 1);
    gm_elevation_samples_release(result); empty();
    raw = samples((float[]){-0.0f, NAN}, (uint8_t[]){0, 0}, 2);
    job = gm_elevation_normalize_create(raw, 10, 20); assert(job && finish(job, 1) == 1);
    result = gm_elevation_normalize_take(job);
    assert(result == raw && gm_elevation_samples_info(result)[3] == 0);
    assert(!bits(gm_elevation_samples_values(result)[0]) && !bits(gm_elevation_samples_values(result)[1]));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(raw); empty();
}
static void zeros(void) {
    const float values[] = {-0.0f, 0.0f, NAN, -7, 42, -0.0f};
    const uint8_t mask[] = {1, 1, 0, 1, 1, 1};
    GmElevationSamples *raw = samples(values, mask, 6);
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, -7, 42); assert(job);
    assert(gm_elevation_normalize_step(job, 7) == 0);
    assert(gm_elevation_normalize_info(job)[3] == 6 && gm_elevation_normalize_info(job)[4] == 1);
    assert(!gm_elevation_normalize_take(job));
    assert(finish(job, 1) == 1);
    assert(gm_elevation_normalize_info(job)[4] == 6 && gm_elevation_normalize_info(job)[7] == 0);
    GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result && result != raw);
    const float expected[] = {0, 0, 0, -7, 42, 0};
    assert(!memcmp(gm_elevation_samples_values(result), expected, sizeof(expected)));
    assert(!memcmp(gm_elevation_samples_mask(result), mask, sizeof(mask)));
    assert(bits(gm_elevation_samples_values(raw)[0]) == 0x80000000u);
    assert(bits(gm_elevation_samples_values(raw)[5]) == 0x80000000u);
    assert(gm_elevation_samples_info(result)[3] == 5 && gm_elevation_samples_info(result)[7] == 1);
    gm_elevation_samples_release(raw); gm_elevation_normalize_destroy(job);
    assert(gm_elevation_samples_values(result)[4] == 42);
    gm_elevation_samples_release(result); empty();
}
static void ranges(void) {
    GmElevationSamples *raw = samples((float[]){0}, NULL, 1);
    const double invalid[][2] = {{NAN, 0}, {0, NAN}, {-INFINITY, 0}, {0, INFINITY}, {1, 0}, {-6378137, 0}, {-6378136.99, 0}, {0, DBL_MAX}};
    int before = attempts;
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(*invalid); ++i)
        assert(!gm_elevation_normalize_create(raw, invalid[i][0], invalid[i][1]));
    assert(attempts == before && gm_elevation_samples_info(raw)[7] == 1);
    const double bounds[][2] = {{-0.0, -0.0}, {-0.0, 0.0}, {-1.01, 1.01}, {-6378136.5, 1.0e8}, {0, FLT_MAX}};
    for (unsigned i = 0; i < sizeof(bounds)/sizeof(*bounds); ++i) {
        double lower = bounds[i][0] + 0.0, upper = bounds[i][1] + 0.0;
        GmElevationNormalize *job = gm_elevation_normalize_create(raw, bounds[i][0], bounds[i][1]); assert(job);
        const double *p = gm_elevation_normalize_info(job);
        assert(p[8] == fmin(lower, (float)lower) && p[9] == fmax(upper, (float)upper));
        if (p[8] == 0) assert(!signbit(p[8]));
        if (p[9] == 0) assert(!signbit(p[9]));
        assert(finish(job, 1) == 1); gm_elevation_normalize_destroy(job);
    }
    gm_elevation_samples_release(raw); empty();
    /* Float32's overflow midpoint differs from FLT_MAX itself. All-missing
       data isolates conservative bound acceptance from valid-cell limits. */
    raw = samples((float[]){0}, (uint8_t[]){0}, 1);
    double high = (double)FLT_MAX + 0x1p102;
    GmElevationNormalize *large = gm_elevation_normalize_create(raw, high, high);
    assert(large && gm_elevation_normalize_info(large)[8] == FLT_MAX);
    assert(gm_elevation_normalize_info(large)[9] == high && finish(large, 1) == 1);
    gm_elevation_normalize_destroy(large);
    assert(!gm_elevation_normalize_create(raw, 0, (double)FLT_MAX + 0x1p103));
    gm_elevation_samples_release(raw); empty();
    const float rejected[] = {-2, 2, -6378137.0f, FLT_MAX, INFINITY, NAN};
    for (unsigned i = 0; i < sizeof(rejected)/sizeof(*rejected); ++i) {
        raw = samples(&rejected[i], NULL, 1);
        GmElevationNormalize *job = gm_elevation_normalize_create(raw, i < 2 ? -1 : -6378136.5, i < 2 ? 1 : FLT_MAX); assert(job);
        assert(finish(job, 1) == -1 && !gm_elevation_normalize_take(job));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
    }
    const float accepted[] = {-6378136.5f, .01f, -0.0f, FLT_MAX/2};
    raw = samples(accepted, NULL, 4);
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, -6378136.5, FLT_MAX/2); assert(job && finish(job, 1) == 1);
    GmElevationSamples *result = gm_elevation_normalize_take(job);
    for (unsigned i = 0; i < 4; ++i)
        assert(bits(gm_elevation_samples_values(result)[i]) == bits((float)((double)accepted[i] + 0.0)));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(raw); empty();
    raw = samples((float[]){-0.0f, 42, 43}, NULL, 3);
    job = gm_elevation_normalize_create(raw, 0, 42); assert(job);
    before = attempts;
    assert(finish(job, 1) == -1 && attempts == before);
    assert(gm_elevation_normalize_info(job)[3] == 3 && gm_elevation_normalize_info(job)[4] == 0);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
}
static void budgets(void) {
    for (unsigned negative = 0; negative < 2; ++negative) for (uint32_t budget = 1; budget < 17; ++budget) {
        GmElevationSamples *raw = samples((float[]){negative ? -0.0f : 0.0f, 1, 2, 0, 4, 5, 6}, (uint8_t[]){1, 1, 1, 0, 1, 1, 1}, 7);
        GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 6); assert(job);
        while (!gm_elevation_normalize_info(job)[5]) {
            double previous[10]; memcpy(previous, gm_elevation_normalize_info(job), sizeof(previous));
            assert(gm_elevation_normalize_step(job, 0) == -4);
            assert(!memcmp(previous, gm_elevation_normalize_info(job), sizeof(previous)));
            int status = gm_elevation_normalize_step(job, budget); assert(status >= 0);
            const double *p = gm_elevation_normalize_info(job);
            assert(p[3] + p[4] - previous[3] - previous[4] <= budget);
            assert(status || p[3] + p[4] > previous[3] + previous[4]);
        }
        const double *p = gm_elevation_normalize_info(job);
        assert(p[3] == 7 && p[4] == (negative ? 7 : 0));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
    }
}
static void cancellation(void) {
    for (unsigned stop = 0; stop <= 10; ++stop) {
        GmElevationSamples *raw = samples((float[]){42, -0.0f, 0, 7}, (uint8_t[]){1, 1, 0, 1}, 4);
        size_t baseline = live_bytes;
        GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 42); assert(job);
        for (unsigned i = 0; i < stop; ++i) if (gm_elevation_normalize_step(job, 1)) break;
        gm_elevation_normalize_destroy(job);
        assert(live_bytes == baseline && gm_elevation_samples_info(raw)[7] == 1);
        assert(gm_elevation_samples_values(raw)[0] == 42 && bits(gm_elevation_samples_values(raw)[1]) == 0x80000000u);
        gm_elevation_samples_release(raw); empty();
    }
}
static void allocation(void) {
    GmElevationSamples *raw = samples((float[]){42, -0.0f, 0}, (uint8_t[]){1, 1, 0}, 3);
    int before = attempts;
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 42); assert(job && finish(job, 2) == 1);
    int total = attempts - before; assert(total == 4);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
    for (int failure = 0; failure < total; ++failure) {
        GmElevationSamples *accepted = samples((float[]){42}, NULL, 1);
        raw = samples((float[]){42, -0.0f, 0}, (uint8_t[]){1, 1, 0}, 3);
        size_t baseline = live_bytes;
        fail_at = attempts + failure; failures = 0;
        job = gm_elevation_normalize_create(raw, 0, 42);
        if (job) { assert(finish(job, 1) == -3 && !gm_elevation_normalize_take(job)); gm_elevation_normalize_destroy(job); }
        assert(failures == 1 && live_bytes == baseline);
        assert(gm_elevation_samples_info(raw)[7] == 1 && gm_elevation_samples_info(accepted)[7] == 1);
        assert(gm_elevation_samples_values(accepted)[0] == 42 && bits(gm_elevation_samples_values(raw)[1]) == 0x80000000u);
        accounted(); fail_at = -1;
        job = gm_elevation_normalize_create(raw, 0, 42); assert(job && finish(job, 2) == 1);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result);
        assert(!bits(gm_elevation_samples_values(result)[1]));
        gm_elevation_samples_release(result); gm_elevation_normalize_destroy(job);
        gm_elevation_samples_release(raw); gm_elevation_samples_release(accepted); empty();
    }
    assert(rejected_allocations == 4);
}
static void admission(void) {
    GmElevationSamples *raw = gm_elevation_samples_build(1, 1); assert(raw);
    int before = attempts;
    assert(!gm_elevation_normalize_create(raw, 0, 1) && attempts == before);
    gm_elevation_samples_put(raw, 0, 0, 1); gm_elevation_samples_finish(raw);
    raw->references = UINT32_MAX;
    assert(!gm_elevation_normalize_create(raw, 0, 1) && attempts == before && raw->references == UINT32_MAX);
    raw->references = 1;
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 1); assert(job && finish(job, 1) == 1);
    double previous[10]; memcpy(previous, gm_elevation_normalize_info(job), sizeof(previous));
    assert(gm_elevation_normalize_step(job, 0) == -4);
    assert(!memcmp(previous, gm_elevation_normalize_info(job), sizeof(previous)));
    GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result == raw);
    memcpy(previous, gm_elevation_normalize_info(job), sizeof(previous));
    assert(gm_elevation_normalize_step(job, 1) == -4 && !gm_elevation_normalize_take(job));
    assert(!memcmp(previous, gm_elevation_normalize_info(job), sizeof(previous)));
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(result); gm_elevation_samples_release(raw); empty();
}
static void accounting(void) {
    double off[8]; memcpy(off, gm_elevation_observe(0), sizeof(off)); gm_elevation_reset_peaks();
    GmElevationSamples *raw = samples((float[]){-0.0f, 42}, NULL, 2);
    GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 42); assert(job && finish(job, 1) == 1);
    assert(!memcmp(off, gm_elevation_observe(-1), sizeof(off)) && gm_elevation_memory()[7] == 0);
    gm_elevation_observe(1); assert(gm_elevation_memory()[7] == (double)live_bytes);
    gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
    for (unsigned negative = 0; negative < 2; ++negative) {
        raw = samples((float[]){negative ? -0.0f : 0.0f, 42}, NULL, 2);
        gm_elevation_reset_peaks(); peak_bytes = live_bytes;
        double before[8]; memcpy(before, gm_elevation_observe(-1), sizeof(before));
        int allocation_before = attempts;
        job = gm_elevation_normalize_create(raw, 0, 42); assert(job);
        assert(gm_elevation_memory()[0] == 0 && gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 2);
        accounted(); assert(finish(job, 1) == 1);
        assert(gm_elevation_memory()[7] == (double)peak_bytes);
        const double *work = gm_elevation_observe(-1);
        for (unsigned i = 0; i < 4; ++i) assert(work[i] == before[i]);
        assert(work[5] - before[5] == attempts - allocation_before);
        assert(work[6] - before[6] == 1);
        double captured[8]; memcpy(captured, work, sizeof(captured));
        int count = attempts;
        gm_elevation_normalize_info(job); gm_elevation_normalize_info(job); gm_elevation_memory();
        gm_elevation_observe(1); gm_elevation_reset_peaks();
        assert(attempts == count && !memcmp(captured, gm_elevation_observe(-1), sizeof(captured)));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); empty();
    }
}
static void limits(void) {
    for (unsigned negative = 0; negative < 2; ++negative) {
        uint32_t count = 1048576;
        GmElevationSamples *raw = gm_elevation_samples_build(1024, 1024); assert(raw);
        for (uint32_t i = 0; i < count; ++i)
            gm_elevation_samples_put(raw, i, negative && i == count - 1 ? -0.0f : 42.0f, i % 13 != 0);
        gm_elevation_samples_finish(raw);
        GmElevationNormalize *job = gm_elevation_normalize_create(raw, 0, 42); assert(job);
        assert(gm_elevation_normalize_step(job, 17) == 0 && gm_elevation_normalize_info(job)[3] == 17);
        assert(finish(job, 16384) == 1);
        const double *p = gm_elevation_normalize_info(job);
        assert(p[0] == 1024 && p[1] == 1024 && p[2] == count && p[3] == count);
        assert(p[4] == (negative ? count : 0) && p[7] == !negative);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result);
        assert(!bits(gm_elevation_samples_values(result)[0]) && gm_elevation_samples_values(result)[1] == 42);
        assert(bits(gm_elevation_samples_values(result)[count - 1]) == bits(negative ? 0 : 42));
        gm_elevation_normalize_destroy(job); gm_elevation_samples_release(raw); gm_elevation_samples_release(result); empty();
    }
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "sharing")) sharing();
    else if (!strcmp(argv[1], "zeros")) zeros();
    else if (!strcmp(argv[1], "ranges")) ranges();
    else if (!strcmp(argv[1], "budgets")) budgets();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "admission")) admission();
    else if (!strcmp(argv[1], "accounting")) accounting();
    else if (!strcmp(argv[1], "limits")) limits();
    else assert(0);
    empty();
    if (getenv("GM_NORMALIZE_REPORT"))
        printf("{\"scenario\":\"%s\",\"rejectedAllocations\":%u,\"accountingChecks\":%u,\"finalBytes\":%zu}\n", argv[1], rejected_allocations, accounting_checks, (size_t)live_bytes);
    else puts("ok");
    return 0;
}
