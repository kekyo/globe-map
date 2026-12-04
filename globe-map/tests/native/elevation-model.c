#include "elevation-model.h"
/* Private inclusion is limited to reference-saturation and size accounting;
   all semantic cases use the same public API as the WASM wrapper. */
#include "../../native/elevation-model.c"
#include <assert.h>
#include <float.h>
#include <stdio.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[64];
/* Linker wrappers can change these outside the compiler's malloc model. */
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
static unsigned actual_failures, accounting_checks;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; ++actual_failures; return NULL; }
    void *pointer = __real_malloc(bytes); if (!pointer) return NULL;
    for (unsigned i = 0; i < 64; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 64; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes; allocations[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
static uint32_t bits(float value) { uint32_t result; memcpy(&result, &value, 4); return result; }
static void accounted(void) {
    const double *m = gm_elevation_model_memory();
    assert(m[3] + m[4] == m[5] && m[5] == (double)live_bytes);
    ++accounting_checks;
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 6; ++i) assert(gm_elevation_model_memory()[i] == 0);
}
static GmElevationModel *input(const float *values, const uint8_t *mask, uint32_t count) {
    GmElevationModel *m = gm_elevation_model_create(count, 1, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, 0, (double[]){170, 10, 190, -10});
    if (m) {
        memcpy(gm_elevation_model_input_values(m), values, (size_t)count * 4);
        memcpy(gm_elevation_model_input_mask(m), mask, count); accounted();
    }
    return m;
}
static int finish(GmElevationModel *m, uint32_t budget) {
    int status;
    do {
        double before = gm_elevation_model_info(m)[12];
        status = gm_elevation_model_step(m, budget);
        double after = gm_elevation_model_info(m)[12];
        assert(after - before <= budget && (status || after > before)); accounted();
    } while (!status);
    assert(gm_elevation_model_step(m, budget) == status);
    return status;
}
static GmElevationModel *complete(const float *values, const uint8_t *mask, uint32_t count) {
    GmElevationModel *m = input(values, mask, count); assert(m && finish(m, 2) == 1); return m;
}
static int compare_finish(GmElevationModelCompare *c, uint32_t budget) {
    int status;
    do {
        double before = gm_elevation_model_compare_info(c)[1];
        status = gm_elevation_model_compare_step(c, budget);
        double after = gm_elevation_model_compare_info(c)[1];
        assert(after - before <= budget && (status || after > before)); accounted();
    } while (!status);
    assert(gm_elevation_model_compare_step(c, budget) == status); return status;
}
static void lifecycle(void) {
    GmElevationModel *m = input((float[]){-10000000, 42, -0.0f}, (uint8_t[]){1, 1, 1}, 3); assert(m);
    assert(!gm_elevation_model_values(m) && !gm_elevation_model_mask(m) && !gm_elevation_model_retain(m));
    double before[19]; memcpy(before, gm_elevation_model_info(m), sizeof(before));
    assert(gm_elevation_model_step(m, 0) == -4 && !memcmp(before, gm_elevation_model_info(m), sizeof(before)));
    assert(gm_elevation_model_input_values(m) && gm_elevation_model_input_mask(m));
    assert(gm_elevation_model_step(m, 1) == 0 && !gm_elevation_model_input_values(m) && !gm_elevation_model_input_mask(m));
    assert(!gm_elevation_model_values(m) && finish(m, 1) == 1);
    const double *info = gm_elevation_model_info(m);
    assert(info[0] == 3 && info[1] == 1 && info[2] == 3 && info[3] == 1 && info[4] == 3);
    assert(info[5] == GM_EQUIRECTANGULAR && info[6] == GM_HEIGHT_CELL_CENTERS && info[7] == 0);
    assert(info[8] == 170 && info[9] == 10 && info[10] == 190 && info[11] == -10);
    assert(info[12] == 3 && info[13] == 3 && info[14] == -10000000 && info[15] == 42 && info[16] == 1 && info[17] == 1 && info[18] == 15);
    assert(bits(gm_elevation_model_values(m)[2]) == 0x80000000u);
    int count = attempts; assert(gm_elevation_model_retain(m) && gm_elevation_model_info(m)[17] == 2 && attempts == count);
    gm_elevation_model_release(m); assert(gm_elevation_model_values(m)[0] == -10000000);
    gm_elevation_model_release(m); empty();
    assert(!gm_elevation_model_info(NULL) && !gm_elevation_model_values(NULL) && !gm_elevation_model_mask(NULL));
    assert(!gm_elevation_model_input_values(NULL) && !gm_elevation_model_input_mask(NULL) && !gm_elevation_model_retain(NULL));
    assert(gm_elevation_model_step(NULL, 1) == -4 && !gm_elevation_model_compare_create(NULL, NULL));
    assert(!gm_elevation_model_compare_info(NULL) && gm_elevation_model_compare_step(NULL, 1) == -4);
    gm_elevation_model_release(NULL); gm_elevation_model_compare_destroy(NULL); empty();
}
static void metadata(void) {
    const double bounds[] = {-180, 90, 180, -90};
    int before = attempts;
    assert(!gm_elevation_model_create(0, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(2, 0, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(1, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(2, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(UINT32_MAX, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(1025, 1024, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(1048576, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 2, bounds));
    assert(!gm_elevation_model_create(2, 2, 99, GM_HEIGHT_NODES, 0, bounds));
    assert(!gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, 99, 0, bounds));
    assert(!gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 3, bounds));
    assert(!gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, NULL));
    const double invalid[][4] = {{-181, 1, 0, 0}, {180, 1, 181, 0}, {0, 1, 0, 0}, {-180, 1, 181, 0}, {0, 0, 1, 0}, {0, -1, 1, 0}, {0, 91, 1, 0}, {0, 1, 1, -91}, {NAN, 1, 1, 0}, {0, INFINITY, 1, 0}, {0, 1, INFINITY, 0}, {0, 1, 1, -INFINITY}};
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(*invalid); ++i)
        assert(!gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, invalid[i]));
    assert(!gm_elevation_model_create(2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 0, bounds));
    assert(attempts == before); empty();
    const double thin[][4] = {{0, 1, 0x1p-1074, 0}, {0, 0x1p-1074, 1, 0}, {0, 45.000000000000007, 1, 45}};
    for (unsigned scheme = 0; scheme < 2; ++scheme) for (unsigned i = 0; i < 3; ++i) {
        GmElevationModel *m = gm_elevation_model_create(2, 2, (GmTilingScheme)scheme, GM_HEIGHT_NODES, 0, thin[i]);
        assert(m); gm_elevation_model_release(m); empty();
    }
    double original[] = {170, 85.0511287798066, 530, -85.0511287798066};
    GmElevationModel *m = gm_elevation_model_create(2, 2, GM_WEB_MERCATOR, GM_HEIGHT_NODES, 1, original); assert(m);
    original[0] = 0; assert(gm_elevation_model_info(m)[8] == 170);
    gm_elevation_model_release(m); empty();
}
static void payload(void) {
    const uint32_t words[] = {0x7fc00001, 0x7fa00001, 0xffc12345, 0x80000000, 0, 0x7f800000, 0xff800000, 0xcb189680, 0x7f7fffff};
    float values[9]; memcpy(values, words, sizeof(values));
    const uint8_t mask[] = {0, 0, 0, 0, 0, 0, 0, 1, 1};
    GmElevationModel *m = complete(values, mask, 9);
    assert(!memcmp(gm_elevation_model_values(m), words, sizeof(words)));
    assert(!memcmp(gm_elevation_model_mask(m), mask, sizeof(mask)));
    assert(gm_elevation_model_info(m)[13] == 2 && gm_elevation_model_info(m)[14] == -10000000);
    assert(gm_elevation_model_info(m)[15] == FLT_MAX);
    gm_elevation_model_release(m); empty();
    m = complete(values, (uint8_t[9]){0}, 9);
    assert(gm_elevation_model_info(m)[13] == 0 && gm_elevation_model_info(m)[14] == 0 && !signbit(gm_elevation_model_info(m)[14]));
    assert(gm_elevation_model_info(m)[15] == 0 && !signbit(gm_elevation_model_info(m)[15]));
    gm_elevation_model_release(m); empty();
    for (unsigned order = 0; order < 2; ++order) {
        float zeros[] = {order ? -0.0f : 0.0f, order ? 0.0f : -0.0f};
        m = complete(zeros, (uint8_t[]){1, 1}, 2);
        assert(signbit(gm_elevation_model_info(m)[14]) && !signbit(gm_elevation_model_info(m)[15]));
        gm_elevation_model_release(m); empty();
    }
    for (unsigned i = 0; i < 7; ++i) {
        m = input((float[]){1, i < 5 ? values[i < 3 ? i : i + 2] : 42}, (uint8_t[]){1, i < 5 ? 1 : i == 5 ? 2 : 255}, 2);
        assert(m && finish(m, 1) == -1 && !gm_elevation_model_values(m) && !gm_elevation_model_mask(m));
        assert(!gm_elevation_model_retain(m) && !gm_elevation_model_input_values(m));
        gm_elevation_model_release(m); empty();
    }
}
static void budgets(void) {
    for (uint32_t budget = 1; budget <= 11; ++budget) {
        const float values[] = {42, 0, -0.0f, -10000000, FLT_MAX, 7, NAN};
        const uint8_t mask[] = {1, 1, 1, 1, 1, 0, 0};
        GmElevationModel *a = input(values, mask, 7), *b = input(values, mask, 7); assert(a && b);
        int before = attempts; fail_at = before;
        assert(finish(a, budget) == 1 && finish(b, budget) == 1 && attempts == before);
        fail_at = -1;
        GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c);
        before = attempts; fail_at = before;
        assert(compare_finish(c, budget) == 1 && gm_elevation_model_compare_info(c)[1] == 7 && attempts == before);
        fail_at = -1;
        gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    }
}
static void comparison(void) {
    GmElevationModel *a = complete((float[]){1, 2, 3}, (uint8_t[]){1, 1, 1}, 3);
    GmElevationModel *b = complete((float[]){1, 2, 4}, (uint8_t[]){1, 1, 1}, 3);
    GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c);
    assert(gm_elevation_model_info(a)[17] == 2 && gm_elevation_model_info(b)[17] == 2);
    double before[3]; memcpy(before, gm_elevation_model_compare_info(c), sizeof(before));
    assert(gm_elevation_model_compare_step(c, 0) == -4 && !memcmp(before, gm_elevation_model_compare_info(c), sizeof(before)));
    gm_elevation_model_release(a); gm_elevation_model_release(b);
    assert(gm_elevation_model_compare_step(c, 2) == 0);
    assert(compare_finish(c, 1) == 2 && gm_elevation_model_compare_info(c)[1] == 3);
    gm_elevation_model_compare_destroy(c); empty();
    a = complete((float[]){42}, (uint8_t[]){1}, 1);
    c = gm_elevation_model_compare_create(a, a); assert(c);
    assert(gm_elevation_model_info(a)[17] == 3 && gm_elevation_model_compare_info(c)[2] == 1 && gm_elevation_model_compare_info(c)[1] == 0);
    gm_elevation_model_release(a); assert(compare_finish(c, 1) == 1);
    gm_elevation_model_compare_destroy(c); empty();
    /* Each defining metadata field can distinguish two completed snapshots. */
    for (unsigned field = 0; field < 9; ++field) {
        double ab[] = {-0.0, 10, 20, -10}, bb[] = {0.0, 10, 20, -10};
        if (field >= 4 && field < 8) bb[field - 4] += .5;
        a = gm_elevation_model_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, ab);
        b = gm_elevation_model_create(field == 0 ? 3 : 2, field == 1 ? 3 : 2,
            field == 2 ? GM_WEB_MERCATOR : GM_EQUIRECTANGULAR,
            field == 3 ? GM_HEIGHT_CELL_CENTERS : GM_HEIGHT_NODES, field == 8 ? 1 : 0, bb);
        assert(a && b);
        uint32_t ac = (uint32_t)gm_elevation_model_info(a)[4], bc = (uint32_t)gm_elevation_model_info(b)[4];
        memset(gm_elevation_model_input_values(a), 0, ac * 4); memset(gm_elevation_model_input_mask(a), 0, ac);
        memset(gm_elevation_model_input_values(b), 0, bc * 4); memset(gm_elevation_model_input_mask(b), 0, bc);
        assert(finish(a, 1) == 1 && finish(b, 1) == 1);
        c = gm_elevation_model_compare_create(a, b); assert(c);
        assert(gm_elevation_model_compare_info(c)[2] == 2 && gm_elevation_model_compare_info(c)[1] == 0);
        gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    }
    a = gm_elevation_model_create(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, (double[]){-0.0, 1, 1, -0.0});
    b = gm_elevation_model_create(1, 1, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS, 0, (double[]){0, 1, 1, 0}); assert(a && b);
    *gm_elevation_model_input_values(a) = *gm_elevation_model_input_values(b) = 42;
    *gm_elevation_model_input_mask(a) = *gm_elevation_model_input_mask(b) = 1;
    assert(finish(a, 1) == 1 && finish(b, 1) == 1);
    c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 1);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
}
static void equality(void) {
    const uint32_t words[] = {0, 0x80000000, 0x7fc00001, 0x7fa00002, 0xffcabcde, 0x7f800000, 0xff800000, 0x3f800000};
    for (unsigned i = 0; i < 8; ++i) for (unsigned j = 0; j < 8; ++j) for (unsigned valid = 0; valid < 2; ++valid) {
        float av, bv; memcpy(&av, words + i, 4); memcpy(&bv, words + j, 4);
        if (valid && (!isfinite(av) || !isfinite(bv))) continue;
        GmElevationModel *a = complete(&av, (uint8_t[]){valid}, 1), *b = complete(&bv, (uint8_t[]){valid}, 1);
        GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c);
        int equal = (isnan(av) && isnan(bv)) || (av == bv && (av != 0 || !!signbit(av) == !!signbit(bv)));
        assert(compare_finish(c, 1) == (equal ? 1 : 2));
        assert(!memcmp(gm_elevation_model_values(a), words + i, 4) && !memcmp(gm_elevation_model_values(b), words + j, 4));
        gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    }
    GmElevationModel *a = complete((float[]){42}, (uint8_t[]){0}, 1), *b = complete((float[]){42}, (uint8_t[]){1}, 1);
    GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 2);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
}
static void cancellation(void) {
    for (unsigned stop = 0; stop <= 4; ++stop) {
        GmElevationModel *m = input((float[]){42, -0.0f, 0, -10000000}, (uint8_t[]){1, 1, 0, 1}, 4); assert(m);
        for (unsigned i = 0; i < stop; ++i) gm_elevation_model_step(m, 1);
        gm_elevation_model_release(m); empty();
    }
    for (unsigned stop = 0; stop <= 4; ++stop) {
        GmElevationModel *a = complete((float[]){42, -0.0f, NAN, 0}, (uint8_t[]){1, 1, 0, 0}, 4);
        GmElevationModel *b = complete((float[]){42, -0.0f, NAN, 0}, (uint8_t[]){1, 1, 0, 0}, 4);
        size_t baseline = live_bytes;
        GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c);
        for (unsigned i = 0; i < stop; ++i) gm_elevation_model_compare_step(c, 1);
        gm_elevation_model_compare_destroy(c);
        assert(live_bytes == baseline && gm_elevation_model_info(a)[17] == 1 && gm_elevation_model_info(b)[17] == 1);
        assert(gm_elevation_model_values(a)[0] == 42 && bits(gm_elevation_model_values(b)[1]) == 0x80000000u);
        gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    }
}
static void allocation(void) {
    gm_elevation_model_observe(1);
    for (int rejected = 0; rejected < 3; ++rejected) {
        GmElevationModel *old = complete((float[]){42}, (uint8_t[]){1}, 1);
        size_t baseline = live_bytes; failures = 0; fail_at = attempts + rejected;
        gm_elevation_model_reset_peaks(); peak_bytes = live_bytes;
        assert(!input((float[]){7}, (uint8_t[]){1}, 1));
        assert(failures == 1 && live_bytes == baseline && gm_elevation_model_info(old)[17] == 1 && gm_elevation_model_values(old)[0] == 42);
        assert(gm_elevation_model_memory()[6] == (double)peak_bytes);
        accounted(); fail_at = -1;
        GmElevationModel *retry = complete((float[]){7}, (uint8_t[]){1}, 1);
        gm_elevation_model_release(retry); gm_elevation_model_release(old); empty();
    }
    for (unsigned same = 0; same < 2; ++same) {
        GmElevationModel *a = complete((float[]){42}, (uint8_t[]){1}, 1);
        GmElevationModel *b = same ? a : complete((float[]){42}, (uint8_t[]){1}, 1);
        size_t baseline = live_bytes; failures = 0; fail_at = attempts;
        gm_elevation_model_reset_peaks(); peak_bytes = live_bytes;
        assert(!gm_elevation_model_compare_create(a, b));
        assert(failures == 1 && live_bytes == baseline && gm_elevation_model_info(a)[17] == 1 && gm_elevation_model_info(b)[17] == 1);
        assert(gm_elevation_model_memory()[6] == (double)peak_bytes);
        accounted(); fail_at = -1;
        GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 1);
        gm_elevation_model_compare_destroy(c); if (!same) gm_elevation_model_release(b); gm_elevation_model_release(a); empty();
    }
    assert(actual_failures == 5);
}
static void saturation(void) {
    GmElevationModel *unfinished = input((float[]){42}, (uint8_t[]){1}, 1); assert(unfinished);
    GmElevationModel *a = complete((float[]){42}, (uint8_t[]){1}, 1), *b = complete((float[]){42}, (uint8_t[]){1}, 1);
    int before = attempts;
    assert(!gm_elevation_model_compare_create(unfinished, a) && !gm_elevation_model_compare_create(a, unfinished));
    a->references = UINT32_MAX;
    assert(!gm_elevation_model_retain(a) && !gm_elevation_model_compare_create(a, b));
    a->references = 1; b->references = UINT32_MAX;
    assert(!gm_elevation_model_compare_create(a, b) && a->references == 1 && b->references == UINT32_MAX);
    b->references = 1; a->references = UINT32_MAX - 1;
    assert(!gm_elevation_model_compare_create(a, a) && a->references == UINT32_MAX - 1);
    a->references = 1; assert(attempts == before);
    GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 1);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(unfinished); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
}
static void accounting(void) {
    double before[6]; memcpy(before, gm_elevation_model_observe(0), sizeof(before)); gm_elevation_model_reset_peaks();
    GmElevationModel *a = complete((float[]){42, -0.0f}, (uint8_t[]){1, 1}, 2);
    GmElevationModel *b = complete((float[]){42, -0.0f}, (uint8_t[]){1, 1}, 2);
    GmElevationModelCompare *c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 1);
    assert(!memcmp(before, gm_elevation_model_observe(-1), sizeof(before)) && gm_elevation_model_memory()[6] == 0);
    gm_elevation_model_observe(1); assert(gm_elevation_model_memory()[6] == (double)live_bytes);
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    gm_elevation_model_reset_peaks(); peak_bytes = 0; memcpy(before, gm_elevation_model_observe(-1), sizeof(before));
    int allocation_before = attempts;
    a = complete((float[]){42, -0.0f, NAN}, (uint8_t[]){1, 1, 0}, 3);
    b = complete((float[]){42, -0.0f, NAN}, (uint8_t[]){1, 1, 0}, 3);
    c = gm_elevation_model_compare_create(a, b); assert(c && compare_finish(c, 1) == 1);
    const double *memory = gm_elevation_model_memory();
    assert(memory[0] == 2 && memory[1] == 4 && memory[2] == 1 && memory[3] == 30);
    assert(memory[4] == 2 * sizeof(GmElevationModel) + sizeof(GmElevationModelCompare));
    assert(memory[6] == (double)peak_bytes); accounted();
    const double *work = gm_elevation_model_observe(-1);
    assert(work[0] - before[0] == 6 && work[1] - before[1] == 3 && work[2] - before[2] == 2);
    assert(work[3] - before[3] == attempts - allocation_before && work[4] - before[4] == 2);
    double captured[6]; memcpy(captured, work, sizeof(captured)); int count = attempts;
    gm_elevation_model_info(a); gm_elevation_model_values(a); gm_elevation_model_mask(a); gm_elevation_model_compare_info(c);
    gm_elevation_model_input_values(a); gm_elevation_model_input_mask(a); gm_elevation_model_memory();
    gm_elevation_model_observe(1); gm_elevation_model_reset_peaks();
    assert(attempts == count && !memcmp(captured, gm_elevation_model_observe(-1), sizeof(captured)));
    assert(gm_elevation_model_step(a, 1) == 1 && gm_elevation_model_compare_step(c, 1) == 1);
    assert(!memcmp(captured, gm_elevation_model_observe(-1), sizeof(captured)));
    gm_elevation_model_compare_destroy(c); gm_elevation_model_release(a); gm_elevation_model_release(b); empty();
    assert(gm_elevation_model_memory()[6] == (double)peak_bytes);
    gm_elevation_model_observe(1);
    assert(gm_elevation_model_memory()[6] == (double)peak_bytes);
    memcpy(captured, gm_elevation_model_observe(0), sizeof(captured));
    gm_elevation_model_reset_peaks();
    a = complete((float[]){42}, (uint8_t[]){1}, 1);
    assert(!memcmp(captured, gm_elevation_model_observe(-1), sizeof(captured)));
    assert(gm_elevation_model_memory()[5] > 0 && gm_elevation_model_memory()[6] == 0);
    gm_elevation_model_observe(1);
    assert(gm_elevation_model_memory()[6] == (double)live_bytes);
    gm_elevation_model_release(a); empty();
}
static void limits(void) {
    GmElevationModel *a = gm_elevation_model_create(1024, 1024, GM_WEB_MERCATOR, GM_HEIGHT_CELL_CENTERS, 2,
        (double[]){170, 85.0511287798066, 190, -85.0511287798066}); assert(a);
    const double *info = gm_elevation_model_info(a);
    assert(info[2] == 1028 && info[3] == 1028 && info[4] == 1056784 && info[18] == 5283920);
    float *values = gm_elevation_model_input_values(a); uint8_t *mask = gm_elevation_model_input_mask(a);
    for (uint32_t i = 0; i < 1056784; ++i) { values[i] = i % 2 ? -10000000 : FLT_MAX; mask[i] = i % 13 != 0; }
    assert(gm_elevation_model_step(a, 17) == 0 && gm_elevation_model_info(a)[12] == 17);
    assert(finish(a, 16384) == 1);
    assert(gm_elevation_model_info(a)[14] == -10000000 && gm_elevation_model_info(a)[15] == FLT_MAX);
    gm_elevation_model_release(a); empty();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "metadata")) metadata();
    else if (!strcmp(argv[1], "payload")) payload();
    else if (!strcmp(argv[1], "budgets")) budgets();
    else if (!strcmp(argv[1], "comparison")) comparison();
    else if (!strcmp(argv[1], "equality")) equality();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "saturation")) saturation();
    else if (!strcmp(argv[1], "accounting")) accounting();
    else if (!strcmp(argv[1], "limits")) limits();
    else assert(0);
    empty();
    if (getenv("GM_MODEL_REPORT")) printf("{\"scenario\":\"%s\",\"actualFailures\":%u,\"accountingChecks\":%u,\"modelBytes\":%zu,\"comparisonBytes\":%zu,\"finalBytes\":%zu}\n", argv[1], actual_failures, accounting_checks, sizeof(GmElevationModel), sizeof(GmElevationModelCompare), (size_t)live_bytes);
    else puts("ok");
    return 0;
}
