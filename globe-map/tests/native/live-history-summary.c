#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static size_t allocation_calls, fail_at;
static int deny_allocations;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void *__real_realloc(void *pointer, size_t bytes);
void *__wrap_malloc(size_t bytes) {
    ++allocation_calls;
    return deny_allocations || (fail_at && allocation_calls == fail_at) ? NULL : __real_malloc(bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    ++allocation_calls;
    return deny_allocations || (fail_at && allocation_calls == fail_at) ? NULL : __real_calloc(count, bytes);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    ++allocation_calls;
    return deny_allocations || (fail_at && allocation_calls == fail_at) ? NULL : __real_realloc(pointer, bytes);
}

/* The receipt encoding follows the existing independent host query driver.
   The summary candidate is never warmed by its legacy comparison queries. */
#include "attributes.c"
#include "../../native/live-store.c"
#include "../../native/live-snapshot.c"
#include "../../native/live-log.c"
#include "../../native/live-times.c"
#include "../../native/live-coverage.c"
#include "../../native/live-history.c"

static void driver_u32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_f64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static void receipt(GmLiveHistory *owner, double received, double event,
    unsigned count, double end, double issued) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    assert(raw); memset(raw, 0, bytes);
    driver_u32(raw, 1); driver_u32(raw + 8, bytes - 8); driver_u32(raw + 16, count);
    driver_u32(raw + 20, isfinite(issued) ? 7 : 1);
    driver_f64(raw + 24, received); driver_f64(raw + 32, event);
    if (isfinite(issued)) driver_f64(raw + 40, issued);
    for (unsigned i = 0; i < count; ++i) {
        unsigned char *row = raw + 56 + i * 144;
        driver_u32(row, 144); driver_u32(row + 8, 1);
        driver_f64(row + 16, i + 1); driver_f64(row + 56, i + 10);
        if (isfinite(end)) { driver_u32(row + 96, 4); driver_f64(row + 40, end); }
    }
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
}
static void release(GmLiveHistory *owner, GmLiveBudget *budget) {
    assert(gm_live_history_close(owner) == 0);
    gm_live_history_destroy(owner); gm_live_budget_release(budget);
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_history_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_times_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
    const double *memory = gm_allocation_observe(0);
    assert(memory[0] == 0);
    for (unsigned i = 0; i < GM_ALLOCATION_MODULES; ++i) assert(memory[2 + i * 2] == 0);
}
static void no_enumeration(const GmLiveHistory *owner) {
    /* A fresh candidate has no legacy output storage. This checks the observable
       allocation contract without substituting a fake owner or warming its cache. */
    assert(!owner->ranges && !owner->range_capacity);
    assert(!owner->gap_output && !owner->gap_capacity);
    assert(!owner->log->output && !owner->log->output_capacity);
}
static void legacy_summary(GmLiveHistory *owner, double result[27]) {
    memcpy(result, gm_live_history_info(owner), 24 * sizeof(double));
    const double *ranges = gm_live_history_ranges(owner);
    assert(ranges); result[24] = ranges[0]; result[26] = 0;
    for (unsigned i = 0; i < (unsigned)ranges[0]; ++i)
        if (ranges[1 + i * 4] == result[1]) ++result[26];
    const unsigned char *gaps = gm_live_history_gaps(owner);
    assert(gaps); uint32_t count; memcpy(&count, gaps, sizeof(count)); result[25] = count;
}
static void legacy_range(GmLiveHistory *owner, double generation, double result[3]) {
    const double *info = gm_live_history_info(owner);
    assert(info); double clock = info[1];
    const double *ranges = gm_live_history_ranges(owner);
    assert(ranges); memset(result, 0, 3 * sizeof(double));
    for (unsigned i = 0; i < (unsigned)ranges[0]; ++i) {
        const double *row = ranges + 1 + i * 4;
        if (row[0] == clock && row[1] == generation) {
            result[0] = 1; result[1] = row[2]; result[2] = row[3]; break;
        }
    }
}
static void summary(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32);
    assert(budget && owner);
    receipt(owner, 10, 100, 1, INFINITY, INFINITY);
    receipt(owner, 20, 200, 1, INFINITY, INFINITY);
    const double *result = gm_live_history_summary(owner);
    assert(result && result[11] == 1 && result[12] == 10 && result[13] == 20);
    assert(result[24] == 2 && result[25] == 0 && result[26] == 1);
    no_enumeration(owner); release(owner, budget);
}
static void generation_range(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32);
    assert(budget && owner);
    receipt(owner, 10, 100, 1, INFINITY, INFINITY);
    receipt(owner, 20, 200, 1, INFINITY, INFINITY);
    const double *result = gm_live_history_generation_range(owner, 1);
    assert(result && result[0] == 1 && result[1] == 10 && result[2] == 20);
    assert(!gm_live_history_clock(owner, 1));
    result = gm_live_history_generation_range(owner, 1);
    assert(result && result[0] == 1 && result[1] == 100 && result[2] == 200);
    result = gm_live_history_generation_range(owner, 2);
    assert(result && result[0] == 0 && result[1] == 0 && result[2] == 0);
    no_enumeration(owner); release(owner, budget);
}
static void independent(void) {
    unsigned comparisons = 0;
    for (int clock = 0; clock < 2; ++clock) for (int domain = 0; domain < 2; ++domain) {
        GmLiveBudget *budgets[2]; GmLiveHistory *owners[2];
        for (unsigned i = 0; i < 2; ++i) {
            budgets[i] = gm_live_budget_create(64000000);
            owners[i] = gm_live_history_create(budgets[i], clock, 1000, 64000000, 300000, domain, 32);
            assert(owners[i]);
        }
        for (unsigned stage = 0; stage < 6; ++stage) {
            for (unsigned i = 0; i < 2; ++i) {
                GmLiveHistory *owner = owners[i];
                if (stage == 1) receipt(owner, 10, 100, 2, 400, INFINITY);
                else if (stage == 2) assert(!gm_live_history_gap(owner, (const unsigned char *)"network", 7, 150));
                else if (stage == 3) {
                    assert(!gm_live_history_resume(owner));
                    receipt(owner, 20, 200, 1, 350, INFINITY);
                } else if (stage == 4) receipt(owner, 30, 250, 0, INFINITY, INFINITY);
                else if (stage == 5) assert(!gm_live_history_limits(owner, 0, 64000000, -1));
                gm_live_budget_drain(budgets[i]);
            }
            double expected[27]; legacy_summary(owners[0], expected);
            const double *actual = gm_live_history_summary(owners[1]);
            assert(actual && !memcmp(actual, expected, sizeof(expected))); ++comparisons;
            for (unsigned generation = 1; generation <= 3; ++generation) {
                double range[3]; legacy_range(owners[0], generation, range);
                const double *selected = gm_live_history_generation_range(owners[1], generation);
                assert(selected && !memcmp(selected, range, sizeof(range))); ++comparisons;
            }
            assert(gm_live_budget_drain(budgets[0])[0] == 0 && gm_live_budget_drain(budgets[1])[0] == 0);
            no_enumeration(owners[1]);
        }
        for (unsigned i = 0; i < 2; ++i) release(owners[i], budgets[i]);
    }
    printf("{\"comparisons\":%u}\n", comparisons);
}
static void cache_current(void) {
    for (unsigned query = 0; query < 5; ++query) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *owner = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 32);
        assert(owner);
        receipt(owner, 0, 0, 1, 1000, 1); receipt(owner, 1, 100, 1, 150, 2);
        assert(!gm_live_history_recording(owner, 0));
        if (query == 1) {
            const double *range = gm_live_history_generation_range(owner, 1);
            assert(range && range[0] == 1 && range[2] == 1000);
        } else if (query == 2) assert(gm_live_history_summary(owner)[13] == 1000);
        else if (query == 3) { double before[27]; legacy_summary(owner, before); assert(before[13] == 1000); }
        else if (query == 4) {
            assert(!gm_live_history_generation_range(owner, NAN));
            assert(gm_live_history_error(owner) == -1);
        }
        receipt(owner, 2, 200, 0, INFINITY, INFINITY);
        const double *range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1 && range[2] == (query == 2 || query == 3 ? 1000 : 150));
        assert(!gm_live_history_error(owner));
        assert(!gm_live_history_limits(owner, 100, 64000000, -1));
        range = gm_live_history_generation_range(owner, 1);
        assert(range && range[2] == 150);
        if (query != 3) no_enumeration(owner);
        release(owner, budget);
    }
}
static void cache_old_generation(void) {
    double ends[3];
    for (unsigned query = 0; query < 3; ++query) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *owner = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 32);
        receipt(owner, 0, 0, 1, 1000, 1); receipt(owner, 1, 100, 1, 150, 2);
        assert(!gm_live_history_recording(owner, 0));
        receipt(owner, 2, 200, 0, INFINITY, INFINITY);
        assert(!gm_live_history_resume(owner));
        assert(!gm_live_history_recording(owner, 0));
        assert(gm_live_history_generation(owner) == 2);
        /* Latest still belongs to generation 1: its floor is 100 and the
           unadopted validity end is 150. The new current generation is empty. */
        const double *range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1 && range[2] == 150);
        gm_live_budget_drain(budget);
        uint64_t revision = owner->revision, epoch = owner->validity_epoch;
        if (!query) assert(!gm_live_history_info(owner)[11]);
        else if (query == 1) {
            const double *state = gm_live_history_summary(owner);
            assert(state && !state[11] && state[24] == 2 && state[26] == 1);
        } else {
            double state[27]; legacy_summary(owner, state);
            assert(!state[11] && state[24] == 2 && state[26] == 1);
        }
        assert(owner->revision == revision && owner->validity_epoch == epoch);
        assert(gm_live_budget_drain(budget)[0] == 0);
        /* Moving latest into generation 2 lowers the old generation's floor
           to zero. Only all-generation publication has adopted its end. */
        receipt(owner, 3, 300, 0, INFINITY, INFINITY);
        range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1);
        ends[query] = range[2];
        assert(ends[query] == (query ? 150 : 1000));
        range = gm_live_history_generation_range(owner, 2);
        assert(range && !range[0] && !range[1] && !range[2]);
        if (query != 2) no_enumeration(owner);
        release(owner, budget);
    }
    printf("{\"infoOnlyOldEnd\":%.0f,\"summaryOldEnd\":%.0f,\"legacyOldEnd\":%.0f}\n", ends[0], ends[1], ends[2]);
}
static void sparse_clocks(void) {
    for (unsigned mode = 0; mode < 2; ++mode) {
        GmLiveBudget *budgets[2]; GmLiveHistory *owners[2];
        for (unsigned i = 0; i < 2; ++i) {
            budgets[i] = gm_live_budget_create(64000000);
            owners[i] = gm_live_history_create(budgets[i], 1, 1000, 64000000, 300000, 0, 32);
            unsigned char *raw = gm_live_history_reserve(owners[i], 200);
            assert(raw); memset(raw, 0, 200);
            driver_u32(raw, 1); driver_u32(raw + 8, 192); driver_u32(raw + 16, 1);
            driver_u32(raw + 20, mode ? 0 : 1);
            driver_f64(raw + 24, 10); driver_f64(raw + 32, 20);
            unsigned char *row = raw + 56;
            driver_u32(row, 144); driver_u32(row + 8, 1);
            driver_f64(row + 16, 1); driver_f64(row + 56, 10);
            /* Mode 0 has a timeless point but timed receipt evidence. Mode 1
               has no event receipt; disabling recording creates only an arrival gap. */
            if (!mode) { driver_u32(row + 96, 64); driver_u32(row + 132, 3); }
            assert(!gm_live_history_accept(owners[i], 200, 0));
            assert(!gm_live_history_recording(owners[i], 0));
        }
        for (int clock = 1; clock >= 0; --clock) {
            if (!clock) for (unsigned i = 0; i < 2; ++i) assert(!gm_live_history_clock(owners[i], 0));
            double expected[27]; legacy_summary(owners[0], expected);
            const double *state = gm_live_history_summary(owners[1]);
            assert(state && !memcmp(state, expected, sizeof(expected)));
            assert(state[24] == (mode ? 1 : 2) && state[25] == (mode ? 1 : 2));
            assert(state[26] == (mode && clock ? 0 : 1));
            double expected_range[3]; legacy_range(owners[0], 1, expected_range);
            const double *range = gm_live_history_generation_range(owners[1], 1);
            assert(range && !memcmp(range, expected_range, sizeof(expected_range)));
            if (mode && clock) assert(!range[0] && !signbit(range[1]) && !signbit(range[2]));
            else assert(range[0] == 1 && range[1] == (clock ? 20 : 10) && range[2] == range[1]);
        }
        no_enumeration(owners[1]);
        for (unsigned i = 0; i < 2; ++i) release(owners[i], budgets[i]);
    }
}
static void signed_zero(void) {
    for (int clock = 0; clock < 2; ++clock) for (unsigned first = 0; first < 2; ++first) {
        GmLiveBudget *budget = gm_live_budget_create(4096);
        GmLiveHistory *owner = gm_live_history_create(budget, clock, 600000, 4096, 300000, 0, 32);
        double zero = first ? 0.0 : -0.0;
        receipt(owner, zero, zero, 1, INFINITY, INFINITY);
        const double *range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1 && !memcmp(range + 1, &zero, 8) && !memcmp(range + 2, &zero, 8));
        const double *state = gm_live_history_summary(owner);
        assert(state && !memcmp(state + 12, &zero, 8) && !memcmp(state + 13, &zero, 8));
        zero = first ? -0.0 : 0.0;
        receipt(owner, zero, zero, 1, INFINITY, INFINITY);
        range = gm_live_history_generation_range(owner, 1);
        assert(range && signbit(range[1]) && !signbit(range[2]));
        assert(!gm_live_history_limits(owner, 600000, 126, -1));
        range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1 && !memcmp(range + 1, &zero, 8) && !memcmp(range + 2, &zero, 8));
        release(owner, budget);
    }
    for (unsigned edge = 0; edge < 2; ++edge) {
        GmLiveBudget *budget = gm_live_budget_create(4096);
        GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 4096, 300000, 0, 32);
        double time = edge ? 8640000000000000.0 : -8640000000000000.0;
        receipt(owner, time, time, 1, INFINITY, INFINITY);
        const double *range = gm_live_history_generation_range(owner, 1);
        assert(range && range[0] == 1 && range[1] == time && range[2] == time);
        release(owner, budget);
    }
}
static void invalid_lifetime(void) {
    assert(!gm_live_history_summary(NULL));
    assert(!gm_live_history_generation_range(NULL, 1));
    GmLiveBudget *budget = gm_live_budget_create(1000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32);
    receipt(owner, 10, 100, 1, INFINITY, INFINITY);
    const double *state = gm_live_history_summary(owner);
    const double *range = gm_live_history_generation_range(owner, 1);
    assert(state && range && state != range);
    double saved_state[27], saved_range[3], budget_before[3];
    memcpy(saved_state, state, sizeof(saved_state)); memcpy(saved_range, range, sizeof(saved_range));
    memcpy(budget_before, gm_live_budget_info(budget), sizeof(budget_before));
    gm_live_budget_drain(budget);
    const double invalid[] = {0, -0.0, -1, 0.5, 9007199254740992.0, NAN, INFINITY, -INFINITY};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        assert(!gm_live_history_generation_range(owner, invalid[i]) && gm_live_history_error(owner) == -1);
        assert(!memcmp(state, saved_state, sizeof(saved_state)) && !memcmp(range, saved_range, sizeof(saved_range)));
        assert(!memcmp(budget_before, gm_live_budget_info(budget), sizeof(budget_before)));
        assert(gm_live_budget_drain(budget)[0] == 0);
    }
    const double *empty = gm_live_history_generation_range(owner, 9007199254740991.0);
    assert(empty == range && empty[0] == 0 && empty[1] == 0 && empty[2] == 0 && !signbit(empty[1]) && !signbit(empty[2]));
    assert(gm_live_history_error(owner) == 0 && !memcmp(state, saved_state, sizeof(saved_state)));
    range = gm_live_history_generation_range(owner, 1);
    assert(!memcmp(range, saved_range, sizeof(saved_range)));
    assert(gm_live_history_summary(owner) == state && !memcmp(range, saved_range, sizeof(saved_range)));
    /* Ordinary diagnostics and the other new query cannot overwrite either fixed result. */
    gm_live_history_info(owner); gm_live_history_projection_info(owner); gm_live_history_pin_info(owner);
    assert(!memcmp(state, saved_state, sizeof(saved_state)) && !memcmp(range, saved_range, sizeof(saved_range)));
    no_enumeration(owner);
    assert(!gm_live_history_close(owner));
    assert(!gm_live_history_summary(owner) && gm_live_history_error(owner) == -1);
    assert(!gm_live_history_generation_range(owner, 1) && gm_live_history_error(owner) == -1);
    assert(!memcmp(state, saved_state, sizeof(saved_state)) && !memcmp(range, saved_range, sizeof(saved_range)));
    gm_live_history_destroy(owner); gm_live_budget_release(budget);
}
static void retention(void) {
    for (int domain = 0; domain < 2; ++domain) {
        GmLiveBudget *budgets[2]; GmLiveHistory *owners[2];
        for (unsigned i = 0; i < 2; ++i) {
            budgets[i] = gm_live_budget_create(64000000);
            owners[i] = gm_live_history_create(budgets[i], 1, 100, 64000000, 300000, domain, 32);
            receipt(owners[i], 1000, 100, 1, 1100, INFINITY);
            receipt(owners[i], 1001, 1000, 1, 1200, INFINITY);
            assert(!gm_live_history_resume(owners[i]));
            receipt(owners[i], 1002, 10, 1, 100, INFINITY);
        }
        for (unsigned stage = 0; stage < 3; ++stage) {
            if (stage) for (unsigned i = 0; i < 2; ++i)
                assert(!gm_live_history_limits(owners[i], stage == 1 ? 0 : 100, stage == 1 ? 0 : 64000000, -1));
            for (unsigned generation = 1; generation <= 3; ++generation) {
                double expected[3]; legacy_range(owners[0], generation, expected);
                const double *actual = gm_live_history_generation_range(owners[1], generation);
                assert(actual && !memcmp(actual, expected, sizeof(expected)));
            }
            double expected[27]; legacy_summary(owners[0], expected);
            assert(!memcmp(gm_live_history_summary(owners[1]), expected, sizeof(expected)));
        }
        no_enumeration(owners[1]);
        for (unsigned i = 0; i < 2; ++i) release(owners[i], budgets[i]);
    }
}
static void scale(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 32);
    unsigned char reason[4096]; memset(reason, 'x', sizeof(reason));
    for (unsigned i = 0; i < 64; ++i) {
        if (i) assert(!gm_live_history_resume(owner));
        receipt(owner, i * 10, i * 10, 1, INFINITY, INFINITY);
        reason[0] = (unsigned char)('A' + i % 26);
        assert(!gm_live_history_gap(owner, reason, sizeof(reason), i * 10 + 1));
    }
    double ledger[20], work[5];
    memcpy(ledger, gm_allocation_observe(1), sizeof(ledger));
    memcpy(work, gm_live_times_observe(1), sizeof(work));
    size_t calls = allocation_calls; deny_allocations = 1;
    const double *state = gm_live_history_summary(owner);
    assert(state && state[24] == 128 && state[25] == 128 && state[26] == 64);
    for (unsigned generation = 1; generation <= 65; ++generation) {
        const double *range = gm_live_history_generation_range(owner, generation);
        assert(range && range[0] == (generation <= 64));
        if (generation <= 64) assert(range[1] == (generation - 1) * 10 && range[2] == range[1]);
    }
    deny_allocations = 0;
    assert(allocation_calls == calls);
    assert(!memcmp(ledger, gm_allocation_observe(1), sizeof(ledger)));
    const double *after = gm_live_times_observe(0);
    assert(after[2] > work[2] && after[3] == work[3]);
    no_enumeration(owner);
    printf("{\"generations\":64,\"rangeRows\":%.0f,\"gaps\":%.0f,\"reasonBytes\":4096,\"summaryBytes\":216,\"rangeBytes\":24,\"queryAllocations\":0,\"writtenTimes\":0,\"visitedTimeNodes\":%.0f}\n", state[24], state[25], after[2] - work[2]);
    release(owner, budget);
}
static void observation(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 32);
    receipt(owner, 0, 0, 1, 1000, 1); receipt(owner, 1, 100, 1, 150, 2);
    assert(!gm_live_history_pin(owner, 50, -1, 1, -1));
    gm_live_budget_drain(budget);
    double state[27], range[3], pool[3], pin[4], work[29];
    memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
    memcpy(pin, gm_live_history_pin_info(owner), sizeof(pin));
    memcpy(work, gm_live_history_observe(0), sizeof(work));
    memcpy(state, gm_live_history_summary(owner), sizeof(state));
    memcpy(range, gm_live_history_generation_range(owner, 1), sizeof(range));
    assert(!memcmp(work, gm_live_history_observe(1), sizeof(work)));
    size_t calls = allocation_calls; deny_allocations = 1;
    assert(!memcmp(state, gm_live_history_summary(owner), sizeof(state)));
    assert(!memcmp(range, gm_live_history_generation_range(owner, 1), sizeof(range)));
    deny_allocations = 0; assert(calls == allocation_calls);
    const double *after = gm_live_history_observe(0);
    assert(after[14] > work[14]);
    assert(!memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
    assert(!memcmp(pin, gm_live_history_pin_info(owner), sizeof(pin)));
    assert(gm_live_budget_drain(budget)[0] == 0);
    no_enumeration(owner); release(owner, budget);
}
static void allocation(void) {
    unsigned rejected = 0;
    for (unsigned attempt = 1; attempt < 100; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *existing = gm_live_history_create(budget, 0, 1000, 64000000, 300000, 0, 32);
        receipt(existing, 10, 20, 1, INFINITY, INFINITY);
        double state[27], ledger[20], pool[3];
        memcpy(state, gm_live_history_summary(existing), sizeof(state));
        memcpy(pool, gm_live_budget_info(budget), sizeof(pool)); gm_live_budget_drain(budget);
        memcpy(ledger, gm_allocation_observe(0), sizeof(ledger));
        fail_at = allocation_calls + attempt;
        GmLiveHistory *candidate = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 32);
        fail_at = 0;
        if (!candidate) {
            ++rejected;
            assert(!memcmp(state, gm_live_history_summary(existing), sizeof(state)));
            assert(!memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
            assert(!memcmp(ledger, gm_allocation_observe(0), sizeof(ledger)));
            assert(gm_live_budget_drain(budget)[0] == 0);
            candidate = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 32);
            assert(candidate);
        }
        const double *empty = gm_live_history_summary(candidate);
        assert(empty && !empty[11] && !empty[24] && !empty[25] && !empty[26]);
        assert(!gm_live_history_close(candidate)); gm_live_history_destroy(candidate);
        release(existing, budget); empty_memory();
        if (rejected != attempt) break;
    }
    assert(rejected > 0 && rejected < 99);
    printf("{\"creationFailures\":%u,\"ownerBytes\":%zu,\"savedBytes\":%zu,\"outputBytes\":240}\n", rejected, sizeof(GmLiveHistory), sizeof(HistorySaved));
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "summary")) summary();
    else if (!strcmp(argv[1], "generation-range")) generation_range();
    else if (!strcmp(argv[1], "independent")) independent();
    else if (!strcmp(argv[1], "cache-current")) cache_current();
    else if (!strcmp(argv[1], "cache-old-generation")) cache_old_generation();
    else if (!strcmp(argv[1], "sparse-clocks")) sparse_clocks();
    else if (!strcmp(argv[1], "signed-zero")) signed_zero();
    else if (!strcmp(argv[1], "invalid-lifetime")) invalid_lifetime();
    else if (!strcmp(argv[1], "retention")) retention();
    else if (!strcmp(argv[1], "scale")) scale();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else assert(0);
    empty_memory(); puts("ok"); return 0;
}
