#include "time-playback.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int observe;
static size_t allocations, releases;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void *__real_realloc(void *pointer, size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (observe) allocations++;
    return __real_malloc(bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    if (observe) allocations++;
    return __real_calloc(count, bytes);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    if (observe) allocations++;
    return __real_realloc(pointer, bytes);
}
void __wrap_free(void *pointer) {
    if (observe) releases++;
    __real_free(pointer);
}

static uint64_t bits(double value) {
    uint64_t result;
    memcpy(&result, &value, sizeof(result));
    return result;
}

static void result_is(const double output[2], double time, double playing) {
    assert(bits(output[0]) == bits(time));
    assert(bits(output[1]) == bits(playing));
}

static void start_cases(void) {
    const double rows[][6] = {
        {10, 20, 0, NAN, 10, 1},
        {10, 20, 1, 15, 15, 1},
        {10, 20, 1, 9, 10, 1},
        {10, 20, 1, 20, 10, 1},
        {10, 20, 1, 21, 10, 1},
        {10, 10, 1, 10, 10, 0},
        {-20, -10, 1, -15, -15, 1},
        {-8.64e15, 8.64e15, 1, 8.64e15, -8.64e15, 1},
        {-0.0, 0.0, 0, NAN, -0.0, 0},
        {0.0, -0.0, 0, INFINITY, 0.0, 0},
        {-1, 1, 1, -0.0, -0.0, 1},
        {-0.0, 1, 1, 0.0, 0.0, 1},
    };
    for (size_t i = 0; i < sizeof(rows) / sizeof(rows[0]); i++) {
        double output[2] = {123, -456};
        assert(gm_time_playback_start(rows[i][0], rows[i][1], (int)rows[i][2],
            rows[i][3], output) == 0);
        result_is(output, rows[i][4], rows[i][5]);
    }
}

static void advance_cases(void) {
    const double rows[][7] = {
        {10, 100, 101.75, 2, 20, 13, 1},
        {10, 100, 99, 2, 20, 10, 1},
        {-10, 0, 1.5, 0.5, 20, -10, 1},
        {-10, 0, 2.5, 0.5, 20, -9, 1},
        // Separate multiplication rounds to one before addition; fused math would floor to -1.
        {-1, 0, 3, 1.0 / 3.0, 1, 0, 1},
        {10, 0, 5, 2, 20, 20, 0},
        {10, 0, 6, 2, 20, 20, 0},
        {30, 0, -1, 2, 20, 20, 0},
        {-8.64e15, 0, 1, 1, 8.64e15, -8639999999999999.0, 1},
        {8639999999999999.0, 0, 1, 1, 8.64e15, 8.64e15, 0},
        {10, -DBL_MAX, DBL_MAX, 1, 20, 20, 0},
        {10, 0, DBL_MAX, 1e6, 20, 20, 0},
        {10, DBL_MAX, -DBL_MAX, 1, 20, 10, 1},
        {10, -INFINITY, 0, 1, 20, 20, 0},
        {10, INFINITY, 0, 1, 20, 10, 1},
        {10, 0, INFINITY, 1, 20, 20, 0},
        {10, 0, -INFINITY, 1, 20, 10, 1},
        {10, INFINITY, -INFINITY, 1, 20, 10, 1},
        {10, -INFINITY, INFINITY, 1, 20, 20, 0},
        {-0.0, 0, -0.0, 1, 1, 0.0, 1},
        {-0.0, 0, -0.0, 1, -0.0, -0.0, 0},
        {-1, 0, 1, 1, -0.0, -0.0, 0},
        {0, 0, 0, 0x1p-1074, 1, 0, 1},
    };
    for (size_t i = 0; i < sizeof(rows) / sizeof(rows[0]); i++) {
        double output[2] = {123, -456};
        assert(gm_time_playback_advance(rows[i][0], rows[i][1], rows[i][2],
            rows[i][3], rows[i][4], output) == 0);
        result_is(output, rows[i][5], rows[i][6]);
    }
}

static void validation_cases(void) {
    const double invalid_utc[] = {NAN, INFINITY, -INFINITY, 0.5, -0.5,
        8640000000000001.0, -8640000000000001.0};
    double output[2] = {123, -456};
    for (size_t i = 0; i < sizeof(invalid_utc) / sizeof(invalid_utc[0]); i++) {
        double value = invalid_utc[i];
        assert(gm_time_playback_start(value, 100, 0, 0, output) == -1);
        result_is(output, 123, -456);
        assert(gm_time_playback_start(0, value, 0, 0, output) == -1);
        result_is(output, 123, -456);
        assert(gm_time_playback_start(0, 100, 1, value, output) == -1);
        result_is(output, 123, -456);
        assert(gm_time_playback_advance(value, 0, 1, 1, 100, output) == -1);
        result_is(output, 123, -456);
        assert(gm_time_playback_advance(0, 0, 1, 1, value, output) == -1);
        result_is(output, 123, -456);
    }
    const double invalid_speed[] = {0, -0.0, -1, 1000000.0000000001,
        NAN, INFINITY, -INFINITY};
    for (size_t i = 0; i < sizeof(invalid_speed) / sizeof(invalid_speed[0]); i++) {
        assert(gm_time_playback_advance(0, 0, 1, invalid_speed[i], 100, output) == -1);
        result_is(output, 123, -456);
    }
    const double invalid_clock[][2] = {{NAN, 0}, {0, NAN}, {NAN, NAN},
        {INFINITY, INFINITY}, {-INFINITY, -INFINITY}};
    for (size_t i = 0; i < sizeof(invalid_clock) / sizeof(invalid_clock[0]); i++) {
        assert(gm_time_playback_advance(0, invalid_clock[i][0], invalid_clock[i][1],
            1, 100, output) == -1);
        result_is(output, 123, -456);
    }
    assert(gm_time_playback_start(100, 0, 0, 0, output) == -1);
    result_is(output, 123, -456);
    assert(gm_time_playback_start(0, 100, -1, 0, output) == -1);
    result_is(output, 123, -456);
    assert(gm_time_playback_start(0, 100, 2, 0, output) == -1);
    result_is(output, 123, -456);
    assert(gm_time_playback_start(0, 100, 0, 0, NULL) == -1);
    assert(gm_time_playback_advance(0, 0, 1, 1, 100, NULL) == -1);
}

static void lifetime_cases(void) {
    double first[2], second[2];
    assert(gm_time_playback_start(-100, 100, 1, -0.0, first) == 0);
    assert(gm_time_playback_advance(10, 100, 110, 2, 100, second) == 0);
    result_is(first, -0.0, 1);
    result_is(second, 30, 1);
    // All scalar inputs are consumed by value, even when sourced from output.
    assert(gm_time_playback_start(-100, 100, 1, second[0], second) == 0);
    result_is(second, 30, 1);
    assert(gm_time_playback_advance(second[0], 0, 1, 2, 100, second) == 0);
    result_is(second, 32, 1);
    assert(gm_time_playback_advance(0, NAN, 0, 1, 100, first) == -1);
    result_is(first, -0.0, 1);
}

static void allocation_cases(void) {
    double output[2];
    observe = 1;
    for (size_t i = 0; i < 10000; i++) {
        assert(gm_time_playback_start(0, 100, 1, 50, output) == 0);
        result_is(output, 50, 1);
        assert(gm_time_playback_advance(50, 0, 1, 1, 100, output) == 0);
        result_is(output, 51, 1);
    }
    observe = 0;
    assert(allocations == 0 && releases == 0);
    printf("{\"calls\":20000,\"outputBytesWritten\":320000,\"callerOutputBytes\":%zu,"
        "\"allocationCalls\":%zu,\"freeCalls\":%zu}\n", sizeof(output), allocations, releases);
}

static void corpus_cases(const char *path) {
    FILE *input = fopen(path, "rb");
    assert(input);
    unsigned char count_bytes[4];
    assert(fread(count_bytes, 1, 4, input) == 4);
    uint32_t count = (uint32_t)count_bytes[0] | (uint32_t)count_bytes[1] << 8 |
        (uint32_t)count_bytes[2] << 16 | (uint32_t)count_bytes[3] << 24;
    for (uint32_t row = 0; row < count; row++) {
        double values[10];
        for (size_t column = 0; column < 10; column++) {
            unsigned char bytes[8];
            assert(fread(bytes, 1, 8, input) == 8);
            uint64_t value = 0;
            for (size_t byte = 0; byte < 8; byte++) value |= (uint64_t)bytes[byte] << (byte * 8);
            memcpy(&values[column], &value, 8);
        }
        double output[2] = {123, -456};
        int status;
        if (values[0] == 0) {
            assert(values[3] == 0 || values[3] == 1);
            status = gm_time_playback_start(values[1], values[2], (int)values[3], values[4], output);
        } else {
            assert(values[0] == 1);
            status = gm_time_playback_advance(values[1], values[2], values[3], values[4], values[5], output);
        }
        if (status != values[7] || bits(output[0]) != bits(values[8]) || bits(output[1]) != bits(values[9])) {
            fprintf(stderr, "corpus row %u: status %d, time %a expected %a, playing %a expected %a\n",
                row, status, output[0], values[8], output[1], values[9]);
            abort();
        }
    }
    assert(fgetc(input) == EOF);
    assert(!ferror(input));
    assert(fclose(input) == 0);
    printf("{\"cases\":%u,\"bitExact\":true}\n", count);
}

int main(int argc, char **argv) {
    assert(sizeof(double) == 8 && DBL_MANT_DIG == 53 && FLT_RADIX == 2);
    assert(argc >= 2);
    if (!strcmp(argv[1], "start")) start_cases();
    else if (!strcmp(argv[1], "advance")) advance_cases();
    else if (!strcmp(argv[1], "validation")) validation_cases();
    else if (!strcmp(argv[1], "lifetime")) lifetime_cases();
    else if (!strcmp(argv[1], "allocation")) allocation_cases();
    else if (!strcmp(argv[1], "corpus")) {
        assert(argc == 3);
        corpus_cases(argv[2]);
    } else abort();
    puts("ok");
    return 0;
}
