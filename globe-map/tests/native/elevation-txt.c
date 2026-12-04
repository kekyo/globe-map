#include "elevation-txt.h"
// Private construction and reference exhaustion cannot be reached through completed handles.
#include "elevation-samples-internal.h"
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[128];
// Linker wrappers can change these counters outside the compiler's malloc model.
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *track(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 128; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){ pointer, bytes };
        live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; return NULL; }
    return track(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    if (attempts++ == fail_at) { ++failures; return NULL; }
    return track(__real_calloc(count, bytes), count * bytes);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 128; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        allocations[i] = (Allocation){0}; __real_free(pointer); return;
    }
    assert(0);
}
static void accounting(void) {
    const double *m = gm_elevation_memory();
    assert(m[3] + m[4] + m[5] == m[6] && m[6] == (double)live_bytes);
}
static void empty(void) {
    accounting();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static uint32_t bits(float value) { uint32_t result; memcpy(&result, &value, 4); return result; }
static GmElevationTxt *input(const unsigned char *bytes, uint32_t length, uint32_t width, uint32_t height) {
    GmElevationTxt *d = gm_elevation_txt_create(width, height, length);
    if (d) { assert(gm_elevation_txt_input(d)); memcpy(gm_elevation_txt_input(d), bytes, length); accounting(); }
    return d;
}
static int finish(GmElevationTxt *d, uint32_t byte_budget, uint32_t sample_budget) {
    int status;
    do {
        const double *p = gm_elevation_txt_info(d);
        double bytes = p[3] + p[4], samples = p[5];
        status = gm_elevation_txt_step(d, byte_budget, sample_budget);
        p = gm_elevation_txt_info(d);
        assert(p[3] + p[4] - bytes <= byte_budget && p[5] - samples <= sample_budget);
        assert(status || p[3] + p[4] > bytes || p[5] > samples);
        accounting();
    } while (!status);
    assert(gm_elevation_txt_step(d, byte_budget, sample_budget) == status);
    assert(!gm_elevation_txt_input(d));
    return status;
}
static GmElevationSamples *decode(const char *text, uint32_t width, uint32_t height, int expected) {
    GmElevationTxt *d = input((const unsigned char *)text, (uint32_t)strlen(text), width, height);
    assert(d && finish(d, 7, 2) == expected);
    GmElevationSamples *s = gm_elevation_txt_take(d);
    assert((s != NULL) == (expected == 1));
    gm_elevation_txt_destroy(d); accounting(); return s;
}
static void lifecycle(void) {
    const char text[] = "\xef\xbb\xbf-0,+.5,e\n001.20,-3.25,0\r\n";
    GmElevationTxt *d = input((const unsigned char *)text, sizeof(text)-1, 3, 2);
    assert(d && !gm_elevation_txt_take(d));
    unsigned char *before = gm_elevation_txt_input(d);
    assert(gm_elevation_txt_step(d, 0, 1) == -4 && gm_elevation_txt_step(d, 1, 0) == -4);
    assert(before == gm_elevation_txt_input(d));
    assert(finish(d, 1, 1) == 1);
    GmElevationSamples *s = gm_elevation_txt_take(d);
    assert(s && !gm_elevation_txt_take(d) && gm_elevation_txt_step(d, 1, 1) == -4);
    const double *info = gm_elevation_samples_info(s);
    assert(info[0] == 3 && info[1] == 2 && info[2] == 6 && info[3] == 5);
    assert(info[4] == -3.25 && info[5] == (double)(float)1.2 && info[6] == 30 && info[7] == 1);
    const float expected[] = {-0.0f, .5f, 0, 1.2f, -3.25f, 0};
    assert(!memcmp(gm_elevation_samples_values(s), expected, sizeof(expected)));
    assert(!memcmp(gm_elevation_samples_mask(s), (unsigned char[]){1,1,0,1,1,1}, 6));
    gm_elevation_txt_destroy(d);
    int count = attempts;
    assert(gm_elevation_samples_retain(s) && gm_elevation_samples_info(s)[7] == 2);
    assert(attempts == count && gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 2);
    gm_elevation_samples_release(s);
    assert(bits(gm_elevation_samples_values(s)[0]) == 0x80000000u);
    gm_elevation_samples_release(s); empty();
    assert(!gm_elevation_samples_info(NULL) && !gm_elevation_samples_values(NULL));
    assert(!gm_elevation_samples_mask(NULL) && !gm_elevation_samples_retain(NULL));
    assert(!gm_elevation_txt_info(NULL) && !gm_elevation_txt_input(NULL) && !gm_elevation_txt_take(NULL));
    assert(gm_elevation_txt_step(NULL, 1, 1) == -4);
    gm_elevation_samples_release(NULL); gm_elevation_txt_destroy(NULL); empty();
}
static void grammar(void) {
    const char *valid[] = {"0", "-0", "+0", ".1", "-.12", "+.12", "000001.20", "e", "1\n", "1\r\n"};
    for (unsigned i = 0; i < sizeof(valid)/sizeof(*valid); ++i) {
        GmElevationSamples *s = decode(valid[i], 1, 1, 1); gm_elevation_samples_release(s); empty();
    }
    const char *invalid[] = {"", " ", " 1", "1 ", "\t1", "1.", ".", "+", "-", "E", "ee", "e0", "+e", "1e2", "0x1", "NaN", "Infinity", "1.001", "1\r", "1\n\n", "1\r\r\n", "\n1", "1,", ",1", "1\n2", "1\v", "1\f"};
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(*invalid); ++i) { assert(!decode(invalid[i], 1, 1, -1)); empty(); }
    const char *bad_rows[] = {"1,2,3,4", "1,2\n3", "1\n2,3", "1,2\n3,4\n\n", "1,2\n3,4\n5,6", "1,2\n3,4,5"};
    for (unsigned i = 0; i < sizeof(bad_rows)/sizeof(*bad_rows); ++i) { assert(!decode(bad_rows[i], 2, 2, -1)); empty(); }
    GmElevationSamples *missing = decode("e,e\ne,e", 2, 2, 1);
    assert(gm_elevation_samples_info(missing)[3] == 0 && gm_elevation_samples_info(missing)[4] == 0 && gm_elevation_samples_info(missing)[5] == 0);
    for (unsigned i = 0; i < 4; ++i) assert(!bits(gm_elevation_samples_values(missing)[i]) && !gm_elevation_samples_mask(missing)[i]);
    gm_elevation_samples_release(missing); empty();
}
static void utf8(void) {
    const unsigned char invalid[][8] = {{0xff}, {0xc0,0x80}, {0xed,0xa0,0x80}, {0xf4,0x90,0x80,0x80}, {0xf5,0x80,0x80,0x80}, {0xe2,0x82}, {'x',',',0xff}, {0xef,0xbb}, {0xc2,'0'}, {0x80}};
    const unsigned lengths[] = {1,2,3,4,4,2,3,2,2,1};
    for (unsigned i = 0; i < sizeof(lengths)/sizeof(*lengths); ++i) {
        GmElevationTxt *d = input(invalid[i], lengths[i], 1, 1);
        assert(d && finish(d, 1, 1) == -2 && !gm_elevation_txt_take(d));
        assert(gm_elevation_txt_info(d)[4] == 0); gm_elevation_txt_destroy(d); empty();
    }
    const unsigned char valid[][8] = {{0xc2,0x80}, {0xe0,0xa0,0x80}, {0xed,0x9f,0xbf}, {0xf0,0x90,0x80,0x80}, {0xf4,0x8f,0xbf,0xbf}, {0xef,0xbb,0xbf,0xef,0xbb,0xbf,'0'}, {'0',0}};
    const unsigned valid_lengths[] = {2,3,3,4,4,7,2};
    for (unsigned i = 0; i < sizeof(valid_lengths)/sizeof(*valid_lengths); ++i) {
        GmElevationTxt *d = input(valid[i], valid_lengths[i], 1, 1);
        assert(d && finish(d, 1, 1) == -1); gm_elevation_txt_destroy(d); empty();
    }
}
static void precision(void) {
    const char *valid[] = {"-6378136.5", "1000000.00", "0.01", "-0.01", "170141173319264429905852091742258462720"};
    for (unsigned i = 0; i < sizeof(valid)/sizeof(*valid); ++i) {
        GmElevationSamples *s = decode(valid[i], 1, 1, 1);
        assert(bits(gm_elevation_samples_values(s)[0]) == bits((float)strtod(valid[i], NULL)));
        gm_elevation_samples_release(s); empty();
    }
    const char *invalid[] = {"-6378137", "-6378136.99", "1000000.01", "12345678.12", "170141183460469231731687303715884105728", "9999999999999999999999999999999999999999"};
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(*invalid); ++i) { assert(!decode(invalid[i], 1, 1, -1)); empty(); }
}
static void schedules(void) {
    const char text[] = "\xef\xbb\xbf-0,.12,e\r\n12.34,-.01,1\n";
    for (unsigned bytes = 1; bytes <= 37; ++bytes) for (unsigned samples = 1; samples <= 7; ++samples) {
        GmElevationTxt *d = input((const unsigned char *)text, sizeof(text)-1, 3, 2);
        assert(d && finish(d, bytes, samples) == 1);
        const double *p = gm_elevation_txt_info(d);
        assert(p[3] == sizeof(text)-1 && p[4] == sizeof(text)-1 && p[5] == 6);
        GmElevationSamples *s = gm_elevation_txt_take(d);
        assert(!memcmp(gm_elevation_samples_values(s), (float[]){-0.0f,.12f,0,12.34f,-.01f,1}, 24));
        gm_elevation_txt_destroy(d); gm_elevation_samples_release(s); empty();
    }
}
static void limits(void) {
    int before = attempts;
    assert(!gm_elevation_txt_create(0, 1, 1) && !gm_elevation_txt_create(1, 0, 1));
    assert(!gm_elevation_txt_create(UINT32_MAX, 2, 1) && !gm_elevation_txt_create(1025, 1024, 1));
    assert(!gm_elevation_txt_create(1, 1, 16u*1024*1024+1) && attempts == before);
    uint32_t length = 16u*1024*1024;
    unsigned char *text = __real_malloc(length); assert(text); memset(text, '0', length);
    GmElevationTxt *d = input(text, length, 1, 1); assert(d);
    assert(finish(d, 65536, 16384) == 1);
    GmElevationSamples *s = gm_elevation_txt_take(d); assert(!bits(gm_elevation_samples_values(s)[0]));
    gm_elevation_txt_destroy(d); gm_elevation_samples_release(s); __real_free(text); empty();
    uint32_t count = 1024*1024; length = count*2;
    text = __real_malloc(length); assert(text);
    for (uint32_t i = 0; i < count; ++i) { text[i*2] = '0'; text[i*2+1] = i%1024 == 1023 ? '\n' : ','; }
    d = input(text, length, 1024, 1024); assert(d && finish(d, 65536, 16384) == 1);
    s = gm_elevation_txt_take(d); assert(gm_elevation_samples_info(s)[2] == count && gm_elevation_samples_info(s)[3] == count);
    gm_elevation_txt_destroy(d); gm_elevation_samples_release(s); __real_free(text); empty();
}
static void cancellation(void) {
    const unsigned char text[] = "-0,e,12.34\r\n5,6,7\n";
    for (unsigned stop = 0; stop < sizeof(text)*3; ++stop) {
        GmElevationTxt *d = input(text, sizeof(text)-1, 3, 2); assert(d);
        for (unsigned step = 0; step < stop; ++step) if (gm_elevation_txt_step(d, 1, 1)) break;
        gm_elevation_txt_destroy(d); empty();
    }
    GmElevationSamples *old = decode("42", 1, 1, 1);
    size_t baseline = live_bytes;
    assert(!decode("bad", 1, 1, -1));
    assert(live_bytes == baseline && gm_elevation_samples_values(old)[0] == 42);
    gm_elevation_samples_release(old); empty();
}
static void allocation(void) {
    const unsigned char text[] = "1,e\n-0,4";
    attempts = 0;
    GmElevationTxt *d = input(text, sizeof(text)-1, 2, 2); assert(d && finish(d, 4, 1) == 1);
    int total = attempts;
    gm_elevation_txt_destroy(d); empty();
    for (int failure = 0; failure < total; ++failure) {
        GmElevationSamples *accepted = decode("42", 1, 1, 1);
        size_t accepted_bytes = live_bytes;
        attempts = failures = 0; fail_at = failure;
        d = input(text, sizeof(text)-1, 2, 2);
        if (d) { assert(finish(d, 4, 1) == -3 && !gm_elevation_txt_take(d)); gm_elevation_txt_destroy(d); }
        assert(failures == 1 && live_bytes == accepted_bytes);
        assert(gm_elevation_samples_values(accepted)[0] == 42 && gm_elevation_samples_info(accepted)[7] == 1);
        accounting(); fail_at = -1;
        GmElevationSamples *retry = decode("1,e\n-0,4", 2, 2, 1);
        gm_elevation_samples_release(retry); gm_elevation_samples_release(accepted); empty();
    }
}
static void observation(void) {
    double before[8]; memcpy(before, gm_elevation_observe(0), sizeof(before));
    gm_elevation_reset_peaks();
    GmElevationSamples *s = decode("-0,e", 2, 1, 1);
    assert(!memcmp(before, gm_elevation_observe(-1), sizeof(before)) && gm_elevation_memory()[7] == 0);
    size_t held = live_bytes;
    gm_elevation_observe(1); assert(gm_elevation_memory()[7] == held);
    gm_elevation_samples_release(s); empty();
    gm_elevation_reset_peaks(); peak_bytes = 0;
    memcpy(before, gm_elevation_observe(-1), sizeof(before));
    int allocations_before = attempts;
    s = decode("-0,e", 2, 1, 1);
    assert(gm_elevation_samples_retain(s)); gm_elevation_samples_release(s);
    const double *work = gm_elevation_observe(-1);
    assert(work[0]-before[0] == 4 && work[1]-before[1] == 4 && work[2]-before[2] == 4);
    assert(work[3]-before[3] == 2 && work[4]-before[4] == 1);
    assert(work[5]-before[5] == attempts-allocations_before && work[6]-before[6] == 1);
    assert(gm_elevation_memory()[7] == peak_bytes);
    double copy[8]; memcpy(copy, work, sizeof(copy));
    int count = attempts;
    (void)gm_elevation_samples_info(s); (void)gm_elevation_samples_values(s); (void)gm_elevation_samples_mask(s);
    (void)gm_elevation_memory(); gm_elevation_reset_peaks(); gm_elevation_observe(1);
    assert(!memcmp(copy, gm_elevation_observe(-1), sizeof(copy)) && attempts == count);
    gm_elevation_samples_release(s); empty();
}
static void admission(void) {
    GmElevationSamples *s = gm_elevation_samples_build(2, 1); assert(s);
    assert(!gm_elevation_samples_info(s) && !gm_elevation_samples_values(s) && !gm_elevation_samples_mask(s));
    assert(!gm_elevation_samples_retain(s));
    gm_elevation_samples_put(s, 0, -0.0f, 1);
    assert(!gm_elevation_samples_info(s));
    gm_elevation_samples_put(s, 1, 0, 0); gm_elevation_samples_finish(s);
    assert(bits(gm_elevation_samples_values(s)[0]) == 0x80000000u && !bits(gm_elevation_samples_values(s)[1]));
    gm_elevation_observe(1);
    double before[8]; memcpy(before, gm_elevation_observe(-1), sizeof(before));
    int allocations_before = attempts;
    s->references = UINT32_MAX;
    assert(!gm_elevation_samples_retain(s) && s->references == UINT32_MAX);
    assert(!memcmp(before, gm_elevation_observe(-1), sizeof(before)) && attempts == allocations_before);
    s->references = 1; gm_elevation_samples_release(s); empty();
    GmElevationTxt *d = input((const unsigned char *)"1,2", 3, 2, 1); assert(d);
    assert(gm_elevation_txt_step(d, 1, 1) == 0);
    double progress[8]; memcpy(progress, gm_elevation_txt_info(d), sizeof(progress));
    assert(gm_elevation_txt_step(d, 0, 1) == -4 && gm_elevation_txt_step(d, 1, 0) == -4);
    assert(!memcmp(progress, gm_elevation_txt_info(d), sizeof(progress)));
    assert(finish(d, 1, 1) == 1); gm_elevation_txt_destroy(d); empty();
}
// The comparison driver emits Float32 bits so -0 and exact rounding survive JSON.
static void compare(const char *path, uint32_t width, uint32_t height) {
    FILE *file = fopen(path, "rb"); assert(file && !fseek(file, 0, SEEK_END));
    long size = ftell(file); assert(size >= 0 && size <= 16*1024*1024 && !fseek(file, 0, SEEK_SET));
    unsigned char *bytes = __real_malloc((size_t)size+1); assert(bytes);
    assert(fread(bytes, 1, (size_t)size, file) == (size_t)size && !fclose(file));
    GmElevationTxt *d = input(bytes, (uint32_t)size, width, height); assert(d); __real_free(bytes);
    int status = finish(d, 65536, 16384);
    printf("{\"status\":%d,\"bits\":[", status);
    GmElevationSamples *s = gm_elevation_txt_take(d);
    uint32_t count = s ? (uint32_t)gm_elevation_samples_info(s)[2] : 0;
    for (uint32_t i = 0; i < count; ++i) printf("%s%u", i ? "," : "", bits(gm_elevation_samples_values(s)[i]));
    printf("],\"mask\":[");
    for (uint32_t i = 0; i < count; ++i) printf("%s%u", i ? "," : "", gm_elevation_samples_mask(s)[i]);
    puts("]}"); gm_elevation_txt_destroy(d); gm_elevation_samples_release(s); empty();
}
int main(int argc, char **argv) {
    assert(argc >= 2);
    if (!strcmp(argv[1], "compare")) { assert(argc == 5); compare(argv[2], (uint32_t)strtoul(argv[3], NULL, 10), (uint32_t)strtoul(argv[4], NULL, 10)); return 0; }
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "grammar")) grammar();
    else if (!strcmp(argv[1], "utf8")) utf8();
    else if (!strcmp(argv[1], "precision")) precision();
    else if (!strcmp(argv[1], "schedules")) schedules();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "cancellation")) cancellation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "admission")) admission();
    else assert(0);
    puts("ok"); return 0;
}
