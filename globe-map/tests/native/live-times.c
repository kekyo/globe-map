#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocation_index, fail_at;
static uint64_t allocation_calls, adjacent_checks;
static void *test_calloc(size_t count, size_t bytes) {
    ++allocation_calls;
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return calloc(count, bytes);
}
/* Count every allocation spelling in this translation unit, including a future
 * query implementation that might use malloc/realloc rather than times_alloc. */
#define malloc(bytes) (++allocation_calls, malloc(bytes))
#define realloc(pointer, bytes) (++allocation_calls, realloc(pointer, bytes))
#define calloc test_calloc
#include "../../native/live-times.c"
#undef calloc
#undef realloc
#undef malloc

static void change(GmLiveTimes *index, uint64_t generation, double time, double receipt, int delta) {
    GmLiveTimesEdit *edit = gm_live_times_prepare(index, generation, time, receipt, delta); assert(edit);
    assert(gm_live_times_publish(edit) == 0); gm_live_times_finish(edit, 1);
    assert(gm_live_times_error(index) == 0);
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_times_memory()[i] == 0);
}
static void selected_times(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 80, 90, 1); change(index, 1, 85, 85, 1); change(index, 1, 90, 90, 1);
    change(index, 2, 10, 10, 1);
    double start, end, output[4] = {-1, -1, -1, -1};
    assert(gm_live_times_range(index, 1, 90, -INFINITY, &start, &end) == 1 && start == 80 && end == 90);
    assert(gm_live_times_write(index, 1, 90, -INFINITY, NULL, 0) == 2);
    assert(gm_live_times_write(index, 1, 90, -INFINITY, output, 1) == 2 && output[0] == -1);
    assert(gm_live_times_write(index, 1, 90, -INFINITY, output, 4) == 2 && output[0] == 80 && output[1] == 90 && output[2] == -1);
    assert(gm_live_times_range(index, 1, 90, 90, &start, &end) == 1 && start == 90 && end == 90);
    assert(gm_live_times_range(index, 1, 91, -INFINITY, &start, &end) == 0 && start == 0 && end == 0);
    change(index, 1, 80, 100, 1); change(index, 1, 80, 100, 1);
    change(index, 1, 80, 100, -1);
    assert(gm_live_times_range(index, 1, 100, -INFINITY, &start, &end) == 1 && start == 80 && end == 80);
    change(index, 1, 80, 100, -1);
    assert(gm_live_times_range(index, 1, 100, -INFINITY, &start, &end) == 0);
    assert(gm_live_times_range(index, 2, -INFINITY, -INFINITY, &start, &end) == 1 && start == 10 && end == 10);
    gm_live_times_destroy(index); empty_memory();
}
static void signed_zero(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, -0.0, -10, 1); change(index, 1, 0, 10, 1);
    double start, end, output = 9;
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && signbit(start) && !signbit(end));
    assert(gm_live_times_range(index, 1, 0, -INFINITY, &start, &end) == 1 && !signbit(start) && !signbit(end));
    assert(gm_live_times_write(index, 1, -INFINITY, -INFINITY, &output, 1) == 1 && output == 0 && !signbit(output));
    change(index, 1, 0, 10, -1);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && signbit(start) && signbit(end));
    change(index, 1, -0.0, -10, -1);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 0);
    change(index, 1, 0, 10, 1);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && !signbit(start) && !signbit(end));
    gm_live_times_destroy(index); empty_memory();
}
static void transactions(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 10, 10, 1);
    double start, end;
    GmLiveTimesEdit *first = gm_live_times_prepare(index, 1, 20, 20, 1); assert(first);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && end == 10);
    assert(gm_live_times_publish(first) == 0);
    GmLiveTimesEdit *second = gm_live_times_prepare(index, 1, 10, 10, -1); assert(second);
    assert(gm_live_times_publish(second) == 0);
    gm_live_times_finish(first, 0); assert(gm_live_times_error(index) == 2);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && start == 20 && end == 20);
    gm_live_times_finish(second, 0); gm_live_times_finish(first, 0);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && start == 10 && end == 10);
    first = gm_live_times_prepare(index, 1, 10, 10, -1); assert(first); assert(gm_live_times_publish(first) == 0);
    second = gm_live_times_prepare(index, 1, 10, 10, 1); assert(second); assert(gm_live_times_publish(second) == 0);
    gm_live_times_finish(second, 0); gm_live_times_finish(first, 0);
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && start == 10);
    first = gm_live_times_prepare(index, 1, 20, 20, 1); assert(first);
    second = gm_live_times_prepare(index, 1, 30, 30, 1); assert(second);
    assert(gm_live_times_publish(first) == 0 && gm_live_times_publish(second) == 2);
    gm_live_times_finish(second, 0); gm_live_times_finish(first, 1);
    gm_live_times_destroy(index); empty_memory();
}
static void allocation(void) {
    fail_at = 1; allocation_index = 0; assert(!gm_live_times_create()); fail_at = 0; empty_memory();
    for (int kind = 0; kind < 4; ++kind) for (unsigned failure = 1;; ++failure) {
        GmLiveTimes *index = gm_live_times_create(); assert(index); change(index, 1, 10, 10, 1);
        double memory[5], start, end; memcpy(memory, gm_live_times_memory(), sizeof(memory));
        double time = kind ? 10 : 20, receipt = kind == 1 ? 20 : 10;
        int delta = kind == 3 ? -1 : 1;
        fail_at = failure; allocation_index = 0;
        GmLiveTimesEdit *edit = gm_live_times_prepare(index, 1, time, receipt, delta); fail_at = 0;
        int failed = !edit;
        if (failed) {
            assert(gm_live_times_error(index) == 1 && !memcmp(memory, gm_live_times_memory(), sizeof(memory)));
            edit = gm_live_times_prepare(index, 1, time, receipt, delta); assert(edit);
        }
        assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && start == 10 && end == 10);
        fail_at = 1; allocation_index = 0;
        assert(gm_live_times_publish(edit) == 0); gm_live_times_finish(edit, 0);
        assert(allocation_index == 0); fail_at = 0;
        assert(!memcmp(memory, gm_live_times_memory(), sizeof(memory)));
        gm_live_times_destroy(index); empty_memory();
        if (!failed) break;
        assert(failure < 10);
    }
}
static void invalid(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    assert(!gm_live_times_prepare(index, 0, 0, 0, 1) && gm_live_times_error(index) == -1);
    assert(!gm_live_times_prepare(index, 1, NAN, 0, 1) && gm_live_times_error(index) == -1);
    assert(!gm_live_times_prepare(index, 1, 0, INFINITY, 1) && gm_live_times_error(index) == -1);
    assert(!gm_live_times_prepare(index, 1, 0, 0, 2) && gm_live_times_error(index) == -1);
    assert(!gm_live_times_prepare(index, 1, 0, 0, -1) && gm_live_times_error(index) == -1);
    double start = 1, end = 1;
    assert(!gm_live_times_range(index, 1, NAN, 0, &start, &end) && gm_live_times_error(index) == -1);
    assert(!gm_live_times_write(index, 0, 0, 0, NULL, 0) && gm_live_times_error(index) == -1);
    GmLiveTimesEdit *edit = gm_live_times_prepare(index, 1, 0, 0, 1); assert(edit);
    gm_live_times_destroy(index); assert(gm_live_times_error(index) == 2);
    gm_live_times_finish(edit, 0); gm_live_times_destroy(index); empty_memory();
}
static void sparse(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    for (unsigned i = 0; i < 100000; ++i) change(index, 1, i, i, 1);
    double work[5]; memcpy(work, gm_live_times_observe(1), sizeof(work));
    double start, end; fail_at = 1; allocation_index = 0;
    assert(gm_live_times_range(index, 1, 99990, -INFINITY, &start, &end) == 1 && start == 99990 && end == 99999);
    assert(allocation_index == 0); fail_at = 0;
    const double *after = gm_live_times_observe(0);
    assert(after[2] - work[2] < 100);
    double output[10]; assert(gm_live_times_write(index, 1, 99990, -INFINITY, output, 10) == 10);
    for (unsigned i = 0; i < 10; ++i) assert(output[i] == 99990 + i);
    gm_live_times_destroy(index); empty_memory();
}

static void model(void) {
    unsigned counts[2][32][17][2] = {{{{0}}}};
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    uint32_t random = 177;
    for (unsigned step = 0; step < 4000; ++step) {
        random = random * 1664525u + 1013904223u;
        unsigned generation = (random >> 8) % 2, instant = (random >> 12) % 32;
        unsigned receipt = (random >> 17) % 17, negative = instant == 16 && (random & 4);
        negative = !!negative;
        int delta = counts[generation][instant][receipt][negative] && (random & 2) ? -1 : 1;
        double time = negative ? -0.0 : (double)instant - 16;
        GmLiveTimesEdit *edit = gm_live_times_prepare(index, generation + 1, time, (double)receipt - 8, delta); assert(edit);
        assert(gm_live_times_publish(edit) == 0);
        int commit = step % 11 != 0;
        gm_live_times_finish(edit, commit);
        if (commit) {
            if (delta > 0) ++counts[generation][instant][receipt][negative];
            else --counts[generation][instant][receipt][negative];
        }
        if (step % 37) continue;
        for (unsigned gen = 0; gen < 2; ++gen) {
            double receipt_floor = (double)((random >> 3) % 20) - 10;
            double time_floor = (double)((random >> 7) % 40) - 20;
            double expected[32], output[32], start, end;
            unsigned count = 0; int positive_zero = 0, negative_zero = 0;
            for (unsigned t = 0; t < 32; ++t) {
                double value = (double)t - 16;
                if (value < time_floor) continue;
                int positive = 0, negative_value = 0;
                for (unsigned r = 0; r < 17; ++r) if ((double)r - 8 >= receipt_floor) {
                    positive |= counts[gen][t][r][0] != 0; negative_value |= counts[gen][t][r][1] != 0;
                }
                if (positive || negative_value) expected[count++] = value;
                if (value == 0) { positive_zero = positive; negative_zero = negative_value; }
            }
            for (unsigned i = 0; i < 32; ++i) output[i] = 1234;
            fail_at = 1; allocation_index = 0;
            assert(gm_live_times_write(index, gen + 1, receipt_floor, time_floor, output, 32) == count);
            assert(!memcmp(expected, output, count * sizeof(double)));
            if (count < 32) assert(output[count] == 1234);
            assert(gm_live_times_range(index, gen + 1, receipt_floor, time_floor, &start, &end) == !!count);
            if (count) {
                assert(start == expected[0] && end == expected[count - 1]);
                if (start == 0) assert(!!signbit(start) == negative_zero);
                if (end == 0) assert(!!signbit(end) == !positive_zero);
            }
            assert(allocation_index == 0); fail_at = 0;
        }
    }
    gm_live_times_destroy(index); empty_memory();
}

static void limits(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 0, 0, 1);
    TimesPoint *point = (TimesPoint *)index->root;
    point->references = UINT64_MAX;
    assert(!gm_live_times_prepare(index, 1, 0, 1, 1) && gm_live_times_error(index) == 2);
    point->references = 1;
    index->count = UINT32_MAX;
    assert(!gm_live_times_prepare(index, 1, 1, 1, 1) && gm_live_times_error(index) == 2);
    index->count = 1; index->revision = UINT64_MAX;
    assert(!gm_live_times_prepare(index, 1, 1, 1, 1) && gm_live_times_error(index) == 2);
    index->revision = 1;
    GmLiveTimesEdit *first = gm_live_times_prepare(index, 1, 1, 1, 1); assert(first); assert(gm_live_times_publish(first) == 0);
    GmLiveTimesEdit *second = gm_live_times_prepare(index, 1, 2, 2, 1); assert(second); assert(gm_live_times_publish(second) == 0);
    gm_live_times_finish(second, 1);
    gm_live_times_finish(first, 0); assert(gm_live_times_error(index) == 2);
    assert(!gm_live_times_prepare(index, 1, 3, 3, 1) && gm_live_times_error(index) == 2);
    gm_live_times_finish(first, 1);
    double start, end;
    assert(gm_live_times_range(index, 1, -INFINITY, -INFINITY, &start, &end) == 1 && start == 0 && end == 2);
    gm_live_times_destroy(index); empty_memory();
}

static void adjacent_expect(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double time, int direction,
    int present, double expected) {
    double output = 1234;
    uint64_t allocated = allocation_calls;
    assert(gm_live_times_adjacent(index, generation, receipt_floor, time_floor,
        time, direction, &output) == present);
    assert(allocation_calls == allocated);
    assert(gm_live_times_error(index) == 0);
    assert(output == expected && !!signbit(output) == !!signbit(expected));
    ++adjacent_checks;
}

static void adjacent_basic(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, -1, 0, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, 1, 0, 0);
    change(index, 1, -10, 0, 1); change(index, 1, -0.0, 10, 1);
    change(index, 1, 10, 20, 1); change(index, 1, 10, 20, 1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, -1, 1, -10);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, -0.0, 1, 1, 10);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, -0.5, 1, 1, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0.5, -1, 1, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 10, 1, 0, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, -10, -1, 0, 0);
    change(index, 1, 10, 20, -1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, 1, 1, 10);
    change(index, 1, 10, 20, -1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, 1, 0, 0);
    gm_live_times_destroy(index); empty_memory();
}

static void adjacent_boundaries(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    const double date_limit = 8640000000000000.0;
    const uint64_t generation = UINT64_C(9007199254740991);
    const double values[] = {-8640000000000000.0, -8639999999999999.0, -1, -0.0,
        1, 8639999999999999.0, 8640000000000000.0};
    for (unsigned i = 0; i < sizeof(values) / sizeof(*values); ++i)
        change(index, generation, values[i], values[i], 1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, -date_limit, -1, 0, 0);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, -date_limit, 1, 1, -date_limit + 1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, date_limit, 1, 0, 0);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, date_limit, -1, 1, date_limit - 1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, -1.5, 1, 1, -1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, 1.5, -1, 1, 1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, nextafter(0, -1), 1, 1, 0);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, nextafter(0, 1), -1, 1, 0);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, -0.0, -1, 1, -1);
    adjacent_expect(index, generation, -INFINITY, -INFINITY, 0, 1, 1, 1);
    /* Only a negative-zero contribution exists, but the public list/adjacent key is +0. */
    adjacent_expect(index, generation, -0.0, -0.0, -0.5, 1, 1, 0);
    gm_live_times_destroy(index); empty_memory();
}

static void adjacent_filters(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 80, 90, 1); change(index, 1, 85, 85, 1);
    change(index, 1, 90, 90, 1); change(index, 2, 80, 100, 1);
    change(index, 2, 100, 100, 1);
    adjacent_expect(index, 1, 90, -INFINITY, 85, -1, 1, 80);
    adjacent_expect(index, 1, 90, -INFINITY, 85, 1, 1, 90);
    adjacent_expect(index, 1, 90, 85, 85, -1, 0, 0);
    adjacent_expect(index, 1, 90, 85, 85, 1, 1, 90);
    adjacent_expect(index, 1, 90, 90, 91, -1, 1, 90);
    adjacent_expect(index, 1, 90.5, -INFINITY, 85, 1, 0, 0);
    adjacent_expect(index, 1, 85, 80.5, 90, -1, 1, 85);
    adjacent_expect(index, 1, -INFINITY, 90.5, 100, -1, 0, 0);
    adjacent_expect(index, 2, 100, -INFINITY, 85, -1, 1, 80);
    adjacent_expect(index, 2, 100, -INFINITY, 85, 1, 1, 100);
    adjacent_expect(index, 3, -INFINITY, -INFINITY, 85, 1, 0, 0);
    adjacent_expect(index, 1, INFINITY, -INFINITY, 85, 1, 0, 0);
    adjacent_expect(index, 1, -INFINITY, INFINITY, 85, -1, 0, 0);
    change(index, 1, 80, 100, 1); change(index, 1, 80, 100, 1);
    change(index, 1, 80, 100, -1);
    adjacent_expect(index, 1, 100, -INFINITY, 90, -1, 1, 80);
    change(index, 1, 80, 100, -1);
    adjacent_expect(index, 1, 100, -INFINITY, 90, -1, 0, 0);
    adjacent_expect(index, 1, 90, -INFINITY, 90, -1, 1, 80);
    gm_live_times_destroy(index); empty_memory();
}

static void adjacent_transactions(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 10, 10, 1);
    GmLiveTimesEdit *add = gm_live_times_prepare(index, 1, 20, 20, 1); assert(add);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 0, 0);
    assert(gm_live_times_publish(add) == 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 1, 20);
    GmLiveTimesEdit *remove = gm_live_times_prepare(index, 1, 10, 10, -1); assert(remove);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, -1, 1, 10);
    assert(gm_live_times_publish(remove) == 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, -1, 0, 0);
    gm_live_times_finish(remove, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, -1, 1, 10);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 1, 20);
    gm_live_times_finish(add, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 0, 0);
    add = gm_live_times_prepare(index, 1, 20, 20, 1); assert(add);
    gm_live_times_finish(add, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 0, 0);
    add = gm_live_times_prepare(index, 1, 20, 20, 1); assert(add);
    assert(gm_live_times_publish(add) == 0); gm_live_times_finish(add, 1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, 1, 1, 20);
    remove = gm_live_times_prepare(index, 1, 10, 10, -1); assert(remove);
    assert(gm_live_times_publish(remove) == 0); gm_live_times_finish(remove, 1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 15, -1, 0, 0);
    gm_live_times_destroy(index); empty_memory();
}

static void adjacent_invalid(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    change(index, 1, 0, 0, 1);
    const struct { uint64_t generation; double receipt, floor, time; int direction; } cases[] = {
        {0, 0, 0, 0, 1}, {UINT64_C(9007199254740992), 0, 0, 0, 1},
        {UINT64_MAX, 0, 0, 0, 1}, {1, NAN, 0, 0, 1}, {1, 0, NAN, 0, 1},
        {1, 0, 0, NAN, 1}, {1, 0, 0, INFINITY, 1}, {1, 0, 0, -INFINITY, 1},
        {1, 0, 0, 8640000000000001.0, 1}, {1, 0, 0, -8640000000000001.0, 1},
        {1, 0, 0, 0, 0}, {1, 0, 0, 0, 2}, {1, 0, 0, 0, -2},
    };
    double memory[5]; memcpy(memory, gm_live_times_memory(), sizeof(memory));
    for (unsigned i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        double output = 1234;
        assert(!gm_live_times_adjacent(index, cases[i].generation, cases[i].receipt,
            cases[i].floor, cases[i].time, cases[i].direction, &output));
        assert(gm_live_times_error(index) == -1 && output == 0 && !signbit(output));
        adjacent_expect(index, 1, -INFINITY, -INFINITY, 0.5, -1, 1, 0);
        assert(!memcmp(memory, gm_live_times_memory(), sizeof(memory)));
    }
    assert(!gm_live_times_adjacent(index, 1, 0, 0, 0, 1, NULL));
    assert(gm_live_times_error(index) == -1);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, 0, 1, 0, 0);
    adjacent_expect(index, 1, -INFINITY, -INFINITY, -0.5, 1, 1, 0);
    double output = 1234;
    assert(!gm_live_times_adjacent(NULL, 1, 0, 0, 0, 1, &output));
    assert(output == 0 && !signbit(output) && gm_live_times_error(NULL) == -1);
    assert(!gm_live_times_adjacent(NULL, 1, 0, 0, 0, 1, NULL));
    gm_live_times_destroy(index); empty_memory();
}

/* Deliberately simple multiset oracle: scan contributions, then choose one time.
 * It does not use tree metadata, range(), write(), or the production search. */
static void adjacent_model(void) {
    unsigned counts[3][41][13][2] = {{{{0}}}};
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    uint32_t random = 731;
    unsigned present_count = 0, absent_count = 0, previous_count = 0, next_count = 0;
    for (unsigned step = 0; step < 5000; ++step) {
        random = random * 1664525u + 1013904223u;
        unsigned gen = (random >> 8) % 3, instant = (random >> 12) % 41;
        unsigned receipt = (random >> 17) % 13, negative = instant == 20 && ((random >> 24) & 1);
        int delta = counts[gen][instant][receipt][negative] && ((random >> 27) & 1) ? -1 : 1;
        double time = negative ? -0.0 : (double)instant - 20;
        GmLiveTimesEdit *edit = gm_live_times_prepare(index, gen + 1, time, (double)receipt - 6, delta); assert(edit);
        assert(gm_live_times_publish(edit) == 0);
        int commit = step % 7 != 0;
        gm_live_times_finish(edit, commit);
        if (commit) {
            if (delta > 0) ++counts[gen][instant][receipt][negative];
            else --counts[gen][instant][receipt][negative];
        }
        if (step % 17) continue;
        for (unsigned generation = 0; generation < 4; ++generation)
            for (int direction = -1; direction <= 1; direction += 2) {
                double receipt_floor = (double)((random >> 3) % 17) - 8 + 0.5;
                double time_floor = (double)((random >> 7) % 47) - 23 + 0.25;
                double query = (double)((random >> 13) % 47) - 23 + (step % 2 ? 0.5 : 0);
                int present = 0; double expected = 0;
                for (unsigned t = 0; generation < 3 && t < 41; ++t) {
                    double value = (double)t - 20;
                    if (value < time_floor || (direction < 0 ? value >= query : value <= query)) continue;
                    int eligible = 0;
                    for (unsigned receipt_index = 0; receipt_index < 13; ++receipt_index)
                        if ((double)receipt_index - 6 >= receipt_floor)
                            eligible |= counts[generation][t][receipt_index][0] || counts[generation][t][receipt_index][1];
                    if (eligible && (!present || (direction < 0 ? value > expected : value < expected))) {
                        present = 1; expected = value;
                    }
                }
                uint64_t allocated = allocation_calls;
                adjacent_expect(index, generation + 1, receipt_floor, time_floor, query, direction, present, expected);
                assert(allocation_calls == allocated);
                present_count += present; absent_count += !present;
                previous_count += direction < 0; next_count += direction > 0;
            }
    }
    assert(present_count && absent_count && previous_count == next_count);
    gm_live_times_destroy(index); empty_memory();
    printf("{\"oraclePresent\":%u,\"oracleAbsent\":%u,\"previous\":%u,\"next\":%u}\n",
        present_count, absent_count, previous_count, next_count);
}

static void adjacent_sparse(void) {
    GmLiveTimes *index = gm_live_times_create(); assert(index);
    for (unsigned i = 0; i < 100000; ++i) change(index, 1, i, i, 1);
    const struct { double receipt, floor, query; int direction, present; double expected; } cases[] = {
        {-INFINITY, -INFINITY, 50000, -1, 1, 49999},
        {-INFINITY, -INFINITY, 50000, 1, 1, 50001},
        {99990, -INFINITY, 50000, 1, 1, 99990},
        {99990, -INFINITY, 99999, -1, 1, 99998},
        {100000, -INFINITY, 99999, -1, 0, 0},
        {-INFINITY, 99990, 0, 1, 1, 99990},
        {-INFINITY, -INFINITY, 0, -1, 0, 0},
        {-INFINITY, -INFINITY, 99999, 1, 0, 0},
    };
    double memory[5]; memcpy(memory, gm_live_times_memory(), sizeof(memory));
    double maximum = 0, total = 0;
    for (unsigned i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        double work[5]; memcpy(work, gm_live_times_observe(1), sizeof(work));
        uint64_t allocated = allocation_calls; fail_at = 1; allocation_index = 0;
        adjacent_expect(index, 1, cases[i].receipt, cases[i].floor, cases[i].query,
            cases[i].direction, cases[i].present, cases[i].expected);
        assert(allocation_calls == allocated && allocation_index == 0); fail_at = 0;
        const double *after = gm_live_times_observe(0);
        double visited = after[2] - work[2];
        assert(visited > 0 && visited < 100);
        assert(after[0] == work[0] && after[1] == work[1] && after[3] == work[3] && after[4] == work[4]);
        maximum = fmax(maximum, visited); total += visited;
        assert(!memcmp(memory, gm_live_times_memory(), sizeof(memory)));
        memcpy(work, after, sizeof(work));
        adjacent_expect(index, 1, cases[i].receipt, cases[i].floor, cases[i].query,
            cases[i].direction, cases[i].present, cases[i].expected);
        assert(!memcmp(work, gm_live_times_observe(0), sizeof(work)));
    }
    /* These measured representative bounds are not a complexity guarantee for all
     * receipt/generation distributions; interleaved ineligible nodes can cost more. */
    gm_live_times_destroy(index); empty_memory();
    printf("{\"storedTimes\":100000,\"queries\":8,\"queryNodes\":%.0f,\"maximumQueryNodes\":%.0f,\"queryAllocations\":0,\"timesWritten\":0}\n", total, maximum);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "selected-times")) selected_times();
    else if (!strcmp(argv[1], "signed-zero")) signed_zero();
    else if (!strcmp(argv[1], "transactions")) transactions();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "model")) model();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "adjacent-basic")) adjacent_basic();
    else if (!strcmp(argv[1], "adjacent-boundaries")) adjacent_boundaries();
    else if (!strcmp(argv[1], "adjacent-filters")) adjacent_filters();
    else if (!strcmp(argv[1], "adjacent-transactions")) adjacent_transactions();
    else if (!strcmp(argv[1], "adjacent-invalid")) adjacent_invalid();
    else if (!strcmp(argv[1], "adjacent-model")) adjacent_model();
    else if (!strcmp(argv[1], "adjacent-sparse")) adjacent_sparse();
    else return 1;
    if (adjacent_checks) printf("{\"adjacentChecks\":%llu,\"currentBytes\":0}\n", (unsigned long long)adjacent_checks);
    puts("ok"); return 0;
}
