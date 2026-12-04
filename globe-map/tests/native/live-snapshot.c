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
#undef malloc
#undef calloc

static void driver_put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_put64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static GmLiveAdmission *points(GmLiveStore *store, uint32_t count, double time) {
    uint32_t size = 56 + count * 144;
    unsigned char *p = gm_live_store_reserve(store, size);
    assert(p); memset(p, 0, size);
    driver_put32(p, 1); driver_put32(p + 8, size - 8); driver_put32(p + 16, count); driver_put32(p + 20, 1);
    driver_put64(p + 24, time); driver_put64(p + 32, time);
    for (uint32_t index = 0; index < count; ++index) {
        unsigned char *row = p + 56 + index * 144;
        driver_put32(row, 144); driver_put32(row + 8, 1); driver_put64(row + 16, index + 1); driver_put64(row + 56, time);
        driver_put32(row + 96, 4); driver_put64(row + 40, time + index + 1);
    }
    GmLiveAdmission *admission = gm_live_store_parse(store, size);
    assert(admission); return admission;
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
}
static void versions(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *input = points(store, 3, 10);
    GmLiveReceiptRow rows[3];
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), i, &rows[i]));
    GmLiveSnapshot *first = NULL;
    assert(gm_live_snapshot_patch(NULL, rows, 3, 1, &first) == 0);
    assert(first && gm_live_snapshot_count(first) == 3);
    GmLiveSnapshot *same = NULL;
    assert(gm_live_snapshot_patch(first, rows, 3, 1, &same) == 0 && same == first);
    GmLiveReceiptRow change = rows[1]; change.observation = NULL;
    GmLiveSnapshot *removed = NULL;
    assert(gm_live_snapshot_patch(first, &change, 1, 0, &removed) == 0);
    assert(gm_live_snapshot_count(removed) == 2 && !gm_live_snapshot_get(removed, rows[1].id));
    assert(gm_live_snapshot_get(first, rows[1].id) == rows[1].observation);
    GmLiveSnapshot *subset = NULL;
    assert(gm_live_snapshot_patch(first, rows + 2, 1, 1, &subset) == 0);
    assert(gm_live_snapshot_count(subset) == 1 && gm_live_snapshot_get(subset, rows[2].id) == rows[2].observation);
    GmLiveSnapshot *empty = first;
    assert(gm_live_snapshot_patch(first, NULL, 0, 1, &empty) == 0 && !empty);
    gm_live_admission_destroy(input); gm_live_store_destroy(store);
    assert(gm_live_snapshot_count(first) == 3 && gm_live_snapshot_count(removed) == 2);
    fail_at = 1; allocation_index = 0;
    gm_live_snapshot_destroy(first); gm_live_snapshot_destroy(same);
    gm_live_snapshot_destroy(removed); gm_live_snapshot_destroy(subset);
    assert(allocation_index == 0); fail_at = 0; empty_memory();
}

static void allocation(void) {
    for (int replace = 0; replace < 2; ++replace) for (unsigned failure = 1;; ++failure) {
        GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
        GmLiveAdmission *initial = points(store, 64, 10), *changed = points(store, 80, 20);
        GmLiveReceiptRow before[64], after[80];
        for (unsigned i = 0; i < 64; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(initial, 0), i, &before[i]));
        for (unsigned i = 0; i < 80; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(changed, 0), i, &after[i]));
        GmLiveSnapshot *original = NULL;
        assert(gm_live_snapshot_patch(NULL, before, 64, 1, &original) == 0);
        GmLiveReceiptRow delta[3] = {after[0], before[1], after[64]}; delta[1].observation = NULL;
        double memory[3]; memcpy(memory, gm_live_snapshot_memory(), sizeof(memory));
        GmLiveSnapshot *next = original;
        allocation_index = 0; fail_at = failure;
        int result = gm_live_snapshot_patch(original, replace ? after : delta, replace ? 80 : 3, replace, &next);
        fail_at = 0;
        if (result) {
            assert(result == 1 && next == original);
            assert(!memcmp(memory, gm_live_snapshot_memory(), sizeof(memory)));
            assert(gm_live_snapshot_count(original) == 64 && gm_live_snapshot_get(original, before[1].id) == before[1].observation);
            assert(gm_live_snapshot_end(original) == 74);
            assert(gm_live_snapshot_patch(original, replace ? after : delta, replace ? 80 : 3, replace, &next) == 0);
        }
        assert(gm_live_snapshot_get(next, after[0].id) == after[0].observation);
        assert(gm_live_snapshot_count(next) == (replace ? 80u : 64u));
        gm_live_snapshot_destroy(next); gm_live_snapshot_destroy(original);
        gm_live_admission_destroy(initial); gm_live_admission_destroy(changed); gm_live_store_destroy(store); empty_memory();
        if (!result) break;
        assert(failure < 2000);
    }
}
static void sparse(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *initial = points(store, 100000, 10), *changed = points(store, 1, 20);
    GmLiveReceiptRow *rows = malloc(100000 * sizeof(*rows)); assert(rows);
    for (unsigned i = 0; i < 100000; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(initial, 0), i, &rows[i]));
    GmLiveSnapshot *original = NULL;
    assert(gm_live_snapshot_patch(NULL, rows, 100000, 1, &original) == 0);
    GmLiveReceiptRow change;
    assert(gm_live_receipt_row(gm_live_admission_receipt(changed, 0), 0, &change));
    double before[3]; memcpy(before, gm_live_snapshot_observe(1), sizeof(before));
    double nodes = gm_live_snapshot_memory()[0];
    GmLiveSnapshot *next = NULL;
    assert(gm_live_snapshot_patch(original, &change, 1, 0, &next) == 0);
    const double *work = gm_live_snapshot_observe(0);
    assert(work[0] - before[0] < 80 && work[1] - before[1] < 80);
    assert(gm_live_snapshot_memory()[0] - nodes < 80 && gm_live_snapshot_memory()[2] == 0);
    assert(gm_live_snapshot_count(next) == 100000 && gm_live_snapshot_get(next, change.id) == change.observation);
    assert(gm_live_snapshot_get(original, change.id) == rows[0].observation);
    gm_live_snapshot_destroy(original); gm_live_snapshot_destroy(next); free(rows);
    gm_live_admission_destroy(initial); gm_live_admission_destroy(changed); gm_live_store_destroy(store); empty_memory();
}
static void identical(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *first = points(store, 1000, 10), *second = points(store, 1000, 10);
    GmLiveReceiptRow rows[1000];
    for (unsigned i = 0; i < 1000; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(first, 0), i, &rows[i]));
    GmLiveSnapshot *original = NULL;
    assert(gm_live_snapshot_patch(NULL, rows, 1000, 1, &original) == 0);
    GmLiveObservation *before = gm_live_snapshot_get(original, rows[0].id);
    for (unsigned i = 0; i < 1000; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(second, 0), i, &rows[i]));
    double bytes = gm_live_snapshot_memory()[1];
    for (unsigned index = 0; index < 30; ++index) {
        GmLiveSnapshot *next = NULL;
        assert(gm_live_snapshot_patch(original, rows, 1000, 1, &next) == 0);
        assert(next == original && gm_live_snapshot_memory()[1] == bytes && gm_live_snapshot_memory()[2] == 0);
        assert(gm_live_snapshot_get(next, rows[0].id) == before);
        gm_live_snapshot_destroy(next);
    }
    gm_live_snapshot_destroy(original); gm_live_admission_destroy(first); gm_live_admission_destroy(second);
    gm_live_store_destroy(store); empty_memory();
}
static void ordered_patches(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *input = points(store, 128, 10);
    GmLiveReceiptRow rows[128];
    for (unsigned i = 0; i < 128; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), i, &rows[i]));
    unsigned char membership[128] = {0};
    GmLiveSnapshot *current = NULL;
    uint32_t random = 17;
    for (unsigned step = 0; step < 5000; ++step) {
        random = random * 1664525u + 1013904223u;
        unsigned index = random % 128, present = (random >> 12) & 1;
        GmLiveReceiptRow change = rows[index]; if (!present) change.observation = NULL;
        GmLiveSnapshot *next = NULL;
        assert(gm_live_snapshot_patch(current, &change, 1, 0, &next) == 0);
        assert(!!gm_live_snapshot_get(current, change.id) == membership[index]);
        gm_live_snapshot_destroy(current); current = next; membership[index] = (unsigned char)present;
        unsigned count = 0;
        double end = -INFINITY;
        for (unsigned id = 0; id < 128; ++id) {
            assert(!!gm_live_snapshot_get(current, rows[id].id) == membership[id]); count += membership[id];
            if (membership[id]) end = 11 + id;
        }
        assert(gm_live_snapshot_count(current) == count);
        assert(gm_live_snapshot_end(current) == end);
    }
    GmLiveReceiptRow same_id[3] = {rows[0], rows[0], rows[0]}; same_id[1].observation = NULL;
    GmLiveSnapshot *next = NULL;
    assert(gm_live_snapshot_patch(current, same_id, 3, 0, &next) == 0 && gm_live_snapshot_get(next, rows[0].id));
    gm_live_snapshot_destroy(next); gm_live_snapshot_destroy(current);
    gm_live_admission_destroy(input); gm_live_store_destroy(store); empty_memory();
}

static void invalid_and_exhausted(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *input = points(store, 3, 10);
    GmLiveReceiptRow rows[3];
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), i, &rows[i]));
    GmLiveSnapshot *original = NULL;
    assert(gm_live_snapshot_patch(NULL, rows, 3, 1, &original) == 0);
    double memory[3]; memcpy(memory, gm_live_snapshot_memory(), sizeof(memory));
    GmLiveSnapshot *out = original;
    GmLiveReceiptRow duplicate[2] = {rows[0], rows[0]}, invalid = rows[0];
    assert(gm_live_snapshot_patch(original, duplicate, 2, 1, &out) == -1 && out == original);
    invalid.id = rows[1].id;
    assert(gm_live_snapshot_patch(original, &invalid, 1, 0, &out) == -1 && out == original);
    invalid = rows[0]; invalid.observation = NULL;
    assert(gm_live_snapshot_patch(original, &invalid, 1, 1, &out) == -1 && out == original);
    assert(gm_live_snapshot_patch(original, NULL, 1, 0, &out) == -1 && out == original);
    assert(gm_live_snapshot_patch(original, rows, 3, 2, &out) == -1 && out == original);
    assert(gm_live_snapshot_patch(original, rows, 3, 1, NULL) == -1);
    original->references = UINT32_MAX;
    assert(gm_live_snapshot_retain(original) == 0 && original->references == UINT32_MAX);
    assert(gm_live_snapshot_patch(original, NULL, 0, 0, &out) == 2 && out == original);
    assert(gm_live_snapshot_patch(original, rows, 3, 1, &out) == 2 && out == original);
    original->references = 1;
    uint32_t references = rows[0].observation->references;
    rows[0].observation->references = UINT32_MAX;
    assert(gm_live_snapshot_patch(NULL, rows, 3, 1, &out) == 2 && out == original);
    rows[0].observation->references = references;
    assert(!memcmp(memory, gm_live_snapshot_memory(), sizeof(memory)));
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_get(original, rows[i].id) == rows[i].observation);
    gm_live_snapshot_destroy(original); gm_live_admission_destroy(input); gm_live_store_destroy(store); empty_memory();
}

static void validity(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    const uint32_t size = 56 + 4 * 144;
    unsigned char *raw = gm_live_store_reserve(store, size); assert(raw); memset(raw, 0, size);
    driver_put32(raw, 1); driver_put32(raw + 8, size - 8); driver_put32(raw + 16, 4); driver_put32(raw + 20, 1);
    driver_put64(raw + 24, -100); driver_put64(raw + 32, -100);
    for (uint32_t i = 0; i < 4; ++i) {
        unsigned char *row = raw + 56 + i * 144;
        driver_put32(row, 144); driver_put32(row + 8, 1); driver_put64(row + 16, i + 1);
        driver_put32(row + 96, i == 3 ? 0 : 4); driver_put64(row + 40, i == 0 ? 100 : i == 1 ? 1000 : -0.0);
        if (i == 1) { driver_put32(row + 96, 4 | 64); driver_put32(row + 132, 3); }
    }
    GmLiveAdmission *input = gm_live_store_parse(store, size); assert(input);
    GmLiveReceiptRow rows[4];
    for (uint32_t i = 0; i < 4; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), i, &rows[i]));
    GmLiveSnapshot *first = NULL, *zero = NULL, *absent = NULL, *timeless = NULL;
    assert(gm_live_snapshot_end(NULL) == -INFINITY);
    assert(gm_live_snapshot_patch(NULL, rows, 4, 1, &first) == 0);
    assert(gm_live_snapshot_end(first) == 100);
    GmLiveReceiptRow remove = rows[0]; remove.observation = NULL;
    assert(gm_live_snapshot_patch(first, &remove, 1, 0, &zero) == 0);
    assert(gm_live_snapshot_end(zero) == 0 && !signbit(gm_live_snapshot_end(zero)));
    remove = rows[2]; remove.observation = NULL;
    assert(gm_live_snapshot_patch(zero, &remove, 1, 0, &absent) == 0 && gm_live_snapshot_end(absent) == -INFINITY);
    assert(gm_live_snapshot_patch(first, rows + 1, 1, 1, &timeless) == 0 && gm_live_snapshot_end(timeless) == -INFINITY);
    gm_live_admission_destroy(input); gm_live_store_destroy(store);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_snapshot_end(first) == 100 && gm_live_snapshot_end(zero) == 0 && !signbit(gm_live_snapshot_end(zero)));
    assert(allocation_index == 0); fail_at = 0;
    gm_live_snapshot_destroy(first); gm_live_snapshot_destroy(zero); gm_live_snapshot_destroy(absent); gm_live_snapshot_destroy(timeless);
    empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "versions")) versions();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "identical")) identical();
    else if (!strcmp(argv[1], "ordered-patches")) ordered_patches();
    else if (!strcmp(argv[1], "invalid-and-exhausted")) invalid_and_exhausted();
    else if (!strcmp(argv[1], "validity")) validity();
    else return 1;
    puts("ok"); return 0;
}
