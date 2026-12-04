#include "elevation-model.h"
#include "elevation-samples-internal.h"
#include "elevation-normalize.h"
/* Private inclusion only permits reference-saturation injection and descriptor
   size checks. Payload, lifetime and comparison assertions use public APIs. */
#include "../../native/elevation-model.c"
#include <assert.h>
#include <float.h>
#include <stdio.h>

typedef struct { void *pointer; size_t bytes; unsigned group; } Allocation;
static Allocation ledger[128];
/* Linker wrappers update globals outside the compiler's malloc model. */
static volatile size_t actual_live[2], actual_peak[2];
static volatile unsigned allocation_group, allocation_attempts, rejected_allocations;
static volatile int allocation_failure = -1;
static unsigned accounting_checks, fast_comparisons;
static int observation_enabled;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if ((int)allocation_attempts++ == allocation_failure) { ++rejected_allocations; return NULL; }
    void *pointer = __real_malloc(bytes);
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 128; ++i) if (!ledger[i].pointer) {
        unsigned group = allocation_group;
        ledger[i] = (Allocation){pointer, bytes, group};
        actual_live[group] += bytes;
        if (actual_live[group] > actual_peak[group]) actual_peak[group] = actual_live[group];
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 128; ++i) if (ledger[i].pointer == pointer) {
        actual_live[ledger[i].group] -= ledger[i].bytes;
        ledger[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
static void accounted(void) {
    const double *samples = gm_elevation_memory(), *models = gm_elevation_model_memory();
    assert(samples[3] + samples[4] + samples[5] == samples[6]);
    assert(models[3] + models[4] == models[5]);
    assert(samples[6] == (double)actual_live[0] && models[5] == (double)actual_live[1]);
    if (observation_enabled) {
        assert(samples[7] == (double)actual_peak[0]);
        assert(models[6] == (double)actual_peak[1]);
    }
    ++accounting_checks;
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_elevation_model_memory()[i] == 0);
}
static void observe(int enabled) {
    gm_elevation_observe(enabled); gm_elevation_model_observe(enabled);
    observation_enabled = enabled;
    if (enabled) {
        gm_elevation_reset_peaks(); gm_elevation_model_reset_peaks();
        actual_peak[0] = actual_live[0]; actual_peak[1] = actual_live[1];
    }
    accounted();
}
static uint32_t float_bits(float value) {
    uint32_t result; memcpy(&result, &value, sizeof(result)); return result;
}
static GmElevationSamples *sample_fixture(const float *values, const uint8_t *mask,
    uint32_t width, uint32_t height) {
    GmElevationSamples *samples = gm_elevation_samples_build(width, height); assert(samples);
    for (uint32_t i = 0; i < width * height; ++i)
        gm_elevation_samples_put(samples, i, values ? values[i] : 42, mask ? mask[i] : 1);
    gm_elevation_samples_finish(samples); accounted(); return samples;
}
static GmElevationModel *share(GmElevationSamples *samples, uint32_t width, uint32_t height,
    GmTilingScheme scheme, GmHeightLocation location, uint32_t halo, const double *bounds) {
    allocation_group = 1;
    GmElevationModel *model = gm_elevation_model_from_samples(samples, width, height, scheme, location, halo, bounds);
    allocation_group = 0; accounted(); return model;
}
static GmElevationModel *standard(GmElevationSamples *samples) {
    return share(samples, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, (double[]){0, 1, 1, 0});
}
static GmElevationModelCompare *comparison(GmElevationModel *a, GmElevationModel *b) {
    allocation_group = 1;
    GmElevationModelCompare *result = gm_elevation_model_compare_create(a, b);
    allocation_group = 0; accounted(); return result;
}
static GmElevationModel *copied(const uint32_t *words, const uint8_t *mask) {
    allocation_group = 1;
    GmElevationModel *model = gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, (double[]){0, 1, 1, 0});
    allocation_group = 0; assert(model);
    memcpy(gm_elevation_model_input_values(model), words, 16);
    memcpy(gm_elevation_model_input_mask(model), mask, 4);
    assert(gm_elevation_model_step(model, 1) == 0);
    assert(gm_elevation_model_step(model, 3) == 1); accounted(); return model;
}
static void fast_equal(GmElevationModel *a, GmElevationModel *b) {
    double work = gm_elevation_model_observe(-1)[1];
    GmElevationModelCompare *c = comparison(a, b); assert(c);
    const double *info = gm_elevation_model_compare_info(c);
    assert(info[1] == 0 && info[2] == 1);
    double before[3]; memcpy(before, info, sizeof(before));
    assert(gm_elevation_model_compare_step(c, 0) == -4);
    assert(!memcmp(before, gm_elevation_model_compare_info(c), sizeof(before)));
    assert(gm_elevation_model_compare_step(c, 1) == 1);
    assert(gm_elevation_model_compare_info(c)[1] == 0);
    assert(gm_elevation_model_observe(-1)[1] == work);
    gm_elevation_model_compare_destroy(c); ++fast_comparisons; accounted();
}
static void lifecycle(void) {
    GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
    const float *values = gm_elevation_samples_values(samples);
    const uint8_t *mask = gm_elevation_samples_mask(samples);
    double memory[8]; memcpy(memory, gm_elevation_memory(), sizeof(memory));
    unsigned attempts = allocation_attempts;
    GmElevationModel *model = standard(samples); assert(model);
    assert(allocation_attempts == attempts + 1);
    assert(gm_elevation_model_values(model) == values && gm_elevation_model_mask(model) == mask);
    assert(gm_elevation_samples_info(samples)[7] == 2);
    assert(gm_elevation_memory()[4] == memory[4] && gm_elevation_memory()[6] == memory[6]);
    assert(gm_elevation_model_memory()[3] == 0);
    assert(gm_elevation_model_memory()[4] == sizeof(*model));
    assert(!gm_elevation_model_input_values(model) && !gm_elevation_model_input_mask(model));
    double info[19]; memcpy(info, gm_elevation_model_info(model), sizeof(info));
    assert(info[0] == 2 && info[1] == 2 && info[2] == 2 && info[3] == 2 && info[4] == 4);
    assert(info[12] == 4 && info[13] == 4 && info[14] == 42 && info[15] == 42);
    assert(info[16] == 1 && info[17] == 1 && info[18] == 20);
    for (unsigned i = 0; i < 3; ++i) {
        assert(gm_elevation_model_step(model, i ? UINT32_MAX : 0) == (i ? 1 : -4));
        assert(!memcmp(info, gm_elevation_model_info(model), sizeof(info)));
    }
    assert(gm_elevation_model_retain(model) && gm_elevation_samples_info(samples)[7] == 2);
    gm_elevation_model_release(model); accounted();
    gm_elevation_samples_release(samples); accounted();
    assert(gm_elevation_model_values(model)[3] == 42 && gm_elevation_model_mask(model)[3] == 1);
    gm_elevation_model_release(model); empty();
}
static void metadata(void) {
    GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
    const double bounds[] = {0, 1, 1, 0};
    unsigned attempts = allocation_attempts;
    assert(!share(NULL, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    const uint32_t dimensions[][3] = {{0, 2, 0}, {2, 0, 0}, {1, 4, 0}, {4, 1, 0}, {3, 2, 0},
        {2, 3, 0}, {2, 2, 1}, {2, 2, 2}, {2, 2, 3}, {UINT32_MAX, 2, 0}, {1025, 1024, 0}, {1048576, 1, 2}};
    for (unsigned i = 0; i < sizeof(dimensions) / sizeof(*dimensions); ++i)
        assert(!share(samples, dimensions[i][0], dimensions[i][1], GM_EQUIRECTANGULAR,
            GM_HEIGHT_NODES, dimensions[i][2], bounds));
    assert(!share(samples, 1, 4, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, bounds));
    assert(!share(samples, 2, 2, 99, GM_HEIGHT_NODES, 0, bounds));
    assert(!share(samples, 2, 2, GM_EQUIRECTANGULAR, 99, 0, bounds));
    assert(!share(samples, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, NULL));
    const double invalid[][4] = {{NAN, 1, 1, 0}, {0, INFINITY, 1, 0}, {-181, 1, 0, 0},
        {180, 1, 181, 0}, {0, 1, 0, 0}, {0, 1, 361, 0}, {0, 0, 1, 0}, {0, 91, 1, 0}, {0, 1, 1, -91}};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i)
        assert(!share(samples, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, invalid[i]));
    assert(!share(samples, 2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0, (double[]){0, 86, 1, 0}));
    assert(allocation_attempts == attempts && gm_elevation_samples_info(samples)[7] == 1);
    GmElevationSamples *incomplete = gm_elevation_samples_build(2, 2); assert(incomplete);
    assert(!standard(incomplete) && incomplete->references == 1);
    gm_elevation_samples_release(incomplete); accounted();
    const double accepted[][4] = {{170, 85.0511287798066, 530, -85.0511287798066},
        {0, 1, 0x1p-1074, 0}, {0, 45.000000000000007, 1, 45}, {-0.0, 1, 1, -0.0}};
    for (unsigned scheme = 0; scheme < 2; ++scheme) for (unsigned i = 0; i < 4; ++i) {
        double local[4]; memcpy(local, accepted[i], sizeof(local));
        GmElevationModel *model = share(samples, 2, 2, (GmTilingScheme)scheme, GM_HEIGHT_NODES, 0, local);
        assert(model); local[0] = -17;
        assert(!memcmp(gm_elevation_model_info(model) + 8, accepted[i], sizeof(local)));
        gm_elevation_model_release(model); accounted();
    }
    gm_elevation_samples_release(samples); empty();
    samples = sample_fixture(NULL, NULL, 1, 1);
    GmElevationModel *one = share(samples, 1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, bounds);
    assert(one); gm_elevation_model_release(one); gm_elevation_samples_release(samples); empty();
}
static void payload(void) {
    const float values[] = {-0.0f, 42, 17, 0x1p-149f};
    const uint8_t mask[] = {1, 1, 0, 1};
    GmElevationSamples *samples = sample_fixture(values, mask, 2, 2);
    GmElevationModel *model = standard(samples); assert(model);
    const uint32_t expected[] = {0x80000000u, 0x42280000u, 0, 1};
    assert(!memcmp(gm_elevation_model_values(model), expected, sizeof(expected)));
    assert(!memcmp(gm_elevation_model_mask(model), mask, sizeof(mask)));
    const double *info = gm_elevation_model_info(model);
    assert(info[13] == 3 && info[14] == 0 && signbit(info[14]) && info[15] == 42);
    gm_elevation_model_release(model); gm_elevation_samples_release(samples); empty();
    samples = sample_fixture(values, (uint8_t[4]){0}, 2, 2);
    model = standard(samples); assert(model);
    info = gm_elevation_model_info(model);
    assert(info[13] == 0 && info[14] == 0 && !signbit(info[14]) && info[15] == 0 && !signbit(info[15]));
    for (unsigned i = 0; i < 4; ++i) assert(float_bits(gm_elevation_model_values(model)[i]) == 0);
    assert(!gm_elevation_normalize_bounds(0, 40, model));
    gm_elevation_model_release(model); gm_elevation_samples_release(samples); empty();
    /* This completed finite-offset fixture is wider than decoder height ranges.
       Sharing must not introduce terrain radius or drawing magnitude limits. */
    const float offsets[] = {-10000000, FLT_MAX, -FLT_MAX, 0};
    samples = sample_fixture(offsets, NULL, 2, 2);
    model = standard(samples); assert(model);
    assert(!memcmp(gm_elevation_model_values(model), offsets, sizeof(offsets)));
    assert(gm_elevation_model_info(model)[14] == -FLT_MAX && gm_elevation_model_info(model)[15] == FLT_MAX);
    gm_elevation_model_release(model); gm_elevation_samples_release(samples); empty();
    /* The independent array builder still preserves arbitrary missing bits. */
    const uint32_t words[] = {0x7fa00001u, 0xff800000u, 0x80000000u, 0x7f7fffffu};
    model = copied(words, (uint8_t[]){0, 0, 0, 1});
    assert(!memcmp(gm_elevation_model_values(model), words, sizeof(words)));
    assert(gm_elevation_model_info(model)[15] == FLT_MAX);
    gm_elevation_model_release(model); empty();
}
static void comparisons(void) {
    GmElevationSamples *a = sample_fixture((float[]){-0.0f, 42, 0, 17}, (uint8_t[]){1, 1, 0, 1}, 2, 2);
    GmElevationSamples *b = sample_fixture((float[]){-0.0f, 42, 0, 17}, (uint8_t[]){1, 1, 0, 1}, 2, 2);
    GmElevationModel *first = standard(a), *same = standard(a), *independent = standard(b);
    assert(first && same && independent); observe(1);
    fast_equal(first, first); fast_equal(first, same);
    assert(gm_elevation_samples_info(a)[7] == 3);
    GmElevationModel *zeros = share(a, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, (double[]){-0.0, 1, 1, -0.0});
    assert(zeros); fast_equal(first, zeros);
    GmElevationModel *different = share(a, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, (double[]){0, 1, 1, 0});
    assert(different);
    GmElevationModelCompare *c = comparison(first, different); assert(c);
    assert(gm_elevation_model_compare_info(c)[2] == 2 && gm_elevation_model_compare_info(c)[1] == 0);
    gm_elevation_model_compare_destroy(c);
    GmElevationModel *shifted = share(a, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, (double[]){1, 1, 2, 0});
    assert(shifted);
    c = comparison(first, shifted); assert(c);
    assert(gm_elevation_model_compare_info(c)[2] == 2 && gm_elevation_model_compare_info(c)[1] == 0);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(shifted);
    GmElevationSamples *changed_mask = sample_fixture((float[]){-0.0f, 42, 0, 17}, NULL, 2, 2);
    GmElevationModel *masked = standard(changed_mask); assert(masked);
    c = comparison(first, masked); assert(c && gm_elevation_model_compare_step(c, 4) == 2);
    assert(gm_elevation_model_compare_info(c)[1] == 3);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(masked);
    gm_elevation_samples_release(changed_mask);
    for (uint32_t budget = 1; budget <= 3; budget += 2) {
        c = comparison(first, independent); assert(c && gm_elevation_model_compare_info(c)[2] == 0);
        int status;
        do {
            double before = gm_elevation_model_compare_info(c)[1];
            status = gm_elevation_model_compare_step(c, budget);
            assert(gm_elevation_model_compare_info(c)[1] - before <= budget); accounted();
        } while (!status);
        assert(status == 1 && gm_elevation_model_compare_info(c)[1] == 4);
        gm_elevation_model_compare_destroy(c);
    }
    const uint32_t original[] = {0x80000000u, 0x42280000u, 0, 0x41880000u};
    GmElevationModel *legacy = copied(original, (uint8_t[]){1, 1, 0, 1});
    c = comparison(first, legacy); assert(c && gm_elevation_model_compare_step(c, 4) == 1);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(legacy);
    const uint32_t changed[][4] = {{0, 0x42280000u, 0, 0x41880000u}, {0x80000000u, 0x42280000u, 0x7fc00001u, 0x41880000u}};
    for (unsigned i = 0; i < 2; ++i) {
        legacy = copied(changed[i], (uint8_t[]){1, 1, 0, 1});
        c = comparison(first, legacy); assert(c && gm_elevation_model_compare_step(c, 4) == 2);
        assert(gm_elevation_model_compare_info(c)[1] == (i ? 3 : 1));
        gm_elevation_model_compare_destroy(c); gm_elevation_model_release(legacy);
    }
    gm_elevation_model_release(first); gm_elevation_model_release(same); gm_elevation_model_release(independent);
    gm_elevation_model_release(zeros); gm_elevation_model_release(different);
    gm_elevation_samples_release(a); gm_elevation_samples_release(b); empty();
}
static void lifetime(void) {
    GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
    GmElevationModel *first = standard(samples), *second = standard(samples); assert(first && second);
    assert(gm_elevation_samples_info(samples)[7] == 3);
    GmElevationModelCompare *c = comparison(first, second); assert(c);
    assert(gm_elevation_samples_info(samples)[7] == 3);
    assert(gm_elevation_model_retain(first));
    assert(gm_elevation_samples_info(samples)[7] == 3);
    gm_elevation_samples_release(samples);
    gm_elevation_model_release(first); gm_elevation_model_release(first); gm_elevation_model_release(second);
    accounted();
    assert(gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 2);
    assert(gm_elevation_model_compare_step(c, 1) == 1);
    gm_elevation_model_compare_destroy(c); empty();
    GmElevationSamples *other = sample_fixture(NULL, NULL, 2, 2);
    samples = sample_fixture(NULL, NULL, 2, 2);
    first = standard(samples); second = standard(other); c = comparison(first, second); assert(c);
    assert(gm_elevation_model_compare_step(c, 1) == 0);
    gm_elevation_model_release(first); gm_elevation_model_release(second);
    gm_elevation_samples_release(samples); gm_elevation_samples_release(other);
    gm_elevation_model_compare_destroy(c); empty();
}
static void allocation(void) {
    GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
    GmElevationModel *accepted = standard(samples); assert(accepted);
    size_t before[2] = {actual_live[0], actual_live[1]};
    allocation_failure = (int)allocation_attempts;
    assert(!standard(samples)); allocation_failure = -1; accounted();
    assert(actual_live[0] == before[0] && actual_live[1] == before[1]);
    assert(gm_elevation_samples_info(samples)[7] == 2 && gm_elevation_model_values(accepted)[0] == 42);
    GmElevationModel *retry = standard(samples); assert(retry);
    for (unsigned i = 0; i < 2; ++i) {
        double refs = gm_elevation_samples_info(samples)[7];
        allocation_failure = (int)allocation_attempts;
        assert(!comparison(accepted, i ? retry : accepted)); allocation_failure = -1;
        assert(gm_elevation_samples_info(samples)[7] == refs);
        assert(gm_elevation_model_info(accepted)[17] == 1 && gm_elevation_model_info(retry)[17] == 1);
        fast_equal(accepted, retry);
    }
    assert(rejected_allocations == 3);
    gm_elevation_model_release(retry); gm_elevation_model_release(accepted); gm_elevation_samples_release(samples); empty();
}
static void saturation(void) {
    GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
    samples->references = UINT32_MAX; samples->info[7] = UINT32_MAX;
    assert(!standard(samples) && samples->references == UINT32_MAX);
    samples->references = 1; samples->info[7] = 1;
    GmElevationModel *a = standard(samples), *b = standard(samples); assert(a && b);
    b->references = UINT32_MAX;
    assert(!gm_elevation_model_retain(b) && !comparison(a, b));
    assert(gm_elevation_model_info(a)[17] == 1 && b->references == UINT32_MAX);
    b->references = 1;
    a->references = UINT32_MAX - 1;
    assert(!comparison(a, a) && a->references == UINT32_MAX - 1);
    a->references = 1;
    assert(gm_elevation_samples_info(samples)[7] == 3);
    gm_elevation_model_release(a); gm_elevation_model_release(b); gm_elevation_samples_release(samples); empty();
}
static void observation(void) {
    for (int enabled = 0; enabled <= 1; ++enabled) {
        observe(enabled);
        GmElevationSamples *samples = sample_fixture(NULL, NULL, 2, 2);
        double before[6]; memcpy(before, gm_elevation_model_observe(-1), sizeof(before));
        GmElevationModel *a = standard(samples), *b = standard(samples); assert(a && b);
        fast_equal(a, b);
        unsigned attempts = allocation_attempts;
        for (unsigned i = 0; i < 5; ++i) {
            assert(gm_elevation_model_step(a, 17) == 1);
            assert(gm_elevation_model_info(a)[12] == 4);
            assert(gm_elevation_model_values(a)[2] == 42 && gm_elevation_model_mask(a)[2] == 1);
            assert(!gm_elevation_model_input_values(a) && !gm_elevation_model_input_mask(a));
        }
        assert(allocation_attempts == attempts);
        gm_elevation_model_release(a); gm_elevation_model_release(b); gm_elevation_samples_release(samples); empty();
        const double *work = gm_elevation_model_observe(-1);
        assert(work[0] == before[0] && work[1] == before[1]);
        if (!enabled) assert(!memcmp(work, before, sizeof(before)));
        else assert(work[2] == before[2] + 2 && work[3] == before[3] + 3);
    }
}
static void limits(void) {
    for (uint32_t halo = 0; halo <= 2; ++halo) {
        GmElevationSamples *samples = gm_elevation_samples_build_grid(1024, 1024, halo); assert(samples);
        uint32_t count = (1024 + 2 * halo) * (1024 + 2 * halo);
        for (uint32_t i = 0; i < count; ++i)
            gm_elevation_samples_put(samples, i, i % 5 ? 42 : -0.0f, i % 3 != 0);
        gm_elevation_samples_finish(samples); accounted();
        double payload = gm_elevation_memory()[4];
        unsigned attempts = allocation_attempts;
        GmElevationModel *a = share(samples, 1024, 1024, GM_WEB_MERCATOR, GM_HEIGHT_CELL_CENTERS,
            halo, (double[]){170, 85.0511287798066, 530, -85.0511287798066});
        assert(a && allocation_attempts == attempts + 1);
        assert(gm_elevation_model_info(a)[4] == count && gm_elevation_model_info(a)[12] == count);
        assert(gm_elevation_model_info(a)[18] == (double)count * 5);
        assert(gm_elevation_model_values(a) == gm_elevation_samples_values(samples));
        assert(gm_elevation_model_memory()[3] == 0 && gm_elevation_memory()[4] == payload);
        GmElevationModel *b = share(samples, 1024, 1024, GM_WEB_MERCATOR, GM_HEIGHT_CELL_CENTERS,
            halo, (double[]){170, 85.0511287798066, 530, -85.0511287798066});
        assert(b); fast_equal(a, b);
        gm_elevation_samples_release(samples);
        assert(gm_elevation_model_mask(a)[count - 1] == ((count - 1) % 3 != 0));
        assert(gm_elevation_model_values(a)[count - 1] == (((count - 1) % 3 && (count - 1) % 5) ? 42 : 0));
        gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    }
    assert(!gm_elevation_samples_build(1028, 1028)); empty();
}
static void normalization(void) {
    for (unsigned cancelled = 0; cancelled <= 1; ++cancelled) {
        GmElevationSamples *raw = sample_fixture((float[]){10, 20, 0, 40}, (uint8_t[]){1, 1, 0, 1}, 2, 2);
        GmElevationSamples *offsets = sample_fixture((float[]){1, 2, 3, 4}, NULL, 2, 2);
        GmElevationModel *model = standard(offsets); assert(model);
        GmElevationNormalize *job = gm_elevation_normalize_grid_create(raw, 2, 2,
            GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, (double[]){0, 1, 1, 0}, 0, 40, model);
        assert(job); accounted();
        gm_elevation_samples_release(raw); gm_elevation_samples_release(offsets);
        gm_elevation_model_release(model); accounted();
        assert(gm_elevation_normalize_step(job, 1) == 0); accounted();
        if (cancelled) {
            gm_elevation_normalize_destroy(job); empty(); continue;
        }
        int status;
        do {
            const double *info = gm_elevation_normalize_info(job);
            double before = info[3] + info[4];
            status = gm_elevation_normalize_step(job, 3);
            info = gm_elevation_normalize_info(job);
            assert(info[3] + info[4] - before <= 3); accounted();
        } while (!status);
        assert(status == 1 && gm_elevation_model_memory()[0] == 0);
        assert(gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 1);
        GmElevationSamples *result = gm_elevation_normalize_take(job); assert(result);
        gm_elevation_normalize_destroy(job); accounted();
        const float expected[] = {11, 22, 0, 44};
        assert(!memcmp(gm_elevation_samples_values(result), expected, sizeof(expected)));
        assert(!memcmp(gm_elevation_samples_mask(result), (uint8_t[]){1, 1, 0, 1}, 4));
        gm_elevation_samples_release(result); empty();
    }
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "observation")) observation();
    else {
        observe(1);
        if (!strcmp(argv[1], "lifecycle")) lifecycle();
        else if (!strcmp(argv[1], "metadata")) metadata();
        else if (!strcmp(argv[1], "payload")) payload();
        else if (!strcmp(argv[1], "comparison")) comparisons();
        else if (!strcmp(argv[1], "lifetime")) lifetime();
        else if (!strcmp(argv[1], "allocation")) allocation();
        else if (!strcmp(argv[1], "saturation")) saturation();
        else if (!strcmp(argv[1], "limits")) limits();
        else if (!strcmp(argv[1], "normalization")) normalization();
        else assert(0);
    }
    empty();
    printf("{\"scenario\":\"%s\",\"currentBytes\":0,\"accountingChecks\":%u,\"rejections\":%u,\"fastComparisons\":%u,\"samplePeakBytes\":%zu,\"modelPeakBytes\":%zu}\n",
        argv[1], accounting_checks, rejected_allocations, fast_comparisons, (size_t)actual_peak[0], (size_t)actual_peak[1]);
    return 0;
}
