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
#undef malloc
#undef calloc

static void driver_put32(unsigned char *p, uint32_t n) { memcpy(p, &n, 4); }
static void driver_put64(unsigned char *p, double n) { memcpy(p, &n, 8); }
static uint32_t input(GmLiveLog *log, int batch, uint32_t count, double time) {
    uint32_t size = 56 + count * 144;
    unsigned char *bytes = gm_live_log_reserve(log, size);
    assert(bytes);
    memset(bytes, 0, size);
    driver_put32(bytes, 1); driver_put32(bytes + 8, size - 8); driver_put32(bytes + 12, (uint32_t)batch);
    driver_put32(bytes + 16, count); driver_put32(bytes + 20, 1); driver_put64(bytes + 24, time); driver_put64(bytes + 32, time);
    for (uint32_t row = 0; row < count; ++row) {
        unsigned char *value = bytes + 56 + row * 144;
        driver_put32(value, 144); driver_put32(value + 8, 1); driver_put64(value + 16, row + 1);
        driver_put64(value + 56, row + 10);
        if (batch) { driver_put32(value + 96, 1); driver_put64(value + 24, time); }
    }
    return size;
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
}
static void snapshots(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = input(log, 0, 2, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    double first = gm_live_log_info(log)[1];
    assert(first == 96 + 2 + 2 * 28 + 1);
    for (int time = 1; time < 30; ++time) {
        bytes = input(log, 0, 2, time);
        assert(gm_live_log_accept(log, bytes) == 0);
        assert(gm_live_log_info(log)[0] == time + 1);
        assert(gm_live_log_info(log)[1] == first + 96 * time);
        assert(gm_live_store_memory()[2] <= 4);
    }
    const double *times = gm_live_log_times(log, 0, 1);
    assert(times && times[0] == 30 && times[1] == 0 && times[30] == 29);
    gm_live_log_destroy(log); empty_memory();
}
static void batches(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = input(log, 0, 3, 10);
    assert(gm_live_log_accept(log, bytes) == 0);
    double previous = gm_live_log_info(log)[1];
    bytes = input(log, 1, 3, 20);
    unsigned char *raw = gm_live_log_reserve(log, bytes);
    driver_put64(raw + 56 + 16, 2); driver_put64(raw + 56 + 56, 30);
    driver_put64(raw + 200 + 16, 1); driver_put64(raw + 200 + 56, 40);
    driver_put64(raw + 344 + 16, 2); driver_put64(raw + 344 + 56, 50);
    assert(gm_live_log_accept(log, bytes) == 0);
    assert(gm_live_log_info(log)[0] == 2 && gm_live_log_info(log)[1] > previous + 96);
    assert(gm_live_log_info(log)[4] > 0 && gm_live_log_info(log)[5] == 1);
    assert(gm_live_store_memory()[9] == 0);
    /* The candidate hash is queried after sorted commit order was prepared. */
    LogItem *item = log->first;
    assert(item && item->value->position[0] == 40);
    item = item->next; assert(item && item->value->position[0] == 50);
    const double *times = gm_live_log_times(log, 1, 1);
    assert(times[0] == 2 && times[1] == 10 && times[2] == 20);
    previous = gm_live_log_info(log)[1];
    bytes = input(log, 1, 0, 30);
    assert(gm_live_log_accept(log, bytes) == 0);
    assert(gm_live_log_info(log)[1] == previous + 96 + 7 + 2);
    gm_live_log_destroy(log); empty_memory();
}

static void sparse(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = input(log, 0, 1000, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    double before[5]; memcpy(before, gm_live_log_observe(1), sizeof(before));
    double store_before[8]; memcpy(store_before, gm_live_store_observe(1), sizeof(store_before));
    bytes = input(log, 1, 1, 10);
    unsigned char *raw = gm_live_log_reserve(log, bytes); driver_put64(raw + 56 + 56, 22);
    assert(gm_live_log_accept(log, bytes) == 0);
    const double *work = gm_live_log_observe(0);
    assert(work[0] - before[0] == 1 && work[1] - before[1] == 1);
    assert(work[2] - before[2] < 10 && work[3] - before[3] == 1 && work[4] - before[4] == 1);
    work = gm_live_store_observe(0);
    assert(work[4] - store_before[4] < 100 && work[7] == store_before[7]);
    assert(gm_live_store_memory()[2] == 1001 && gm_live_store_memory()[4] == 1000);
    gm_live_log_destroy(log); empty_memory();
}

static uint32_t multiple(GmLiveLog *log, int invalid) {
    uint32_t bytes = 8 + 2 * (48 + 2 * 144);
    unsigned char *raw = gm_live_log_reserve(log, bytes);
    assert(raw); memset(raw, 0, bytes); driver_put32(raw, 2);
    for (unsigned index = 0; index < 2; ++index) {
        unsigned char *receipt = raw + 8 + index * 336;
        driver_put32(receipt, 336); driver_put32(receipt + 8, 2); driver_put32(receipt + 12, 1);
        driver_put64(receipt + 16, 100 + index); driver_put64(receipt + 24, 100 + index);
        for (unsigned row = 0; row < 2; ++row) {
            unsigned char *point = receipt + 48 + row * 144;
            driver_put32(point, 144); driver_put32(point + 8, 1);
            driver_put64(point + 16, row ? 4 + index : 1 + index);
            driver_put64(point + 56, 40 + index * 10 + row);
        }
    }
    if (invalid) driver_put64(raw + bytes - 144 + 64, 91);
    return bytes;
}

static void invalid_tail(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = input(log, 0, 3, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    double before[8]; memcpy(before, gm_live_log_info(log), sizeof(before));
    uint64_t sequence = live_sequence;
    bytes = multiple(log, 1);
    assert(gm_live_log_accept(log, bytes) == -4);
    assert(!memcmp(before, gm_live_log_info(log), sizeof(before)) && sequence == live_sequence);
    assert(gm_live_store_info(log->store)[0] == 3 && gm_live_store_info(log->store)[5] == 0);
    const double *times = gm_live_log_times(log, 0, 1);
    assert(times && times[0] == 1 && times[1] == 0);
    bytes = multiple(log, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    assert(gm_live_log_info(log)[0] == 3 && gm_live_store_info(log->store)[5] == 101);
    gm_live_log_destroy(log); empty_memory();
}

static uint32_t rich_input(GmLiveLog *log, int reverse, double time);

static void allocation_run(int rich) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 1000; ++attempt) {
        GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
        assert(log);
        uint32_t bytes = input(log, 0, 3, 0);
        assert(gm_live_log_accept(log, bytes) == 0);
        bytes = rich ? rich_input(log, 0, 100) : multiple(log, 0);
        double before[8], memory[10], owned[3];
        memcpy(before, gm_live_log_info(log), sizeof(before));
        memcpy(memory, gm_live_store_memory(), sizeof(memory));
        memcpy(owned, gm_live_log_memory(), sizeof(owned));
        uint64_t sequence = live_sequence;
        allocation_index = 0; fail_at = attempt;
        int result = gm_live_log_accept(log, bytes);
        fail_at = 0;
        if (result) {
            ++failures; assert(result == 1);
            assert(live_sequence == sequence && !memcmp(before, gm_live_log_info(log), sizeof(before)));
            assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)));
            assert(!memcmp(owned, gm_live_log_memory(), sizeof(owned)));
            assert(gm_live_store_info(log->store)[0] == 3 && gm_live_store_info(log->store)[5] == 0);
            assert(log->first->value->position[0] == 10 && log->last->value->position[0] == 12);
            assert(gm_live_log_accept(log, bytes) == 0);
            assert(gm_live_log_info(log)[0] == (rich ? 2 : 3) && gm_live_store_info(log->store)[5] == (rich ? 100 : 101));
        }
        gm_live_log_destroy(log); empty_memory();
        if (!result) break;
    }
    assert(failures > 0 && failures < 999);
}

static void allocation(void) { allocation_run(0); allocation_run(1); }

static void continuity(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = multiple(log, 0);
    unsigned char *destination = gm_live_store_reserve(store, bytes);
    memcpy(destination, log->store->input, bytes);
    GmLiveAdmission *admission = gm_live_store_parse(store, bytes);
    assert(admission && gm_live_admission_count(admission) == 2);
    assert(gm_live_store_commit(admission) == 2);
    assert(gm_live_admission_stage(admission, 1, 1) == 0);
    GmLiveReceiptInfo first, second;
    gm_live_receipt_info(gm_live_admission_receipt(admission, 0), &first);
    assert(first.segment == 1 && gm_live_store_info(store)[0] == 0);
    assert(gm_live_admission_stage(admission, 1, 2) == 0);
    gm_live_receipt_info(gm_live_admission_receipt(admission, 1), &second);
    assert(second.segment == 2 && second.previous_arrival == first.sequence);
    assert(gm_live_admission_continuity(admission, 1, 3) == 0);
    assert(gm_live_store_commit(admission) == 0);
    assert(gm_live_store_commit(admission) == 2);
    assert(gm_live_store_info(store)[10] == 1 && gm_live_store_info(store)[11] == 3);
    gm_live_admission_destroy(admission);
    gm_live_store_destroy(store); gm_live_log_destroy(log); empty_memory();
}

static void clock_index(void) {
    GmLiveLog *log = gm_live_log_create(100, 300000, 0, 1000);
    assert(log);
    for (unsigned index = 0; index < 200; ++index) {
        uint32_t bytes = input(log, 0, 1, index);
        unsigned char *raw = gm_live_log_reserve(log, bytes);
        driver_put64(raw + 32, index % 19);
        assert(gm_live_log_accept(log, bytes) == 0);
    }
    const double *times = gm_live_log_times(log, 0, 1);
    assert(times && times[0] == 200 && times[1] == 0 && times[200] == 199);
    times = gm_live_log_times(log, 1, 1);
    assert(times && times[0] == 19 && times[1] == 0 && times[19] == 18);
    uint32_t bytes = input(log, 0, 1, 1000);
    assert(gm_live_log_accept(log, bytes) == 0);
    times = gm_live_log_times(log, 1, 1);
    assert(times && times[0] == 1 && times[1] == 1000);
    times = gm_live_log_times(log, 0, 2);
    assert(times && times[0] == 0);
    gm_live_log_destroy(log); empty_memory();
}

static uint32_t rich_input(GmLiveLog *log, int reverse, double time) {
    uint32_t bytes = 56 + 144 + 8 + 64;
    unsigned char *raw = gm_live_log_reserve(log, bytes);
    assert(raw); memset(raw, 0, bytes);
    driver_put32(raw, 1); driver_put32(raw + 8, bytes - 8); driver_put32(raw + 16, 1);
    driver_put32(raw + 20, 1); driver_put64(raw + 24, time); driver_put64(raw + 32, time);
    unsigned char *row = raw + 56;
    driver_put32(row, bytes - 56); driver_put32(row + 8, 1);
    double zero = reverse ? -0.0 : 0.0;
    driver_put64(row + 16, zero); driver_put64(row + 32, zero); driver_put64(row + 40, zero);
    driver_put64(row + 48, zero); driver_put64(row + 56, zero); driver_put64(row + 64, zero);
    driver_put64(row + 72, zero); driver_put64(row + 80, zero); driver_put64(row + 88, zero);
    driver_put32(row + 96, 254); driver_put32(row + 100, 1); driver_put32(row + 108, 1);
    driver_put32(row + 112, 1); driver_put32(row + 136, 64);
    row[144] = 'M';
    for (unsigned index = 0; index < 2; ++index) {
        unsigned char *attribute = row + 152 + index * 32;
        driver_put32(attribute, 32); driver_put32(attribute + 4, 1); driver_put32(attribute + 8, 3);
        driver_put32(attribute + 12, 8); attribute[16] = (unsigned char)('a' + (reverse ? 1 - index : index));
        driver_put64(attribute + 17, zero);
    }
    return bytes;
}

static void equality(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = rich_input(log, 0, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    double first = gm_live_log_info(log)[1];
    bytes = rich_input(log, 1, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    assert(gm_live_log_info(log)[1] == first + 96);
    GmLiveSelection *latest = gm_live_store_select(log->store, 0, -1, 0, 0);
    assert(latest && gm_live_selection_info(latest)[3] == 1);
    assert(signbit(latest->rows[0].observation->position[0]));
    assert(!signbit(log->first->value->position[0]));
    gm_live_selection_destroy(latest);
    bytes = rich_input(log, 0, 0);
    /* Source interpolation is part of raw JSON even when coordinates match. */
    driver_put32(log->store->input + 56 + 128, 1);
    assert(gm_live_log_accept(log, bytes) == 0);
    assert(gm_live_log_info(log)[1] > first + 192);
    assert(gm_live_log_info(log)[5] == 2);
    bytes = input(log, 0, 1, 3);
    driver_put64(log->store->input + 56 + 16, 0);
    driver_put64(log->store->input + 56 + 56, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    /* Omitted height and metadata differ from explicit default-like objects. */
    assert(gm_live_log_info(log)[5] == 3);
    gm_live_log_destroy(log); empty_memory();
}

static void selection_lifetime(void) {
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = rich_input(log, 1, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    GmLiveSelection *selection = gm_live_store_select(log->store, 0, -1, 0, 0);
    assert(selection);
    bytes = input(log, 0, 0, 1);
    assert(gm_live_log_accept(log, bytes) == 0);
    gm_live_log_destroy(log);
    assert(gm_live_log_memory()[0] == 0 && gm_live_log_memory()[1] == 0 && gm_live_log_memory()[2] == 0);
    const unsigned char *output = gm_live_selection_read(selection, 0, 1);
    double longitude; memcpy(&longitude, output + 8 + 56, 8);
    assert(output && signbit(longitude));
    gm_live_selection_destroy(selection); empty_memory();
}

static void limits(void) {
    assert(!gm_live_log_create(1, 1, 0, 0));
    assert(!gm_live_log_create(1, 1, 0, INFINITY));
    assert(!gm_live_log_create(1, 1, 0, 0.5));
    assert(!gm_live_log_create(1, 1, 0, 9007199254740992.0));
    GmLiveLog *log = gm_live_log_create(600000, 300000, 0, 1000);
    assert(log);
    uint32_t bytes = input(log, 0, 1, 0);
    assert(gm_live_log_accept(log, bytes) == 0);
    double before[8]; memcpy(before, gm_live_log_info(log), sizeof(before));
    bytes = input(log, 1, 1, 1);
    uint64_t sequence = live_sequence;
    live_sequence = LIVE_SAFE;
    assert(gm_live_log_accept(log, bytes) == 2);
    assert(live_sequence == LIVE_SAFE && !memcmp(before, gm_live_log_info(log), sizeof(before)));
    live_sequence = sequence;
    LiveObservation *value = log->first->value;
    uint32_t references = value->references;
    value->references = UINT32_MAX;
    assert(gm_live_log_accept(log, bytes) == 2);
    assert(value->references == UINT32_MAX && !memcmp(before, gm_live_log_info(log), sizeof(before)));
    value->references = references;
    uint64_t payload = log->payload_bytes;
    log->payload_bytes = LOG_SAFE - 96;
    assert(gm_live_log_accept(log, bytes) == 2);
    assert(log->payload_bytes == LOG_SAFE - 96 && live_sequence == sequence);
    log->payload_bytes = payload;
    assert(gm_live_log_accept(log, bytes) == 0);
    gm_live_log_destroy(log); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "snapshots")) snapshots();
    else if (!strcmp(argv[1], "batches")) batches();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "invalid")) invalid_tail();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "continuity")) continuity();
    else if (!strcmp(argv[1], "clock-index")) clock_index();
    else if (!strcmp(argv[1], "equality")) equality();
    else if (!strcmp(argv[1], "selection-lifetime")) selection_lifetime();
    else if (!strcmp(argv[1], "limits")) limits();
    else assert(0);
    puts("ok"); return 0;
}
