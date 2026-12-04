#include "json-number.h"
#include <assert.h>
#include <fenv.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static volatile int tracking;
static volatile unsigned allocations, conversions;
static size_t longest;
void *__real_malloc(size_t size);
void *__real_calloc(size_t count, size_t size);
void *__real_realloc(void *pointer, size_t size);
double __real_strtod(const char *text, char **end);
void *__wrap_malloc(size_t size) {
    if (tracking) ++allocations;
    return __real_malloc(size);
}
void *__wrap_calloc(size_t count, size_t size) {
    if (tracking) ++allocations;
    return __real_calloc(count, size);
}
void *__wrap_realloc(void *pointer, size_t size) {
    if (tracking) ++allocations;
    return __real_realloc(pointer, size);
}
double __wrap_strtod(const char *text, char **end) {
    if (tracking) {
        ++conversions;
        size_t length = strlen(text);
        if (length > longest) longest = length;
        assert(length < 1120 && text[0] != '-');
    }
    return __real_strtod(text, end);
}
static uint64_t bits(double value) {
    uint64_t result;
    memcpy(&result, &value, sizeof(result));
    return result;
}

static GmJsonNumber number;
static uint8_t chunk[4096];
static int accepted;
static double value;

/** Reset the caller-owned test state and observation counters. */
void test_reset(void) {
    accepted = 1;
    allocations = conversions = 0; longest = 0;
    tracking = 1;
    gm_json_number_reset(&number);
    tracking = 0;
}

/** Return the reusable input window for both host and WASM drivers. */
uint8_t *test_input(void) { return chunk; }

/** Consume a window immediately, including all bytes after a rejected prefix. */
void test_push(uint32_t count) {
    assert(count <= sizeof(chunk));
    tracking = 1;
    for (uint32_t i = 0; i < count; ++i) {
        int next = gm_json_number_push(&number, chunk[i]);
        assert(next == 0 || next == 1);
        if (!accepted) assert(!next);
        accepted = accepted && next;
    }
    tracking = 0;
    memset(chunk, 0xa5, count);
}

/** Finish without changing a failure output; check repeatability and reuse. */
int test_finish(void) {
    value = 0x1.abcdep+17;
    double repeated = value;
    tracking = 1;
    int complete = gm_json_number_finish(&number, &value);
    tracking = 0;
    assert(complete == 0 || complete == 1);
    assert(accepted || !complete);
    assert(allocations == 0 && conversions <= 1);
    assert(gm_json_number_finish(&number, &repeated) == complete);
    assert(bits(value) == bits(repeated));
    if (!complete) assert(bits(value) == bits(0x1.abcdep+17));
    assert(!gm_json_number_finish(&number, NULL));
    /* A failed or completed token must not contaminate the next one. */
    gm_json_number_reset(&number);
    assert(gm_json_number_push(&number, '7'));
    assert(gm_json_number_finish(&number, &repeated) && repeated == 7);
    return complete;
}

/** Return the exact binary64 representation from the last finish. */
uint64_t test_bits(void) { return bits(value); }
/** Return the longest canonical string submitted to strtod. */
uint32_t test_longest(void) { return (uint32_t)longest; }

/** Check partial finishes, reset during input, nulls and the rounding premise. */
void test_contract(void) {
    assert(fegetround() == FE_TONEAREST);
    /* Common grid heights should take one binary64 rounding without a libc parse. */
    const char *heights[] = {"-106.59", "0.01", "37.72", "-0.00", "84.23", "123456789012345e-15"};
    for (size_t i = 0; i < sizeof(heights) / sizeof(*heights); ++i) {
        test_reset();
        size_t size = strlen(heights[i]);
        memcpy(test_input(), heights[i], size);
        test_push((uint32_t)size);
        assert(test_finish());
        assert(test_bits() == bits(strtod(heights[i], NULL)));
        assert(test_longest() == 0);
    }
    gm_json_number_reset(NULL);
    assert(!gm_json_number_push(NULL, '1'));
    double result = 37;
    assert(!gm_json_number_finish(NULL, &result) && result == 37);
    gm_json_number_reset(&number);
    assert(!gm_json_number_finish(&number, &result) && result == 37);
    const char *text = "1.5e+2";
    const int complete[] = {1, 0, 1, 0, 0, 1};
    const double wanted[] = {1, 1, 1.5, 1.5, 1.5, 150};
    for (unsigned i = 0; text[i]; ++i) {
        assert(gm_json_number_push(&number, (uint8_t)text[i]));
        assert(gm_json_number_finish(&number, &result) == complete[i]);
        assert(result == wanted[i]);
    }
    gm_json_number_reset(&number);
    assert(gm_json_number_push(&number, '-'));
    gm_json_number_reset(&number);
    assert(gm_json_number_push(&number, '0'));
    assert(gm_json_number_finish(&number, &result) && bits(result) == 0);
}

#ifndef __EMSCRIPTEN__
int main(int argc, char **argv) {
    assert(argc == 2);
    FILE *file = fopen(argv[1], "rb");
    assert(file);
    test_contract();
    uint8_t header[4];
    while (fread(header, 1, 4, file) == 4) {
        uint32_t remaining = (uint32_t)header[0] | (uint32_t)header[1] << 8 |
            (uint32_t)header[2] << 16 | (uint32_t)header[3] << 24;
        test_reset();
        while (remaining) {
            size_t count = remaining < sizeof(chunk) ? remaining : sizeof(chunk);
            assert(fread(chunk, 1, count, file) == count);
            test_push((uint32_t)count);
            remaining -= (uint32_t)count;
        }
        int complete = test_finish();
        printf("%d %016" PRIx64 " %zu %u\n", complete, bits(value), longest, allocations);
    }
    assert(feof(file) && !ferror(file));
    assert(fclose(file) == 0);
    return 0;
}
#endif
