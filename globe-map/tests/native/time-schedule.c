#include "time-schedule.h"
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

static void put32(unsigned char *at, uint32_t value) { memcpy(at, &value, sizeof(value)); }
static void put64(unsigned char *at, double value) { memcpy(at, &value, sizeof(value)); }

/* Public wire construction adapted from tests/native/history.c at 1517ad5.
 * Each record has its own numeric ID; no product-internal fields are accessed. */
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
    assert(gm_history_append(owner, bytes) == 0);
    assert(gm_history_seal(owner) == 0); return owner;
}

/* Public receipt wire adapted from tests/native/live-history-queries.c at
 * 1517ad5; ordinary snapshots carry one point and optional explicit validity. */
static void receipt(GmLiveHistory *owner, double received, double event,
    double end, uint32_t count) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *input = gm_live_history_reserve(owner, bytes); assert(input);
    memset(input, 0, bytes); put32(input, 1); put32(input + 8, bytes - 8);
    put32(input + 16, count); put32(input + 20, 1);
    put64(input + 24, received); put64(input + 32, event);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 56 + i * 144;
        put32(row, 144); put32(row + 8, 1); put64(row + 16, i + 1);
        if (isfinite(end)) { put32(row + 96, 4); put64(row + 40, end); }
    }
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
}

static void answer(const GmTimeSource *sources, size_t count, double time,
    int direction, int present, double expected) {
    double out[] = {123, -987};
    assert(gm_time_sources_adjacent(sources, count, time, direction, out) == 0);
    if (out[0] != present || memcmp(out + 1, &expected, sizeof(expected)))
        fprintf(stderr, "query %.17g direction %d: got %.0f %.17g expected %d %.17g\n",
            time, direction, out[0], out[1], present, expected);
    assert(out[0] == present && !memcmp(out + 1, &expected, sizeof(expected)));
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
}

static void close_live(GmLiveHistory *live, GmLiveBudget *budget) {
    assert(gm_live_history_close(live) == 0); gm_live_history_destroy(live);
    gm_live_budget_release(budget);
}

static void mixed(void) {
    double times[] = {0, 20}, history_times[] = {10, 30};
    GmTimeSchedule *list = NULL, *regular = NULL;
    assert(gm_time_schedule_create_list(times, 2, &list) == 0 && list);
    assert(gm_time_schedule_create_regular(5, 1000000000000.0, 1000, &regular) == 0 && regular);
    GmHistory *history = finite(history_times, 2);
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 15, 150, INFINITY, 1);
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=list},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=regular},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
    };
    answer(sources, 4, 4, 1, 1, 5);
    answer(sources, 4, 6, 1, 1, 10);
    answer(sources, 4, 10, 1, 1, 15);
    answer(sources, 4, 15, 1, 1, 20);
    answer(sources, 4, -1, -1, 0, 0);
    answer(NULL, 0, 0, 1, 0, 0);
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular);
    gm_history_destroy(history);
    assert(gm_live_history_close(live) == 0); gm_live_history_destroy(live);
    gm_live_budget_release(budget);
    const double *memory = gm_time_schedule_memory();
    assert(memory[0] == 0 && memory[1] == 0 && memory[2] == 0);
}

static void workspace_basic(void) {
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSchedule *schedule = NULL;
    assert(gm_time_schedule_create_regular(0, 20, 10, &schedule) == 0);
    GmTimeSource *input = gm_time_query_reserve(query, 1); assert(input);
    memset(input, 0, sizeof(*input));
    input[0].kind = GM_TIME_SOURCE_SCHEDULE;
    input[0].owner.schedule = schedule;
    const double *result = gm_time_query_adjacent(query, 1, 0, 1);
    assert(result && result[0] == 1 && result[1] == 10);
    const unsigned char *bytes = (const unsigned char *)input;
    for (size_t i = 0; i < sizeof(*input); ++i) assert(bytes[i] == 0);
    gm_time_query_destroy(query);
    gm_time_schedule_destroy(schedule);
    const double *memory = gm_time_query_memory();
    assert(memory[0] == 0 && memory[1] == 0 && memory[2] == 0 && memory[3] == 0 && memory[4] == 0 && memory[6] == 0);
}

static void cleared(const GmTimeSource *input, size_t count) {
    const unsigned char *bytes = (const unsigned char *)input;
    for (size_t i = 0; i < count * sizeof(*input); ++i) assert(bytes[i] == 0);
}

static void workspace_clear(void) {
    assert(!gm_time_query_reserve(NULL, 1));
    assert(!gm_time_query_adjacent(NULL, 0, 0, 1));
    gm_time_query_clear(NULL, SIZE_MAX); gm_time_query_destroy(NULL);
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    assert(!gm_time_query_reserve(query, 0));
    const double *result = gm_time_query_adjacent(query, 0, 0, 1);
    assert(result && result[0] == 0 && result[1] == 0 && !signbit(result[1]));
    GmTimeSource *input = gm_time_query_reserve(query, 4); assert(input);
    assert(gm_time_query_reserve(query, 0) == input);
    size_t capacity = (size_t)gm_time_query_memory()[1]; assert(capacity >= 4);
    double values[] = {-0.0}; GmTimeSchedule *list = NULL;
    assert(!gm_time_schedule_create_list(values, 1, &list));
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = list;
    result = gm_time_query_adjacent(query, 1, 1, -1);
    assert(result && result[0] == 1 && signbit(result[1]));
    double saved[2]; memcpy(saved, result, sizeof(saved));
    GmHistory *unsealed = gm_history_create(); assert(unsealed);
    GmLiveBudget *budget = gm_live_budget_create(10000); assert(budget);
    GmLiveHistory *closed = gm_live_history_create(budget, 0, 1000, 10000, 1000, 0, 32); assert(closed);
    assert(!gm_live_history_close(closed));
    for (unsigned invalid = 0; invalid < 8; ++invalid) {
        memset(input, 0, capacity * sizeof(*input));
        input[0].owner.schedule = list; input[1].owner.schedule = list;
        double time = 1; int direction = -1;
        if (invalid == 0) time = NAN;
        if (invalid == 1) time = INFINITY;
        if (invalid == 2) direction = 0;
        if (invalid == 3) input[1].kind = 99;
        if (invalid == 4) input[1].owner.schedule = NULL;
        if (invalid == 5) { input[1].kind = GM_TIME_SOURCE_HISTORY; input[1].owner.history = unsealed; }
        if (invalid >= 6) { input[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; input[1].owner.live_history = closed; input[1].generation = invalid == 6 ? 1 : 0; }
        assert(!gm_time_query_adjacent(query, 2, time, direction));
        assert(!memcmp(result, saved, sizeof(saved))); cleared(input, 2);
    }
    double work[8]; memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    memset(input, 0x7f, capacity * sizeof(*input));
    assert(!gm_time_query_adjacent(query, capacity + 1, 0, 1)); cleared(input, capacity);
    assert(!memcmp(result, saved, sizeof(saved)));
    assert(!memcmp(work, gm_time_schedule_observe(1), sizeof(work)));
    memset(input, 0x7f, capacity * sizeof(*input));
    assert(!gm_time_query_adjacent(query, SIZE_MAX, 0, 1)); cleared(input, capacity);
    memset(input, 0x7f, capacity * sizeof(*input));
    gm_time_query_clear(query, 0); assert(((unsigned char *)input)[0] == 0x7f);
    gm_time_query_clear(query, 2); cleared(input, 2);
    assert(((unsigned char *)(input + 2))[0] == 0x7f);
    gm_time_query_clear(query, SIZE_MAX); cleared(input, capacity);
    assert(!memcmp(result, saved, sizeof(saved)));
    assert(!gm_time_query_adjacent(query, 1, 0, 1)); // Cleared rows are not reusable owner references.
    input[0].owner.schedule = list;
    assert(gm_time_query_adjacent(query, 1, 1, -1) == result && signbit(result[1]));
    gm_history_destroy(unsealed); gm_live_history_destroy(closed); gm_live_budget_release(budget);
    gm_time_schedule_destroy(list); gm_time_query_destroy(query); empty_memory();
}

static void workspace_allocation(void) {
    track_schedule = 1; gm_time_schedule_observe(1);
    observe_allocations = 1; allocation_calls = 0; fail_at = 1;
    assert(!gm_time_query_create());
    observe_allocations = 0; fail_at = 0;
    assert(tracked_bytes == 0 && gm_time_query_memory()[0] == 0);
    GmTimeQuery *query = gm_time_query_create(); assert(query);
    GmTimeSchedule *schedule = NULL;
    assert(!gm_time_schedule_create_regular(0, 100, 10, &schedule));
    GmTimeSource *input = gm_time_query_reserve(query, 1); assert(input);
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = schedule;
    const double *result = gm_time_query_adjacent(query, 1, 0, 1); assert(result && result[1] == 10);
    double saved[2], memory[8]; memcpy(saved, result, sizeof(saved)); memcpy(memory, gm_time_query_memory(), sizeof(memory));
    // A failed reserve must preserve prepared input, not only a previously cleared row.
    memset(input, 0, sizeof(*input)); input[0].owner.schedule = schedule; input[0].generation = 7;
    unsigned char prepared[sizeof(*input)]; memcpy(prepared, input, sizeof(prepared));
    size_t before_bytes = tracked_bytes;
    allocation_calls = free_calls = 0; observe_allocations = 1;
    assert(gm_time_query_reserve(query, 1) == input);
    assert(gm_time_query_reserve(query, 0) == input);
    assert(!gm_time_query_reserve(query, SIZE_MAX));
    assert(allocation_calls == 0 && free_calls == 0);
    allocation_calls = 0; fail_at = 1;
    assert(!gm_time_query_reserve(query, 4096));
    assert(allocation_calls == 1 && free_calls == 0);
    observe_allocations = 0; fail_at = 0;
    assert(tracked_bytes == before_bytes && !memcmp(memory, gm_time_query_memory(), sizeof(memory)));
    assert(gm_time_query_reserve(query, 0) == input && !memcmp(result, saved, sizeof(saved)));
    assert(!memcmp(input, prepared, sizeof(prepared)));
    GmTimeSource *next = gm_time_query_reserve(query, 4096); assert(next);
    const double *after = gm_time_query_memory();
    assert(after[1] >= 4096 && after[2] == after[1] * sizeof(GmTimeSource));
    assert(after[6] == (double)tracked_bytes && after[7] == (double)tracked_peak);
    assert(after[7] > after[6]); // Old and candidate buffers overlap before the atomic exchange.
    memset(next, 0, sizeof(*next)); next[0].owner.schedule = schedule;
    allocation_calls = free_calls = enumeration_calls = 0; observe_allocations = 1;
    result = gm_time_query_adjacent(query, 1, 10, 1);
    assert(result && result[0] == 1 && result[1] == 20);
    gm_time_query_clear(query, SIZE_MAX);
    assert(!allocation_calls && !free_calls && !enumeration_calls); observe_allocations = 0;
    printf("{\"workspaceAllocationFailures\":2,\"queryCurrentBytes\":%.0f,\"queryPeakBytes\":%.0f,\"combinedCurrentBytes\":%.0f,\"combinedPeakBytes\":%.0f}\n", after[4], after[5], after[6], after[7]);
    gm_time_query_destroy(query); gm_time_schedule_destroy(schedule); track_schedule = 0; empty_memory();
    const double *ended = gm_time_query_memory();
    assert(!ended[0] && !ended[1] && !ended[2] && !ended[3] && !ended[4] && !ended[6]);
}

static void workspace_memory(void) {
    gm_time_schedule_observe(0); track_schedule = 1;
    GmTimeQuery *first = gm_time_query_create(), *second = gm_time_query_create(); assert(first && second);
    const double *memory = gm_time_query_memory();
    assert(memory[0] == 2 && memory[3] == 32 && memory[4] == (double)tracked_bytes);
    assert(memory[6] == memory[4] && memory[5] == 0 && memory[7] == 0);
    size_t headers = tracked_bytes;
    assert(gm_time_query_reserve(first, 8));
    assert(gm_time_query_reserve(second, 16));
    assert(memory[1] >= 24 && memory[2] == memory[1] * sizeof(GmTimeSource));
    assert(memory[4] == (double)headers + memory[2] && memory[6] == (double)tracked_bytes);
    gm_time_schedule_observe(1); tracked_peak = tracked_bytes;
    assert(memory[5] == memory[4] && memory[7] == memory[6]);
    double values[1000]; for (size_t i = 0; i < 1000; ++i) values[i] = (double)i;
    GmTimeSchedule *large_list = NULL; assert(!gm_time_schedule_create_list(values, 1000, &large_list));
    assert(memory[6] == (double)tracked_bytes && memory[7] == (double)tracked_peak);
    double provider_peak = gm_time_schedule_memory()[3];
    gm_time_schedule_destroy(large_list);
    assert(gm_time_query_reserve(first, 1000));
    assert(memory[4] == (double)tracked_bytes && memory[5] == (double)tracked_peak);
    assert(memory[7] == (double)tracked_peak);
    assert(memory[7] < provider_peak + memory[5]); // Separate peaks occurred at different times.
    double peak = memory[7], query_peak = memory[5];
    gm_time_schedule_observe(1); assert(memory[7] == peak && memory[5] == query_peak);
    gm_time_schedule_observe(0);
    assert(gm_time_query_reserve(second, 2000));
    assert(memory[6] == (double)tracked_bytes && memory[7] == peak && memory[5] == query_peak);
    gm_time_schedule_observe(1);
    assert(memory[7] == memory[6] && memory[5] == memory[4]);
    gm_time_query_destroy(first); gm_time_query_destroy(second); track_schedule = 0;
    assert(memory[0] == 0 && memory[1] == 0 && memory[2] == 0 && memory[3] == 0 && memory[4] == 0 && memory[6] == 0);
    empty_memory();
}

static void workspace_lifetime(void) {
    double values[] = {-0.0, 10}; GmTimeSchedule *schedule = NULL;
    assert(!gm_time_schedule_create_list(values, 2, &schedule));
    GmTimeQuery *first = gm_time_query_create(), *second = gm_time_query_create(); assert(first && second);
    GmTimeSource *a = gm_time_query_reserve(first, 1), *b = gm_time_query_reserve(second, 1); assert(a && b);
    memset(a, 0, sizeof(*a)); memset(b, 0, sizeof(*b)); a->owner.schedule = b->owner.schedule = schedule;
    const double *left = gm_time_query_adjacent(first, 1, 1, -1), *right = gm_time_query_adjacent(second, 1, 1, 1);
    assert(left && right && left != right && signbit(left[1]) && right[1] == 10);
    cleared(a, 1); cleared(b, 1);
    gm_time_query_destroy(first);
    b->owner.schedule = schedule;
    assert(gm_time_query_adjacent(second, 1, 1, -1) == right && signbit(right[1]));
    gm_time_schedule_destroy(schedule);
    assert(signbit(right[1])); // The fixed result is independent of released input owners.
    assert(gm_time_query_adjacent(second, 0, 0, 1) == right && right[0] == 0 && !signbit(right[1]));
    gm_time_query_destroy(second); empty_memory();
}

static void invalid_query(const GmTimeSource *sources, size_t count, double time, int direction) {
    double out[] = {-0.0, 9876.5}, before[2]; memcpy(before, out, sizeof(out));
    assert(gm_time_sources_adjacent(sources, count, time, direction, out) == -1);
    assert(!memcmp(out, before, sizeof(out)));
}

static void validation(void) {
    double values[] = {-10, 0, 20}; GmTimeSchedule *saved = NULL;
    assert(!gm_time_schedule_create_list(values, 3, &saved));
    double invalid[] = {NAN, INFINITY, -INFINITY, 0.5, 8640000000000001.0, -8640000000000001.0};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        GmTimeSchedule *out = saved;
        assert(gm_time_schedule_create_list(invalid + i, 1, &out) == -1 && out == saved);
        assert(gm_time_schedule_create_regular(invalid[i], 0, 1, &out) == -1 && out == saved);
        assert(gm_time_schedule_create_regular(0, invalid[i], 1, &out) == -1 && out == saved);
    }
    double duplicate[][2] = {{0, 0}, {-0.0, 0}, {0, -0.0}, {20, 10}};
    for (size_t i = 0; i < 4; ++i) {
        GmTimeSchedule *out = saved;
        assert(gm_time_schedule_create_list(duplicate[i], 2, &out) == -1 && out == saved);
    }
    double bad_step[] = {0, -0.0, -1, 0.5, NAN, INFINITY, 9007199254740992.0};
    for (size_t i = 0; i < sizeof(bad_step) / sizeof(*bad_step); ++i) {
        GmTimeSchedule *out = saved;
        assert(gm_time_schedule_create_regular(0, 1, bad_step[i], &out) == -1 && out == saved);
    }
    GmTimeSchedule *out = saved;
    assert(gm_time_schedule_create_list(NULL, 1, &out) == -1 && out == saved);
    assert(gm_time_schedule_create_list(values, 0, &out) == -1 && out == saved);
    assert(gm_time_schedule_create_list(values, 3, NULL) == -1);
    assert(gm_time_schedule_create_regular(0, 1, 1, NULL) == -1);
    assert(gm_time_schedule_create_regular(1, 0, 1, &out) == -1 && out == saved);
    assert(gm_time_schedule_create_regular(-8640000000000000.0, 8640000000000000.0, 1, &out) == -1 && out == saved);
    /* This count overflows before the one readable double can be visited. */
    assert(gm_time_schedule_create_list(values, SIZE_MAX / sizeof(double) + 1, &out) == 1 && out == saved);
    GmTimeSource sources[2]; memset(sources, 0, sizeof(sources));
    sources[0].kind = GM_TIME_SOURCE_SCHEDULE; sources[0].owner.schedule = saved;
    sources[1] = sources[0];
    unsigned char before[sizeof(sources)]; memcpy(before, sources, sizeof(sources));
    invalid_query(sources, SIZE_MAX / sizeof(*sources) + 1, 0, 1);
    invalid_query(NULL, 1, 0, 1);
    invalid_query(sources, 1, 0, 0); invalid_query(sources, 1, 0, 2);
    assert(gm_time_sources_adjacent(sources, 1, 0, 1, NULL) == -1);
    double bad_query[] = {NAN, INFINITY, -INFINITY, 8640000000000001.0, -8640000000000001.0};
    for (size_t i = 0; i < sizeof(bad_query) / sizeof(*bad_query); ++i) invalid_query(sources, 1, bad_query[i], 1);
    assert(!memcmp(before, sources, sizeof(sources)));
    for (size_t index = 0; index < 2; ++index) {
        sources[index].kind = 3; invalid_query(sources, 2, 0, 1);
        sources[index].kind = GM_TIME_SOURCE_SCHEDULE; sources[index].owner.schedule = NULL;
        invalid_query(sources, 2, 0, 1); sources[index].owner.schedule = saved;
    }
    GmHistory *unsealed = gm_history_create(); assert(unsealed);
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 10, 10, INFINITY, 1);
    sources[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[1].owner.live_history = live;
    double generations[] = {0, -1, 0.5, NAN, INFINITY, 9007199254740992.0};
    for (size_t i = 0; i < sizeof(generations) / sizeof(*generations); ++i) {
        sources[1].generation = generations[i]; invalid_query(sources, 2, 0, 1);
    }
    sources[1].generation = 1;
    answer(sources, 2, 0.5, 1, 1, 10);
    assert(gm_live_history_close(live) == 0);
    invalid_query(sources, 2, 0, 1);
    assert(gm_live_history_error(live) == -1);
    sources[1].kind = GM_TIME_SOURCE_HISTORY; sources[1].owner.history = unsealed;
    invalid_query(sources, 2, 0, 1);
    sources[1].owner.history = NULL; invalid_query(sources, 2, 0, 1);
    sources[1].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[1].owner.live_history = NULL;
    invalid_query(sources, 2, 0, 1);
    answer(sources, 1, 0.5, 1, 1, 20);
    gm_history_destroy(unsealed); gm_live_history_destroy(live); gm_live_budget_release(budget);
    gm_time_schedule_destroy(saved); gm_time_schedule_destroy(NULL); empty_memory();
}

static void zero_order(void) {
    double negative = -0.0, positive = 0;
    GmTimeSchedule *minus = NULL, *plus = NULL, *regular = NULL;
    assert(!gm_time_schedule_create_list(&negative, 1, &minus));
    assert(!gm_time_schedule_create_list(&positive, 1, &plus));
    assert(!gm_time_schedule_create_regular(-0.0, -0.0, 1, &regular));
    GmHistory *history = finite(&negative, 1);
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, -0.0, -0.0, INFINITY, 1);
    GmTimeSource kinds[] = {
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=minus},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=plus},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=regular},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
    };
    double expected[] = {-0.0, 0, 0, -0.0, 0};
    for (size_t first = 0; first < 5; ++first) for (size_t second = 0; second < 5; ++second) {
        GmTimeSource pair[] = {kinds[first], kinds[second]};
        answer(pair, 2, -0.5, 1, 1, expected[first]);
        answer(pair, 2, 0.5, -1, 1, expected[first]);
        answer(pair, 2, -0.0, 1, 0, 0); answer(pair, 2, 0, -1, 0, 0);
    }
    gm_time_schedule_destroy(minus); gm_time_schedule_destroy(plus); gm_time_schedule_destroy(regular);
    gm_history_destroy(history); close_live(live, budget); empty_memory();
}

static void regular_edges(void) {
    struct { double start, end, step, time, expected; int direction, present; } cases[] = {
        {-8640000000000000.0, 100, 1, 0.5, -1, -1, 1},
        {-8640000000000000.0, 100, 1, 0.5, 1, 1, 1},
        {0, 10, 3, 10, 9, -1, 1}, {0, 10, 3, 9, 0, 1, 0},
        {0, 10, 9007199254740991.0, -0.5, 0, 1, 1},
        {0, 10, 9007199254740991.0, 0.5, 0, -1, 1},
        {-8640000000000000.0, 367199254740991.0, 9007199254740991.0, 0, 367199254740991.0, 1, 1},
        {8640000000000000.0, 8640000000000000.0, 1, 8639999999999999.0, 8640000000000000.0, 1, 1},
        {-8640000000000000.0, -8640000000000000.0, 1, -8639999999999999.0, -8640000000000000.0, -1, 1},
        {-0.0, -0.0, 1, -1, 0, 1, 1}, {10, 10, 1, 10, 0, -1, 0},
        {-10, 10, 4, -5.5, -6, -1, 1}, {-10, 10, 4, -5.5, -2, 1, 1},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); ++i) {
        GmTimeSchedule *schedule = NULL;
        assert(!gm_time_schedule_create_regular(cases[i].start, cases[i].end, cases[i].step, &schedule));
        GmTimeSource source = {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=schedule};
        answer(&source, 1, cases[i].time, cases[i].direction, cases[i].present, cases[i].expected);
        gm_time_schedule_destroy(schedule);
    }
    empty_memory();
}

static void generations(void) {
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 1, 10, 1000000, 300000, 0, 32); assert(live);
    /* From adjacent_filters in tests/native/live-history-queries.c (1517ad5):
     * receipt 90 contributes native instants 80/90, receipt 85 contributes 85. */
    for (unsigned batch = 0; batch < 2; ++batch) {
        uint32_t count = batch ? 1 : 2, bytes = 56 + count * 144;
        unsigned char *p = gm_live_history_reserve(live, bytes); assert(p); memset(p, 0, bytes);
        put32(p, 1); put32(p + 8, bytes - 8); put32(p + 12, 1);
        put32(p + 16, count); put32(p + 20, 1);
        put64(p + 24, batch + 1); put64(p + 32, batch ? 85 : 90);
        for (uint32_t i = 0; i < count; ++i) {
            unsigned char *row = p + 56 + i * 144; put32(row, 144); put32(row + 8, 1);
            put64(row + 16, i + 1); put64(row + 24, batch ? 85 : 80 + i * 10); put32(row + 96, 1);
        }
        assert(!gm_live_history_accept(live, bytes, 0));
    }
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=2},
    };
    answer(sources, 1, 89, -1, 1, 85); answer(sources, 1, 85, -1, 1, 80);
    assert(!gm_live_history_recording(live, 0)); receipt(live, 3, 100, INFINITY, 0);
    // Receipt-floor filtering removes 85; the independent native floor removes 80.
    answer(sources, 1, 100, -1, 1, 90); answer(sources, 1, 90, -1, 0, 0);
    assert(!gm_live_history_limits(live, 10, 1000000, 1));
    answer(sources, 1, 89, -1, 1, 85);
    assert(!gm_live_history_clock(live, 0)); answer(sources, 1, 1.5, 1, 1, 2);
    assert(!gm_live_history_clock(live, 1)); assert(!gm_live_history_limits(live, 10, 1000000, 0));
    assert(!gm_live_history_resume(live) && gm_live_history_generation(live) == 2);
    receipt(live, 4, -10, INFINITY, 1);
    // Explicit old-generation recordTimes is [80, 85, 90] after these changes.
    answer(sources, 2, 0, 1, 1, 80); answer(sources, 2, 0, -1, 1, -10);
    GmTimeSource reversed[] = {sources[1], sources[0]};
    answer(reversed, 2, 0, 1, 1, 80); answer(reversed, 2, 0, -1, 1, -10);
    answer(sources + 1, 1, -9.5, -1, 1, -10);
    assert(!gm_live_history_limits(live, 0, 1000000, 0)); receipt(live, 100, 100, INFINITY, 1);
    // Arrival expiry uses each receipt's generation; its last old-generation receipt remains.
    answer(sources, 1, 101, -1, 1, 85); answer(sources + 1, 1, 101, -1, 1, 100);
    assert(!gm_live_history_limits(live, 0, 0, 0)); answer(sources, 2, 101, -1, 0, 0);
    close_live(live, budget); empty_memory();
}

static void cache(void) {
    /* Coverage-cache contrast copied as a public wire fixture from
     * tests/native/live-history.c:coverage_cache at 1517ad5. */
    for (unsigned mode = 0; mode < 7; ++mode) {
        GmLiveBudget *budget = gm_live_budget_create(64000000); assert(budget);
        GmLiveHistory *live = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 1000); assert(live);
        for (unsigned i = 0; i < 2; ++i) {
            uint32_t bytes = 200; unsigned char *p = gm_live_history_reserve(live, bytes); assert(p);
            memset(p, 0, bytes); put32(p, 1); put32(p + 8, 192); put32(p + 16, 1);
            put32(p + 20, 7); put64(p + 24, i); put64(p + 32, i * 100); put64(p + 40, i + 1);
            put32(p + 56, 144); put32(p + 64, 1); put64(p + 72, 1);
            put64(p + 112, 10); put64(p + 96, i ? 150 : 1000); put32(p + 152, 4);
            assert(!gm_live_history_accept(live, bytes, 0));
        }
        assert(!gm_live_history_recording(live, 0));
        GmLiveHistory *closed = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 1000); assert(closed);
        assert(!gm_live_history_close(closed));
        GmTimeSource sources[] = {
            {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
            {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=closed, .generation=1},
        };
        if (mode == 1) {
            answer(sources, 1, 50, -1, 1, 0); answer(sources, 1, 50, 1, 1, 100);
        } else if (mode == 2) {
            invalid_query(sources, 2, 50, 1);
            assert(gm_live_history_error(closed) == -1);
        } else if (mode == 3) assert(gm_live_history_info(live)[13] == 1000);
        else if (mode == 4) assert(gm_live_history_ranges(live)[8] == 1000);
        else if (mode >= 5) {
            GmTimeQuery *query = gm_time_query_create(); assert(query);
            GmTimeSource *input = gm_time_query_reserve(query, 2); assert(input);
            if (mode == 5) for (int direction = -1; direction <= 1; direction += 2) {
                memcpy(input, sources, sizeof(*input));
                const double *result = gm_time_query_adjacent(query, 1, 50, direction);
                assert(result && result[0] == 1 && result[1] == (direction < 0 ? 0 : 100));
                cleared(input, 1);
            } else {
                memcpy(input, sources, sizeof(sources));
                assert(!gm_time_query_adjacent(query, 2, 50, 1)); cleared(input, 2);
                assert(gm_live_history_error(closed) == -1);
            }
            gm_time_query_destroy(query);
        }
        receipt(live, 2, 200, INFINITY, 0);
        assert(gm_live_history_info(live)[13] == (mode == 3 || mode == 4 ? 1000 : 150));
        gm_live_history_destroy(closed); close_live(live, budget); empty_memory();
    }
    printf("{\"cacheModes\":7,\"workspaceCacheModes\":2}\n");
}

static void allocation(void) {
    size_t failures = 0;
    for (unsigned kind = 0; kind < 2; ++kind) for (size_t failure = 1; failure < 8; ++failure) {
        double old_values[] = {-1, 0, 10}, next_values[] = {2, 4, 8, 16, 32};
        track_schedule = 1; tracked_peak = 0;
        GmTimeSchedule *old = NULL; assert(!gm_time_schedule_create_list(old_values, 3, &old));
        old_values[0] = 100; // Creation detached the list before caller mutation.
        GmTimeSource source = {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=old};
        answer(&source, 1, -0.5, -1, 1, -1);
        gm_time_schedule_observe(0); gm_time_schedule_observe(1); tracked_peak = tracked_bytes;
        double before[4]; memcpy(before, gm_time_schedule_memory(), sizeof(before));
        assert(before[0] == 1 && before[1] == 3 && before[2] == (double)tracked_bytes);
        GmTimeSchedule *candidate = old;
        allocation_calls = free_calls = 0; fail_at = failure; observe_allocations = 1;
        int status = kind ? gm_time_schedule_create_regular(2, 32, 2, &candidate) :
            gm_time_schedule_create_list(next_values, 5, &candidate);
        observe_allocations = 0; fail_at = 0;
        if (status) {
            ++failures; assert(status == 1 && candidate == old);
            const double *memory = gm_time_schedule_memory();
            assert(memory[0] == before[0] && memory[1] == before[1] && memory[2] == before[2]);
            assert(memory[2] == (double)tracked_bytes);
            answer(&source, 1, 0, 1, 1, 10);
            assert(!(kind ? gm_time_schedule_create_regular(2, 32, 2, &candidate) :
                gm_time_schedule_create_list(next_values, 5, &candidate)));
        }
        const double *memory = gm_time_schedule_memory();
        assert(candidate != old && memory[0] == 2 && memory[1] == (kind ? 3 : 8));
        assert(memory[2] == (double)tracked_bytes && memory[3] == (double)tracked_peak);
        source.owner.schedule = candidate; gm_time_schedule_destroy(old);
        next_values[0] = 100; answer(&source, 1, 0, 1, 1, 2);
        assert(gm_time_schedule_memory()[0] == 1 && gm_time_schedule_memory()[2] == (double)tracked_bytes);
        gm_time_schedule_destroy(candidate); track_schedule = 0; empty_memory();
        if (!status) break;
        assert(failure < 7);
    }
    assert(failures >= 2);
    printf("{\"allocationFailures\":%zu}\n", failures);
}

static void observation(void) {
    double values[] = {0, 20}; GmTimeSchedule *list = NULL, *regular = NULL;
    track_schedule = 1; assert(!gm_time_schedule_create_list(values, 2, &list));
    assert(!gm_time_schedule_create_regular(5, 1005, 1000, &regular)); track_schedule = 0;
    assert(gm_time_schedule_memory()[0] == 2 && gm_time_schedule_memory()[1] == 2);
    assert(gm_time_schedule_memory()[2] == (double)tracked_bytes && gm_time_schedule_memory()[3] == 0);
    double times[] = {10, 30}; GmHistory *history = finite(times, 2);
    GmLiveBudget *budget = gm_live_budget_create(1000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000, 1000000, 300000, 0, 32); assert(live);
    receipt(live, 15, 15, INFINITY, 1);
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=list},
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=regular},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
    };
    double initial[8]; memcpy(initial, gm_time_schedule_observe(1), sizeof(initial));
    assert(gm_time_schedule_memory()[3] == (double)tracked_bytes);
    double on[2], off[2]; allocation_calls = free_calls = 0; observe_allocations = 1;
    assert(!gm_time_sources_adjacent(sources, 4, 11, 1, on));
    observe_allocations = 0; assert(allocation_calls == 0 && free_calls == 0);
    double work[8]; memcpy(work, gm_time_schedule_observe(0), sizeof(work));
    double expected[] = {1, 8, 2, 1, 1, 1, 4, 16};
    for (unsigned i = 0; i < 8; ++i) assert(work[i] - initial[i] == expected[i]);
    assert(!gm_time_sources_adjacent(sources, 4, 11, 1, off));
    assert(!memcmp(on, off, sizeof(on)) && !memcmp(work, gm_time_schedule_observe(0), sizeof(work)));
    track_schedule = 1; GmTimeSchedule *extra = NULL; assert(!gm_time_schedule_create_list(values, 2, &extra)); track_schedule = 0;
    assert(gm_time_schedule_memory()[2] > gm_time_schedule_memory()[3]);
    gm_time_schedule_observe(1); assert(gm_time_schedule_memory()[3] == gm_time_schedule_memory()[2]);
    gm_time_schedule_destroy(extra); double peak = gm_time_schedule_memory()[3];
    gm_time_schedule_observe(1); assert(gm_time_schedule_memory()[3] == peak);
    memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    answer(NULL, 0, 0, 1, 0, 0);
    assert(gm_time_schedule_observe(1)[7] == work[7] + 16);
    memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    sources[3].kind = -1; invalid_query(sources, 4, 0, 1);
    const double *after = gm_time_schedule_observe(0);
    assert(after[0] == work[0] + 1 && after[1] == work[1] + 4 && after[7] == work[7]);
    for (unsigned i = 2; i <= 6; ++i) assert(after[i] == work[i]);
    gm_time_schedule_destroy(list); gm_time_schedule_destroy(regular); gm_history_destroy(history);
    close_live(live, budget); empty_memory();
}

static void large(void) {
    const uint32_t count = 100000, live_count = 4096;
    double *values = malloc(count * sizeof(*values)), *finite_times = malloc(count * sizeof(*finite_times));
    assert(values && finite_times);
    for (uint32_t i = 0; i < count; ++i) { values[i] = i * 2; finite_times[i] = i * 3; }
    GmTimeSchedule *list = NULL; track_schedule = 1;
    gm_time_schedule_observe(1); assert(!gm_time_schedule_create_list(values, count, &list)); track_schedule = 0;
    assert(gm_time_schedule_memory()[1] == count && gm_time_schedule_memory()[2] == (double)tracked_bytes);
    assert(gm_time_schedule_memory()[3] == (double)tracked_bytes && tracked_bytes >= count * sizeof(double));
    GmHistory *history = finite(finite_times, count);
    GmLiveBudget *budget = gm_live_budget_create(64000000); assert(budget);
    GmLiveHistory *live = gm_live_history_create(budget, 0, 1000000, 64000000, 300000, 0, 32); assert(live);
    for (uint32_t i = 0; i < live_count; ++i) receipt(live, i * 4, i * 4, INFINITY, 1);
    GmTimeSource sources[] = {
        {.kind=GM_TIME_SOURCE_SCHEDULE, .owner.schedule=list},
        {.kind=GM_TIME_SOURCE_HISTORY, .owner.history=history},
        {.kind=GM_TIME_SOURCE_LIVE_HISTORY, .owner.live_history=live, .generation=1},
    };
    double queries[] = {-1, 0.5, 1, 999, 10000.5, 16380.5, 199999.5, 299999.5};
    double work[8], live_work[5], finite_work[4], memory[4];
    memcpy(work, gm_time_schedule_observe(1), sizeof(work));
    memcpy(live_work, gm_live_times_observe(1), sizeof(live_work));
    memcpy(finite_work, gm_history_observe(1), sizeof(finite_work));
    memcpy(memory, gm_time_schedule_memory(), sizeof(memory));
    enumeration_calls = allocation_calls = free_calls = 0; observe_allocations = 1;
    size_t checked = 0;
    for (size_t q = 0; q < sizeof(queries) / sizeof(*queries); ++q) for (int direction = -1; direction <= 1; direction += 2) {
        int present = 0; double expected = 0;
        // Linear independent selection is deliberately unlike any native search.
        for (unsigned kind = 0; kind < 3; ++kind) for (uint32_t i = 0; i < (kind == 2 ? live_count : count); ++i) {
            double value = kind == 0 ? values[i] : kind == 1 ? finite_times[i] : i * 4;
            if ((direction < 0 ? value < queries[q] : value > queries[q]) &&
                (!present || (direction < 0 ? value > expected : value < expected))) {
                present = 1; expected = value;
            }
        }
        answer(sources, 3, queries[q], direction, present, expected); ++checked;
    }
    observe_allocations = 0;
    assert(allocation_calls == 0 && free_calls == 0 && enumeration_calls == 0);
    assert(!memcmp(memory, gm_time_schedule_memory(), sizeof(memory)));
    const double *after = gm_time_schedule_observe(0);
    assert(after[0] - work[0] == checked && after[1] - work[1] == checked * 6);
    assert(after[2] > work[2] && after[2] - work[2] < count);
    assert(after[7] - work[7] == checked * 16);
    assert(gm_live_times_observe(0)[3] == live_work[3]);
    printf("{\"queries\":%zu,\"providerValues\":%u,\"finiteTimes\":%u,\"liveTimes\":%u,\"listComparisons\":%.0f,\"finiteComparisons\":%.0f,\"liveVisitsIncludingFloors\":%.0f,\"enumerationCalls\":%zu,\"outputTimes\":%.0f,\"outputBytes\":%.0f,\"providerCurrentBytes\":%.0f,\"providerPeakBytes\":%.0f}\n",
        checked, count, count, live_count, after[2] - work[2], gm_history_observe(0)[1] - finite_work[1],
        gm_live_times_observe(0)[2] - live_work[2], enumeration_calls,
        gm_live_times_observe(0)[3] - live_work[3], after[7] - work[7], memory[2], memory[3]);
    gm_time_schedule_destroy(list); gm_history_destroy(history); close_live(live, budget);
    free(values); free(finite_times); empty_memory();
}

static uint32_t read32(FILE *file) {
    unsigned char bytes[4]; assert(fread(bytes, 1, 4, file) == 4);
    uint32_t value = 0; for (unsigned i = 0; i < 4; ++i) value |= (uint32_t)bytes[i] << (i * 8);
    return value;
}
static double read_double(FILE *file) {
    unsigned char bytes[8]; assert(fread(bytes, 1, 8, file) == 8);
    uint64_t bits = 0; for (unsigned i = 0; i < 8; ++i) bits |= (uint64_t)bytes[i] << (i * 8);
    double value; memcpy(&value, &bits, sizeof(value)); return value;
}

static void corpus(const char *path) {
    FILE *file = fopen(path, "rb"); assert(file);
    uint32_t cases = read32(file);
    for (uint32_t c = 0; c < cases; ++c) {
        uint32_t count = read32(file); assert(count <= 8);
        double time = read_double(file); int direction = read32(file) ? 1 : -1;
        int present = (int)read32(file); double expected = read_double(file);
        GmTimeSource sources[8]; memset(sources, 0, sizeof(sources));
        GmLiveBudget *budgets[8] = {0};
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t kind = read32(file), length = read32(file); assert(kind <= 4 && length <= 64);
            double values[64]; for (uint32_t j = 0; j < length; ++j) values[j] = read_double(file);
            if (kind <= 1) {
                GmTimeSchedule *owner = NULL;
                assert(!(kind ? gm_time_schedule_create_regular(values[0], values[1], values[2], &owner) :
                    gm_time_schedule_create_list(values, length, &owner)));
                sources[i].kind = GM_TIME_SOURCE_SCHEDULE; sources[i].owner.schedule = owner;
            } else if (kind == 2) {
                sources[i].kind = GM_TIME_SOURCE_HISTORY; sources[i].owner.history = finite(values, length);
            } else {
                budgets[i] = gm_live_budget_create(64000000); assert(budgets[i]);
                GmLiveHistory *owner = gm_live_history_create(budgets[i], kind == 4, 9007199254740991.0, 64000000, 300000, 1, 32); assert(owner);
                for (uint32_t j = 0; j < length; ++j) receipt(owner, kind == 4 ? j + 1 : values[j], values[j], INFINITY, 1);
                sources[i].kind = GM_TIME_SOURCE_LIVE_HISTORY; sources[i].owner.live_history = owner; sources[i].generation = 1;
            }
        }
        GmTimeQuery *query = gm_time_query_create(); assert(query);
        GmTimeSource *input = gm_time_query_reserve(query, count);
        if (count) { assert(input); memcpy(input, sources, count * sizeof(*input)); }
        double output[2]; enumeration_calls = allocation_calls = free_calls = 0; observe_allocations = 1;
        int status = gm_time_sources_adjacent(sources, count, time, direction, output);
        const double *workspace = gm_time_query_adjacent(query, count, time, direction);
        observe_allocations = 0;
        if (status || output[0] != present || memcmp(output + 1, &expected, sizeof(expected)))
            fprintf(stderr, "corpus case %u query %.17g direction %d got status%d %.0f %.17g expected %d %.17g\n",
                c, time, direction, status, output[0], output[1], present, expected);
        assert(status == 0 && output[0] == present && !memcmp(output + 1, &expected, sizeof(expected)));
        assert(workspace && workspace[0] == present && !memcmp(workspace + 1, &expected, sizeof(expected)));
        cleared(input, count);
        assert(!allocation_calls && !free_calls && !enumeration_calls);
        gm_time_query_destroy(query);
        for (uint32_t i = 0; i < count; ++i) {
            if (sources[i].kind == GM_TIME_SOURCE_SCHEDULE) gm_time_schedule_destroy((GmTimeSchedule *)sources[i].owner.schedule);
            else if (sources[i].kind == GM_TIME_SOURCE_HISTORY) gm_history_destroy(sources[i].owner.history);
            else close_live(sources[i].owner.live_history, budgets[i]);
        }
        empty_memory();
    }
    assert(fgetc(file) == EOF && fclose(file) == 0);
    printf("{\"corpusCases\":%u,\"workspaceCorpusCases\":%u}\n", cases, cases);
}

int main(int argc, char **argv) {
    assert(argc == 2 || argc == 3);
    if (!strcmp(argv[1], "mixed")) mixed();
    else if (!strcmp(argv[1], "workspace-basic")) workspace_basic();
    else if (!strcmp(argv[1], "workspace-clear")) workspace_clear();
    else if (!strcmp(argv[1], "workspace-allocation")) workspace_allocation();
    else if (!strcmp(argv[1], "workspace-memory")) workspace_memory();
    else if (!strcmp(argv[1], "workspace-lifetime")) workspace_lifetime();
    else if (!strcmp(argv[1], "validation")) validation();
    else if (!strcmp(argv[1], "zero-order")) zero_order();
    else if (!strcmp(argv[1], "regular")) regular_edges();
    else if (!strcmp(argv[1], "generations")) generations();
    else if (!strcmp(argv[1], "cache")) cache();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "large")) large();
    else if (!strcmp(argv[1], "corpus") && argc == 3) corpus(argv[2]);
    else return 1;
    puts("ok"); return 0;
}
