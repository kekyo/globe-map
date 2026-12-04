#include "elevation-digest.h"
/* Private builder access supplies completed fixtures and reference saturation;
   all hashing and lifetime checks use the public digest API. */
#include "elevation-samples-internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes, physical_bytes; } Allocation;
static Allocation allocations[64];
/* Linker allocation wrappers update globals outside the compiler's malloc model. */
static volatile size_t live_bytes, peak_bytes, reject_size;
static volatile size_t physical_bytes, physical_peak_bytes;
static volatile unsigned attempts, failures;
static volatile int fail_at = -1;
static unsigned accounting_checks, synthetic_accounting_checks, step_calls, rejection_cases;
static int synthetic_request, synthetic_live;
static int observing;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    unsigned attempt = attempts++;
    if ((int)attempt == fail_at || (reject_size && bytes == reject_size)) {
        ++failures; return NULL;
    }
    /* Only the explicit metadata-length fixture substitutes one backing byte.
       Its requested-byte ledger is reported separately from physical storage. */
    size_t physical = synthetic_request && bytes == UINT32_MAX ? 1 : bytes;
    void *pointer = __real_malloc(physical); if (!pointer) return NULL;
    for (unsigned i = 0; i < 64; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes, physical}; live_bytes += bytes;
        physical_bytes += physical;
        if (physical != bytes) synthetic_live = 1;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        if (physical_bytes > physical_peak_bytes) physical_peak_bytes = physical_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_calloc(size_t count, size_t bytes) {
    (void)count; (void)bytes; assert(!"Unexpected calloc"); return NULL;
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    (void)pointer; (void)bytes; assert(!"Unexpected realloc"); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 64; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        physical_bytes -= allocations[i].physical_bytes;
        if (allocations[i].bytes != allocations[i].physical_bytes) synthetic_live = 0;
        allocations[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(!"Untracked free");
}
static void accounted(void) {
    const double *m = gm_elevation_memory();
    assert(m[3] + m[4] + m[5] == m[6] && m[6] == (double)live_bytes);
    assert(m[0] == 0);
    if (observing) assert(m[7] == (double)peak_bytes);
    if (synthetic_live) ++synthetic_accounting_checks;
    else { assert(live_bytes == physical_bytes); ++accounting_checks; }
}
static void observation(int enabled) {
    if (enabled && !observing) peak_bytes = live_bytes;
    gm_elevation_observe(enabled); observing = enabled; accounted();
}
static void empty(void) {
    accounted();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static GmElevationSamples *sample(uint32_t width, uint32_t height, unsigned halo) {
    GmElevationSamples *s = halo ? gm_elevation_samples_build_grid(width, height, halo) :
        gm_elevation_samples_build(width, height);
    assert(s);
    for (uint32_t i = 0; i < s->count; ++i)
        gm_elevation_samples_put(s, i, i % 5 ? 42.0f : -0.0f, i % 3 != 0);
    gm_elevation_samples_finish(s); accounted(); return s;
}
static void metadata(GmElevationDigest *job, uint32_t length) {
    uint8_t *input = gm_elevation_digest_input(job); assert(input);
    for (uint32_t i = 0; i < length; ++i) input[i] = (uint8_t)(i * 17u + 3u);
}
static int step(GmElevationDigest *job, uint32_t budget) {
    double before[8]; memcpy(before, gm_elevation_digest_info(job), sizeof(before));
    unsigned prior_attempts = attempts;
    int status = gm_elevation_digest_step(job, budget); ++step_calls;
    const double *p = gm_elevation_digest_info(job);
    assert(status == 0 || status == 1);
    assert(p[3] - before[3] <= budget && p[3] >= before[3]);
    if (!before[7]) assert(p[3] > before[3]);
    assert(p[3] <= p[2] && p[4] <= p[0] && p[5] <= 4 * p[1] && p[6] <= p[1]);
    double prefix = p[3] - p[4] - p[5] - p[6];
    assert(prefix >= 0 && prefix <= 4);
    if (p[4]) assert(prefix == 4);
    if (p[5]) assert(p[4] == p[0]);
    if (p[6]) assert(p[5] == p[1] * 4);
    assert(p[7] == status && attempts == prior_attempts);
    assert(!gm_elevation_digest_input(job));
    assert(!!gm_elevation_digest_result(job) == status);
    accounted(); return status;
}
static void finish(GmElevationDigest *job, uint32_t budget) {
    while (!step(job, budget)) {}
    double saved[8]; memcpy(saved, gm_elevation_digest_info(job), sizeof(saved));
    uint8_t digest[32]; memcpy(digest, gm_elevation_digest_result(job), sizeof(digest));
    assert(step(job, budget) == 1);
    assert(gm_elevation_digest_step(job, 0) == -4);
    assert(!memcmp(saved, gm_elevation_digest_info(job), sizeof(saved)));
    assert(!memcmp(digest, gm_elevation_digest_result(job), sizeof(digest)));
    assert(saved[3] == saved[2]);
}
static void hex(const uint8_t *digest) {
    for (unsigned i = 0; i < 32; ++i) printf("%02x", digest[i]);
}
static void lifecycle(void) {
    GmElevationSamples *s = sample(3, 1, 0);
    const float *v = gm_elevation_samples_values(s);
    const uint8_t *mask = gm_elevation_samples_mask(s);
    float saved_values[3]; memcpy(saved_values, v, sizeof(saved_values));
    uint8_t saved_mask[3]; memcpy(saved_mask, mask, sizeof(saved_mask));
    double base[8]; memcpy(base, gm_elevation_memory(), sizeof(base));
    GmElevationDigest *job = gm_elevation_digest_create(s, 5); assert(job);
    const double expected[8] = {5, 3, 24, 0, 0, 0, 0, 0};
    assert(!memcmp(expected, gm_elevation_digest_info(job), sizeof(expected)));
    assert(!gm_elevation_digest_result(job));
    assert(gm_elevation_samples_info(s)[7] == 2);
    assert(gm_elevation_memory()[1] == base[1] && gm_elevation_memory()[4] == base[4]);
    assert(gm_elevation_memory()[3] == base[3] + 5);
    metadata(job, 5); gm_elevation_samples_release(s);
    assert(gm_elevation_memory()[2] == 1); finish(job, 1);
    assert(!memcmp(saved_values, v, sizeof(saved_values)) && !memcmp(saved_mask, mask, sizeof(saved_mask)));
    assert(gm_elevation_samples_info(s)[7] == 1);
    gm_elevation_digest_destroy(job); empty();
}
static void invalid(void) {
    assert(!gm_elevation_digest_create(NULL, 0));
    assert(!gm_elevation_digest_input(NULL) && !gm_elevation_digest_info(NULL));
    assert(!gm_elevation_digest_result(NULL));
    assert(gm_elevation_digest_step(NULL, 1) == -4 && gm_elevation_digest_step(NULL, 0) == -4);
    gm_elevation_digest_destroy(NULL);
    GmElevationSamples *s = gm_elevation_samples_build(1, 1); assert(s);
    unsigned prior = attempts;
    assert(!gm_elevation_digest_create(s, 1) && attempts == prior);
    assert(s->references == 1); gm_elevation_samples_release(s); empty();
    s = sample(1, 1, 0); prior = attempts;
    GmElevationDigest *job = gm_elevation_digest_create(s, 0); assert(job);
    assert(attempts == prior + 1 && gm_elevation_memory()[3] == 0);
    uint8_t *input = gm_elevation_digest_input(job); assert(input);
    double before[8]; memcpy(before, gm_elevation_digest_info(job), sizeof(before));
    prior = attempts;
    assert(gm_elevation_digest_step(job, 0) == -4);
    assert(!memcmp(before, gm_elevation_digest_info(job), sizeof(before)));
    assert(gm_elevation_digest_input(job) == input && attempts == prior);
    finish(job, UINT32_MAX); gm_elevation_digest_destroy(job);
    assert(gm_elevation_samples_info(s)[7] == 1); gm_elevation_samples_release(s); empty();
}
static void budgets(void) {
    const uint32_t lengths[] = {0, 1, 55, 56, 63, 64, 65, 255};
    const uint32_t budgets[] = {1, 2, 3, 4, 5, 7, 31, 63, 64, 65, 4096, UINT32_MAX};
    GmElevationSamples *s = sample(7, 1, 0);
    for (unsigned i = 0; i < sizeof(lengths) / sizeof(*lengths); ++i) {
        uint8_t expected[32];
        for (unsigned j = 0; j < sizeof(budgets) / sizeof(*budgets); ++j) {
            GmElevationDigest *job = gm_elevation_digest_create(s, lengths[i]); assert(job);
            metadata(job, lengths[i]); finish(job, budgets[j]);
            if (!j) memcpy(expected, gm_elevation_digest_result(job), sizeof(expected));
            else assert(!memcmp(expected, gm_elevation_digest_result(job), sizeof(expected)));
            gm_elevation_digest_destroy(job); assert(gm_elevation_samples_info(s)[7] == 1);
        }
    }
    gm_elevation_samples_release(s); empty();
}
static void cancellation(void) {
    GmElevationSamples *s = sample(3, 1, 0);
    double baseline = gm_elevation_memory()[6];
    const uint32_t positions[] = {0, 1, 3, 4, 5, 8, 9, 10, 12, 20, 21, 22, 23, 24};
    for (unsigned i = 0; i < sizeof(positions) / sizeof(*positions); ++i) {
        GmElevationDigest *job = gm_elevation_digest_create(s, 5); assert(job); metadata(job, 5);
        if (positions[i]) step(job, positions[i]);
        gm_elevation_digest_destroy(job);
        assert(gm_elevation_memory()[6] == baseline && gm_elevation_samples_info(s)[7] == 1); accounted();
    }
    GmElevationDigest *a = gm_elevation_digest_create(s, 5), *b = gm_elevation_digest_create(s, 5);
    assert(a && b); metadata(a, 5); metadata(b, 5); gm_elevation_samples_release(s);
    step(a, 10); step(b, 5); gm_elevation_digest_destroy(a);
    assert(gm_elevation_memory()[2] == 1); finish(b, 1); gm_elevation_digest_destroy(b); empty();
}
static void allocation(void) {
    GmElevationSamples *s = gm_elevation_samples_build(1, 1); assert(s);
    gm_elevation_samples_put(s, 0, 42, 1); gm_elevation_samples_finish(s);
    double baseline[7]; memcpy(baseline, gm_elevation_memory(), sizeof(baseline));
    for (unsigned length = 0; length <= 17; length += 17) {
        unsigned prior = attempts;
        GmElevationDigest *accepted = gm_elevation_digest_create(s, length); assert(accepted);
        unsigned sites = attempts - prior; assert(sites == (length ? 2u : 1u));
        gm_elevation_digest_destroy(accepted);
        for (unsigned site = 0; site < sites; ++site) {
            fail_at = (int)(attempts + site); unsigned refused = failures;
            assert(!gm_elevation_digest_create(s, length)); fail_at = -1;
            assert(failures == refused + 1); ++rejection_cases;
            assert(!memcmp(baseline, gm_elevation_memory(), sizeof(baseline)));
            assert(gm_elevation_samples_info(s)[7] == 1 && gm_elevation_samples_values(s)[0] == 42);
            accounted();
            GmElevationDigest *retry = gm_elevation_digest_create(s, length); assert(retry);
            metadata(retry, length); finish(retry, 7); gm_elevation_digest_destroy(retry);
            assert(!memcmp(baseline, gm_elevation_memory(), sizeof(baseline))); accounted();
        }
    }
    /* Exercise the public uint32 length without trying to reserve four GiB. */
    reject_size = UINT32_MAX; unsigned refused = failures;
    assert(!gm_elevation_digest_create(s, UINT32_MAX)); reject_size = 0;
    if (SIZE_MAX > UINT32_MAX) assert(failures == refused + 1);
    ++rejection_cases;
    assert(!memcmp(baseline, gm_elevation_memory(), sizeof(baseline)));
    assert(gm_elevation_samples_values(s)[0] == 42 && gm_elevation_samples_info(s)[7] == 1);
    gm_elevation_samples_release(s); empty();
}
static void saturation(void) {
    GmElevationSamples *s = sample(1, 1, 0);
    /* A private fixture reaches ref saturation without allocating billions of leases. */
    s->references = UINT32_MAX; s->info[7] = UINT32_MAX;
    unsigned prior = attempts; double work[11]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    assert(!gm_elevation_digest_create(s, 5) && attempts == prior);
    assert(s->references == UINT32_MAX && s->info[7] == UINT32_MAX);
    assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)));
    s->references = 1; s->info[7] = 1;
    GmElevationDigest *job = gm_elevation_digest_create(s, 5); assert(job);
    metadata(job, 5); finish(job, 3); gm_elevation_digest_destroy(job);
    gm_elevation_samples_release(s); empty();
}
static void observation_case(void) {
    observation(0); gm_elevation_reset_peaks();
    GmElevationSamples *s = sample(3, 1, 0);
    double work[11]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    GmElevationDigest *a = gm_elevation_digest_create(s, 7); assert(a); metadata(a, 7); finish(a, 3);
    uint8_t expected[32]; memcpy(expected, gm_elevation_digest_result(a), sizeof(expected));
    gm_elevation_digest_destroy(a);
    assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)) && gm_elevation_memory()[7] == 0);
    observation(1); memcpy(work, gm_elevation_observe(-1), sizeof(work));
    GmElevationDigest *b = gm_elevation_digest_create(s, 7); assert(b); metadata(b, 7);
    double during[11]; memcpy(during, gm_elevation_observe(-1), sizeof(during));
    finish(b, 1); assert(!memcmp(expected, gm_elevation_digest_result(b), sizeof(expected)));
    assert(!memcmp(during, gm_elevation_observe(-1), sizeof(during)));
    gm_elevation_digest_destroy(b);
    const double *now = gm_elevation_observe(-1);
    for (unsigned i = 0; i < 11; ++i)
        assert(now[i] - work[i] == (i == 5 ? 2 : i == 6 || i == 7 ? 1 : 0));
    assert(gm_elevation_memory()[4] == 15 && gm_elevation_memory()[2] == 1);
    gm_elevation_reset_peaks(); peak_bytes = live_bytes; accounted();
    gm_elevation_samples_release(s); empty();
}
static void limits(void) {
    printf("{\"scenario\":\"limits\",\"digests\":[");
    for (unsigned kind = 0; kind < 3; ++kind) {
        GmElevationSamples *s = sample(kind == 2 ? 1 : 1024, kind == 2 ? 1 : 1024, kind == 1 ? 2 : 0);
        uint32_t length = kind == 2 ? 16777217u : 0;
        assert(s->count == (kind == 0 ? 1048576u : kind == 1 ? 1056784u : 1u));
        GmElevationDigest *job = gm_elevation_digest_create(s, length); assert(job);
        metadata(job, length); gm_elevation_samples_release(s); finish(job, 65537);
        if (kind) putchar(',');
        putchar('"'); hex(gm_elevation_digest_result(job)); putchar('"');
        gm_elevation_digest_destroy(job); empty();
    }
    /* A host-only synthetic allocation validates the uint32-length arithmetic,
       not physical four-GiB storage. No metadata byte is read or written. */
    if (SIZE_MAX > UINT32_MAX) {
        GmElevationSamples *s = sample(1024, 1024, 2);
        double baseline[7]; memcpy(baseline, gm_elevation_memory(), sizeof(baseline));
        synthetic_request = 1;
        GmElevationDigest *job = gm_elevation_digest_create(s, UINT32_MAX);
        synthetic_request = 0; assert(job);
        const double expected[8] = {4294967295.0, 1056784, 4300251219.0, 0, 0, 0, 0, 0};
        assert(!memcmp(expected, gm_elevation_digest_info(job), sizeof(expected)));
        assert(gm_elevation_digest_input(job) && gm_elevation_samples_info(s)[7] == 2);
        accounted();
        assert(step(job, 1) == 0 && gm_elevation_digest_info(job)[3] == 1);
        assert(step(job, 3) == 0 && gm_elevation_digest_info(job)[3] == 4);
        assert(gm_elevation_digest_info(job)[4] == 0 && !gm_elevation_digest_result(job));
        gm_elevation_digest_destroy(job);
        assert(!memcmp(baseline, gm_elevation_memory(), sizeof(baseline)));
        assert(gm_elevation_samples_info(s)[7] == 1); accounted();
        gm_elevation_samples_release(s); empty();
    }
    printf("],");
}
static uint32_t read_u32(FILE *file) {
    uint8_t bytes[4]; assert(fread(bytes, 1, 4, file) == 4);
    return (uint32_t)bytes[0] | (uint32_t)bytes[1] << 8 | (uint32_t)bytes[2] << 16 | (uint32_t)bytes[3] << 24;
}
static void compare(const char *path) {
    FILE *file = fopen(path, "rb"); assert(file);
    for (;;) {
        int next = fgetc(file); if (next == EOF) break; assert(ungetc(next, file) == next);
        uint32_t count = read_u32(file), length = read_u32(file), budget = read_u32(file);
        assert(count && count <= 1056784u && budget);
        uint8_t *meta = __real_malloc(length ? length : 1); assert(meta);
        assert(fread(meta, 1, length, file) == length);
        float *values = __real_malloc((size_t)count * sizeof(float)); assert(values);
        for (uint32_t i = 0; i < count; ++i) { uint32_t bits = read_u32(file); memcpy(values + i, &bits, 4); assert(isfinite(values[i])); }
        uint8_t *mask = __real_malloc(count); assert(mask); assert(fread(mask, 1, count, file) == count);
        GmElevationSamples *s = gm_elevation_samples_build(count, 1); assert(s);
        for (uint32_t i = 0; i < count; ++i) { assert(mask[i] <= 1); gm_elevation_samples_put(s, i, values[i], mask[i]); }
        gm_elevation_samples_finish(s);
        GmElevationDigest *job = gm_elevation_digest_create(s, length); assert(job);
        memcpy(gm_elevation_digest_input(job), meta, length);
        __real_free(meta); __real_free(values); __real_free(mask);
        gm_elevation_samples_release(s); finish(job, budget);
        hex(gm_elevation_digest_result(job));
        printf(" %.0f %.0f %.0f %.0f\n", gm_elevation_digest_info(job)[3],
            gm_elevation_digest_info(job)[4], gm_elevation_digest_info(job)[5], gm_elevation_digest_info(job)[6]);
        gm_elevation_digest_destroy(job); empty();
    }
    assert(!ferror(file)); assert(fclose(file) == 0);
}
int main(int argc, char **argv) {
    assert(argc >= 2); observation(1);
    if (!strcmp(argv[1], "compare")) { assert(argc == 3); compare(argv[2]); return 0; }
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "budgets")) budgets();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "saturation")) saturation();
    else if (!strcmp(argv[1], "observation")) observation_case();
    else if (!strcmp(argv[1], "limits")) limits();
    else assert(!"Unknown scenario");
    empty();
    if (strcmp(argv[1], "limits")) printf("{\"scenario\":\"%s\",", argv[1]);
    printf("\"accountingChecks\":%u,\"syntheticAccountingChecks\":%u,\"stepCalls\":%u,\"allocationAttempts\":%u,\"rejections\":%u,\"requestedPeakBytes\":%zu,\"physicalPeakBytes\":%zu,\"currentBytes\":%zu}\n",
        accounting_checks, synthetic_accounting_checks, step_calls, attempts, rejection_cases,
        peak_bytes, physical_peak_bytes, live_bytes);
    return 0;
}
