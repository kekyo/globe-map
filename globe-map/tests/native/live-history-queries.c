#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocation_index, fail_at;
static void *test_malloc(size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return malloc(bytes);
}
static void *test_calloc(size_t count, size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return calloc(count, bytes);
}
#define malloc test_malloc
#define calloc test_calloc
#include "attributes.c"
#include "../../native/live-store.c"
#include "../../native/live-snapshot.c"
#include "../../native/live-log.c"
#include "../../native/live-times.c"
#include "../../native/live-coverage.c"
#include "../../native/live-history.c"
#undef malloc
#undef calloc

static void driver_put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_put64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static void receipt(GmLiveHistory *owner, double received, double event, unsigned count, double end, int batch) {
    uint32_t size = 56 + count * 144;
    unsigned char *p = gm_live_history_reserve(owner, size);
    assert(p); memset(p, 0, size);
    driver_put32(p, 1); driver_put32(p + 8, size - 8); driver_put32(p + 12, (uint32_t)batch);
    driver_put32(p + 16, count); driver_put32(p + 20, 1); driver_put64(p + 24, received); driver_put64(p + 32, event);
    for (unsigned i = 0; i < count; ++i) {
        unsigned char *row = p + 56 + i * 144;
        driver_put32(row, 144); driver_put32(row + 8, 1); driver_put64(row + 16, i + 1); driver_put64(row + 56, i + 1);
        if (isfinite(end)) { driver_put32(row + 96, 4); driver_put64(row + 40, end); }
    }
    assert(gm_live_history_accept(owner, size, 0) == 0);
}
static void clean(GmLiveHistory *owner, GmLiveBudget *budget) {
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner); gm_live_budget_release(budget);
    const double *memory = gm_live_store_memory();
    for (unsigned i = 0; i < 10; ++i) assert(memory[i] == 0);
    memory = gm_live_log_memory(); for (unsigned i = 0; i < 3; ++i) assert(memory[i] == 0);
    memory = gm_live_history_memory(); for (unsigned i = 0; i < 5; ++i) assert(memory[i] == 0);
    memory = gm_live_times_memory(); for (unsigned i = 0; i < 5; ++i) assert(memory[i] == 0);
    memory = gm_live_coverage_memory(); for (unsigned i = 0; i < 5; ++i) assert(memory[i] == 0);
}

static void ranges(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32);
    assert(budget && owner);
    receipt(owner, 10, 10, 2, 100, 0);
    fail_at = 1; allocation_index = 0;
    const double *info = gm_live_history_info(owner);
    assert(info && info[11] == 1 && info[12] == 10 && info[13] == 100 && allocation_index == 0);
    fail_at = 0;
    receipt(owner, 20, 20, 1, 100, 0);
    info = gm_live_history_info(owner);
    assert(info[13] == 100 && info[16] == 2);
    const double *output = gm_live_history_ranges(owner);
    assert(output && output[0] == 2 && output[4] == 100 && output[8] == 100);
    clean(owner, budget);
}

static void generations(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 100, 1000000, 300000, 0, 32);
    assert(budget && owner);
    receipt(owner, 1000, 100, 1, INFINITY, 0);
    receipt(owner, 1001, 1000, 1, INFINITY, 0);
    const double *times = gm_live_history_times(owner, 1);
    assert(times && times[0] == 1 && times[1] == 1000);
    assert(gm_live_history_resume(owner) == 0);
    receipt(owner, 1002, 10, 1, INFINITY, 0);
    times = gm_live_history_times(owner, 2);
    assert(times && times[0] == 1 && times[1] == 10);
    times = gm_live_history_times(owner, 1);
    assert(times && times[0] == 1 && times[1] == 1000);
    const double *info = gm_live_history_info(owner);
    assert(info[11] == 1 && info[12] == 10 && info[13] == 10);
    clean(owner, budget);
}

static void retained(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 100, 1000000, 300000, 0, 32);
    assert(budget && owner && gm_live_history_recording(owner, 0) == 0);
    receipt(owner, 10, 10, 1, 20, 0); receipt(owner, 100, 100, 0, INFINITY, 1);
    GmLiveSelection *selected = gm_live_history_select(owner, -1, 0, 0);
    assert(selected && gm_live_selection_info(selected)[3] == 0); gm_live_selection_destroy(selected);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_history_contains(owner, 1, 1, NULL, 0, 1) == 1 && allocation_index == 0);
    assert(gm_live_history_contains(owner, 1, 2, NULL, 0, 1) == 0 && allocation_index == 0);
    fail_at = 0;
    clean(owner, budget);
}

static void output_allocation(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32);
    assert(budget && owner);
    receipt(owner, 10, 10, 1, INFINITY, 0);
    assert(gm_live_history_gap(owner, (const unsigned char *)"retry", 5, 11) == 0);
    double before[24]; memcpy(before, gm_live_history_info(owner), sizeof(before));
    for (unsigned query = 0; query < 3; ++query) {
        fail_at = 1; allocation_index = 0;
        const void *failed = query == 0 ? (const void *)gm_live_history_ranges(owner) :
            query == 1 ? (const void *)gm_live_history_times(owner, 1) : (const void *)gm_live_history_gaps(owner);
        assert(!failed && gm_live_history_error(owner) == 1 && allocation_index == 1);
        assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)) && allocation_index == 1);
        fail_at = 0;
        const void *retried = query == 0 ? (const void *)gm_live_history_ranges(owner) :
            query == 1 ? (const void *)gm_live_history_times(owner, 1) : (const void *)gm_live_history_gaps(owner);
        assert(retried && gm_live_history_error(owner) == 0);
        assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)));
    }
    clean(owner, budget);
}

static void adjacent(void) {
    assert(!gm_live_history_adjacent(NULL, 0, 1, 1));
    for (int clock = 0; clock < 2; ++clock) {
        GmLiveBudget *budget = gm_live_budget_create(1000000);
        GmLiveHistory *owner = gm_live_history_create(budget, clock, 1000, 1000000, 300000, 0, 32);
        assert(budget && owner);
        const double *out = gm_live_history_adjacent(owner, 0.5, 1, 1);
        assert(out && out[0] == 0 && out[1] == 0 && !signbit(out[1]));
        receipt(owner, -10, -100, 1, INFINITY, 0);
        receipt(owner, 0, 0, 1, INFINITY, 0);
        receipt(owner, 10, 100, 1, INFINITY, 0);
        double expected_times[] = {clock ? -100 : -10, 0, clock ? 100 : 10};
        double queries[] = {-8640000000000000.0, -101, -100, -99.5, -10.5, -10, -0.5,
            -0.0, 0, 0.5, 9.5, 10, 100, 8640000000000000.0};
        double memory_before[5], work_before[5];
        memcpy(memory_before, gm_live_history_memory(), sizeof(memory_before));
        memcpy(work_before, gm_live_times_observe(1), sizeof(work_before));
        fail_at = 1; allocation_index = 0;
        for (unsigned q = 0; q < sizeof(queries) / sizeof(*queries); ++q) for (int direction = -1; direction <= 1; direction += 2) {
            int found = 0; double expected = 0;
            for (unsigned i = 0; i < 3; ++i) {
                int eligible = direction < 0 ? expected_times[i] < queries[q] : expected_times[i] > queries[q];
                if (eligible && (!found || (direction < 0 ? expected_times[i] > expected : expected_times[i] < expected))) { found = 1; expected = expected_times[i]; }
            }
            out = gm_live_history_adjacent(owner, queries[q], direction, 1);
            assert(out && out[0] == found && !memcmp(out + 1, &expected, sizeof(expected)));
        }
        double invalid_time[] = {NAN, INFINITY, -INFINITY, 8640000000000001.0, -8640000000000001.0};
        for (unsigned i = 0; i < sizeof(invalid_time) / sizeof(*invalid_time); ++i) {
            assert(!gm_live_history_adjacent(owner, invalid_time[i], 1, 1)); assert(gm_live_history_error(owner) == -1);
        }
        double invalid_generation[] = {0, -1, 0.5, 9007199254740992.0, NAN, INFINITY};
        for (unsigned i = 0; i < sizeof(invalid_generation) / sizeof(*invalid_generation); ++i) {
            assert(!gm_live_history_adjacent(owner, 0, 1, invalid_generation[i])); assert(gm_live_history_error(owner) == -1);
        }
        assert(!gm_live_history_adjacent(owner, 0, 0, 1) && gm_live_history_error(owner) == -1);
        assert(!gm_live_history_adjacent(owner, 0, 2, 1) && gm_live_history_error(owner) == -1);
        out = gm_live_history_adjacent(owner, -0.5, 1, 1);
        assert(out && out[0] == 1 && out[1] == 0 && !signbit(out[1]) && gm_live_history_error(owner) == 0);
        assert(allocation_index == 0); fail_at = 0;
        const double *work_after = gm_live_times_observe(0);
        assert(work_after[2] > work_before[2] && work_after[3] == work_before[3]);
        assert(!memcmp(memory_before, gm_live_history_memory(), sizeof(memory_before)));
        GmLiveHistory *other = gm_live_history_create(budget, clock, 1000, 1000000, 300000, 0, 32); assert(other);
        receipt(other, 777, 777, 1, INFINITY, 0);
        double saved[2]; memcpy(saved, out, sizeof(saved));
        const double *independent = gm_live_history_adjacent(other, 776.5, 1, 1);
        assert(independent && independent[0] == 1 && independent[1] == 777 && !memcmp(saved, out, sizeof(saved)));
        assert(gm_live_history_close(other) == 0); gm_live_history_destroy(other);
        assert(gm_live_history_close(owner) == 0);
        assert(!gm_live_history_adjacent(owner, 0, 1, 1) && gm_live_history_error(owner) == -1);
        clean(owner, budget);
    }
}

static void adjacent_filters(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 10, 1000000, 300000, 0, 32);
    assert(budget && owner);
    // Receipt 90 contributes native instants 80 and 90; receipt 85 contributes 85.
    for (unsigned batch = 0; batch < 2; ++batch) {
        unsigned count = batch ? 1 : 2; uint32_t size = 56 + count * 144;
        unsigned char *p = gm_live_history_reserve(owner, size); assert(p); memset(p, 0, size);
        driver_put32(p, 1); driver_put32(p + 8, size - 8); driver_put32(p + 12, 1);
        driver_put32(p + 16, count); driver_put32(p + 20, 1);
        driver_put64(p + 24, batch + 1); driver_put64(p + 32, batch ? 85 : 90);
        for (unsigned i = 0; i < count; ++i) {
            unsigned char *row = p + 56 + i * 144; driver_put32(row, 144); driver_put32(row + 8, 1);
            driver_put64(row + 16, i + 1); driver_put64(row + 24, batch ? 85 : 80 + i * 10);
            driver_put32(row + 96, 1);
        }
        assert(gm_live_history_accept(owner, size, 0) == 0);
    }
    const double *out = gm_live_history_adjacent(owner, 89, -1, 1); assert(out && out[0] == 1 && out[1] == 85);
    out = gm_live_history_adjacent(owner, 85, -1, 1); assert(out && out[0] == 1 && out[1] == 80);
    assert(gm_live_history_recording(owner, 0) == 0);
    receipt(owner, 3, 100, 0, INFINITY, 0);
    // Receipt-floor filtering removes 85; the independent native floor removes 80.
    out = gm_live_history_adjacent(owner, 100, -1, 1); assert(out && out[0] == 1 && out[1] == 90);
    out = gm_live_history_adjacent(owner, 90, -1, 1); assert(out && out[0] == 0 && out[1] == 0);
    assert(gm_live_history_limits(owner, 10, 1000000, 1) == 0);
    out = gm_live_history_adjacent(owner, 89, -1, 1); assert(out && out[0] == 1 && out[1] == 85);
    assert(gm_live_history_clock(owner, 0) == 0);
    out = gm_live_history_adjacent(owner, 1.5, 1, 1); assert(out && out[0] == 1 && out[1] == 2);
    assert(gm_live_history_clock(owner, 1) == 0 && gm_live_history_limits(owner, 10, 1000000, 0) == 0);
    assert(gm_live_history_resume(owner) == 0 && gm_live_history_generation(owner) == 2);
    receipt(owner, 4, -10, 1, INFINITY, 0);
    out = gm_live_history_adjacent(owner, -9.5, -1, 2); assert(out && out[0] == 1 && out[1] == -10);
    out = gm_live_history_adjacent(owner, 89, -1, 1); assert(out && out[0] == 1 && out[1] == 85);
    assert(gm_live_history_limits(owner, 0, 1000000, 0) == 0);
    receipt(owner, 100, 100, 1, INFINITY, 0);
    // Arrival expiry uses each receipt's generation; its last old-generation receipt remains.
    out = gm_live_history_adjacent(owner, 101, -1, 1); assert(out && out[0] == 1 && out[1] == 85);
    out = gm_live_history_adjacent(owner, 101, -1, 2); assert(out && out[0] == 1 && out[1] == 100);
    assert(gm_live_history_limits(owner, 0, 0, 0) == 0);
    out = gm_live_history_adjacent(owner, 101, -1, 1); assert(out && out[0] == 0 && out[1] == 0);
    out = gm_live_history_adjacent(owner, 101, -1, 2); assert(out && out[0] == 0 && out[1] == 0);
    clean(owner, budget);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "ranges")) ranges();
    else if (!strcmp(argv[1], "generations")) generations();
    else if (!strcmp(argv[1], "retained")) retained();
    else if (!strcmp(argv[1], "output-allocation")) output_allocation();
    else if (!strcmp(argv[1], "adjacent")) adjacent();
    else if (!strcmp(argv[1], "adjacent-filters")) adjacent_filters();
    else return 1;
    puts("ok"); return 0;
}
