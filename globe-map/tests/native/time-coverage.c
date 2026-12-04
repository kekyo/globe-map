#include "time-coverage.h"
#include "history.h"
#include "live-history.h"
#include "live-log.h"
#include "live-times.h"
#include "live-coverage.h"
#include "live-snapshot.h"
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
static int observe_allocations, track_coverage;
static size_t allocation_calls, free_calls, fail_at, tracked_bytes, tracked_peak;
static size_t enumeration_calls;
static struct { void *pointer; size_t bytes; } tracked[32];
static int rejected(void) {
    if (observe_allocations) ++allocation_calls;
    return fail_at && allocation_calls == fail_at;
}
static void tracked_add(void *pointer, size_t bytes) {
    if (!pointer || !track_coverage) return;
    for (size_t i = 0; i < 32; ++i) if (!tracked[i].pointer) {
        tracked[i].pointer = pointer; tracked[i].bytes = bytes;
        tracked_bytes += bytes;
        if (tracked_bytes > tracked_peak) tracked_peak = tracked_bytes;
        return;
    }
    assert(!"coverage fixture allocation ledger exhausted");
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

const double *__real_gm_live_history_ranges(GmLiveHistory *history);
const unsigned char *__real_gm_live_history_gaps(GmLiveHistory *history);
const double *__wrap_gm_live_history_ranges(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_ranges(history);
}
const unsigned char *__wrap_gm_live_history_gaps(GmLiveHistory *history) {
    if (observe_allocations) ++enumeration_calls;
    return __real_gm_live_history_gaps(history);
}

static void put32(unsigned char *at, uint32_t value) { memcpy(at, &value, sizeof(value)); }
static void put64(unsigned char *at, double value) { memcpy(at, &value, sizeof(value)); }

/* Public wire fixtures adapted from tests/native/time-schedule.c at a068e8d.
 * Each finite observation has a distinct ID; live snapshots share one ID. */
static GmHistory *finite(const double *times, uint32_t count) {
    GmHistory *owner = gm_history_create(); assert(owner);
    uint32_t bytes = 8 + count * GM_HISTORY_INPUT_RECORD;
    unsigned char *input = gm_history_reserve(owner, bytes); assert(input);
    memset(input, 0, bytes); put32(input, count);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 8 + i * GM_HISTORY_INPUT_RECORD;
        put32(row, GM_HISTORY_INPUT_RECORD); put32(row + 8, 1);
        put64(row + 16, i + 1); put64(row + 24, times[i]);
    }
    assert(!gm_history_append(owner, bytes));
    assert(!gm_history_seal(owner)); return owner;
}

static void receipt_values(GmLiveHistory *owner, double received, double event,
    uint32_t count, double end, double issued) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *input = gm_live_history_reserve(owner, bytes); assert(input);
    memset(input, 0, bytes); put32(input, 1); put32(input + 8, bytes - 8);
    put32(input + 16, count); put32(input + 20, isfinite(issued) ? 7 : 1);
    put64(input + 24, received); put64(input + 32, event);
    if (isfinite(issued)) put64(input + 40, issued);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 56 + i * 144;
        put32(row, 144); put32(row + 8, 1); put64(row + 16, i + 1);
        if (isfinite(end)) { put32(row + 96, 4); put64(row + 40, end); }
    }
    assert(!gm_live_history_accept(owner, bytes, 0));
}
static void receipt(GmLiveHistory *owner, double received, double event) {
    receipt_values(owner, received, event, 1, INFINITY, INFINITY);
}

static void close_live(GmLiveHistory *owner, GmLiveBudget *budget) {
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner);
    gm_live_budget_release(budget);
}

static void cleared(const GmTimeSource *sources, size_t count) {
    const unsigned char *bytes = (const unsigned char *)sources;
    for (size_t i = 0; i < count * sizeof(*sources); ++i) assert(!bytes[i]);
}

static void empty_memory(void) {
    const double *memory = gm_time_coverage_memory();
    for (unsigned i = 0; i < 9; ++i) assert(memory[i] == 0);
    assert(tracked_bytes == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_time_schedule_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_history_memory()[i] == 0);
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_live_history_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_times_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
}

static void equal(const double *actual, const double *expected, size_t count) {
    assert(actual);
    for (size_t i = 0; i < count; ++i) {
        if (memcmp(actual + i, expected + i, sizeof(double)))
            fprintf(stderr, "index %zu: actual %.17g expected %.17g\n", i, actual[i], expected[i]);
        assert(!memcmp(actual + i, expected + i, sizeof(double)));
    }
}

static void mixed(const char *operation) {
    const double times[] = {0, 5, 10}, observations[] = {2, 8};
    GmTimeSchedule *list = NULL, *regular = NULL;
    assert(!gm_time_schedule_create_list(times, 3, &list));
    assert(!gm_time_schedule_create_regular(-5, 15, 7, &regular));
    GmHistory *history = finite(observations, 2);
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 3, 30); receipt(live, 7, 70);
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    GmTimeSource sources[4]; memset(sources, 0, sizeof(sources));
    sources[0].kind = GM_TIME_SOURCE_SCHEDULE; sources[0].owner.schedule = list;
    sources[1].kind = GM_TIME_SOURCE_SCHEDULE; sources[1].owner.schedule = regular;
    sources[2].kind = GM_TIME_SOURCE_HISTORY; sources[2].owner.history = history;
    sources[3].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[3].owner.live_history = live; sources[3].generation = 1;
    GmTimeSource *input = gm_time_coverage_reserve(query, 4); assert(input);
    memcpy(input, sources, sizeof(sources));
    if (!strcmp(operation, "extent")) {
        const double raw[] = {1, -5, 15}, common[] = {1, 5, 5};
        equal(gm_time_coverage_extent(query, 4, 0), raw, 3);
        memcpy(input, sources, sizeof(sources));
        equal(gm_time_coverage_extent(query, 4, 1), common, 3);
    } else if (!strcmp(operation, "resolve")) {
        const double expected[] = {1, -5, 20, 1, -10, 20, 1};
        equal(gm_time_coverage_resolve(query, 4, 0, NAN, NAN, 20, 1, -10), expected, 7);
    } else {
        assert(!strcmp(operation, "bins"));
        const double expected[] = {1, 0, 10, 0, 100};
        equal(gm_time_coverage_bins(query, 4, 0, 9, 10), expected, 5);
    }
    gm_time_coverage_destroy(query);
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular);
    gm_history_destroy(history);
    assert(!gm_live_history_close(live)); gm_live_history_destroy(live);
    gm_live_budget_release(budget);
    assert(gm_time_schedule_memory()[0] == 0);
    assert(gm_history_memory()[0] == 0);
    assert(gm_live_history_memory()[0] == 0);
}

static void provider(void) {
    const double values[] = {-10, -0.0, 20};
    GmTimeSchedule *list = NULL, *regular = NULL;
    assert(!gm_time_schedule_create_list(values, 3, &list));
    assert(!gm_time_schedule_create_regular(-4, 10, 9, &regular));
    const double *times = NULL; size_t count = 77;
    GmTimeRange range = {123, 456};
    observe_allocations = 1; allocation_calls = enumeration_calls = 0;
    assert(!gm_time_schedule_coverage(list, &times, &count, &range));
    assert(times && count == 3); equal(times, values, 3);
    assert(range.start == -10 && range.end == 20);
    const double *original = times;
    assert(!gm_time_schedule_coverage(list, &times, &count, &range) && times == original);
    assert(!gm_time_schedule_coverage(regular, &times, &count, &range));
    assert(!times && count == 0 && range.start == -4 && range.end == 10);
    times = original; count = 77; range.start = -0.0; range.end = 456;
    assert(gm_time_schedule_coverage(NULL, &times, &count, &range) == -1);
    assert(times == original && count == 77 && signbit(range.start) && range.end == 456);
    assert(gm_time_schedule_coverage(list, NULL, &count, &range) == -1);
    assert(gm_time_schedule_coverage(list, &times, NULL, &range) == -1);
    assert(gm_time_schedule_coverage(list, &times, &count, NULL) == -1);
    assert(!allocation_calls && !enumeration_calls); observe_allocations = 0;
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular);
}

static void live_helper(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 0, 0);
    assert(!gm_live_history_gap(live, (const unsigned char *)"first", 5, 3));
    receipt(live, 5, 50); receipt(live, 10, 100);
    GmTimeRange output[4], scratch[4]; memset(output, 0x6a, sizeof(output)); memset(scratch, 0x7b, sizeof(scratch));
    unsigned char before_output[sizeof(output)], before_scratch[sizeof(scratch)];
    memcpy(before_output, output, sizeof(output)); memcpy(before_scratch, scratch, sizeof(scratch));
    size_t count = 99; double work[] = {0, 0};
    observe_allocations = 1; allocation_calls = enumeration_calls = 0;
    assert(gm_live_history_coverage(live, 1, NULL, NULL, 0, &count, work) == 1 && count == 2);
    count = 99;
    assert(gm_live_history_coverage(live, 1, output, scratch, 1, &count, work) == 1 && count == 2);
    assert(!memcmp(output, before_output, sizeof(output)) && !memcmp(scratch, before_scratch, sizeof(scratch)));
    assert(!gm_live_history_coverage(live, 1, output, scratch, 4, &count, work) && count == 2);
    const double expected[] = {0, 2, 5, 10};
    equal(&output[0].start, expected, 2); equal(&output[1].start, expected + 2, 2);
    assert(work[0] > 0 && work[1] > 0);
    memcpy(before_output, output, sizeof(output)); memcpy(before_scratch, scratch, sizeof(scratch));
    const double invalid[] = {0, -1, 0.5, NAN, INFINITY, 9007199254740992.0};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        count = 99;
        assert(gm_live_history_coverage(live, invalid[i], output, scratch, 4, &count, NULL) == -1 && count == 99);
        assert(!memcmp(output, before_output, sizeof(output)) && !memcmp(scratch, before_scratch, sizeof(scratch)));
    }
    count = 99;
    assert(gm_live_history_coverage(live, 1, output, scratch, SIZE_MAX / sizeof(*output) + 1, &count, NULL) == -1 && count == 99);
    assert(gm_live_history_coverage(live, 1, NULL, scratch, 4, &count, NULL) == -1 && count == 99);
    assert(gm_live_history_coverage(live, 1, output, NULL, 4, &count, NULL) == -1 && count == 99);
    assert(gm_live_history_coverage(live, 1, output, scratch, 4, NULL, NULL) == -1);
    assert(!gm_live_history_coverage(live, 2, NULL, NULL, 0, &count, NULL) && count == 0);
    assert(!allocation_calls && !enumeration_calls); observe_allocations = 0;
    assert(!gm_live_history_close(live)); count = 99;
    assert(gm_live_history_coverage(live, 1, output, scratch, 4, &count, NULL) == -1 && count == 99);
    gm_live_history_destroy(live); gm_live_budget_release(budget);
}

static void gap_order(void) {
    for (unsigned reverse = 0; reverse < 2; ++reverse) {
        GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
        GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
        receipt(live, -10, -100);
        assert(!gm_live_history_gap(live, (const unsigned char *)"a", 1, -2));
        double first_zero = reverse ? 0.0 : -0.0;
        receipt(live, first_zero, 0);
        assert(!gm_live_history_gap(live, (const unsigned char *)"b", 1, -5));
        receipt(live, reverse ? -0.0 : 0.0, 0); receipt(live, 10, 100);
        GmTimeRange output[3], scratch[3]; size_t count = 0;
        assert(!gm_live_history_coverage(live, 1, output, scratch, 3, &count, NULL) && count == 2);
        const double expected[] = {-10, -6, first_zero, 10};
        equal(&output[0].start, expected, 2); equal(&output[1].start, expected + 2, 2);
        GmTimeSchedule *window = NULL; assert(!gm_time_schedule_create_regular(-1, 10, 1, &window));
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource *sources = gm_time_coverage_reserve(query, 2); assert(sources);
        memset(sources, 0, 2 * sizeof(*sources));
        sources[0].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[0].owner.live_history = live; sources[0].generation = 1;
        sources[1].kind = GM_TIME_SOURCE_SCHEDULE; sources[1].owner.schedule = window;
        const double common[] = {1, first_zero, 10};
        equal(gm_time_coverage_extent(query, 2, 1), common, 3);
        gm_time_coverage_destroy(query); gm_time_schedule_destroy(window); close_live(live, budget);
    }
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 0, 0);
    assert(!gm_live_history_gap(live, (const unsigned char *)"zero", 4, 5));
    receipt(live, 5, 50); receipt(live, 10, 100);
    GmTimeRange output[2], scratch[2]; size_t count = 0;
    assert(!gm_live_history_coverage(live, 1, output, scratch, 2, &count, NULL) && count == 2);
    const double expected[] = {0, 4, 5, 10};
    equal(&output[0].start, expected, 2); equal(&output[1].start, expected + 2, 2);
    close_live(live, budget);
}

static void validation(void) {
    gm_time_coverage_destroy(NULL); gm_time_coverage_clear(NULL, SIZE_MAX);
    assert(!gm_time_coverage_reserve(NULL, 1));
    assert(!gm_time_coverage_extent(NULL, 0, 0));
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    assert(!gm_time_coverage_reserve(query, 0));
    GmTimeSource *input = gm_time_coverage_reserve(query, 2); assert(input);
    assert(gm_time_coverage_reserve(query, 0) == input);
    const double values[] = {-0.0, 10}; GmTimeSchedule *list = NULL;
    assert(!gm_time_schedule_create_list(values, 2, &list));
    memset(input, 0, 2 * sizeof(*input)); input[0].owner.schedule = list;
    const double *result = gm_time_coverage_bins(query, 1, 0, 10, 3); assert(result);
    double saved[9]; size_t result_count = 1 + (size_t)result[0] * 4;
    assert(result_count <= 9); memcpy(saved, result, result_count * sizeof(double));
    GmHistory *unsealed = gm_history_create(); assert(unsealed);
    GmLiveBudget *budget = gm_live_budget_create(10000); assert(budget);
    GmLiveHistory *closed = gm_live_history_create(budget, 0, 1000, 10000, 300000, 0, 32); assert(closed);
    assert(!gm_live_history_close(closed));
    for (unsigned mode = 0; mode < 14; ++mode) {
        memset(input, 0, 2 * sizeof(*input)); input[0].owner.schedule = list; input[1].owner.schedule = list;
        const double *failed;
        if (mode == 0) failed = gm_time_coverage_extent(query, 2, 2);
        else if (mode == 1) failed = gm_time_coverage_bins(query, 2, 0, 10, 0);
        else if (mode == 2) failed = gm_time_coverage_bins(query, 2, 0, 10, 4097);
        else if (mode == 3) failed = gm_time_coverage_bins(query, 2, 10, 0, 3);
        else if (mode == 4) failed = gm_time_coverage_bins(query, 2, NAN, 10, 3);
        else if (mode == 5) failed = gm_time_coverage_resolve(query, 2, 2, 0, 10, 0, 0, NAN);
        else if (mode == 6) failed = gm_time_coverage_resolve(query, 2, 0, NAN, NAN, INFINITY, 0, NAN);
        else if (mode == 7) failed = gm_time_coverage_resolve(query, 2, 0, NAN, NAN, 0, 1, 8640000000000001.0);
        else {
            if (mode == 8) input[1].kind = 88;
            if (mode == 9) input[1].owner.schedule = NULL;
            if (mode == 10) { input[1].kind = GM_TIME_SOURCE_HISTORY; input[1].owner.history = unsealed; }
            if (mode >= 11) { input[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; input[1].owner.live_history = closed; input[1].generation = mode == 11 ? 1 : mode == 12 ? 0 : 1.5; }
            failed = gm_time_coverage_extent(query, 2, 1);
        }
        assert(!failed); equal(result, saved, result_count); cleared(input, 2);
    }
    memset(input, 0x71, 2 * sizeof(*input));
    assert(!gm_time_coverage_extent(query, SIZE_MAX / sizeof(*input) + 1, 0)); cleared(input, 2); equal(result, saved, result_count);
    memset(input, 0x71, 2 * sizeof(*input)); gm_time_coverage_clear(query, SIZE_MAX); cleared(input, 2); equal(result, saved, result_count);
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = list;
    assert(gm_time_coverage_extent(query, 1, 0));
    gm_time_coverage_destroy(query); gm_time_schedule_destroy(list); gm_history_destroy(unsealed);
    gm_live_history_destroy(closed); gm_live_budget_release(budget);
}

static void generations(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 3, 30); receipt(live, 7, 70);
    assert(!gm_live_history_recording(live, 0)); assert(!gm_live_history_resume(live));
    receipt(live, 20, 200); receipt(live, 30, 300);
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    GmTimeSource sources[2]; memset(sources, 0, sizeof(sources));
    for (unsigned i = 0; i < 2; ++i) {
        sources[i].kind = GM_TIME_SOURCE_LIVE_HISTORY;
        sources[i].owner.live_history = live; sources[i].generation = i + 1;
    }
    GmTimeSource *input = gm_time_coverage_reserve(query, 2); assert(input);
    for (unsigned clock = 0; clock < 2; ++clock) {
        assert(!gm_live_history_clock(live, (int)clock));
        memcpy(input, sources, sizeof(sources));
        const double raw[] = {1, clock ? 30 : 3, clock ? 300 : 30};
        equal(gm_time_coverage_extent(query, 2, 0), raw, 3);
        memcpy(input, sources, sizeof(sources));
        const double none[] = {0, 0, 0};
        equal(gm_time_coverage_extent(query, 2, 1), none, 3);
        memcpy(input, sources, sizeof(*sources));
        const double old[] = {1, clock ? 30 : 3, clock ? 70 : 7, 1, clock ? 30 : 3, clock ? 70 : 7, 0};
        equal(gm_time_coverage_resolve(query, 1, 0, NAN, NAN, 500, 0, NAN), old, 7);
        memcpy(input, sources + 1, sizeof(*sources));
        const double current[] = {1, clock ? 200 : 20, 500, 1, clock ? 200 : 20, 500, 0};
        equal(gm_time_coverage_resolve(query, 1, 0, NAN, NAN, 500, 0, NAN), current, 7);
    }
    gm_time_coverage_destroy(query); close_live(live, budget);
}

static void missing(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 0, 0); receipt(live, 30, 300);
    assert(!gm_live_history_gap(live, (const unsigned char *)"all", 3, 0));
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    GmTimeSource source; memset(&source, 0, sizeof(source));
    source.kind = GM_TIME_SOURCE_LIVE_HISTORY; source.owner.live_history = live; source.generation = 1;
    GmTimeSource *input = gm_time_coverage_reserve(query, 1); assert(input);
    memcpy(input, &source, sizeof(source)); const double raw[] = {1, 0, 30};
    equal(gm_time_coverage_extent(query, 1, 0), raw, 3);
    memcpy(input, &source, sizeof(source)); const double none[] = {0, 0, 0};
    equal(gm_time_coverage_extent(query, 1, 1), none, 3);
    memcpy(input, &source, sizeof(source)); const double empty_bins[] = {0};
    equal(gm_time_coverage_bins(query, 1, 0, 30, 4096), empty_bins, 1);
    const double fixed[] = {1, -0.0, 0.5, 1, -0.0, 0.5, 0};
    equal(gm_time_coverage_resolve(query, 0, 1, -0.0, 0.5, 1, 1, 0), fixed, 7);
    const double absent[] = {0, 0, 0, 0, 0, 0, 0};
    equal(gm_time_coverage_resolve(query, 0, 0, NAN, NAN, 1, 1, 10), absent, 7);
    gm_time_coverage_destroy(query); close_live(live, budget);
}

/* Independent owners follow the already-established old-generation adoption
 * fixture. Only the explicit control performs summary; query owners stay cold. */
static void cache(void) {
    for (unsigned operation = 0; operation < 5; ++operation) {
        GmLiveBudget *budget = gm_live_budget_create(64000000); assert(budget);
        GmLiveHistory *live = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 32); assert(live);
        receipt_values(live, 0, 0, 1, 1000, 1); receipt_values(live, 1, 100, 1, 150, 2);
        assert(!gm_live_history_recording(live, 0));
        receipt_values(live, 2, 200, 0, INFINITY, INFINITY);
        assert(!gm_live_history_resume(live)); assert(!gm_live_history_recording(live, 0));
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource source; memset(&source, 0, sizeof(source));
        source.kind = GM_TIME_SOURCE_LIVE_HISTORY; source.owner.live_history = live; source.generation = 1;
        GmTimeSource *input = gm_time_coverage_reserve(query, 1); assert(input);
        memcpy(input, &source, sizeof(source));
        observe_allocations = 1; enumeration_calls = 0;
        if (operation < 2) {
            const double *before = gm_time_coverage_extent(query, 1, (int)operation);
            assert(before);
            /* The adoption assertion below is independent of gap subtraction;
             * raw coverage has the cold end, known coverage can end earlier. */
            if (!operation) assert(before[0] == 1 && before[2] == 150);
        } else if (operation == 2) assert(gm_time_coverage_bins(query, 1, 0, 1000, 512));
        else if (operation == 3) {
            GmTimeRange output[4], scratch[4]; size_t count = 0;
            assert(!gm_live_history_coverage(live, 1, output, scratch, 4, &count, NULL));
        } else assert(gm_live_history_summary(live));
        assert(!enumeration_calls); observe_allocations = 0;
        receipt_values(live, 3, 300, 0, INFINITY, INFINITY);
        const double *actual = gm_live_history_generation_range(live, 1);
        assert(actual && actual[0] == 1 && actual[2] == (operation == 4 ? 150 : 1000));
        if (operation == 4) {
            memcpy(input, &source, sizeof(source)); const double adopted[] = {1, 0, 150};
            equal(gm_time_coverage_extent(query, 1, 0), adopted, 3);
            assert(gm_live_history_generation_range(live, 1)[2] == 150);
        }
        gm_time_coverage_destroy(query); close_live(live, budget);
    }
}

static void observation(void) {
    const double values[] = {0, 50, 100}; GmTimeSchedule *list = NULL;
    assert(!gm_time_schedule_create_list(values, 3, &list));
    track_coverage = 1;
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    GmTimeSource *input = gm_time_coverage_reserve(query, 1); assert(input);
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = list;
    gm_time_coverage_observe(0);
    const double *initial = gm_time_coverage_bins(query, 1, 0, 100, 512); assert(initial);
    size_t count = 1 + (size_t)initial[0] * 4; double saved[13]; assert(count <= 13); memcpy(saved, initial, count * sizeof(double));
    double memory[10]; memcpy(memory, gm_time_coverage_memory(), sizeof(memory));
    assert(memory[0] == 1 && memory[1] >= 1 && memory[8] == (double)tracked_bytes);
    double before[10]; memcpy(before, gm_time_coverage_observe(1), sizeof(before));
    assert(gm_time_coverage_memory()[9] == gm_time_coverage_memory()[8]);
    observe_allocations = 1; allocation_calls = enumeration_calls = 0;
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = list;
    equal(gm_time_coverage_bins(query, 1, 0, 100, 512), saved, count);
    assert(!allocation_calls && !enumeration_calls);
    const double *work = gm_time_coverage_observe(1);
    assert(work[0] == before[0] + 1 && work[8] == before[8] + saved[0]);
    assert(work[9] == before[9] + count * sizeof(double));
    double measured[10]; memcpy(measured, work, sizeof(measured)); gm_time_coverage_observe(0);
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = list;
    const double *last = gm_time_coverage_bins(query, 1, 0, 100, 512);
    equal(last, saved, count);
    equal(gm_time_coverage_observe(0), measured, 10); observe_allocations = 0;
    assert(gm_time_coverage_memory()[8] == (double)tracked_bytes);
    printf("{\"currentBytes\":%.0f,\"peakBytes\":%.0f,\"outputBytes\":%zu,\"reusedAllocations\":%zu,\"enumerations\":%zu}\n",
        gm_time_coverage_memory()[8], gm_time_coverage_memory()[9], count * sizeof(double), allocation_calls, enumeration_calls);
    gm_time_schedule_destroy(list);
    equal(last, saved, count); /* Borrowed result no longer depends on input owners. */
    gm_time_coverage_clear(query, SIZE_MAX); equal(last, saved, count);
    gm_time_coverage_destroy(query); track_coverage = 0;
}


static void allocation(void) {
    const double values[] = {0, 10}; GmTimeSchedule *list = NULL;
    assert(!gm_time_schedule_create_list(values, 2, &list));
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 0, 0); assert(!gm_live_history_gap(live, (const unsigned char *)"gap", 3, 2)); receipt(live, 5, 5); receipt(live, 10, 10);
    track_coverage = observe_allocations = 1; allocation_calls = 0; fail_at = 1;
    assert(!gm_time_coverage_create()); assert(!tracked_bytes && !gm_time_coverage_memory()[8]);
    fail_at = 0; observe_allocations = 0;
    size_t failed_queries = 0;
    for (unsigned phase = 0; phase < 3; ++phase) {
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource *input = gm_time_coverage_reserve(query, 2); assert(input);
        memset(input, 0, 2 * sizeof(*input)); input[0].owner.schedule = list;
        const double *old = gm_time_coverage_bins(query, 1, 0, 10, 8); assert(old);
        size_t length = 1 + 4 * (size_t)old[0]; double before[9]; assert(length <= 9); memcpy(before, old, length * sizeof(double));
        /* A reserve failure preserves actual nonzero bytes, not an already-cleared descriptor. */
        memset(input, 0, 2 * sizeof(*input)); input[0].owner.schedule = list;
        input[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; input[1].owner.live_history = live; input[1].generation = 1;
        unsigned char saved[2 * sizeof(*input)]; memcpy(saved, input, sizeof(saved));
        double current = gm_time_coverage_memory()[8];
        observe_allocations = 1; allocation_calls = 0; fail_at = 1;
        assert(!gm_time_coverage_reserve(query, 3)); assert(allocation_calls == 1);
        assert(!memcmp(input, saved, sizeof(saved))); equal(old, before, length);
        assert(gm_time_coverage_memory()[8] == current && tracked_bytes == (size_t)current);
        allocation_calls = 0; fail_at = 0;
        assert(!gm_time_coverage_reserve(query, SIZE_MAX / sizeof(*input) + 1));
        assert(!allocation_calls && !memcmp(input, saved, sizeof(saved))); equal(old, before, length);
        observe_allocations = 0;
        gm_time_coverage_observe(0); gm_time_coverage_observe(1); tracked_peak = tracked_bytes;
        double old_workspace = gm_time_coverage_memory()[3];
        for (size_t failure = 1;; ++failure) {
            assert(failure < 8);
            memset(input, 0, 2 * sizeof(*input)); input[0].owner.schedule = list; input[1].owner.schedule = list;
            if (phase == 1) { input[0].kind = GM_TIME_SOURCE_LIVE_HISTORY; input[0].owner.live_history = live; input[0].generation = 1; }
            observe_allocations = 1; allocation_calls = enumeration_calls = 0; fail_at = failure;
            const double *result = phase < 2 ? gm_time_coverage_extent(query, phase ? 1 : 2, 1) : gm_time_coverage_bins(query, 1, 0, 10, 4096);
            fail_at = 0; observe_allocations = 0; assert(!enumeration_calls);
            cleared(input, phase == 0 ? 2 : 1);
            if (result) break;
            ++failed_queries; assert(allocation_calls == failure);
            equal(old, before, length); assert(gm_time_coverage_memory()[8] == current && tracked_bytes == (size_t)current);
        }
        const double *memory = gm_time_coverage_memory();
        assert(memory[8] == (double)tracked_bytes && memory[9] == (double)tracked_peak);
        assert(memory[9] == current + memory[3]); /* Old workspace remains until new output succeeds. */
        assert(memory[8] == current - old_workspace + memory[3]);
        gm_time_coverage_destroy(query); assert(!tracked_bytes);
    }
    track_coverage = 0; gm_time_schedule_destroy(list); close_live(live, budget);
    printf("{\"failedQueryAllocations\":%zu,\"oldOutputPreserved\":true,\"trackedCurrentBytes\":%zu}\n", failed_queries, tracked_bytes);
}

static void limits(void) {
    for (unsigned clock = 0; clock < 2; ++clock) {
        GmLiveBudget *budgets[2]; GmLiveHistory *owners[2];
        for (unsigned i = 0; i < 2; ++i) {
            budgets[i] = gm_live_budget_create(1000000); assert(budgets[i]);
            owners[i] = gm_live_history_create(budgets[i], (int)clock, 1000, 1000000, 300000, 0, 32); assert(owners[i]);
            receipt(owners[i], 0, 0); receipt(owners[i], 5, 5); receipt(owners[i], 10, 10);
        }
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource *input = gm_time_coverage_reserve(query, 1); assert(input);
        double starts[3];
        for (unsigned phase = 0; phase < 3; ++phase) {
            for (unsigned i = 0; i < 2; ++i) {
                assert(!gm_live_history_limits(owners[i], phase ? 6 : 1000, 1000000, 0));
                if (phase == 2) receipt(owners[i], 20, 20);
            }
            /* Full legacy output is read only on the independent oracle owner. */
            const double *legacy = gm_live_history_ranges(owners[1]); assert(legacy);
            double expected[3] = {0};
            for (size_t at = 0; at < (size_t)legacy[0]; ++at) {
                const double *row = legacy + 1 + at * 4;
                if (row[0] == clock && row[1] == 1) { expected[0] = 1; expected[1] = row[2]; expected[2] = row[3]; }
            }
            memset(input, 0, sizeof(*input)); input[0].kind = GM_TIME_SOURCE_LIVE_HISTORY; input[0].owner.live_history = owners[0]; input[0].generation = 1;
            observe_allocations = 1; enumeration_calls = allocation_calls = 0;
            equal(gm_time_coverage_extent(query, 1, 0), expected, 3);
            assert(!enumeration_calls && !allocation_calls); observe_allocations = 0;
            starts[phase] = expected[1];
        }
        assert(starts[0] == 0 && starts[1] > starts[0] && starts[2] > starts[1]);
        gm_time_coverage_destroy(query);
        for (unsigned i = 0; i < 2; ++i) close_live(owners[i], budgets[i]);
    }
}

static void scale(void) {
    const size_t count = 100000;
    double *values = malloc(count * sizeof(*values)); assert(values);
    for (size_t i = 0; i < count; ++i) values[i] = 2 * (double)i;
    GmTimeSchedule *list = NULL, *regular = NULL, *alternating = NULL;
    assert(!gm_time_schedule_create_list(values, count, &list));
    assert(!gm_time_schedule_create_list(values, 2048, &alternating)); free(values);
    assert(!gm_time_schedule_create_regular(0, 8640000000000000.0, 1, &regular));
    GmLiveBudget *budget = gm_live_budget_create(64000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000000, 64000000, 300000, 0, 32); assert(live);
    receipt(live, 0, 0);
    unsigned char reason[4096]; memset(reason, 'x', sizeof(reason));
    for (unsigned i = 0; i < 128; ++i) {
        /* Distinct long reasons keep the actual gap nodes independent. */
        reason[0] = (unsigned char)('A' + i / 26); reason[1] = (unsigned char)('a' + i % 26);
        assert(!gm_live_history_gap(live, reason, sizeof(reason), 4 * i + 1)); receipt(live, 4 * i + 3, 4 * i + 3);
    }
    receipt(live, 512, 512);
    track_coverage = 1;
    GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
    GmTimeSource *input = gm_time_coverage_reserve(query, 3); assert(input);
    GmTimeSource sources[3]; memset(sources, 0, sizeof(sources));
    sources[0].owner.schedule = list; sources[1].owner.schedule = regular;
    sources[2].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[2].owner.live_history = live; sources[2].generation = 1;
    gm_time_coverage_observe(0); gm_time_coverage_observe(1);
    double work_before[10]; memcpy(work_before, gm_time_coverage_observe(1), sizeof(work_before));
    observe_allocations = 1; allocation_calls = enumeration_calls = 0;
    for (unsigned i = 0; i < 4; ++i) {
        memcpy(input, sources, sizeof(sources)); const double extent[] = {1, 0, 8640000000000000.0};
        equal(gm_time_coverage_extent(query, 3, 0), extent, 3);
        memcpy(input, sources, sizeof(sources)); assert(gm_time_coverage_resolve(query, 3, 0, NAN, NAN, 512, 0, NAN));
    }
    assert(!allocation_calls && !enumeration_calls);
    const double *work = gm_time_coverage_observe(1);
    for (unsigned i = 2; i < 9; ++i) assert(work[i] == work_before[i]);
    observe_allocations = 0;
    memcpy(input, sources, 2 * sizeof(*sources)); const double common[] = {1, 0, 199998};
    equal(gm_time_coverage_extent(query, 2, 1), common, 3);
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = alternating;
    const double *runs = gm_time_coverage_bins(query, 1, 0, 4095, 4096); assert(runs && runs[0] == 2048);
    for (size_t i = 0; i < 2048; ++i) {
        const double expected[] = {2 * (double)i, 2 * (double)i + 1, (2 * (double)i / 4096) * 100, (1.0 / 4096) * 100};
        equal(runs + 1 + i * 4, expected, 4);
    }
    memcpy(input, sources + 2, sizeof(*sources));
    runs = gm_time_coverage_bins(query, 1, 0, 512, 513); assert(runs && runs[0] == 129);
    double copied[517]; memcpy(copied, runs, sizeof(copied));
    observe_allocations = 1; allocation_calls = enumeration_calls = 0;
    memcpy(input, sources + 2, sizeof(*sources)); equal(gm_time_coverage_bins(query, 1, 0, 512, 513), copied, 517);
    assert(!allocation_calls && !enumeration_calls); observe_allocations = 0;
    assert(gm_time_coverage_memory()[8] == (double)tracked_bytes);
    work = gm_time_coverage_observe(1);
    printf("{\"listValues\":%zu,\"maxRuns\":2048,\"gaps\":128,\"reasonBytesEach\":4096,\"gapVisits\":%.0f,\"segmentVisits\":%.0f,\"currentBytes\":%.0f,\"peakBytes\":%.0f,\"reusedAllocations\":%zu,\"enumerations\":%zu}\n", count, work[2], work[3], gm_time_coverage_memory()[8], gm_time_coverage_memory()[9], allocation_calls, enumeration_calls);
    gm_time_coverage_destroy(query); track_coverage = 0;
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular); gm_time_schedule_destroy(alternating); close_live(live, budget);
}

static uint32_t read32(FILE *file) {
    unsigned char bytes[4]; assert(fread(bytes, 1, sizeof(bytes), file) == sizeof(bytes));
    return (uint32_t)bytes[0] | (uint32_t)bytes[1] << 8 | (uint32_t)bytes[2] << 16 | (uint32_t)bytes[3] << 24;
}
static double read64(FILE *file) {
    uint64_t bits = read32(file); bits |= (uint64_t)read32(file) << 32;
    double value; memcpy(&value, &bits, sizeof(value)); return value;
}
static void corpus(const char *path) {
    FILE *file = fopen(path, "rb"); assert(file);
    uint32_t cases = read32(file), kinds[5] = {0};
    for (uint32_t trial = 0; trial < cases; ++trial) {
        uint32_t count = read32(file), has_fixed = read32(file);
        assert(count <= 8);
        double fixed_start = read64(file), fixed_end = read64(file), now = read64(file);
        uint32_t has_selected = read32(file);
        double selected = read64(file), start = read64(file), end = read64(file);
        uint32_t width = read32(file);
        GmTimeSource sources[8]; GmLiveBudget *budgets[8] = {0};
        memset(sources, 0, sizeof(sources));
        for (uint32_t index = 0; index < count; ++index) {
            uint32_t kind = read32(file), length = read32(file); assert(kind < 5 && length <= 10000); ++kinds[kind];
            double *values = malloc((length ? length : 1) * sizeof(*values)); assert(values);
            for (uint32_t i = 0; i < length; ++i) values[i] = read64(file);
            if (kind < 2) {
                sources[index].kind = GM_TIME_SOURCE_SCHEDULE;
                GmTimeSchedule *schedule = NULL;
                assert(!(kind ? gm_time_schedule_create_regular(values[0], values[1], values[2], &schedule) :
                    gm_time_schedule_create_list(values, length, &schedule)));
                sources[index].owner.schedule = schedule;
            } else if (kind == 2) {
                sources[index].kind = GM_TIME_SOURCE_HISTORY;
                sources[index].owner.history = finite(values, length);
            } else {
                budgets[index] = gm_live_budget_create(64000000); assert(budgets[index]);
                GmLiveHistory *live = gm_live_history_create(budgets[index], kind == 4, 1000000, 64000000, 300000, 0, 32); assert(live);
                for (uint32_t i = 0; i < length; ++i)
                    receipt(live, kind == 4 ? i + 1 : values[i], values[i]);
                sources[index].kind = GM_TIME_SOURCE_LIVE_HISTORY;
                sources[index].owner.live_history = live; sources[index].generation = 1;
            }
            free(values);
        }
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource *input = gm_time_coverage_reserve(query, count); assert(input || !count);
        for (unsigned operation = 0; operation < 4; ++operation) {
            uint32_t length = read32(file); assert(length <= 8193);
            double *expected = malloc(length * sizeof(*expected)); assert(expected);
            for (uint32_t i = 0; i < length; ++i) expected[i] = read64(file);
            if (count) memcpy(input, sources, count * sizeof(*input));
            observe_allocations = 1; enumeration_calls = 0;
            const double *actual = operation < 2 ? gm_time_coverage_extent(query, count, (int)operation) : operation == 2 ?
                gm_time_coverage_resolve(query, count, (int)has_fixed, fixed_start, fixed_end, now, (int)has_selected, selected) :
                gm_time_coverage_bins(query, count, start, end, width);
            observe_allocations = 0;
            if (!actual || memcmp(actual, expected, length * sizeof(*actual)))
                fprintf(stderr, "corpus trial %u operation %u\n", trial, operation);
            equal(actual, expected, length); assert(!enumeration_calls); cleared(input, count);
            free(expected);
        }
        for (uint32_t i = 0; i < count; ++i) {
            if (sources[i].kind == GM_TIME_SOURCE_SCHEDULE) gm_time_schedule_destroy((GmTimeSchedule *)sources[i].owner.schedule);
            else if (sources[i].kind == GM_TIME_SOURCE_HISTORY) gm_history_destroy(sources[i].owner.history);
            else close_live(sources[i].owner.live_history, budgets[i]);
        }
        gm_time_coverage_destroy(query); empty_memory();
    }
    assert(fgetc(file) == EOF); assert(!fclose(file));
    printf("{\"cases\":%u,\"sourceKinds\":[%u,%u,%u,%u,%u],\"enumerationCalls\":0}\n",
        cases, kinds[0], kinds[1], kinds[2], kinds[3], kinds[4]);
}


static void gap_corpus(const char *path) {
    FILE *file = fopen(path, "rb"); assert(file);
    uint32_t cases = read32(file);
    for (uint32_t trial = 0; trial < cases; ++trial) {
        uint32_t clock = read32(file), gap_count = read32(file), width = read32(file), use_list = read32(file);
        assert(clock <= 1 && gap_count <= 256);
        double start = read64(file), end = read64(file);
        GmLiveBudget *budget = gm_live_budget_create(64000000); assert(budget);
        GmLiveHistory *live = gm_live_history_create(budget, (int)clock, 1000000, 64000000, 300000, 0, 32); assert(live);
        double starts[256], ends[256]; uint32_t opens[256];
        for (uint32_t i = 0; i < gap_count; ++i) { starts[i] = read64(file); ends[i] = read64(file); opens[i] = read32(file); }
        /* Arrival clocks never move backwards. Event order may differ while
         * receipt order stays monotone; open gaps follow the final receipt. */
        receipt(live, clock ? 0 : start, start);
        if (clock) receipt(live, 1, end);
        uint32_t first_open = gap_count;
        for (uint32_t i = 0; i < gap_count; ++i) {
            if (opens[i]) { first_open = i; break; }
            char reason[32]; int length = snprintf(reason, sizeof(reason), "gap-%u", i); assert(length > 0);
            assert(!gm_live_history_gap(live, (const unsigned char *)reason, (uint32_t)length, starts[i]));
            receipt(live, clock ? i + 2 : ends[i], ends[i]);
        }
        if (!clock) receipt(live, end, end);
        for (uint32_t i = first_open; i < gap_count; ++i) {
            assert(opens[i]);
            char reason[32]; int length = snprintf(reason, sizeof(reason), "gap-%u", i); assert(length > 0);
            assert(!gm_live_history_gap(live, (const unsigned char *)reason, (uint32_t)length, starts[i]));
        }
        /* Validate the intended fixture against legacy explicit metadata before
         * query observation. No legacy range query warms adopted coverage. */
        const unsigned char *legacy = gm_live_history_gaps(live); assert(legacy);
        uint32_t total; memcpy(&total, legacy, 4); const unsigned char *row = legacy + 8;
        uint32_t matched = 0;
        for (uint32_t i = 0; i < total; ++i) {
            uint32_t size, actual_clock, has_end; double generation, a, b;
            memcpy(&size,row,4); memcpy(&actual_clock,row+8,4); memcpy(&has_end,row+12,4);
            memcpy(&generation,row+16,8); memcpy(&a,row+24,8); memcpy(&b,row+32,8);
            if (actual_clock == clock && generation == 1) {
                assert(matched < gap_count && has_end == !opens[matched]);
                equal(&a, starts + matched, 1); if (has_end) equal(&b, ends + matched, 1); ++matched;
            }
            row += size;
        }
        assert(matched == gap_count);
        GmTimeSchedule *window = NULL;
        const double values[] = {-10, -1, 0, 1, 10};
        assert(!(use_list ? gm_time_schedule_create_list(values, 5, &window) : gm_time_schedule_create_regular(-1, 10, 1, &window)));
        uint32_t segment_count = read32(file);
        GmTimeRange *segments = malloc((gap_count + 1) * sizeof(*segments));
        GmTimeRange *scratch = malloc((gap_count + 1) * sizeof(*scratch)); assert(segments && scratch);
        size_t actual_count = 0;
        observe_allocations = 1; allocation_calls = enumeration_calls = 0;
        int status = gm_live_history_coverage(live, 1, segments, scratch, gap_count + 1, &actual_count, NULL);
        if (status) {
            fprintf(stderr, "gap trial %u clock %u manual gaps %u status %d required %zu\n", trial, clock, gap_count, status, actual_count);
            const unsigned char *gaps = __real_gm_live_history_gaps(live); assert(gaps);
            uint32_t total; memcpy(&total, gaps, 4); const unsigned char *row = gaps + 8;
            for (uint32_t i = 0; i < total; ++i) {
                uint32_t size, length, gap_clock, has_end; double a, b;
                memcpy(&size,row,4); memcpy(&length,row+4,4); memcpy(&gap_clock,row+8,4); memcpy(&has_end,row+12,4); memcpy(&a,row+24,8); memcpy(&b,row+32,8);
                fprintf(stderr, "  gap clock%u %.17g..%.17g closed%u reason%.*s\n",gap_clock,a,b,has_end,(int)length,row+48); row += size;
            }
        }
        assert(!status);
        assert(!allocation_calls && !enumeration_calls); observe_allocations = 0;
        assert(actual_count == segment_count);
        for (size_t i = 0; i < segment_count; ++i) {
            const double expected[] = {read64(file), read64(file)};
            equal(&segments[i].start, expected, 2);
        }
        free(segments); free(scratch);
        GmTimeCoverage *query = gm_time_coverage_create(); assert(query);
        GmTimeSource sources[2]; memset(sources, 0, sizeof(sources));
        sources[0].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[0].owner.live_history = live; sources[0].generation = 1;
        sources[1].owner.schedule = window;
        GmTimeSource *input = gm_time_coverage_reserve(query, 2); assert(input);
        for (unsigned operation = 0; operation < 3; ++operation) {
            uint32_t length = read32(file); assert(length <= 8193);
            double *expected = malloc(length * sizeof(*expected)); assert(expected);
            for (uint32_t i = 0; i < length; ++i) expected[i] = read64(file);
            memcpy(input, sources, sizeof(sources));
            observe_allocations = 1; enumeration_calls = 0;
            const double *actual = operation < 2 ? gm_time_coverage_extent(query, operation ? 2 : 1, (int)operation) :
                gm_time_coverage_bins(query, 1, start, end, width);
            observe_allocations = 0;
            if (!actual || memcmp(actual, expected, length * sizeof(*actual))) fprintf(stderr, "gap corpus trial %u operation %u\n", trial, operation);
            equal(actual, expected, length); assert(!enumeration_calls); free(expected);
        }
        gm_time_coverage_destroy(query); gm_time_schedule_destroy(window); close_live(live, budget); empty_memory();
    }
    assert(fgetc(file) == EOF); assert(!fclose(file));
    printf("{\"gapCases\":%u,\"enumerations\":0}\n", cases);
}

int main(int argc, char **argv) {
    assert(argc == 2 || argc == 3);
    if (!strcmp(argv[1], "gap-corpus")) { assert(argc == 3); gap_corpus(argv[2]); }
    else if (!strcmp(argv[1], "corpus")) { assert(argc == 3); corpus(argv[2]); }
    else if (!strcmp(argv[1], "provider")) provider();
    else if (!strcmp(argv[1], "live-helper")) live_helper();
    else if (!strcmp(argv[1], "gap-order")) gap_order();
    else if (!strcmp(argv[1], "validation")) validation();
    else if (!strcmp(argv[1], "generations")) generations();
    else if (!strcmp(argv[1], "missing")) missing();
    else if (!strcmp(argv[1], "cache")) cache();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "scale")) scale();
    else mixed(argv[1]);
    empty_memory();
    puts("ok");
    return 0;
}
