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

static void driver_u32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_f64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static uint32_t input(GmLiveHistory *history, double time, uint32_t count) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *input = gm_live_history_reserve(history, bytes);
    assert(input); memset(input, 0, bytes);
    driver_u32(input, 1); driver_u32(input + 8, bytes - 8);
    driver_u32(input + 16, count); driver_u32(input + 20, 1);
    driver_f64(input + 24, time); driver_f64(input + 32, time);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 56 + i * 144;
        driver_u32(row, 144); driver_u32(row + 8, 1);
        driver_f64(row + 16, i + 1); driver_f64(row + 56, i + 10);
    }
    return bytes;
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_history_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_times_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
}
static void state(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *history = gm_live_history_create(budget, 0, 100, 4096, 300000, 0, 1000);
    assert(budget && history);
    assert(gm_live_budget_info(budget)[2] == 1);
    uint32_t bytes = input(history, 0, 2);
    assert(gm_live_history_accept(history, bytes, 0) == 0);
    const double *info = gm_live_history_info(history);
    assert(info && info[0] == 1 && info[2] == 1 && info[3] == 1 && info[16] == 1 && info[18] == 155);
    const double *notices = gm_live_budget_drain(budget);
    assert(notices && notices[0] == 1 && notices[1] == (double)(uintptr_t)history);
    assert(gm_live_budget_drain(budget)[0] == 0);
    bytes = input(history, 10, 2);
    assert(gm_live_history_accept(history, bytes, 0) == 0);
    assert(gm_live_history_info(history)[18] == 251);
    assert(gm_live_history_close(history) == 0);
    assert(gm_live_budget_info(budget)[2] == 0);
    gm_live_budget_release(budget);
    assert(gm_live_history_budget(history));
    gm_live_history_destroy(history); empty_memory();
}
static void retention(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *history = gm_live_history_create(budget, 0, 100, 4096, 300000, 0, 1000);
    assert(history);
    for (unsigned i = 0; i < 3; ++i) {
        uint32_t bytes = input(history, i == 2 ? 200 : i * 10, 2);
        assert(gm_live_history_accept(history, bytes, 0) == 0);
    }
    const double *info = gm_live_history_info(history);
    assert(info[16] == 1 && info[18] == 155 && info[3] == 5);
    const double *times = gm_live_history_times(history, 1);
    assert(times && times[0] == 1 && times[1] == 200);
    assert(gm_live_history_close(history) == 0); gm_live_history_destroy(history);
    gm_live_budget_release(budget); empty_memory();
}
static void shared(void) {
    GmLiveBudget *budget = gm_live_budget_create(450);
    GmLiveHistory *a = gm_live_history_create(budget, 0, 600000, 400, 300000, 0, 1000);
    GmLiveHistory *b = gm_live_history_create(budget, 0, 600000, 400, 300000, 0, 1000);
    assert(a && b);
    for (unsigned i = 0; i < 4; ++i) {
        GmLiveHistory *owner = i % 2 ? b : a;
        uint32_t bytes = input(owner, i, 2);
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
        assert(gm_live_budget_info(budget)[1] <= 450);
        const double *notices = gm_live_budget_drain(budget);
        if (i == 3) assert(notices[0] == 2 && notices[1] == (double)(uintptr_t)b && notices[2] == (double)(uintptr_t)a);
    }
    assert(gm_live_history_info(a)[16] == 1 && gm_live_history_info(a)[18] == 155);
    assert(gm_live_history_info(b)[16] == 2 && gm_live_history_info(b)[18] == 251);
    assert(gm_live_history_close(a) == 0); gm_live_history_destroy(a);
    assert(gm_live_history_close(b) == 0); gm_live_history_destroy(b);
    gm_live_budget_release(budget); empty_memory();
}
static uint32_t interval_input(GmLiveHistory *owner, double time) {
    uint32_t bytes = input(owner, time, 3);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    for (unsigned i = 0; i < 3; ++i) {
        unsigned char *row = raw + 56 + i * 144;
        driver_f64(row + 40, 10000); driver_u32(row + 96, 4);
    }
    return bytes;
}
static uint32_t attribute_input(GmLiveHistory *owner, double time) {
    uint32_t bytes = 56 + 144 + 920;
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    assert(raw); memset(raw, 0, bytes);
    driver_u32(raw, 1); driver_u32(raw + 8, bytes - 8); driver_u32(raw + 16, 1); driver_u32(raw + 20, 1);
    driver_f64(raw + 24, time); driver_f64(raw + 32, time);
    unsigned char *row = raw + 56;
    driver_u32(row, bytes - 56); driver_u32(row + 8, 1); driver_f64(row + 16, 1); driver_u32(row + 136, 920);
    unsigned char *attribute = row + 144;
    driver_u32(attribute, 920); driver_u32(attribute + 4, 4); driver_u32(attribute + 8, 4); driver_u32(attribute + 12, 900);
    memcpy(attribute + 16, "text", 4); memset(attribute + 20, 'x', 900); return bytes;
}
static void wrapper(void) {
    GmLiveBudget *budget = gm_live_budget_create(1400);
    GmLiveHistory *a = gm_live_history_create(budget, 0, 600000, 450, 300000, 0, 1000);
    GmLiveHistory *b = gm_live_history_create(budget, 0, 600000, 1400, 300000, 0, 1000);
    assert(a && b);
    uint32_t bytes = interval_input(a, 0); assert(gm_live_history_accept(a, bytes, 0) == 0);
    bytes = attribute_input(b, 1); assert(gm_live_history_accept(b, bytes, 0) == 0);
    bytes = interval_input(a, 2); assert(gm_live_history_accept(a, bytes, 0) == 0);
    bytes = input(b, 3, 0); assert(gm_live_history_accept(b, bytes, 0) == 0);
    assert(gm_live_history_info(a)[18] > 450 && gm_live_history_info(a)[16] == 1);
    unsigned char *raw = gm_live_history_reserve(b, 8); memset(raw, 0, 8);
    assert(gm_live_history_accept(b, 8, 1) == 0);
    assert(gm_live_history_info(a)[18] == 0 && gm_live_history_info(a)[16] == 0);
    assert(gm_live_history_close(a) == 0); gm_live_history_destroy(a);
    assert(gm_live_history_close(b) == 0); gm_live_history_destroy(b);
    gm_live_budget_release(budget); empty_memory();
}
static void allocation_run(int baseline) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 1000; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(baseline ? 1400 : 450);
        GmLiveHistory *a = gm_live_history_create(budget, 0, 600000, baseline ? 450 : 400, 300000, 0, 1000);
        GmLiveHistory *b = gm_live_history_create(budget, 0, 600000, baseline ? 1400 : 400, 300000, 0, 1000);
        assert(a && b);
        uint32_t bytes = baseline ? interval_input(a, 0) : input(a, 0, 2); assert(gm_live_history_accept(a, bytes, 0) == 0);
        bytes = baseline ? attribute_input(b, 1) : input(b, 1, 2); assert(gm_live_history_accept(b, bytes, 0) == 0);
        bytes = baseline ? interval_input(a, 2) : input(a, 2, 2);
        driver_f64((unsigned char *)gm_live_history_reserve(a, bytes) + 56 + 56, 31);
        assert(gm_live_history_accept(a, bytes, 0) == 0);
        gm_live_budget_drain(budget); assert(gm_live_history_clock(a, 1) == 0);
        bytes = input(b, 3, baseline ? 0 : 2);
        double a_before[24], b_before[24], pool_before[3], store_memory[10], log_owned[3], history_owned[5];
        memcpy(a_before, gm_live_history_info(a), sizeof(a_before)); memcpy(b_before, gm_live_history_info(b), sizeof(b_before));
        memcpy(pool_before, gm_live_budget_info(budget), sizeof(pool_before));
        memcpy(store_memory, gm_live_store_memory(), sizeof(store_memory)); memcpy(log_owned, gm_live_log_memory(), sizeof(log_owned));
        memcpy(history_owned, gm_live_history_memory(), sizeof(history_owned));
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_history_accept(b, bytes, 0);
        fail_at = 0;
        if (result) {
            assert(result == 1); ++failures;
            assert(!memcmp(a_before, gm_live_history_info(a), sizeof(a_before)));
            assert(!memcmp(b_before, gm_live_history_info(b), sizeof(b_before)));
            assert(!memcmp(pool_before, gm_live_budget_info(budget), sizeof(pool_before)) && live_sequence == sequence);
            assert(!memcmp(store_memory, gm_live_store_memory(), sizeof(store_memory)));
            assert(!memcmp(log_owned, gm_live_log_memory(), sizeof(log_owned)));
            assert(!memcmp(history_owned, gm_live_history_memory(), sizeof(history_owned)));
            assert(budget->pending == a && budget->pending_last == a && a->marked && !b->marked);
            assert(gm_live_history_accept(b, bytes, 0) == 0);
        }
        assert(gm_live_history_close(a) == 0); gm_live_history_destroy(a);
        assert(gm_live_history_close(b) == 0); gm_live_history_destroy(b);
        gm_live_budget_release(budget); empty_memory();
        if (!result) break;
    }
    assert(failures && failures < 999);
}
static void allocation(void) { allocation_run(0); allocation_run(1); }
static void conflicts(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 300000, 0, 1000);
    assert(owner);
    for (unsigned i = 0; i < 4; ++i) {
        uint32_t bytes = input(owner, 0, i == 3 ? 0 : 2);
        if (i == 2) driver_f64((unsigned char *)gm_live_history_reserve(owner, bytes) + 56 + 56, 30);
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
        assert(gm_live_history_info(owner)[17] == (i < 2 ? 0 : i == 2 ? 1 : 2));
    }
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void empty_baseline(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 2);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_limits(owner, 600000, 0, -1) == 0);
    assert(gm_live_history_info(owner)[16] == 0 && gm_live_history_info(owner)[18] == 0);
    assert(gm_live_history_limits(owner, 600000, 8192, -1) == 0);
    bytes = input(owner, 1, 1);
    driver_f64((unsigned char *)gm_live_history_reserve(owner, bytes) + 56 + 16, 3);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    /* The first retained frame has no previous membership to delete. */
    assert(gm_live_history_info(owner)[18] == 126);
    assert(gm_live_history_limits(owner, 600000, 0, -1) == 0);
    bytes = input(owner, 2, 0);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_store_memory()[3] == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static uint32_t collection(GmLiveHistory *owner) {
    const uint32_t unit = 48 + 2 * 144, bytes = 8 + 3 * unit;
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    assert(raw); memset(raw, 0, bytes); driver_u32(raw, 3);
    for (unsigned index = 0; index < 3; ++index) {
        unsigned char *item = raw + 8 + index * unit;
        driver_u32(item, unit); driver_u32(item + 8, 2); driver_u32(item + 12, 7);
        driver_f64(item + 16, 40 + index * 2); driver_f64(item + 24, 40 + index * 2);
        driver_f64(item + 32, index);
        for (unsigned point = 0; point < 2; ++point) {
            unsigned char *row = item + 48 + point * 144;
            driver_u32(row, 144); driver_u32(row + 8, 1);
            driver_f64(row + 16, point + 1); driver_f64(row + 56, 20 + index + point);
        }
    }
    return bytes;
}
static void collection_allocation(void) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 3000; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(1800);
        GmLiveHistory *a = gm_live_history_create(budget, 0, 20, 1600, 300000, 0, 1000);
        GmLiveHistory *b = gm_live_history_create(budget, 1, 20, 1600, 300000, 0, 1000);
        assert(a && b);
        for (unsigned index = 0; index < 8; ++index) {
            uint32_t bytes = input(index % 2 ? b : a, index * 2, 2);
            unsigned char *raw = gm_live_history_reserve(index % 2 ? b : a, bytes);
            driver_u32(raw + 20, 7); driver_f64(raw + 40, index);
            assert(gm_live_history_accept(index % 2 ? b : a, bytes, 0) == 0);
        }
        uint32_t bytes = collection(a);
        gm_live_budget_drain(budget);
        assert(gm_live_history_clock(b, 0) == 0);
        double ai[24], bi[24], pool[3], memory[18], at[32] = {0}, bt[32] = {0};
        const double *times = gm_live_history_times(a, 1); memcpy(at, times, ((size_t)times[0] + 1) * sizeof(double));
        times = gm_live_history_times(b, 1); memcpy(bt, times, ((size_t)times[0] + 1) * sizeof(double));
        memcpy(ai, gm_live_history_info(a), sizeof(ai)); memcpy(bi, gm_live_history_info(b), sizeof(bi));
        memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
        memcpy(memory, gm_live_store_memory(), 10 * sizeof(double)); memcpy(memory + 10, gm_live_log_memory(), 3 * sizeof(double));
        memcpy(memory + 13, gm_live_history_memory(), 5 * sizeof(double));
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_history_accept(a, bytes, 1);
        fail_at = 0;
        if (result) {
            assert(result == 1); ++failures;
            assert(!memcmp(ai, gm_live_history_info(a), sizeof(ai)) && !memcmp(bi, gm_live_history_info(b), sizeof(bi)));
            assert(!memcmp(pool, gm_live_budget_info(budget), sizeof(pool)) && sequence == live_sequence);
            assert(!memcmp(memory, gm_live_store_memory(), 10 * sizeof(double)));
            assert(!memcmp(memory + 10, gm_live_log_memory(), 3 * sizeof(double)));
            assert(!memcmp(memory + 13, gm_live_history_memory(), 5 * sizeof(double)));
            times = gm_live_history_times(a, 1); assert(!memcmp(at, times, ((size_t)at[0] + 1) * sizeof(double)));
            times = gm_live_history_times(b, 1); assert(!memcmp(bt, times, ((size_t)bt[0] + 1) * sizeof(double)));
            assert(budget->pending == b && budget->pending_last == b && !a->marked && b->marked);
            /* Query the restored issue tree through admission before retrying. */
            bytes = input(a, 100, 0);
            unsigned char *raw = gm_live_history_reserve(a, bytes);
            driver_u32(raw + 20, 7); driver_f64(raw + 32, 0); driver_f64(raw + 40, -1);
            assert(gm_live_history_accept(a, bytes, 0) == 0);
            assert(!memcmp(ai, gm_live_history_info(a), sizeof(ai)) && sequence == live_sequence);
            bytes = collection(a);
            assert(gm_live_history_accept(a, bytes, 1) == 0);
        }
        assert(gm_live_history_close(a) == 0); gm_live_history_destroy(a);
        assert(gm_live_history_close(b) == 0); gm_live_history_destroy(b);
        gm_live_budget_release(budget); empty_memory();
        if (!result) break;
    }
    assert(failures && failures < 2999);
}
static int control(GmLiveHistory *owner, unsigned operation) {
    switch (operation) {
    case 0: return gm_live_history_close(owner);
    case 1: return gm_live_history_reset(owner);
    case 2: return gm_live_history_limits(owner, 0, 0, 1);
    case 3: return gm_live_history_recording(owner, 0);
    case 4: return gm_live_history_resume(owner);
    default: return gm_live_history_gap(owner, (const unsigned char *)"offline", 7, 30);
    }
}
static void control_allocation(void) {
    for (unsigned operation = 0; operation < 6; ++operation) {
        unsigned failures = 0;
        for (unsigned attempt = 1; attempt < 1000; ++attempt) {
            GmLiveBudget *budget = gm_live_budget_create(8192);
            GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 300000, 0, 1000);
            assert(owner);
            for (unsigned index = 0; index < 4; ++index) {
                uint32_t bytes = input(owner, index * 10, 2);
                driver_f64((unsigned char *)gm_live_history_reserve(owner, bytes) + 56 + 56, 20 + index);
                assert(gm_live_history_accept(owner, bytes, 0) == 0);
            }
            GmLiveSelection *selected = gm_live_history_select(owner, -1, 0, 0);
            assert(selected);
            gm_live_budget_drain(budget);
            double info[24], pool[3], memory[18];
            memcpy(info, gm_live_history_info(owner), sizeof(info)); memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
            memcpy(memory, gm_live_store_memory(), 10 * sizeof(double)); memcpy(memory + 10, gm_live_log_memory(), 3 * sizeof(double));
            memcpy(memory + 13, gm_live_history_memory(), 5 * sizeof(double));
            allocation_index = 0; fail_at = attempt;
            int result = control(owner, operation);
            fail_at = 0;
            if (result) {
                assert(result == 1); ++failures;
                assert(!memcmp(info, gm_live_history_info(owner), sizeof(info)));
                assert(!memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
                assert(!memcmp(memory, gm_live_store_memory(), 10 * sizeof(double)));
                assert(!memcmp(memory + 10, gm_live_log_memory(), 3 * sizeof(double)));
                assert(!memcmp(memory + 13, gm_live_history_memory(), 5 * sizeof(double)));
                assert(gm_live_budget_drain(budget)[0] == 0);
                assert(control(owner, operation) == 0);
            }
            assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
            gm_live_budget_release(budget);
            assert(gm_live_selection_info(selected)[3] == 2);
            const unsigned char *rows = gm_live_selection_read(selected, 0, 2);
            assert(rows); double longitude; memcpy(&longitude, rows + 8 + 56, sizeof(longitude));
            assert(longitude == 23);
            gm_live_selection_destroy(selected); empty_memory();
            if (!result) break;
        }
        assert(failures && failures < 999);
    }
}
static void limits(void) {
    GmLiveBudget *budget = gm_live_budget_create((double)HISTORY_SAFE);
    assert(budget);
    assert(!gm_live_history_create(budget, 0, -1, 8192, 300000, 0, 1000));
    assert(gm_live_budget_error(budget) == -1);
    assert(!gm_live_history_create(budget, 0, 1000, 8192, INFINITY, 0, 1000));
    assert(gm_live_budget_error(budget) == -1);
    assert(!gm_live_history_create(budget, 0, 1000, 8192, 300000, 2, 1000));
    assert(gm_live_budget_error(budget) == -1);
    assert(!gm_live_history_create(budget, 0, 1000, 8192, 300000, 0, 0));
    assert(gm_live_budget_error(budget) == -1 && gm_live_budget_info(budget)[2] == 0);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, (double)HISTORY_SAFE, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 1); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    gm_live_budget_drain(budget);
    bytes = input(owner, 1, 1);
    double before[24]; memcpy(before, gm_live_history_info(owner), sizeof(before));
    uint64_t sequence = live_sequence;
    live_sequence = LIVE_SAFE;
    assert(gm_live_history_accept(owner, bytes, 0) == 2);
    assert(live_sequence == LIVE_SAFE && !memcmp(before, gm_live_history_info(owner), sizeof(before)));
    live_sequence = sequence;
    uint64_t generation = owner->generation; owner->generation = HISTORY_SAFE;
    assert(gm_live_history_resume(owner) == 2 && gm_live_history_reset(owner) == 2);
    assert(owner->generation == HISTORY_SAFE); owner->generation = generation;
    uint64_t segment = owner->segment; owner->segment = HISTORY_SAFE;
    assert(gm_live_history_gap(owner, (const unsigned char *)"gap", 3, 2) == 2);
    assert(owner->segment == HISTORY_SAFE); owner->segment = segment;
    uint64_t revision = owner->revision; owner->revision = HISTORY_SAFE;
    assert(gm_live_history_accept(owner, bytes, 0) == 2 && live_sequence == sequence);
    assert(owner->revision == HISTORY_SAFE); owner->revision = revision;
    uint64_t payload = owner->log->payload_bytes;
    owner->log->payload_bytes = HISTORY_SAFE - 96;
    assert(gm_live_history_accept(owner, bytes, 0) == 2);
    assert(owner->log->payload_bytes == HISTORY_SAFE - 96 && live_sequence == sequence);
    owner->log->payload_bytes = payload;
    assert(gm_live_budget_drain(budget)[0] == 0);
    assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)));
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void sparse(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 64000000, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 100000);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    double history_before[9], log_before[5], store_before[8];
    memcpy(history_before, gm_live_history_observe(1), sizeof(history_before));
    memcpy(log_before, gm_live_log_observe(1), sizeof(log_before));
    memcpy(store_before, gm_live_store_observe(1), sizeof(store_before));
    bytes = input(owner, 1, 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 12, 1); driver_u32(raw + 56 + 96, 1);
    driver_f64(raw + 56 + 24, 1); driver_f64(raw + 56 + 56, 22);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    const double *work = gm_live_history_observe(0);
    assert(work[0] - history_before[0] == 1 && work[1] - history_before[1] == 1);
    assert(work[2] == history_before[2] && work[3] == history_before[3] && work[4] == history_before[4]);
    assert(work[6] - history_before[6] < 100 && work[7] - history_before[7] < 200 && work[8] - history_before[8] == 1);
    work = gm_live_log_observe(0);
    assert(work[0] - log_before[0] == 1 && work[1] - log_before[1] == 1);
    assert(work[2] - log_before[2] < 10 && work[3] - log_before[3] == 1 && work[4] - log_before[4] == 1);
    work = gm_live_store_observe(0);
    assert(work[4] - store_before[4] < 500 && work[7] == store_before[7]);
    assert(gm_live_store_memory()[2] == 100001 && gm_live_store_memory()[4] == 100000 && gm_live_store_memory()[9] == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void invalid_tail(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 2); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = collection(owner);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    double before[24], memory[18]; memcpy(before, gm_live_history_info(owner), sizeof(before));
    memcpy(memory, gm_live_store_memory(), 10 * sizeof(double)); memcpy(memory + 10, gm_live_log_memory(), 3 * sizeof(double));
    memcpy(memory + 13, gm_live_history_memory(), 5 * sizeof(double));
    uint64_t sequence = live_sequence;
    /* The last row is rejected before receipt zero may affect either clock. */
    driver_f64(raw + 8 + 2 * (48 + 2 * 144) + 48 + 144 + 64, 91);
    assert(gm_live_history_accept(owner, bytes, 1) == -6);
    assert(live_sequence == sequence && !memcmp(before, gm_live_history_info(owner), sizeof(before)));
    assert(!memcmp(memory, gm_live_store_memory(), 10 * sizeof(double)));
    assert(!memcmp(memory + 10, gm_live_log_memory(), 3 * sizeof(double)));
    assert(!memcmp(memory + 13, gm_live_history_memory(), 5 * sizeof(double)));
    assert(budget->pending == owner && budget->pending_last == owner);
    driver_f64(raw + 8 + 2 * (48 + 2 * 144) + 48 + 144 + 64, 0);
    assert(gm_live_history_accept(owner, bytes, 1) == 0);
    assert(gm_live_history_info(owner)[16] == 4);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void gap_priority(void) {
    GmLiveBudget *budget = gm_live_budget_create(170);
    GmLiveHistory *a = gm_live_history_create(budget, 0, 600000, 170, 300000, 0, 1000);
    GmLiveHistory *b = gm_live_history_create(budget, 0, 600000, 170, 300000, 0, 1000);
    assert(a && b);
    assert(gm_live_history_gap(a, (const unsigned char *)"x", 1, 0) == 0);
    assert(gm_live_history_info(a)[18] == 98);
    gm_live_budget_drain(budget);
    uint32_t bytes = input(b, 1, 1); assert(gm_live_history_accept(b, bytes, 0) == 0);
    assert(gm_live_history_info(a)[18] == 0 && gm_live_history_info(a)[3] == 2);
    assert(gm_live_history_info(b)[16] == 1 && gm_live_history_info(b)[18] == 126);
    const double *notices = gm_live_budget_drain(budget);
    assert(notices[0] == 2 && notices[1] == (double)(uintptr_t)b && notices[2] == (double)(uintptr_t)a);
    assert(gm_live_history_close(a) == 0); gm_live_history_destroy(a);
    assert(gm_live_history_close(b) == 0); gm_live_history_destroy(b);
    gm_live_budget_release(budget); empty_memory();
}
static void gap_floor(void) {
    GmLiveBudget *budget = gm_live_budget_create(280);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 50, 280, 300000, 0, 1000);
    assert(owner);
    const double events[] = {100, 10, 200};
    for (unsigned index = 0; index < 3; ++index) {
        uint32_t bytes = input(owner, index, 0);
        unsigned char *raw = gm_live_history_reserve(owner, bytes);
        driver_f64(raw + 32, events[index]);
        if (index == 2) driver_u32(raw + 12, 1);
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
    }
    uint32_t gaps; const unsigned char *output = gm_live_history_gaps(owner);
    assert(output); memcpy(&gaps, output, sizeof(gaps));
    assert(gaps == 0);
    assert(gm_live_history_info(owner)[18] == 207);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void retained_issued(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 8192, 300000, 1, 1000);
    assert(owner);
    for (unsigned index = 0; index < 2; ++index) {
        uint32_t bytes = input(owner, index, 1);
        unsigned char *raw = gm_live_history_reserve(owner, bytes);
        driver_u32(raw + 20, 7); driver_f64(raw + 32, 100 + index * 100); driver_f64(raw + 40, 20);
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
    }
    gm_live_budget_drain(budget);
    double before[24]; memcpy(before, gm_live_history_info(owner), sizeof(before));
    uint64_t sequence = live_sequence;
    uint32_t bytes = input(owner, 2, 0);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 20, 7); driver_f64(raw + 32, 100); driver_f64(raw + 40, 10);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(live_sequence == sequence && !memcmp(before, gm_live_history_info(owner), sizeof(before)));
    assert(gm_live_budget_drain(budget)[0] == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void retained_timeless(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 1, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    double before[24]; memcpy(before, gm_live_history_info(owner), sizeof(before));
    uint64_t sequence = live_sequence;
    bytes = input(owner, 2, 1);
    assert(gm_live_history_accept(owner, bytes, 0) == -1);
    assert(live_sequence == sequence && !memcmp(before, gm_live_history_info(owner), sizeof(before)));
    assert(gm_live_history_limits(owner, 0, 8192, -1) == 0);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void evidence_boundaries(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 8192, 300000, 0, 1000);
    assert(owner);
    for (unsigned index = 0; index < 3; ++index) {
        uint32_t bytes = input(owner, index, index < 2 ? 1 : 0);
        unsigned char *raw = gm_live_history_reserve(owner, bytes);
        driver_u32(raw + 20, 7); driver_f64(raw + 40, 20);
        if (index < 2) { driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3); }
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
    }
    assert(gm_live_history_limits(owner, 1, 8192, -1) == 0);
    uint32_t bytes = input(owner, 3, 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 20, 7); driver_f64(raw + 32, 1); driver_f64(raw + 40, 10);
    /* Even an issue-suppressed receipt must pass retained timeless validation. */
    assert(gm_live_history_accept(owner, bytes, 0) == -1);
    assert(gm_live_history_limits(owner, 0, 8192, -1) == 0);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_resume(owner) == 0);
    bytes = input(owner, 4, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 5, 1); raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3);
    /* A timed snapshot in the older generation still proves timed identity. */
    assert(gm_live_history_accept(owner, bytes, 0) == -1);
    assert(gm_live_history_limits(owner, 0, 0, -1) == 0);
    assert(gm_live_history_limits(owner, 0, 8192, -1) == 0);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void batch_evidence(void) {
    GmLiveBudget *budget = gm_live_budget_create(8192);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 8192, 10, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 12, 1); driver_u32(raw + 56 + 96, 1); driver_f64(raw + 56 + 24, 1000);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 1, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 2, 1); raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3);
    assert(gm_live_history_accept(owner, bytes, 0) == -1);
    assert(gm_live_history_reset(owner) == 0);
    bytes = input(owner, 0, 1); raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 12, 1); driver_u32(raw + 56 + 4, 1);
    memset(raw + 56 + 32, 0, 112);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 1, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    bytes = input(owner, 2, 1); raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3);
    assert(gm_live_history_accept(owner, bytes, 0) == -1);
    assert(gm_live_history_limits(owner, 0, 8192, -1) == 0);
    assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static void evidence_memory(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 64000000, 300000, 0, 1000);
    assert(owner);
    double exclusive = 0;
    for (unsigned index = 0; index < 30; ++index) {
        uint32_t bytes = input(owner, index, 1000);
        assert(gm_live_history_accept(owner, bytes, 0) == 0);
        if (!index) exclusive = gm_live_history_memory()[3];
        else assert(gm_live_history_memory()[3] == exclusive);
        assert(gm_live_store_memory()[2] <= 2000 && gm_live_store_memory()[4] == 1000);
    }
    assert(gm_live_history_limits(owner, 0, 0, -1) == 0);
    assert(!owner->evidence_root && gm_live_history_memory()[3] < exclusive);
    uint32_t bytes = input(owner, 30, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
    assert(gm_live_store_memory()[4] == 0);
    assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
    gm_live_budget_release(budget); empty_memory();
}
static uint32_t evidence_batch_input(GmLiveHistory *owner) {
    uint32_t bytes = input(owner, 2, 2);
    unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_u32(raw + 12, 1);
    for (unsigned index = 0; index < 2; ++index) {
        unsigned char *row = raw + 56 + index * 144;
        driver_f64(row + 16, 1); driver_f64(row + 24, 2);
        if (index) { driver_u32(row + 4, 1); memset(row + 32, 0, 112); }
        driver_u32(row + 96, 1);
    }
    return bytes;
}
static void evidence_allocation(void) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 1000; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(400);
        GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 400, 300000, 0, 1000);
        assert(owner);
        uint32_t bytes = input(owner, 0, 1); assert(gm_live_history_accept(owner, bytes, 0) == 0);
        bytes = input(owner, 1, 0); assert(gm_live_history_accept(owner, bytes, 0) == 0);
        bytes = evidence_batch_input(owner);
        double before[24], memory[18]; memcpy(before, gm_live_history_info(owner), sizeof(before));
        memcpy(memory, gm_live_store_memory(), 10 * sizeof(double)); memcpy(memory + 10, gm_live_log_memory(), 3 * sizeof(double));
        memcpy(memory + 13, gm_live_history_memory(), 5 * sizeof(double));
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_history_accept(owner, bytes, 0);
        fail_at = 0;
        if (result) {
            assert(result == 1); ++failures;
            assert(sequence == live_sequence && !memcmp(before, gm_live_history_info(owner), sizeof(before)));
            assert(!memcmp(memory, gm_live_store_memory(), 10 * sizeof(double)));
            assert(!memcmp(memory + 10, gm_live_log_memory(), 3 * sizeof(double)));
            assert(!memcmp(memory + 13, gm_live_history_memory(), 5 * sizeof(double)));
            bytes = input(owner, 3, 1);
            unsigned char *raw = gm_live_history_reserve(owner, bytes);
            driver_u32(raw + 56 + 96, 64); driver_u32(raw + 56 + 132, 3);
            assert(gm_live_history_accept(owner, bytes, 0) == -1);
            bytes = evidence_batch_input(owner);
            assert(gm_live_history_accept(owner, bytes, 0) == 0);
        }
        assert(gm_live_history_close(owner) == 0); gm_live_history_destroy(owner);
        gm_live_budget_release(budget); empty_memory();
        if (!result) break;
    }
    assert(failures && failures < 999);
}

static uint32_t late_input(GmLiveHistory *owner, double received, double event, double id, double lng, int deleted) {
    uint32_t bytes = input(owner, received, 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes), *row = raw + 56;
    driver_u32(raw + 12, 1); driver_f64(raw + 32, event);
    driver_f64(row + 16, id); driver_f64(row + 24, event);
    driver_u32(row + 96, 1); driver_f64(row + 56, lng);
    if (deleted) { driver_u32(row + 4, 1); driver_f64(row + 56, 0); }
    return bytes;
}
static GmLivePointState late_state(GmLiveHistory *owner, double id) {
    GmLiveAdmission *admission = gm_live_store_begin(owner->log->store);
    assert(admission);
    GmLivePointState state;
    GmLiveKey *key = gm_live_store_identity(owner->log->store, 1, id, NULL, 0);
    assert(key); gm_live_admission_point_state(admission, 1, key, &state);
    gm_live_admission_destroy(admission); return state;
}
static void late_events(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 2); assert(!gm_live_history_accept(owner, bytes, 0));
    uint64_t original = late_state(owner, 1).lifetime;
    bytes = late_input(owner, 100, 20, 1, 20, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    GmLivePointState future = late_state(owner, 1);
    assert(future.lifetime == original);
    bytes = late_input(owner, 200, 10, 1, 0, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    GmLivePointState after = late_state(owner, 1);
    assert(after.observation == future.observation && after.receipt.sequence == future.receipt.sequence);
    assert(after.lifetime == future.receipt.sequence && after.lifetime != original);
    bytes = input(owner, 300, 1); unsigned char *raw = gm_live_history_reserve(owner, bytes);
    driver_f64(raw + 32, 15); driver_f64(raw + 56 + 56, 15);
    assert(!gm_live_history_accept(owner, bytes, 0));
    after = late_state(owner, 1); assert(after.observation == future.observation && after.lifetime == future.receipt.sequence);
    assert(!late_state(owner, 2).present);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void late_allocation(void) {
    for (int snapshot = 0; snapshot < 2; ++snapshot) {
      unsigned failures = 0;
      for (unsigned attempt = 1; attempt < 1500; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
        assert(owner);
        uint32_t bytes = input(owner, 0, 2); assert(!gm_live_history_accept(owner, bytes, 0));
        bytes = late_input(owner, 100, 20, 1, 20, 0); assert(!gm_live_history_accept(owner, bytes, 0));
        GmLivePointState before = late_state(owner, 1);
        bytes = snapshot ? input(owner, 200, 1) : late_input(owner, 200, 10, 1, 0, 1);
        if (snapshot) {
            unsigned char *raw = gm_live_history_reserve(owner, bytes);
            driver_f64(raw + 32, 10); driver_f64(raw + 56 + 16, 2);
        }
        gm_live_budget_drain(budget);
        double metadata[24], memory[21]; memcpy(metadata, gm_live_history_info(owner), sizeof(metadata));
        memcpy(memory, gm_live_store_memory(), 80); memcpy(memory + 10, gm_live_log_memory(), 24);
        memcpy(memory + 13, gm_live_history_memory(), 40); memcpy(memory + 18, gm_live_snapshot_memory(), 24);
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_history_accept(owner, bytes, 0); fail_at = 0;
        if (result) {
            ++failures; assert(result == 1 && sequence == live_sequence);
            assert(!memcmp(metadata, gm_live_history_info(owner), sizeof(metadata)));
            assert(!memcmp(memory, gm_live_store_memory(), 80) && !memcmp(memory + 10, gm_live_log_memory(), 24));
            assert(!memcmp(memory + 13, gm_live_history_memory(), 40) && !memcmp(memory + 18, gm_live_snapshot_memory(), 24));
            GmLivePointState unchanged = late_state(owner, 1);
            assert(unchanged.observation == before.observation && unchanged.lifetime == before.lifetime);
            assert(gm_live_budget_drain(budget)[0] == 0);
            assert(!gm_live_history_accept(owner, bytes, 0));
        }
        GmLivePointState after = late_state(owner, 1);
        assert(after.observation == before.observation && after.lifetime == before.receipt.sequence);
        assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
        if (!result) break;
      }
      assert(failures > 20 && failures < 1499);
    }
}
static void late_sparse(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 100000); assert(!gm_live_history_accept(owner, bytes, 0));
    bytes = late_input(owner, 100, 20, 1, 20, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    GmLivePointState future = late_state(owner, 1);
    for (unsigned i = 0; i < 300; ++i) {
        bytes = late_input(owner, 200 + i, 30 + i, i + 2, i, 0);
        assert(!gm_live_history_accept(owner, bytes, 0));
    }
    double before[13], store[8]; memcpy(before, gm_live_history_observe(1), sizeof(before));
    memcpy(store, gm_live_store_observe(1), sizeof(store));
    bytes = late_input(owner, 1000, 10, 1, 0, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    const double *work = gm_live_history_observe(0);
    assert(work[9] - before[9] < 200 && work[10] - before[10] == 3);
    assert(work[11] == before[11] && work[12] - before[12] == 1);
    work = gm_live_store_observe(0); assert(work[4] - store[4] < 1000 && work[7] == store[7]);
    GmLivePointState after = late_state(owner, 1);
    assert(after.observation == future.observation && after.lifetime == future.receipt.sequence);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void late_collection(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
    assert(owner);
    uint32_t bytes = input(owner, 0, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    bytes = input(owner, 30, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    uint64_t future = late_state(owner, 1).receipt.sequence;
    unsigned char *raw = gm_live_history_reserve(owner, 248); assert(raw); memset(raw, 0, 248);
    driver_u32(raw, 2); driver_u32(raw + 8, 48); driver_u32(raw + 20, 1);
    driver_f64(raw + 24, 100); driver_f64(raw + 32, 20);
    driver_u32(raw + 56, 192); driver_u32(raw + 64, 1); driver_u32(raw + 68, 1);
    driver_f64(raw + 72, 200); driver_f64(raw + 80, 40);
    driver_u32(raw + 104, 144); driver_u32(raw + 112, 1); driver_f64(raw + 120, 1); driver_f64(raw + 160, 40);
    assert(!gm_live_history_accept(owner, 248, 1));
    assert(late_state(owner, 1).lifetime == future);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void signed_ranges(void) {
    for (unsigned order = 0; order < 2; ++order) {
        GmLiveBudget *budget = gm_live_budget_create(4096);
        GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 4096, 300000, 0, 1000);
        assert(owner);
        uint32_t bytes = input(owner, order ? 0.0 : -0.0, 1); assert(!gm_live_history_accept(owner, bytes, 0));
        const double *info = gm_live_history_info(owner);
        assert(!!signbit(info[12]) == !order && !!signbit(info[13]) == !order);
        const double *times = gm_live_history_times(owner, 1);
        assert(times[0] == 1 && times[1] == 0 && !signbit(times[1]));
        bytes = input(owner, order ? -0.0 : 0.0, 1); assert(!gm_live_history_accept(owner, bytes, 0));
        info = gm_live_history_info(owner); assert(signbit(info[12]) && !signbit(info[13]));
        assert(!gm_live_history_limits(owner, 600000, 126, -1));
        info = gm_live_history_info(owner);
        assert(info[16] == 1 && !!signbit(info[12]) == !!order && !!signbit(info[13]) == !!order);
        assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
    }
    GmLiveBudget *budget = gm_live_budget_create(4096);
    GmLiveHistory *owner = gm_live_history_create(budget, 0, 600000, 4096, 300000, 0, 1000);
    uint32_t bytes = input(owner, -100, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    bytes = late_input(owner, -0.0, -0.0, 1, 0, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    assert(signbit(gm_live_history_info(owner)[13]));
    assert(!gm_live_history_clock(owner, 1)); assert(!signbit(gm_live_history_info(owner)[13]));
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}

static void metadata_index(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 10, 64000000, 300000, 0, 1000);
    uint32_t bytes = late_input(owner, 0, 80, 1, 10, 0);
    assert(!gm_live_history_accept(owner, bytes, 0));
    assert(gm_live_snapshot_count(owner->log->last_frame->snapshot) == 1);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void metadata_sparse(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
    uint32_t bytes = input(owner, 0, 2); assert(!gm_live_history_accept(owner, bytes, 0));
    for (unsigned i = 1; i <= 4096; ++i) {
        bytes = late_input(owner, i, i, 3, i % 180, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    }
    assert(!gm_live_history_recording(owner, 0));
    bytes = input(owner, 4097, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    double before[16]; memcpy(before, gm_live_history_observe(1), sizeof(before));
    assert(gm_live_history_info(owner)[16] == 4097);
    assert(gm_live_history_contains(owner, 1, 1, NULL, 0, 1) == 1);
    assert(gm_live_history_contains(owner, 1, 3, NULL, 0, 1) == 1);
    const double *work = gm_live_history_observe(0);
    assert(work[14] > before[14] && work[14] - before[14] < 300);
    assert(work[15] > before[15] && work[15] - before[15] < 100);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void metadata_allocation(void) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 2000; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
        for (unsigned i = 0; i < 12; ++i) {
            uint32_t bytes = input(owner, i, 1 + i % 3); assert(!gm_live_history_accept(owner, bytes, 0));
        }
        double before[24], times[13], memory[26];
        memcpy(before, gm_live_history_info(owner), sizeof(before));
        memcpy(times, gm_live_history_times(owner, 1), sizeof(times));
        memcpy(memory, gm_live_store_memory(), 80); memcpy(memory + 10, gm_live_log_memory(), 24);
        memcpy(memory + 13, gm_live_history_memory(), 40); memcpy(memory + 18, gm_live_snapshot_memory(), 24);
        memcpy(memory + 21, gm_live_times_memory(), 40);
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_history_limits(owner, 600000, 450, -1); fail_at = 0;
        if (result) {
            ++failures; assert(result == 1);
            assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)));
            assert(!memcmp(times, gm_live_history_times(owner, 1), sizeof(times)));
            for (unsigned id = 1; id <= 3; ++id) assert(gm_live_history_contains(owner, 1, id, NULL, 0, 1));
            assert(!memcmp(memory, gm_live_store_memory(), 80) && !memcmp(memory + 10, gm_live_log_memory(), 24));
            assert(!memcmp(memory + 13, gm_live_history_memory(), 40) && !memcmp(memory + 18, gm_live_snapshot_memory(), 24));
            assert(!memcmp(memory + 21, gm_live_times_memory(), 40));
            assert(!gm_live_history_limits(owner, 600000, 450, -1));
        }
        const double *retained = gm_live_history_times(owner, 1);
        assert(retained[0] > 0 && retained[(unsigned)retained[0]] == 11);
        assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
        if (!result) break;
    }
    assert(failures > 50 && failures < 1999);
}
static uint32_t coverage_input(GmLiveHistory *owner, double received, double receipt_event, double end, double issued, int carrier) {
    uint32_t bytes = input(owner, received, carrier ? 2 : 1);
    unsigned char *raw = gm_live_history_reserve(owner, bytes); driver_u32(raw + 12, 1); driver_f64(raw + 32, receipt_event);
    unsigned char *row = raw + 56;
    driver_f64(row + 24, 0); driver_f64(row + 32, 0); driver_f64(row + 40, end); driver_f64(row + 48, issued);
    driver_u32(row + 96, 1 | 2 | 4 | 8 | 64);
    if (carrier) { row += 144; driver_f64(row + 24, receipt_event); driver_u32(row + 96, 1); }
    return bytes;
}
static void coverage_state(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 1000);
    uint32_t bytes = coverage_input(owner, 0, 100, 1000, 10, 1); assert(!gm_live_history_accept(owner, bytes, 0));
    bytes = coverage_input(owner, 1, 50, 50, 20, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    assert(owner->versioned_intervals && owner->coverage && !owner->interval_metadata);
    assert(gm_live_history_info(owner)[13] == 100 && gm_live_coverage_count(owner->coverage) == 3);
    assert(!gm_live_history_limits(owner, 10, 64000000, -1));
    assert(gm_live_history_info(owner)[13] == 1000 && gm_live_coverage_count(owner->coverage) == 2);
    assert(!gm_live_history_limits(owner, 1000, 64000000, -1));
    assert(gm_live_history_info(owner)[13] == 100 && gm_live_coverage_count(owner->coverage) == 3);
    assert(!gm_live_history_reset(owner));
    assert(!owner->coverage && !owner->versioned_intervals);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static int coverage_control(GmLiveHistory *owner, unsigned mode, uint32_t bytes) {
    if (!mode) return gm_live_history_accept(owner, bytes, 0);
    if (mode == 1) return gm_live_history_limits(owner, 10, 64000000, -1);
    if (mode == 2) return gm_live_history_limits(owner, 1000, 64000000, -1);
    return gm_live_history_reset(owner);
}
static void coverage_allocation(void) {
    for (unsigned mode = 0; mode < 4; ++mode) {
        unsigned failures = 0;
        for (unsigned attempt = 1; attempt < 3000; ++attempt) {
            GmLiveBudget *budget = gm_live_budget_create(64000000);
            GmLiveHistory *owner = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 1000);
            uint32_t bytes;
            if (!mode) {
                for (unsigned i = 0; i < 2; ++i) {
                    bytes = input(owner, i, 1); unsigned char *raw = gm_live_history_reserve(owner, bytes);
                    driver_f64(raw + 32, 0); driver_f64(raw + 56 + 40, i ? 100 : 1000); driver_u32(raw + 56 + 96, 4);
                    assert(!gm_live_history_accept(owner, bytes, 0));
                }
                bytes = input(owner, 2, 1); unsigned char *raw = gm_live_history_reserve(owner, bytes);
                driver_f64(raw + 32, 0); driver_u32(raw + 20, 7); driver_f64(raw + 40, 1);
                driver_f64(raw + 56 + 40, 50); driver_u32(raw + 56 + 96, 4);
                assert(!owner->coverage);
            } else {
                bytes = coverage_input(owner, 0, 100, 1000, 10, 1); assert(!gm_live_history_accept(owner, bytes, 0));
                bytes = coverage_input(owner, 1, 50, 50, 20, 0); assert(!gm_live_history_accept(owner, bytes, 0));
                if (mode == 2) assert(!gm_live_history_limits(owner, 10, 64000000, -1));
            }
            gm_live_budget_drain(budget);
            double before[24], pool[3], memory[31], times[8] = {0};
            memcpy(before, gm_live_history_info(owner), sizeof(before)); memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
            const double *retained = gm_live_history_times(owner, 1); memcpy(times, retained, ((size_t)retained[0] + 1) * sizeof(double));
            memcpy(memory, gm_live_store_memory(), 80); memcpy(memory + 10, gm_live_log_memory(), 24);
            memcpy(memory + 13, gm_live_history_memory(), 40); memcpy(memory + 18, gm_live_snapshot_memory(), 24);
            memcpy(memory + 21, gm_live_times_memory(), 40); memcpy(memory + 26, gm_live_coverage_memory(), 40);
            uint64_t sequence = live_sequence;
            allocation_index = 0; fail_at = attempt;
            int result = coverage_control(owner, mode, bytes); fail_at = 0;
            if (result) {
                ++failures; assert(result == 1 && live_sequence == sequence);
                assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)) && !memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
                assert(!memcmp(times, gm_live_history_times(owner, 1), ((size_t)times[0] + 1) * sizeof(double)));
                assert(!memcmp(memory, gm_live_store_memory(), 80) && !memcmp(memory + 10, gm_live_log_memory(), 24));
                assert(!memcmp(memory + 13, gm_live_history_memory(), 40) && !memcmp(memory + 18, gm_live_snapshot_memory(), 24));
                assert(!memcmp(memory + 21, gm_live_times_memory(), 40) && !memcmp(memory + 26, gm_live_coverage_memory(), 40));
                assert(!gm_live_budget_drain(budget)[0]);
                assert(!coverage_control(owner, mode, bytes));
            }
            assert(mode == 3 ? !owner->coverage : owner->coverage != NULL);
            assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
            if (!result) break;
        }
        assert(failures > 0 && failures < 2999);
    }
}
static void coverage_sparse(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 600000, 64000000, 300000, 0, 1000);
    uint32_t bytes = input(owner, 0, 100000);
    unsigned char *raw = gm_live_history_reserve(owner, bytes); driver_u32(raw + 20, 7); driver_f64(raw + 40, 1);
    for (unsigned i = 0; i < 100000; ++i) { driver_f64(raw + 56 + i * 144 + 40, 10000); driver_u32(raw + 56 + i * 144 + 96, 4); }
    assert(!gm_live_history_accept(owner, bytes, 0));
    for (unsigned i = 1; i <= 2048; ++i) {
        bytes = late_input(owner, i, i, i + 1, i % 180, 0); assert(!gm_live_history_accept(owner, bytes, 0));
    }
    bytes = late_input(owner, 2049, 2049, 1, 12, 0);
    double history[20], coverage[5], store[8];
    memcpy(history, gm_live_history_observe(1), sizeof(history)); memcpy(coverage, gm_live_coverage_observe(1), sizeof(coverage));
    memcpy(store, gm_live_store_observe(1), sizeof(store));
    assert(!gm_live_history_accept(owner, bytes, 0));
    assert(gm_live_history_info(owner)[13] == 10000);
    const double *work = gm_live_history_observe(0);
    assert(work[16] - history[16] > 0 && work[16] - history[16] < 100);
    assert(work[17] - history[17] == 1 && work[18] == history[18] && work[19] - history[19] == 1);
    assert(work[11] == history[11]);
    work = gm_live_coverage_observe(0); assert(work[2] - coverage[2] == 1 && work[3] == coverage[3]);
    work = gm_live_store_observe(0); assert(work[7] == store[7]);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}
static void coverage_pool_allocation(void) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 3000; ++attempt) {
        GmLiveBudget *budget = gm_live_budget_create(1400);
        GmLiveHistory *a = gm_live_history_create(budget, 1, 20, 1400, 300000, 0, 1000);
        GmLiveHistory *b = gm_live_history_create(budget, 1, 20, 1400, 300000, 0, 1000);
        for (unsigned i = 0; i < 3; ++i) {
            GmLiveHistory *owner = i == 1 ? b : a;
            uint32_t bytes = i == 1 ? attribute_input(owner, i) : input(owner, i, 2);
            unsigned char *raw = gm_live_history_reserve(owner, bytes);
            driver_u32(raw + 20, 7); driver_f64(raw + 40, i);
            driver_u32(raw + 56 + 96, 4); driver_f64(raw + 56 + 40, 10000);
            assert(!gm_live_history_accept(owner, bytes, 0));
        }
        assert(a->coverage && b->coverage && b->log->count);
        uint32_t bytes = collection(a); gm_live_budget_drain(budget);
        double ai[24], bi[24], pool[3], memory[31];
        memcpy(ai, gm_live_history_info(a), sizeof(ai)); memcpy(bi, gm_live_history_info(b), sizeof(bi));
        memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
        memcpy(memory, gm_live_store_memory(), 80); memcpy(memory + 10, gm_live_log_memory(), 24);
        memcpy(memory + 13, gm_live_history_memory(), 40); memcpy(memory + 18, gm_live_snapshot_memory(), 24);
        memcpy(memory + 21, gm_live_times_memory(), 40); memcpy(memory + 26, gm_live_coverage_memory(), 40);
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt; int result = gm_live_history_accept(a, bytes, 1); fail_at = 0;
        if (result) {
            ++failures; assert(result == 1 && live_sequence == sequence);
            assert(!memcmp(ai, gm_live_history_info(a), sizeof(ai)) && !memcmp(bi, gm_live_history_info(b), sizeof(bi)));
            assert(!memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
            assert(!memcmp(memory, gm_live_store_memory(), 80) && !memcmp(memory + 10, gm_live_log_memory(), 24));
            assert(!memcmp(memory + 13, gm_live_history_memory(), 40) && !memcmp(memory + 18, gm_live_snapshot_memory(), 24));
            assert(!memcmp(memory + 21, gm_live_times_memory(), 40) && !memcmp(memory + 26, gm_live_coverage_memory(), 40));
            assert(!gm_live_budget_drain(budget)[0]); assert(!gm_live_history_accept(a, bytes, 1));
        }
        assert(b->log->count < (uint64_t)bi[16]);
        assert(!gm_live_history_close(a)); gm_live_history_destroy(a);
        assert(!gm_live_history_close(b)); gm_live_history_destroy(b); gm_live_budget_release(budget); empty_memory();
        if (!result) break;
    }
    assert(failures > 0 && failures < 2999);
}
static void coverage_cache(void) {
    for (unsigned query = 0; query < 5; ++query) {
        GmLiveBudget *budget = gm_live_budget_create(64000000);
        GmLiveHistory *owner = gm_live_history_create(budget, 1, 100, 64000000, 300000, 0, 1000);
        for (unsigned i = 0; i < 2; ++i) {
            uint32_t bytes = input(owner, i, 1); unsigned char *raw = gm_live_history_reserve(owner, bytes);
            driver_u32(raw + 20, 7); driver_f64(raw + 40, i + 1); driver_f64(raw + 32, i * 100);
            driver_f64(raw + 56 + 40, i ? 150 : 1000); driver_u32(raw + 56 + 96, 4);
            assert(!gm_live_history_accept(owner, bytes, 0));
        }
        assert(!gm_live_history_recording(owner, 0));
        if (query == 1) assert(gm_live_history_info(owner)[13] == 1000);
        else if (query == 2) assert(gm_live_history_ranges(owner)[8] == 1000);
        else if (query == 3) {
            const double *previous = gm_live_history_adjacent(owner, 50, -1, 1);
            assert(previous && previous[0] == 1 && previous[1] == 0);
            const double *next = gm_live_history_adjacent(owner, 50, 1, 1);
            assert(next && next[0] == 1 && next[1] == 100);
        } else if (query == 4) {
            assert(!gm_live_history_adjacent(owner, NAN, 1, 1));
            assert(gm_live_history_error(owner) == -1);
        } else {
            assert(gm_live_history_generation(owner) == 1);
            assert(gm_live_history_times(owner, 1)[0] == 2);
            assert(gm_live_history_contains(owner, 1, 1, NULL, 0, 1));
        }
        uint32_t bytes = input(owner, 2, 0); unsigned char *raw = gm_live_history_reserve(owner, bytes);
        driver_f64(raw + 32, 200); assert(!gm_live_history_accept(owner, bytes, 0));
        assert(gm_live_history_info(owner)[13] == (query == 1 || query == 2 ? 1000 : 150));
        assert(!gm_live_history_limits(owner, 100, 64000000, -1));
        assert(gm_live_history_info(owner)[13] == 150);
        assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
    }
}
static void coverage_cache_exhausted(void) {
    GmLiveBudget *budget = gm_live_budget_create(64000000);
    GmLiveHistory *owner = gm_live_history_create(budget, 1, 1000, 64000000, 300000, 0, 1000);
    uint32_t bytes = coverage_input(owner, 0, 100, 1000, 10, 1);
    assert(!gm_live_history_accept(owner, bytes, 0));
    owner->validity_epoch = UINT64_MAX;
    double before[24], pool[3], memory[31];
    memcpy(before, gm_live_history_info(owner), sizeof(before)); memcpy(pool, gm_live_budget_info(budget), sizeof(pool));
    assert(before[13] == 1000);
    LogFrame *representative = owner->log->frames;
    assert(representative->validity_epoch == UINT64_MAX);
    bytes = coverage_input(owner, 1, 50, 50, 20, 0); gm_live_budget_drain(budget);
    memcpy(memory, gm_live_store_memory(), 80); memcpy(memory + 10, gm_live_log_memory(), 24);
    memcpy(memory + 13, gm_live_history_memory(), 40); memcpy(memory + 18, gm_live_snapshot_memory(), 24);
    memcpy(memory + 21, gm_live_times_memory(), 40); memcpy(memory + 26, gm_live_coverage_memory(), 40);
    uint64_t sequence = live_sequence;
    for (unsigned operation = 0; operation < 2; ++operation) {
        int result = operation ? gm_live_history_limits(owner, 10, 64000000, -1) : gm_live_history_accept(owner, bytes, 0);
        assert(result == 2 && owner->validity_epoch == UINT64_MAX && live_sequence == sequence);
        assert(representative == owner->log->frames && representative->validity_epoch == UINT64_MAX);
        assert(!memcmp(before, gm_live_history_info(owner), sizeof(before)) && !memcmp(pool, gm_live_budget_info(budget), sizeof(pool)));
        assert(!memcmp(memory, gm_live_store_memory(), 80) && !memcmp(memory + 10, gm_live_log_memory(), 24));
        assert(!memcmp(memory + 13, gm_live_history_memory(), 40) && !memcmp(memory + 18, gm_live_snapshot_memory(), 24));
        assert(!memcmp(memory + 21, gm_live_times_memory(), 40) && !memcmp(memory + 26, gm_live_coverage_memory(), 40));
        assert(!gm_live_budget_drain(budget)[0]);
    }
    owner->validity_epoch = 1;
    assert(!gm_live_history_accept(owner, bytes, 0));
    assert(gm_live_history_info(owner)[13] == 100);
    assert(!gm_live_history_close(owner)); gm_live_history_destroy(owner); gm_live_budget_release(budget); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "state")) state();
    else if (!strcmp(argv[1], "retention")) retention();
    else if (!strcmp(argv[1], "shared")) shared();
    else if (!strcmp(argv[1], "wrapper")) wrapper();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "conflicts")) conflicts();
    else if (!strcmp(argv[1], "empty-baseline")) empty_baseline();
    else if (!strcmp(argv[1], "collection-allocation")) collection_allocation();
    else if (!strcmp(argv[1], "control-allocation")) control_allocation();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "invalid-tail")) invalid_tail();
    else if (!strcmp(argv[1], "gap-priority")) gap_priority();
    else if (!strcmp(argv[1], "gap-floor")) gap_floor();
    else if (!strcmp(argv[1], "retained-issued")) retained_issued();
    else if (!strcmp(argv[1], "retained-timeless")) retained_timeless();
    else if (!strcmp(argv[1], "evidence-boundaries")) evidence_boundaries();
    else if (!strcmp(argv[1], "batch-evidence")) batch_evidence();
    else if (!strcmp(argv[1], "evidence-memory")) evidence_memory();
    else if (!strcmp(argv[1], "evidence-allocation")) evidence_allocation();
    else if (!strcmp(argv[1], "late-events")) late_events();
    else if (!strcmp(argv[1], "late-allocation")) late_allocation();
    else if (!strcmp(argv[1], "late-sparse")) late_sparse();
    else if (!strcmp(argv[1], "late-collection")) late_collection();
    else if (!strcmp(argv[1], "signed-ranges")) signed_ranges();
    else if (!strcmp(argv[1], "metadata-index")) metadata_index();
    else if (!strcmp(argv[1], "metadata-sparse")) metadata_sparse();
    else if (!strcmp(argv[1], "metadata-allocation")) metadata_allocation();
    else if (!strcmp(argv[1], "coverage-state")) coverage_state();
    else if (!strcmp(argv[1], "coverage-allocation")) coverage_allocation();
    else if (!strcmp(argv[1], "coverage-sparse")) coverage_sparse();
    else if (!strcmp(argv[1], "coverage-pool-allocation")) coverage_pool_allocation();
    else if (!strcmp(argv[1], "coverage-cache")) coverage_cache();
    else if (!strcmp(argv[1], "coverage-cache-exhausted")) coverage_cache_exhausted();
    else assert(0);
    puts("ok"); return 0;
}
