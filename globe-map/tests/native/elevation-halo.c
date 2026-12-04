#include "elevation-halo.h"
#include "elevation-normalize.h"
/* Builder access creates validated fixtures and tests reference saturation;
   directional copying and public ownership use the normal halo API. */
#include "elevation-samples-internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[96];
/* The compiler's malloc model cannot see linker-wrapper side effects. */
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
static unsigned accounting_checks, injected_failures;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; ++injected_failures; return NULL; }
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
    const double *m = gm_elevation_memory();
    assert(m[3] + m[4] + m[5] == m[6] && m[6] == (double)live_bytes);
    ++accounting_checks;
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static uint32_t bits(float value) { uint32_t out; memcpy(&out, &value, 4); return out; }
static GmElevationSamples *raw(uint32_t width, uint32_t height, float base) {
    GmElevationSamples *s = gm_elevation_samples_build(width, height); assert(s);
    for (uint32_t i = 0; i < width * height; ++i) gm_elevation_samples_put(s, i, base + i, 1);
    gm_elevation_samples_finish(s); accounted(); return s;
}
static void finish(GmElevationHalo *job, uint32_t budget) {
    int status;
    int before_allocations = attempts;
    do {
        const double *p = gm_elevation_halo_info(job);
        double before = p[5] + p[6];
        status = gm_elevation_halo_step(job, budget);
        p = gm_elevation_halo_info(job);
        assert(p[5] + p[6] - before <= budget && p[5] + p[6] > before);
        assert(status == 0 || status == 1); accounted();
    } while (!status);
    assert(gm_elevation_halo_step(job, budget) == 1 && attempts == before_allocations);
}
static void lifecycle(void) {
    GmElevationSamples *s = raw(2, 2, 1), *slots[9] = {0}; slots[4] = s;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
    assert(gm_elevation_samples_info(s)[7] == 2);
    const double expected[] = {2, 2, 6, 6, 36, 0, 0, 0, 0};
    assert(!memcmp(gm_elevation_halo_info(job), expected, sizeof(expected)));
    assert(!gm_elevation_halo_take(job));
    int before = attempts;
    assert(gm_elevation_halo_step(job, 0) == -4);
    assert(!memcmp(gm_elevation_halo_info(job), expected, sizeof(expected)) && attempts == before);
    assert(gm_elevation_halo_step(job, 1) == 0); accounted();
    assert(gm_elevation_halo_info(job)[5] == 0 && gm_elevation_halo_info(job)[6] == 1);
    finish(job, 3);
    assert(gm_elevation_samples_info(s)[7] == 1);
    const double *p = gm_elevation_halo_info(job);
    assert(p[5] == 4 && p[6] == 32 && p[7] == 1 && p[8] == 0);
    GmElevationSamples *result = gm_elevation_halo_take(job); assert(result && result != s);
    assert(!gm_elevation_halo_take(job) && gm_elevation_halo_step(job, 1) == -4);
    assert(gm_elevation_halo_info(job)[8] == 1);
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(s);
    const float *values = gm_elevation_samples_values(result);
    assert(bits(values[0]) == bits(1.0f));
    for (unsigned y = 0; y < 6; ++y) for (unsigned x = 0; x < 6; ++x)
        assert(values[y * 6 + x] == 1 + (x >= 3) + 2 * (y >= 3));
    assert(gm_elevation_samples_info(result)[0] == 6 && gm_elevation_samples_info(result)[3] == 36);
    gm_elevation_samples_release(result); empty();
    assert(!gm_elevation_halo_create(NULL) && !gm_elevation_halo_info(NULL));
    assert(!gm_elevation_halo_take(NULL) && gm_elevation_halo_step(NULL, 1) == -4);
    gm_elevation_halo_destroy(NULL); empty();
}
static void directions(void) {
    GmElevationSamples *slots[9];
    for (unsigned k = 0; k < 9; ++k) slots[k] = raw(2, 2, 100 * k + 1);
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
    for (unsigned k = 0; k < 9; ++k) gm_elevation_samples_release(slots[k]);
    finish(job, 5);
    assert(gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 1);
    GmElevationSamples *result = gm_elevation_halo_take(job); assert(result);
    const float *v = gm_elevation_samples_values(result);
    for (unsigned y = 0; y < 6; ++y) for (unsigned x = 0; x < 6; ++x)
        assert(v[y * 6 + x] == 100 * ((y / 2) * 3 + x / 2) + 1 + 2 * (y % 2) + x % 2);
    assert(gm_elevation_samples_info(result)[4] == 1 && gm_elevation_samples_info(result)[5] == 804);
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(result); empty();
    for (unsigned k = 0; k < 9; ++k) slots[k] = raw(3, 4, 100 * k + 1);
    job = gm_elevation_halo_create(slots); assert(job); finish(job, 3);
    result = gm_elevation_halo_take(job); v = gm_elevation_samples_values(result);
    /* Non-square interiors distinguish the last two rows/columns from copying
       an entire neighboring tile, which a 2x2 fixture cannot distinguish. */
    const int expected[][3] = {
        {-2,-2,8}, {-1,-1,12}, {0,-2,107}, {2,-1,112}, {3,-2,207}, {4,-1,211},
        {-2,0,302}, {-1,3,312}, {0,0,401}, {2,3,412}, {3,0,501}, {4,3,511},
        {-2,4,602}, {-1,5,606}, {0,4,701}, {2,5,706}, {3,4,801}, {4,5,805}
    };
    for (unsigned i = 0; i < sizeof(expected) / sizeof(*expected); ++i)
        assert(v[(expected[i][1] + 2) * 7 + expected[i][0] + 2] == expected[i][2]);
    assert(gm_elevation_halo_info(job)[5] == 12 && gm_elevation_halo_info(job)[6] == 44);
    for (unsigned k = 0; k < 9; ++k) {
        assert(gm_elevation_samples_info(slots[k])[7] == 1);
        assert(gm_elevation_samples_values(slots[k])[11] == 100 * k + 12);
        gm_elevation_samples_release(slots[k]);
    }
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(result); empty();
}
static void fallback(void) {
    /* Each 2x2 output sector has these ordered choices. This table states
       directional precedence independently of the production coordinate loop. */
    const unsigned choices[9][4] = {{0,3,1,4}, {1,4,1,4}, {2,5,1,4},
        {3,3,4,4}, {4,4,4,4}, {5,5,4,4}, {6,3,7,4}, {7,4,7,4}, {8,5,7,4}};
    GmElevationSamples *inputs[9];
    for (unsigned k = 0; k < 9; ++k) inputs[k] = raw(2, 2, 100 * k + 1);
    for (unsigned mask = 0; mask < 256; ++mask) {
        GmElevationSamples *slots[9];
        for (unsigned k = 0, bit = 0; k < 9; ++k) {
            slots[k] = k == 4 ? inputs[k] : (mask & (1u << bit++)) ? inputs[k] : NULL;
        }
        GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job); finish(job, 7);
        GmElevationSamples *result = gm_elevation_halo_take(job);
        const float *v = gm_elevation_samples_values(result);
        for (unsigned y = 0; y < 6; ++y) for (unsigned x = 0; x < 6; ++x) {
            unsigned sector = (y / 2) * 3 + x / 2, selected = 4;
            for (unsigned rank = 0; rank < 4; ++rank) if (slots[choices[sector][rank]]) {
                selected = choices[sector][rank]; break;
            }
            unsigned sx = selected % 3 == 1 ? (x >= 3) : x % 2;
            unsigned sy = selected / 3 == 1 ? (y >= 3) : y % 2;
            assert(v[y * 6 + x] == 100 * selected + 1 + 2 * sy + sx);
        }
        gm_elevation_halo_destroy(job); gm_elevation_samples_release(result); accounted();
    }
    for (unsigned k = 0; k < 9; ++k) gm_elevation_samples_release(inputs[k]);
    empty();
}
static void zeros(void) {
    GmElevationSamples *s = gm_elevation_samples_build(2, 2); assert(s);
    gm_elevation_samples_put(s, 0, -0.0f, 1); gm_elevation_samples_put(s, 1, 0.0f, 1);
    gm_elevation_samples_put(s, 2, NAN, 0); gm_elevation_samples_put(s, 3, -1.0f, 1);
    gm_elevation_samples_finish(s);
    GmElevationSamples *missing = gm_elevation_samples_build(2, 2); assert(missing);
    for (unsigned i = 0; i < 4; ++i) gm_elevation_samples_put(missing, i, -0.0f, 0);
    gm_elevation_samples_finish(missing);
    GmElevationSamples *slots[9] = {missing, s, NULL, s, s, NULL, NULL, NULL, NULL};
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job); finish(job, 1);
    GmElevationSamples *result = gm_elevation_halo_take(job);
    const float *v = gm_elevation_samples_values(result);
    const uint8_t *valid = gm_elevation_samples_mask(result);
    assert(!valid[0] && !valid[1] && !valid[6] && !valid[7]);
    assert(bits(v[0]) == 0 && bits(v[14]) == 0x80000000u && valid[14] == 1);
    assert(bits(v[15]) == 0 && valid[15] == 1 && bits(v[20]) == 0 && !valid[20]);
    assert(v[21] == -1 && valid[21] && bits(gm_elevation_samples_values(s)[0]) == 0x80000000u);
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(result);
    gm_elevation_samples_release(s); gm_elevation_samples_release(missing); empty();
}
static void duplicates(void) {
    GmElevationSamples *s = raw(2, 2, 1), *slots[9];
    for (unsigned i = 0; i < 9; ++i) slots[i] = s;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
    assert(gm_elevation_samples_info(s)[7] == 10 && gm_elevation_memory()[1] == 2);
    finish(job, 5); assert(gm_elevation_samples_info(s)[7] == 1);
    GmElevationSamples *result = gm_elevation_halo_take(job);
    const float *v = gm_elevation_samples_values(result);
    for (unsigned y = 0; y < 6; ++y) for (unsigned x = 0; x < 6; ++x)
        assert(v[y * 6 + x] == 1 + 2 * (y % 2) + x % 2);
    gm_elevation_samples_release(result); gm_elevation_halo_destroy(job);
    /* At a pole only the horizontal neighbors remain. Their repeated pointer
       must retain its left/right meaning while rows clamp to the centre edge. */
    memset(slots, 0, sizeof(slots)); slots[3] = slots[4] = slots[5] = s;
    job = gm_elevation_halo_create(slots); assert(job); finish(job, 5);
    result = gm_elevation_halo_take(job); v = gm_elevation_samples_values(result);
    assert(v[0] == 1 && v[1] == 2 && v[30] == 3 && v[31] == 4);
    gm_elevation_samples_release(result); gm_elevation_halo_destroy(job);
    gm_elevation_samples_release(s); empty();
}
static void budgets(void) {
    GmElevationSamples *s = raw(3, 5, 1), *slots[9] = {0}; slots[4] = s;
    const uint32_t budgets[] = {1, 3, 5, 16, UINT32_MAX};
    for (unsigned k = 0; k < 5; ++k) {
        GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
        double saved[9]; memcpy(saved, gm_elevation_halo_info(job), sizeof(saved));
        assert(gm_elevation_halo_step(job, 0) == -4 && !memcmp(saved, gm_elevation_halo_info(job), sizeof(saved)));
        finish(job, budgets[k]);
        assert(gm_elevation_halo_info(job)[5] == 15 && gm_elevation_halo_info(job)[6] == 48);
        GmElevationSamples *result = gm_elevation_halo_take(job);
        const float *v = gm_elevation_samples_values(result);
        assert(v[0] == 1 && v[62] == 15 && v[16] == 1 && v[46] == 15);
        gm_elevation_samples_release(result); gm_elevation_halo_destroy(job); accounted();
    }
    gm_elevation_samples_release(s); empty();
}
static void metadata(void) {
    GmElevationSamples *s = raw(2, 2, 1), *wrong = raw(2, 3, 1);
    GmElevationSamples *incomplete = gm_elevation_samples_build(2, 2); assert(incomplete);
    GmElevationSamples *slots[9] = {0}; int before = attempts;
    assert(!gm_elevation_halo_create(slots));
    slots[4] = incomplete; assert(!gm_elevation_halo_create(slots));
    slots[4] = s; slots[8] = wrong; assert(!gm_elevation_halo_create(slots));
    slots[8] = incomplete; assert(!gm_elevation_halo_create(slots));
    assert(attempts == before && gm_elevation_samples_info(s)[7] == 1);
    gm_elevation_samples_release(wrong); gm_elevation_samples_release(incomplete);
    wrong = raw(1, 2, 1); slots[8] = NULL; slots[4] = wrong; before = attempts;
    assert(!gm_elevation_halo_create(slots) && attempts == before);
    gm_elevation_samples_release(wrong); gm_elevation_samples_release(s); empty();
}
static void cancellation(void) {
    GmElevationSamples *s = raw(3, 2, 1), *slots[9] = {0}; slots[4] = s;
    size_t original = live_bytes;
    const uint32_t progress[] = {0, 1, 16, 41, 42};
    for (unsigned k = 0; k < 5; ++k) {
        GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
        if (progress[k]) gm_elevation_halo_step(job, progress[k]);
        gm_elevation_halo_destroy(job); accounted();
        assert(live_bytes == original && gm_elevation_samples_info(s)[7] == 1);
        assert(gm_elevation_samples_values(s)[5] == 6);
    }
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
    gm_elevation_samples_release(s); finish(job, 3);
    GmElevationSamples *result = gm_elevation_halo_take(job);
    gm_elevation_halo_destroy(job); assert(gm_elevation_samples_values(result)[41] == 6);
    gm_elevation_samples_release(result); empty();
}
static void allocation(void) {
    GmElevationSamples *s = raw(2, 2, 42), *slots[9] = {0}; slots[4] = s;
    GmElevationHalo *old_job = gm_elevation_halo_create(slots); assert(old_job); finish(old_job, 7);
    GmElevationSamples *old = gm_elevation_halo_take(old_job); gm_elevation_halo_destroy(old_job);
    int before = attempts;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job);
    int sites = attempts - before; gm_elevation_halo_destroy(job); assert(sites == 4);
    size_t original = live_bytes;
    for (int k = 0; k < sites; ++k) {
        gm_elevation_observe(0); gm_elevation_observe(1); peak_bytes = live_bytes;
        fail_at = attempts + k; int denied = failures;
        assert(!gm_elevation_halo_create(slots)); fail_at = -1;
        assert(failures == denied + 1 && live_bytes == original);
        assert(gm_elevation_memory()[7] == (double)peak_bytes); accounted();
        assert(gm_elevation_samples_info(s)[7] == 1 && gm_elevation_samples_info(old)[7] == 1);
        assert(gm_elevation_samples_values(old)[0] == 42);
        job = gm_elevation_halo_create(slots); assert(job); finish(job, 3);
        gm_elevation_halo_destroy(job); accounted(); assert(live_bytes == original);
    }
    assert(injected_failures == 4);
    gm_elevation_samples_release(old); gm_elevation_samples_release(s); empty();
}
static void saturation(void) {
    GmElevationSamples *s = raw(2, 2, 1), *other = raw(2, 2, 11), *slots[9];
    for (unsigned i = 0; i < 9; ++i) slots[i] = s;
    size_t original = live_bytes;
    s->references = UINT32_MAX - 4; s->info[7] = s->references;
    assert(!gm_elevation_halo_create(slots)); accounted();
    assert(live_bytes == original && s->references == UINT32_MAX - 4);
    s->references = 1; s->info[7] = 1;
    slots[8] = other; other->references = UINT32_MAX; other->info[7] = UINT32_MAX;
    assert(!gm_elevation_halo_create(slots)); accounted();
    assert(live_bytes == original && s->references == 1 && other->references == UINT32_MAX);
    other->references = 1; other->info[7] = 1;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job); finish(job, 3);
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(s); gm_elevation_samples_release(other); empty();
}
static void limits(void) {
    int before = attempts;
    assert(!gm_elevation_samples_build(1028, 1028));
    assert(!gm_elevation_samples_build_grid(0, 2, 2));
    assert(!gm_elevation_samples_build_grid(2, 0, 2));
    assert(!gm_elevation_samples_build_grid(2, 2, 3));
    assert(!gm_elevation_samples_build_grid(UINT32_MAX, 2, 2));
    assert(!gm_elevation_samples_build_grid(1025, 1024, 0));
    assert(!gm_elevation_samples_build_grid(2, 524288, 2));
    assert(attempts == before);
    GmElevationSamples *skinny = raw(2, 524288, 0), *slots[9] = {0}; slots[4] = skinny; before = attempts;
    assert(!gm_elevation_halo_create(slots) && attempts == before);
    gm_elevation_samples_release(skinny);
    for (uint32_t halo = 0; halo <= 2; ++halo) {
        GmElevationSamples *built = gm_elevation_samples_build_grid(2, 3, halo); assert(built);
        assert(built->width == 2 + 2 * halo && built->height == 3 + 2 * halo);
        gm_elevation_samples_release(built); accounted();
    }
    GmElevationSamples *s = raw(1024, 1024, 0); slots[4] = s;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job); finish(job, 65537);
    const double *p = gm_elevation_halo_info(job);
    assert(p[0] == 1024 && p[1] == 1024 && p[2] == 1028 && p[3] == 1028);
    assert(p[4] == 1056784 && p[5] == 1048576 && p[6] == 8208);
    GmElevationSamples *result = gm_elevation_halo_take(job);
    assert(gm_elevation_samples_info(result)[6] == 5283920);
    assert(gm_elevation_samples_values(result)[0] == 0 && gm_elevation_samples_values(result)[1056783] == 1048575);
    gm_elevation_halo_destroy(job); gm_elevation_samples_release(s); gm_elevation_samples_release(result); empty();
}
static void normalize_limit(void) {
    int accepted = 0, outcomes[2] = {0};
    for (unsigned negative = 0; negative < 2; ++negative) {
        GmElevationSamples *s = gm_elevation_samples_build_grid(1024, 1024, 2); assert(s);
        for (uint32_t i = 0; i < s->count; ++i) gm_elevation_samples_put(s, i, negative ? -0.0f : 0.0f, 1);
        gm_elevation_samples_finish(s);
        int before = attempts;
        GmElevationNormalize *job = gm_elevation_normalize_create(s, -0.0, 0.0);
        if (job) {
            ++accepted;
            do outcomes[negative] = gm_elevation_normalize_step(job, 65537); while (!outcomes[negative]);
            gm_elevation_normalize_destroy(job);
        } else assert(attempts == before && gm_elevation_samples_info(s)[7] == 1);
        gm_elevation_samples_release(s); empty();
    }
    if (accepted) fprintf(stderr, "Oversized raw acceptance: +0 status %d, -0 status %d\n", outcomes[0], outcomes[1]);
    assert(accepted == 0);
}
static void observation(void) {
    double initial[8]; memcpy(initial, gm_elevation_observe(-1), sizeof(initial));
    GmElevationSamples *s = raw(2, 2, 1), *slots[9] = {0}; slots[4] = s;
    GmElevationHalo *job = gm_elevation_halo_create(slots); assert(job); finish(job, 3);
    GmElevationSamples *off_result = gm_elevation_halo_take(job); gm_elevation_halo_destroy(job);
    assert(!memcmp(initial, gm_elevation_observe(-1), sizeof(initial)));
    accounted(); gm_elevation_observe(1); peak_bytes = live_bytes;
    assert(gm_elevation_memory()[7] == (double)live_bytes);
    job = gm_elevation_halo_create(slots); assert(job);
    assert(gm_elevation_memory()[7] == (double)peak_bytes);
    int before = attempts; finish(job, 3);
    GmElevationSamples *on_result = gm_elevation_halo_take(job);
    assert(attempts == before && !memcmp(gm_elevation_samples_values(off_result), gm_elevation_samples_values(on_result), 36 * 4));
    assert(!memcmp(gm_elevation_samples_mask(off_result), gm_elevation_samples_mask(on_result), 36));
    const double *w = gm_elevation_observe(-1);
    assert(w[0] == initial[0] && w[1] == initial[1] && w[2] == initial[2] && w[3] == initial[3]);
    assert(w[4] == initial[4] + 1 && w[5] == initial[5] + 4 && w[6] == initial[6] + 1 && w[7] == initial[7] + 1);
    gm_elevation_halo_destroy(job);
    double peak = gm_elevation_memory()[7]; gm_elevation_observe(1); assert(gm_elevation_memory()[7] == peak);
    gm_elevation_reset_peaks(); assert(gm_elevation_memory()[7] == (double)live_bytes);
    memcpy(initial, gm_elevation_observe(0), sizeof(initial));
    gm_elevation_samples_release(on_result); gm_elevation_samples_release(off_result); gm_elevation_samples_release(s);
    assert(!memcmp(initial, gm_elevation_observe(-1), sizeof(initial))); empty();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "directions")) directions();
    else if (!strcmp(argv[1], "fallback")) fallback();
    else if (!strcmp(argv[1], "zeros")) zeros();
    else if (!strcmp(argv[1], "duplicates")) duplicates();
    else if (!strcmp(argv[1], "budgets")) budgets();
    else if (!strcmp(argv[1], "metadata")) metadata();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "saturation")) saturation();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "normalize")) normalize_limit();
    else if (!strcmp(argv[1], "observation")) observation();
    else assert(0);
    if (getenv("GM_HALO_REPORT"))
        printf("{\"scenario\":\"%s\",\"accountingChecks\":%u,\"allocationFailures\":%u,\"peakBytes\":%zu,\"finalBytes\":%zu}\n",
            argv[1], accounting_checks, injected_failures, (size_t)peak_bytes, (size_t)live_bytes);
    else puts("ok");
    return 0;
}
