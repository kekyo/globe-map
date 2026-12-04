#include "time-schedule.h"
#include "history.h"
#include "live-history.h"
#include "live-log.h"
#include "live-times.h"
#include "live-coverage.h"
#include "live-snapshot.h"
#include "allocation-observation.h"
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void *__real_malloc(size_t size);
void *__real_calloc(size_t count, size_t size);
void *__real_realloc(void *pointer, size_t size);
void __real_free(void *pointer);
static int observe_allocations, track_schedule;
static size_t allocation_calls, free_calls, fail_at, tracked_bytes, tracked_peak;
static size_t enumeration_calls;
static struct { void *pointer; size_t bytes; } tracked[32];
static int rejected(void) {
    if (observe_allocations) ++allocation_calls;
    return fail_at && allocation_calls == fail_at;
}
static void tracked_add(void *pointer, size_t bytes) {
    if (!pointer || !track_schedule) return;
    for (size_t i = 0; i < 32; ++i) if (!tracked[i].pointer) {
        tracked[i].pointer = pointer; tracked[i].bytes = bytes;
        tracked_bytes += bytes;
        if (tracked_bytes > tracked_peak) tracked_peak = tracked_bytes;
        return;
    }
    assert(!"schedule fixture allocation ledger exhausted");
}
static size_t tracked_remove(void *pointer) {
    for (size_t i = 0; i < 32; ++i) if (pointer && tracked[i].pointer == pointer) {
        size_t bytes = tracked[i].bytes; tracked_bytes -= bytes;
        tracked[i].pointer = NULL; tracked[i].bytes = 0; return bytes;
    }
    return 0;
}
void *__wrap_malloc(size_t size) {
    if (rejected()) return NULL;
    void *pointer = __real_malloc(size); tracked_add(pointer, size); return pointer;
}
void *__wrap_calloc(size_t count, size_t size) {
    if (rejected()) return NULL;
    void *pointer = __real_calloc(count, size); tracked_add(pointer, count * size); return pointer;
}
void *__wrap_realloc(void *pointer, size_t size) {
    if (rejected()) return NULL;
    /* Removing by identity before realloc avoids evaluating a released pointer. */
    size_t previous = tracked_remove(pointer);
    void *next = __real_realloc(pointer, size);
    if (next) tracked_add(next, size);
    else if (size && previous) tracked_add(pointer, previous);
    return next;
}
void __wrap_free(void *pointer) {
    if (observe_allocations) ++free_calls;
    (void)tracked_remove(pointer); __real_free(pointer);
}
const double *__real_gm_history_times(const GmHistory *history, uint32_t *count);
const double *__real_gm_history_times_pointer(const GmHistory *history);
uint32_t __real_gm_history_times_count(const GmHistory *history);
const double *__real_gm_live_history_times(GmLiveHistory *history, double generation);
const double *__wrap_gm_history_times(const GmHistory *history, uint32_t *count) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_history_times(history, count);
}
const double *__wrap_gm_history_times_pointer(const GmHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_history_times_pointer(history);
}
uint32_t __wrap_gm_history_times_count(const GmHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_history_times_count(history);
}
const double *__wrap_gm_live_history_times(GmLiveHistory *history, double generation) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_times(history, generation);
}
const double *__real_gm_live_history_info(GmLiveHistory *history);
const double *__real_gm_live_history_summary(GmLiveHistory *history);
const double *__real_gm_live_history_generation_range(GmLiveHistory *history, double generation);
const double *__real_gm_live_history_ranges(GmLiveHistory *history);
const unsigned char *__real_gm_live_history_gaps(GmLiveHistory *history);
const double *__real_gm_live_log_times(GmLiveLog *log, int clock, double generation);
const double *__wrap_gm_live_history_info(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_info(history);
}
const double *__wrap_gm_live_history_summary(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_summary(history);
}
const double *__wrap_gm_live_history_generation_range(GmLiveHistory *history, double generation) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_generation_range(history, generation);
}
const double *__wrap_gm_live_history_ranges(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_ranges(history);
}
const unsigned char *__wrap_gm_live_history_gaps(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_gaps(history);
}
const double *__wrap_gm_live_log_times(GmLiveLog *log, int clock, double generation) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_log_times(log, clock, generation);
}

static void put32(unsigned char *at, uint32_t value) { memcpy(at, &value, sizeof(value)); }
static void put64(unsigned char *at, double value) { memcpy(at, &value, sizeof(value)); }

/* Public wire construction adapted from tests/native/time-schedule.c at 42be26d.
 * Each record has its own numeric ID; no product-internal fields are accessed. */
static GmHistory *finite(const double *times, uint32_t count, double end) {
    GmHistory *owner = gm_history_create(); assert(owner);
    uint32_t bytes = 8 + count * GM_HISTORY_INPUT_RECORD;
    unsigned char *input = gm_history_reserve(owner, bytes); assert(input);
    memset(input, 0, bytes); put32(input, count);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 8 + i * GM_HISTORY_INPUT_RECORD;
        put32(row, GM_HISTORY_INPUT_RECORD); put32(row + 8, 1);
        put64(row + 16, i + 1); put64(row + 24, times[i]);
        if (isfinite(end)) { put64(row + 32, end); put32(row + 84, GM_HISTORY_FLAG_END); }
    }
    assert(gm_history_append(owner, bytes) == 0);
    assert(gm_history_seal(owner) == 0); return owner;
}

/* Public receipt wire adapted from tests/native/time-schedule.c at
 * 42be26d; ordinary snapshots carry one point and optional explicit validity. */
static void receipt_issued(GmLiveHistory *owner, double received, double event,
    double end, uint32_t count, double issued) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *input = gm_live_history_reserve(owner, bytes); assert(input);
    memset(input, 0, bytes); put32(input, 1); put32(input + 8, bytes - 8);
    put32(input + 16, count); put32(input + 20, isfinite(issued) ? 7 : 1);
    if (isfinite(issued)) put64(input + 40, issued);
    put64(input + 24, received); put64(input + 32, event);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 56 + i * 144;
        put32(row, 144); put32(row + 8, 1); put64(row + 16, i + 1);
        if (isfinite(end)) { put32(row + 96, 4); put64(row + 40, end); }
    }
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
}

static void receipt(GmLiveHistory *owner, double received, double event, double end, uint32_t count) {
    receipt_issued(owner, received, event, end, count, INFINITY);
}

static void empty_memory(void) {
    const double *memory = gm_time_schedule_memory();
    assert(memory[0] == 0 && memory[1] == 0 && memory[2] == 0 && tracked_bytes == 0);
    const double *query = gm_time_query_memory();
    assert(!query[0] && !query[1] && !query[2] && !query[3] && !query[4] && !query[6]);
    for (unsigned i = 0; i < 6; ++i) assert(gm_history_memory()[i] == 0);
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_live_history_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_times_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
    assert(gm_allocation_observe(0)[0] == 0);
}

static void close_live(GmLiveHistory *live, GmLiveBudget *budget) {
    assert(gm_live_history_close(live) == 0); gm_live_history_destroy(live);
    gm_live_budget_release(budget);
}

static void mixed(void) {
    double time = 10, values[] = {-5, 12};
    GmHistory *history = finite(&time, 1, 1000);
    GmTimeSchedule *regular = NULL, *list = NULL;
    assert(!gm_time_schedule_create_regular(0, 17, 10, &regular));
    assert(!gm_time_schedule_create_list(values, 2, &list));
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 1, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 1, 20, 150, 1);
    double output[] = {99, -999};
    assert(!gm_live_history_latest_time(live, output));
    assert(output[0] == 1 && output[1] == 20);
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=regular},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=list},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=0},
    };
    assert(!gm_time_sources_latest(sources, 4, output));
    assert(output[0] == 1 && output[1] == 20);
    assert(!gm_time_sources_latest(sources, 1, output));
    assert(output[0] == 1 && output[1] == 10);
    assert(gm_history_info(history)[5] == 1000);
    assert(!gm_time_sources_latest(sources + 1, 1, output));
    assert(output[0] == 1 && output[1] == 17);
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSource *input = gm_time_query_reserve(query, 4); assert(input);
    memcpy(input, sources, sizeof(sources));
    const double *result = gm_time_query_latest(query, 4);
    assert(result && result[0] == 1 && result[1] == 20);
    gm_time_query_destroy(query);
    gm_time_schedule_destroy(regular); gm_time_schedule_destroy(list);
    gm_history_destroy(history); close_live(live, budget); empty_memory();
    puts("{\"latest\":20,\"finiteLatest\":10,\"finiteRangeEnd\":1000,\"regularDeclaredEnd\":17}");
}
static void equals(const double *actual, int present, double expected) {
    assert(actual);
    if (actual[0] != present || memcmp(actual + 1, &expected, sizeof(expected)))
        fprintf(stderr, "got [%.0f,%.17g sign%d], expected [%d,%.17g sign%d]\n",
            actual[0], actual[1], !!signbit(actual[1]), present, expected, !!signbit(expected));
    assert(actual[0] == present && !memcmp(actual + 1, &expected, sizeof(expected)));
}
static void latest(const GmTimeSource *sources, size_t count, int present, double expected) {
    double result[] = {123, 456};
    assert(!gm_time_sources_latest(sources, count, result)); equals(result, present, expected);
}
static GmLiveHistory *live_create(GmLiveBudget **budget, int clock, double retention) {
    *budget = gm_live_budget_create(64000000); assert(*budget);
    GmLiveHistory *live = gm_live_history_create(*budget, clock, retention, 64000000, 300000, 0, 32);
    assert(live); return live;
}
static void absent(void) {
    GmHistory *empty = finite(NULL, 0, INFINITY);
    GmHistory *timeless = gm_history_create(); assert(timeless);
    unsigned char *raw = gm_history_reserve(timeless, 128); assert(raw);
    memset(raw, 0, 128); put32(raw, 1); put32(raw + 8, 120);
    put32(raw + 16, 1); put64(raw + 24, 1); put32(raw + 92, GM_HISTORY_FLAG_TIMELESS);
    assert(!gm_history_append(timeless, 128) && !gm_history_seal(timeless));
    GmLiveBudget *budget; GmLiveHistory *live = live_create(&budget, 1, 1000);
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=empty},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=timeless},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=-0.0},
    };
    latest(NULL, 0, 0, 0); latest(sources, 3, 0, 0);
    double result[2]; assert(!gm_live_history_latest_time(live, result)); equals(result, 0, 0);
    /* A snapshot without event metadata still establishes arrival receipt evidence. */
    raw = gm_live_history_reserve(live, 56); assert(raw); memset(raw, 0, 56);
    put32(raw, 1); put32(raw + 8, 48); put64(raw + 24, 10);
    assert(!gm_live_history_accept(live, 56, 0));
    latest(sources, 3, 0, 0);
    assert(!gm_live_history_clock(live, 0)); latest(sources, 3, 1, 10);
    assert(!gm_live_history_clock(live, 1)); latest(sources, 3, 0, 0);
    receipt(live, 20, 30, INFINITY, 0); latest(sources, 3, 1, 30);
    assert(!gm_live_history_reset(live)); latest(sources, 3, 0, 0);
    gm_history_destroy(empty); gm_history_destroy(timeless); close_live(live, budget); empty_memory();
}

static void numeric(void) {
    double values[] = {-8640000000000000.0, -91, -0.0, 0.0, 8640000000000000.0};
    unsigned comparisons = 0;
    for (unsigned i = 0; i < sizeof(values) / sizeof(*values); ++i) {
        double value = values[i]; GmTimeSchedule *list = NULL, *regular = NULL;
        assert(!gm_time_schedule_create_list(&value, 1, &list));
        assert(!gm_time_schedule_create_regular(value, value, 9007199254740991.0, &regular));
        GmHistory *history = finite(&value, 1, INFINITY);
        GmLiveBudget *budget; GmLiveHistory *live = live_create(&budget, 0, 1000);
        receipt(live, value, value, INFINITY, 1);
        GmTimeSource sources[] = {
            {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=list},
            {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=regular},
            {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
            {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live},
        };
        /* Read the pre-existing metadata only on an independent live owner. */
        GmLiveBudget *oracle_budget; GmLiveHistory *oracle = live_create(&oracle_budget, 0, 1000);
        receipt(oracle, value, value, INFINITY, 1);
        double live_expected = gm_live_history_info(oracle)[15];
        double finite_expected = gm_history_info(history)[7];
        latest(sources, 1, 1, value); latest(sources + 1, 1, 1, value);
        latest(sources + 2, 1, 1, finite_expected); latest(sources + 3, 1, 1, live_expected);
        comparisons += 4;
        close_live(oracle, oracle_budget); close_live(live, budget);
        gm_history_destroy(history); gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular);
    }
    GmTimeSchedule *negative = NULL, *positive = NULL;
    double minus = -0.0, plus = 0.0;
    assert(!gm_time_schedule_create_list(&minus, 1, &negative));
    assert(!gm_time_schedule_create_list(&plus, 1, &positive));
    GmTimeSource sources[] = {{.owner.schedule=negative}, {.owner.schedule=positive}};
    latest(sources, 2, 1, 0); latest(sources, 1, 1, -0.0);
    sources[0].owner.schedule=positive; sources[1].owner.schedule=negative;
    latest(sources, 2, 1, 0); sources[0].owner.schedule=negative;
    latest(sources, 2, 1, -0.0);
    gm_time_schedule_destroy(negative); gm_time_schedule_destroy(positive); empty_memory();
    printf("{\"singleSourceBitComparisons\":%u,\"mixedZeroOrders\":4}\n", comparisons);
}

static void lifecycle(void) {
    unsigned comparisons = 0;
    for (int clock = 0; clock < 2; ++clock) {
        GmLiveBudget *budgets[2]; GmLiveHistory *owners[2];
        for (unsigned i = 0; i < 2; ++i) owners[i] = live_create(budgets + i, clock, 100);
        for (unsigned stage = 0; stage < 8; ++stage) {
            for (unsigned i = 0; i < 2; ++i) {
                GmLiveHistory *owner = owners[i];
                if (stage == 1) receipt(owner, 10, 100, 1000, 1);
                if (stage == 2) assert(!gm_live_history_recording(owner, 0));
                if (stage == 3) receipt(owner, 20, 200, INFINITY, 0);
                if (stage == 4) assert(!gm_live_history_resume(owner));
                if (stage == 5) assert(!gm_live_history_limits(owner, 0, 0, -1));
                if (stage == 6) receipt(owner, 30, 300, INFINITY, 0);
                if (stage == 7) assert(!gm_live_history_reset(owner));
                gm_live_budget_drain(budgets[i]);
            }
            const double *info = gm_live_history_info(owners[0]); assert(info);
            double expected[] = {info[14], info[15]}, result[2];
            double projection[4], pool[3], pin[4];
            memcpy(projection, gm_live_history_projection_info(owners[1]), sizeof(projection));
            memcpy(pool, gm_live_budget_info(budgets[1]), sizeof(pool));
            memcpy(pin, gm_live_history_pin_info(owners[1]), sizeof(pin));
            assert(!gm_live_history_latest_time(owners[1], result));
            assert(!memcmp(expected, result, sizeof(result)));
            GmTimeSource source = {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=owners[1]};
            latest(&source, 1, (int)expected[0], expected[1]);
            assert(!memcmp(projection, gm_live_history_projection_info(owners[1]), sizeof(projection)));
            assert(!memcmp(pool, gm_live_budget_info(budgets[1]), sizeof(pool)));
            assert(!memcmp(pin, gm_live_history_pin_info(owners[1]), sizeof(pin)));
            assert(gm_live_budget_drain(budgets[1])[0] == 0);
            if (stage >= 3 && stage <= 5) equals(result, 1, clock ? 200 : 20);
            if (stage == 4) assert(gm_live_history_generation(owners[1]) == 2);
            if (stage == 5) assert(gm_live_history_generation_range(owners[1], 1)[0] == 0);
            comparisons += 2;
        }
        for (unsigned i = 0; i < 2; ++i) close_live(owners[i], budgets[i]);
    }
    empty_memory(); printf("{\"independentMetadataComparisons\":%u}\n", comparisons);
}

/* These separate owners reproduce the established cache-current and
 * cache-old-generation fixtures without observing the latest candidate first. */
static void cache(int old_generation) {
    double ends[4];
    for (unsigned mode = 0; mode < 4; ++mode) {
        GmLiveBudget *budget; GmLiveHistory *owner = live_create(&budget, 1, 100);
        receipt_issued(owner, 0, 0, 1000, 1, 1); receipt_issued(owner, 1, 100, 150, 1, 2);
        assert(!gm_live_history_recording(owner, 0));
        if (old_generation) {
            receipt(owner, 2, 200, INFINITY, 0);
            assert(!gm_live_history_resume(owner)); assert(!gm_live_history_recording(owner, 0));
        }
        gm_live_budget_drain(budget);
        double projection[4]; memcpy(projection, gm_live_history_projection_info(owner), sizeof(projection));
        if (mode == 1) {
            double result[2]; assert(!gm_live_history_latest_time(owner, result));
            equals(result, 1, old_generation ? 200 : 100);
        } else if (mode == 2) {
            GmTimeSource source = {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=owner};
            latest(&source, 1, 1, old_generation ? 200 : 100);
        } else if (mode == 3) {
            assert(gm_live_history_summary(owner));
            double result[2]; assert(!gm_live_history_latest_time(owner, result));
            equals(result, 1, old_generation ? 200 : 100);
            GmTimeSource source = {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=owner};
            latest(&source, 1, 1, old_generation ? 200 : 100);
        }
        assert(!memcmp(projection, gm_live_history_projection_info(owner), sizeof(projection)));
        assert(!gm_live_budget_drain(budget)[0]);
        receipt(owner, old_generation ? 3 : 2, old_generation ? 300 : 200, INFINITY, 0);
        const double *range = gm_live_history_generation_range(owner, 1); assert(range && range[0]);
        ends[mode] = range[2];
        double expected = old_generation ? (mode == 3 ? 150 : 1000) : (mode == 3 ? 1000 : 150);
        assert(ends[mode] == expected); close_live(owner, budget);
    }
    empty_memory(); printf("{\"oldGeneration\":%d,\"unobservedEnd\":%.0f,\"helperEnd\":%.0f,\"aggregateEnd\":%.0f,\"summaryEnd\":%.0f}\n",
        old_generation, ends[0], ends[1], ends[2], ends[3]);
}

static void invalid(const GmTimeSource *sources, size_t count) {
    double result[] = {-0.0, 987}, before[2]; memcpy(before, result, sizeof(result));
    assert(gm_time_sources_latest(sources, count, result) == -1);
    assert(!memcmp(result, before, sizeof(result)));
}
static void validation(void) {
    GmTimeSchedule *schedule = NULL; assert(!gm_time_schedule_create_regular(-10, -1, 2, &schedule));
    GmHistory *unsealed = gm_history_create(); assert(unsealed);
    GmLiveBudget *budget; GmLiveHistory *live = live_create(&budget, 1, 1000);
    receipt(live, 10, 20, INFINITY, 1);
    GmTimeSource sources[2]; memset(sources, 0, sizeof(sources));
    sources[0].owner.schedule = schedule; sources[0].generation = NAN;
    sources[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[1].owner.live_history = live;
    unsigned char saved[sizeof(sources)]; memcpy(saved, sources, sizeof(sources));
    invalid(NULL, 1); invalid(sources, SIZE_MAX / sizeof(*sources) + 1);
    assert(gm_time_sources_latest(sources, 2, NULL) == -1);
    assert(!memcmp(saved, sources, sizeof(sources)));
    double bad[] = {-1, 1, 0.5, 9007199254740991.0, NAN, INFINITY, -INFINITY};
    for (unsigned i = 0; i < sizeof(bad) / sizeof(*bad); ++i) {
        sources[1].generation = bad[i]; invalid(sources, 2);
    }
    sources[1].generation = -0.0; latest(sources, 2, 1, 20);
    double result[] = {99, 99}, before[2]; memcpy(before, result, sizeof(result));
    assert(gm_live_history_latest_time(NULL, result) == -1 && !memcmp(before, result, sizeof(result)));
    assert(gm_live_history_latest_time(live, NULL) == -1 && gm_live_history_error(live) == -1);
    assert(!gm_live_history_latest_time(live, result) && !gm_live_history_error(live)); equals(result, 1, 20);
    for (unsigned kind = 0; kind < 3; ++kind) {
        sources[1].kind = (int)kind; sources[1].owner.schedule = NULL; invalid(sources, 2);
    }
    sources[1].kind = -1; invalid(sources, 2); sources[1].kind = 99; invalid(sources, 2);
    sources[1].kind = GM_TIME_SOURCE_HISTORY; sources[1].owner.history = unsealed; invalid(sources, 2);
    assert(!gm_live_history_close(live));
    sources[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[1].owner.live_history = live; invalid(sources, 2);
    memcpy(before, result, sizeof(result));
    assert(gm_live_history_latest_time(live, result) == -1 && gm_live_history_error(live) == -1);
    assert(!memcmp(before, result, sizeof(result))); latest(sources, 1, 1, -1);
    gm_history_destroy(unsealed); gm_live_history_destroy(live); gm_live_budget_release(budget);
    gm_time_schedule_destroy(schedule); empty_memory();
}

static void cleared(const GmTimeSource *input, size_t count) {
    const unsigned char *bytes = (const unsigned char *)input;
    for (size_t i = 0; i < count * sizeof(*input); ++i) assert(!bytes[i]);
}
static void workspace(void) {
    GmTimeQuery *query = gm_time_query_create(), *other = gm_time_query_create(); assert(query && other);
    assert(!gm_time_query_latest(NULL, 0));
    const double *result = gm_time_query_latest(query, 0); equals(result, 0, 0);
    GmTimeSchedule *schedule = NULL; assert(!gm_time_schedule_create_regular(0, 17, 10, &schedule));
    GmTimeSource *input = gm_time_query_reserve(query, 2); assert(input);
    input[0].owner.schedule = schedule;
    assert(gm_time_query_latest(query, 1) == result); equals(result, 1, 17); cleared(input, 1);
    double saved[2]; memcpy(saved, result, sizeof(saved));
    input[0].owner.schedule = schedule; input[1].kind = 99;
    assert(!gm_time_query_latest(query, 2)); cleared(input, 2); assert(!memcmp(saved, result, sizeof(saved)));
    double work[8]; memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    memset(input, 0x7f, 2 * sizeof(*input)); assert(!gm_time_query_latest(query, 3)); cleared(input, 2);
    assert(!memcmp(saved, result, sizeof(saved)) && !memcmp(work, gm_time_schedule_observe(1), sizeof(work)));
    memset(input, 0x7f, 2 * sizeof(*input)); assert(!gm_time_query_latest(query, SIZE_MAX)); cleared(input, 2);
    assert(!memcmp(saved, result, sizeof(saved)));
    input[0].owner.schedule = schedule; gm_time_query_clear(query, 1); cleared(input, 1);
    assert(!memcmp(saved, result, sizeof(saved)));
    input[0].owner.schedule = schedule;
    assert(!gm_time_query_adjacent(query, 1, NAN, 1)); cleared(input, 1);
    assert(!memcmp(saved, result, sizeof(saved)));
    input[0].owner.schedule = schedule;
    assert(gm_time_query_adjacent(query, 1, 0, 1) == result); equals(result, 1, 10);
    input[0].owner.schedule = schedule;
    assert(gm_time_query_latest(query, 1) == result); equals(result, 1, 17);
    GmTimeSource *other_input = gm_time_query_reserve(other, 1); assert(other_input);
    other_input[0].owner.schedule = schedule;
    const double *second = gm_time_query_latest(other, 1); assert(second != result); equals(second, 1, 17);
    input = gm_time_query_reserve(query, 16); assert(input); equals(result, 1, 17);
    assert(gm_time_query_latest(query, 0) == result); equals(result, 0, 0); equals(second, 1, 17);
    gm_time_query_destroy(query); gm_time_schedule_destroy(schedule); equals(second, 1, 17);
    gm_time_query_destroy(other); empty_memory();
}

static void work_delta(const double before[8], const double expected[8]) {
    const double *work = gm_time_schedule_observe(1);
    for (unsigned i = 0; i < 8; ++i) {
        if (work[i] - before[i] != expected[i])
            fprintf(stderr, "work %u delta %.0f expected %.0f\n", i, work[i] - before[i], expected[i]);
        assert(work[i] - before[i] == expected[i]);
    }
}
static void observation(void) {
    double value = -10; GmTimeSchedule *list = NULL, *regular = NULL;
    assert(!gm_time_schedule_create_list(&value, 1, &list));
    assert(!gm_time_schedule_create_regular(-30, -5, 6, &regular));
    GmHistory *history = finite(&value, 1, 1000), *unsealed = gm_history_create(); assert(unsealed);
    GmLiveBudget *budget; GmLiveHistory *live = live_create(&budget, 1, 1000);
    receipt(live, 0, -2, 150, 1);
    GmTimeSource sources[] = {
        {.owner.schedule=list}, {.owner.schedule=regular},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live},
    };
    double before[8], off[2], on[2]; memcpy(before, gm_time_schedule_observe(0), sizeof(before));
    assert(!gm_time_sources_latest(sources, 4, off)); equals(off, 1, -2);
    assert(!memcmp(before, gm_time_schedule_observe(1), sizeof(before)));
    assert(!gm_time_sources_latest(sources, 4, on)); assert(!memcmp(off, on, sizeof(on)));
    work_delta(before, (double[]){1, 8, 0, 0, 1, 1, 4, 16});
    memcpy(before, gm_time_schedule_observe(1), sizeof(before));
    latest(NULL, 0, 0, 0); work_delta(before, (double[]){1, 0, 0, 0, 0, 0, 0, 16});
    memcpy(before, gm_time_schedule_observe(1), sizeof(before));
    sources[1].kind = 99; invalid(sources, 4);
    work_delta(before, (double[]){1, 2, 0, 0, 0, 0, 0, 0});
    sources[1].kind = GM_TIME_SOURCE_HISTORY; sources[1].owner.history = unsealed;
    memcpy(before, gm_time_schedule_observe(1), sizeof(before)); invalid(sources, 2);
    work_delta(before, (double[]){1, 4, 0, 0, 1, 0, 1, 0});
    assert(!gm_live_history_close(live));
    memcpy(before, gm_time_schedule_observe(1), sizeof(before)); invalid(sources + 3, 1);
    work_delta(before, (double[]){1, 2, 0, 0, 0, 1, 0, 0});
    memcpy(before, gm_time_schedule_observe(1), sizeof(before));
    double output[2]; assert(gm_time_sources_latest(NULL, 0, NULL) == -1);
    assert(gm_time_sources_latest(NULL, 1, output) == -1);
    work_delta(before, (double[]){2, 0, 0, 0, 0, 0, 0, 0});
    printf("{\"successfulMixedDelta\":[1,8,0,0,1,1,4,16],\"emptyOutputBytes\":16,\"lateFailureOutputBytes\":0}\n");
    gm_history_destroy(history); gm_history_destroy(unsealed); gm_live_history_destroy(live); gm_live_budget_release(budget);
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular); empty_memory();
}

static void allocation(void) {
    track_schedule = 1;
    observe_allocations = 1; allocation_calls = 0; fail_at = 1;
    assert(!gm_time_query_create()); fail_at = 0; observe_allocations = 0; empty_memory();
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSchedule *schedule = NULL; assert(!gm_time_schedule_create_regular(0, 17, 10, &schedule));
    GmTimeSource *input = gm_time_query_reserve(query, 2); assert(input);
    input[0].owner.schedule = schedule;
    const double *result = gm_time_query_latest(query, 1); equals(result, 1, 17);
    input[0].owner.schedule = schedule; input[0].generation = 777;
    input[1].owner.schedule = schedule; input[1].generation = -888;
    unsigned char saved[2 * sizeof(*input)]; memcpy(saved, input, sizeof(saved));
    double output[2], memory[8]; memcpy(output, result, sizeof(output)); memcpy(memory, gm_time_query_memory(), sizeof(memory));
    size_t bytes = tracked_bytes;
    observe_allocations = 1; allocation_calls = 0; fail_at = 1;
    assert(!gm_time_query_reserve(query, 17)); assert(allocation_calls == 1);
    fail_at = 0; observe_allocations = 0;
    assert(gm_time_query_reserve(query, 0) == input && !memcmp(saved, input, sizeof(saved)));
    assert(!memcmp(output, result, sizeof(output)) && !memcmp(memory, gm_time_query_memory(), sizeof(memory)));
    assert(tracked_bytes == bytes);
    input = gm_time_query_reserve(query, 17); assert(input); equals(result, 1, 17);
    input[0].owner.schedule = schedule;
    observe_allocations = 1; allocation_calls = free_calls = enumeration_calls = 0; fail_at = 1;
    assert(gm_time_query_latest(query, 1) == result); equals(result, 1, 17);
    assert(allocation_calls == 0 && free_calls == 0 && enumeration_calls == 0);
    fail_at = 0; observe_allocations = 0;
    gm_time_schedule_destroy(schedule); gm_time_query_destroy(query); empty_memory();
}

static void memory(void) {
    track_schedule = 1;
    GmTimeSchedule *schedule = NULL; double times[] = {0, 1, 2};
    assert(!gm_time_schedule_create_list(times, 3, &schedule));
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSource *input = gm_time_query_reserve(query, 2); assert(input);
    const double *mem = gm_time_query_memory();
    assert(mem[0] == 1 && mem[1] == 2 && mem[2] == 2 * sizeof(*input) && mem[3] == 16);
    assert(mem[6] == tracked_bytes && mem[5] == 0 && mem[7] == 0);
    gm_time_schedule_observe(1); mem = gm_time_query_memory();
    assert(mem[5] == mem[4] && mem[7] == mem[6]);
    size_t old_bytes = 2 * sizeof(*input);
    input = gm_time_query_reserve(query, 5); assert(input); mem = gm_time_query_memory();
    assert(mem[1] == 5 && mem[2] == 5 * sizeof(*input) && mem[3] == 16);
    assert(mem[6] == tracked_bytes && mem[5] == mem[4] + old_bytes && mem[7] == mem[6] + old_bytes);
    assert(mem[7] == tracked_peak);
    double before[8]; memcpy(before, mem, sizeof(before));
    input[0].owner.schedule = schedule; assert(gm_time_query_latest(query, 1));
    assert(!memcmp(before, gm_time_query_memory(), sizeof(before)));
    printf("{\"queryCurrentBytes\":%.0f,\"queryPeakBytes\":%.0f,\"combinedCurrentBytes\":%.0f,\"combinedPeakBytes\":%.0f,\"fixedOutputBytes\":16,\"reserveOldOverlapBytes\":%zu}\n", mem[4], mem[5], mem[6], mem[7], old_bytes);
    gm_time_schedule_observe(0); gm_time_query_destroy(query); gm_time_schedule_destroy(schedule);
    assert(gm_time_query_memory()[7] == before[7]); gm_time_schedule_observe(1);
    assert(gm_time_query_memory()[7] == 0); empty_memory();
}

static void large(void) {
    const size_t count = 100000;
    double *times = malloc(count * sizeof(*times)); assert(times);
    for (size_t i = 0; i < count; ++i) times[i] = (double)i - 100000;
    GmTimeSchedule *schedule = NULL; assert(!gm_time_schedule_create_list(times, count, &schedule)); free(times);
    double time = -2; GmHistory *history = finite(&time, 1, 1000);
    GmLiveBudget *budget; GmLiveHistory *live = live_create(&budget, 1, 10000);
    for (unsigned i = 0; i < 64; ++i) {
        if (i) assert(!gm_live_history_resume(live));
        receipt(live, i, i, INFINITY, 1);
        assert(!gm_live_history_gap(live, (const unsigned char *)"unknown", 7, i + 1));
    }
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSource *input = gm_time_query_reserve(query, 3); assert(input);
    GmTimeSource sources[] = {{.owner.schedule=schedule},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live}};
    double work[8], live_work[29], times_work[5], ledger[20], memory[8];
    memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    memcpy(live_work, gm_live_history_observe(1), sizeof(live_work));
    memcpy(times_work, gm_live_times_observe(1), sizeof(times_work));
    memcpy(ledger, gm_allocation_observe(1), sizeof(ledger));
    memcpy(memory, gm_time_query_memory(), sizeof(memory));
    observe_allocations = 1; allocation_calls = free_calls = enumeration_calls = 0; fail_at = 1;
    for (unsigned i = 0; i < 100; ++i) {
        memcpy(input, sources, sizeof(sources)); equals(gm_time_query_latest(query, 3), 1, 63);
    }
    assert(!allocation_calls && !free_calls && !enumeration_calls);
    fail_at = 0; observe_allocations = 0;
    work_delta(work, (double[]){100, 600, 0, 0, 100, 100, 300, 1600});
    assert(!memcmp(live_work, gm_live_history_observe(0), sizeof(live_work)));
    assert(!memcmp(times_work, gm_live_times_observe(0), sizeof(times_work)));
    assert(!memcmp(ledger, gm_allocation_observe(1), sizeof(ledger)));
    assert(!memcmp(memory, gm_time_query_memory(), sizeof(memory)));
    printf("{\"providerValues\":100000,\"liveGenerations\":64,\"queries\":100,\"sourceVisits\":600,\"listComparisons\":0,\"regularEvaluations\":0,\"timeIndexVisits\":0,\"queryAllocations\":0,\"queryFrees\":0,\"forbiddenCalls\":0,\"outputBytes\":1600,\"nativeHistoryCurrentBytes\":%.0f,\"nativeHistoryPeakBytes\":%.0f}\n", ledger[0], ledger[1]);
    gm_time_query_destroy(query); gm_time_schedule_destroy(schedule); gm_history_destroy(history); close_live(live, budget); empty_memory();
}

static void corpus(const char *path) {
    FILE *file = fopen(path, "rb"); assert(file);
    uint32_t count; assert(fread(&count, sizeof(count), 1, file) == 1);
    for (uint32_t i = 0; i < count; ++i) {
        double values[6]; assert(fread(values, sizeof(values), 1, file) == 1);
        GmTimeSchedule *list = NULL, *regular = NULL;
        assert(!gm_time_schedule_create_list(values, 1, &list));
        double start = values[1] - 9;
        if (start < -8640000000000000.0) start = -8640000000000000.0;
        assert(!gm_time_schedule_create_regular(start, values[1], 7, &regular));
        GmHistory *history = finite(values + 2, 1, INFINITY);
        GmLiveBudget *budgets[2]; GmLiveHistory *lives[2];
        for (unsigned c = 0; c < 2; ++c) {
            lives[c] = live_create(budgets + c, (int)c, 1000);
            receipt(lives[c], values[c + 3], values[c + 3], INFINITY, 1);
        }
        GmTimeSource sources[] = {{.owner.schedule=list}, {.owner.schedule=regular},
            {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
            {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=lives[0]},
            {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=lives[1]}};
        latest(sources, 5, 1, values[5]);
        for (unsigned a = 0; a < 2; ++a) {
            GmTimeSource temporary = sources[a]; sources[a] = sources[4 - a]; sources[4 - a] = temporary;
        }
        latest(sources, 5, 1, values[5]);
        gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular); gm_history_destroy(history);
        for (unsigned c = 0; c < 2; ++c) close_live(lives[c], budgets[c]);
        empty_memory();
    }
    assert(fgetc(file) == EOF); assert(!fclose(file));
    printf("{\"independentMathMaxCases\":%u,\"sourceOrderComparisons\":%u}\n", count, count * 2);
}

int main(int argc, char **argv) {
    assert(argc == 2 || argc == 3);
    if (!strcmp(argv[1], "mixed")) mixed();
    else if (!strcmp(argv[1], "absent")) absent();
    else if (!strcmp(argv[1], "numeric")) numeric();
    else if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "cache-current")) cache(0);
    else if (!strcmp(argv[1], "cache-old-generation")) cache(1);
    else if (!strcmp(argv[1], "validation")) validation();
    else if (!strcmp(argv[1], "workspace")) workspace();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "memory")) memory();
    else if (!strcmp(argv[1], "large")) large();
    else if (!strcmp(argv[1], "corpus") && argc == 3) corpus(argv[2]);
    else return 1;
    puts("ok"); return 0;
}
