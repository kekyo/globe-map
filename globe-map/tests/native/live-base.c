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
#undef malloc
#undef calloc
#include "live-base.h"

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
    }
    GmLiveAdmission *admission = gm_live_store_prepare(store, size);
    assert(admission); return admission;
}

static void clean(GmLiveStore *store, GmLiveBase *base, GmLiveAdmission *input) {
    gm_live_base_destroy(base); gm_live_admission_destroy(input); gm_live_store_destroy(store);
    const double *memory = gm_live_store_memory();
    for (unsigned i = 0; i < 10; ++i) assert(memory[i] == 0);
}

static void transactions(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    GmLiveAdmission *input = points(store, 3, 10);
    GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    GmLiveReceiptRow rows[3];
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(receipt, i, &rows[i]));
    GmLiveBase *base = gm_live_base_create(store, 1);
    assert(base && gm_live_base_bytes(base) == 2);
    GmLiveBaseEdit *first = gm_live_base_prepare(base, &info, rows, 3, 1);
    assert(first && gm_live_base_bytes(base) == 2);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_base_publish(first) == 0 && allocation_index == 0);
    fail_at = 0;
    uint64_t charge = 2 + 3 * 96;
    for (unsigned i = 0; i < 3; ++i) charge += gm_live_observation_bytes(rows[i].observation) + 1;
    assert(gm_live_base_bytes(base) == charge);
    assert(gm_live_base_contains(base, rows[1].id));
    GmLiveReceiptRow removed = rows[1]; removed.observation = NULL; removed.sequence = info.sequence + 1;
    removed.event = 20; removed.has_event = removed.eligible = 1;
    GmLiveBaseEdit *second = gm_live_base_prepare(base, &info, &removed, 1, 0);
    assert(second && gm_live_base_publish(second) == 0);
    assert(!gm_live_base_contains(base, rows[1].id));
    assert(gm_live_base_bytes(base) == charge - gm_live_observation_bytes(rows[1].observation) - 1);
    fail_at = 1; allocation_index = 0;
    gm_live_base_finish(second, 0);
    assert(allocation_index == 0 && gm_live_base_contains(base, rows[1].id) && gm_live_base_bytes(base) == charge);
    gm_live_base_finish(first, 0);
    assert(allocation_index == 0 && gm_live_base_bytes(base) == 2);
    fail_at = 0;
    first = gm_live_base_prepare(base, &info, rows, 3, 1);
    assert(first && gm_live_base_publish(first) == 0);
    second = gm_live_base_prepare(base, &info, &removed, 1, 0);
    assert(second && gm_live_base_publish(second) == 0);
    gm_live_base_finish(second, 1); gm_live_base_finish(first, 1);
    assert(!gm_live_base_contains(base, rows[1].id));
    assert(gm_live_store_identity(store, 1, 1, NULL, 0) == rows[0].id);
    assert(!gm_live_store_identity(store, 1, NAN, NULL, 0) && gm_live_store_error(store) == -1);
    assert(!gm_live_store_identity(store, 1, 999, NULL, 0) && gm_live_store_error(store) == 0);
    clean(store, base, input);
}

static void allocation(void) {
  for (int snapshot = 0; snapshot < 2; ++snapshot)
    for (unsigned failure = 1;; ++failure) {
        GmLiveStore *store = gm_live_store_create(100, 10, 0);
        assert(store);
        GmLiveAdmission *input = points(store, 3, 10);
        GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
        GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
        GmLiveReceiptRow rows[3];
        for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(receipt, i, &rows[i]));
        GmLiveBase *base = gm_live_base_create(store, 0);
        assert(base);
        GmLiveBaseEdit *initial = gm_live_base_prepare(base, &info, rows, 3, 1);
        assert(initial && gm_live_base_publish(initial) == 0); gm_live_base_finish(initial, 1);
        uint64_t before = gm_live_base_bytes(base);
        double memory[10]; memcpy(memory, gm_live_store_memory(), sizeof(memory));
        if (!snapshot) rows[1].observation = NULL;
        fail_at = failure; allocation_index = 0;
        GmLiveBaseEdit *edit = gm_live_base_prepare(base, &info, rows, 3, snapshot);
        fail_at = 0;
        if (!edit) {
            assert(gm_live_store_error(store) == 1);
            assert(gm_live_base_bytes(base) == before && gm_live_base_contains(base, rows[1].id));
            assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)));
        } else {
            assert(gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 0);
            assert(gm_live_base_bytes(base) == before && gm_live_base_contains(base, rows[1].id));
        }
        clean(store, base, input);
        if (edit) break;
        assert(failure < 1000);
    }
}

static void nested(void) {
    for (int snapshot = 0; snapshot < 2; ++snapshot) for (int commit = 0; commit < 2; ++commit) {
        GmLiveStore *store = gm_live_store_create(100, 10, 0);
        assert(store);
        GmLiveAdmission *input = points(store, 3, 10);
        GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
        GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
        GmLiveReceiptRow rows[3];
        for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(receipt, i, &rows[i]));
        GmLiveBase *base = gm_live_base_create(store, 0);
        assert(base);
        GmLiveBaseEdit *initial = gm_live_base_prepare(base, &info, rows, 3, 1);
        assert(initial && gm_live_base_publish(initial) == 0); gm_live_base_finish(initial, 1);
        uint64_t before = gm_live_base_bytes(base);
        GmLiveReceiptRow operations[4] = {rows[1], rows[0], rows[2], rows[1]};
        operations[0].observation = NULL;
        info.received = 20;
        GmLiveBaseEdit *first = gm_live_base_prepare(base, &info, operations, 4, 0);
        assert(first && gm_live_base_publish(first) == 0);
        const double reordered[] = {1, 3, 2}; unsigned index = 0;
        for (LiveEntry *entry = base->view->first; entry; entry = entry->next) assert(entry->key->number == reordered[index++]);
        assert(index == 3);
        info.received = 30;
        GmLiveBaseEdit *second = gm_live_base_prepare(base, &info, rows, 1, snapshot);
        assert(second && gm_live_base_publish(second) == 0);
        GmLiveBaseEdit *third = gm_live_base_prepare(base, &info, rows, 3, 1);
        assert(third && gm_live_base_publish(third) == 0);
        fail_at = 1; allocation_index = 0;
        gm_live_base_finish(third, commit); gm_live_base_finish(second, commit); gm_live_base_finish(first, commit);
        assert(allocation_index == 0); fail_at = 0;
        index = 0;
        for (LiveEntry *entry = base->view->first; entry; entry = entry->next) assert(entry->key->number == ++index);
        assert(index == 3 && gm_live_base_bytes(base) == before);
        clean(store, base, input);
    }
}

static void sparse(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    GmLiveAdmission *input = points(store, 100000, 10);
    GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    GmLiveReceiptRow *rows = calloc(100000, sizeof(*rows));
    assert(rows);
    for (unsigned i = 0; i < 100000; ++i) assert(gm_live_receipt_row(receipt, i, &rows[i]));
    GmLiveBase *base = gm_live_base_create(store, 0);
    assert(base);
    GmLiveBaseEdit *initial = gm_live_base_prepare(base, &info, rows, 100000, 1);
    assert(initial && gm_live_base_publish(initial) == 0); gm_live_base_finish(initial, 1);
    uint64_t before = gm_live_base_bytes(base), point = gm_live_observation_bytes(rows[99999].observation);
    rows[99999].observation = NULL;
    gm_live_store_observe(1);
    GmLiveBaseEdit *edit = gm_live_base_prepare(base, &info, rows + 99999, 1, 0);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    assert(gm_live_base_bytes(base) == before - point - 1 - 96);
    const double *work = gm_live_store_observe(0);
    assert(work[1] == 1 && work[4] < 100 && work[6] == 0 && work[7] == 0);
    free(rows); clean(store, base, input);
}

static void event_order(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    GmLiveAdmission *input = points(store, 1, 10);
    GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    GmLiveReceiptRow row; assert(gm_live_receipt_row(receipt, 0, &row));
    GmLiveBase *base = gm_live_base_create(store, 1);
    assert(base);
    GmLiveBaseEdit *edit = gm_live_base_prepare(base, &info, &row, 1, 1);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    const uint64_t original = gm_live_base_bytes(base);
    GmLiveReceiptRow removed = row;
    removed.observation = NULL; removed.sequence = 3; removed.has_event = removed.eligible = 1; removed.event = 20;
    edit = gm_live_base_prepare(base, &info, &removed, 1, 0);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    assert(!gm_live_base_contains(base, row.id) && gm_live_base_bytes(base) == 98);
    for (unsigned attempt = 0; attempt < 3; ++attempt) {
        row.sequence = attempt ? attempt + 1 : 4; row.event = attempt ? 20 : 15; row.has_event = row.eligible = 1;
        edit = gm_live_base_prepare(base, &info, &row, 1, 0);
        assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
        if (attempt < 2) assert(!gm_live_base_contains(base, row.id));
        else assert(gm_live_base_contains(base, row.id));
    }
    assert(gm_live_base_bytes(base) == original);
    row.sequence = 4; row.event = 21;
    edit = gm_live_base_prepare(base, &info, &row, 1, 0);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    assert(live_entry_find(base->view, row.id)->lifetime == 3);
    info.event = 9;
    edit = gm_live_base_prepare(base, &info, NULL, 0, 1);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    assert(gm_live_base_contains(base, row.id));
    info.event = 22;
    edit = gm_live_base_prepare(base, &info, NULL, 0, 1);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    assert(!gm_live_base_contains(base, row.id) && gm_live_base_bytes(base) == 2);
    clean(store, base, input);
}


static void selected_state(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveAdmission *input = points(store, 3, 10);
    GmLiveReceipt *receipt = gm_live_admission_receipt(input, 0);
    GmLiveReceiptInfo info; gm_live_receipt_info(receipt, &info);
    GmLiveReceiptRow rows[3];
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_receipt_row(receipt, i, &rows[i]));
    GmLiveBase *base = gm_live_base_create(store, 1); assert(base);
    GmLiveBaseEdit *edit = gm_live_base_prepare(base, &info, rows, 3, 1);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    GmLiveReceiptRow deleted = rows[1]; deleted.observation = NULL; deleted.sequence = 10; deleted.event = 20; deleted.has_event = deleted.eligible = 1;
    edit = gm_live_base_prepare(base, &info, &deleted, 1, 0);
    assert(edit && gm_live_base_publish(edit) == 0); gm_live_base_finish(edit, 1);
    GmLivePointState state;
    GmLiveBaseState coverage;
    allocation_index = 0; fail_at = 1;
    gm_live_base_point(base, rows[1].id, &state); gm_live_base_state(base, &coverage);
    assert(state.present && !state.observation && state.receipt.sequence == 10 && state.receipt.event == 20);
    assert(coverage.complete && coverage.snapshot_time == 10 && allocation_index == 0);
    GmLiveKey *ids[3] = {NULL, NULL, NULL};
    assert(gm_live_base_ids(base, NULL, 0) == 3 && gm_live_base_ids(base, ids, 2) == 3 && !ids[0]);
    assert(gm_live_base_ids(base, ids, 3) == 3 && ids[0] == rows[0].id && ids[1] == rows[2].id && ids[2] == rows[1].id);
    fail_at = 0;
    for (unsigned failure = 1;; ++failure) {
        double before[10]; memcpy(before, gm_live_store_memory(), sizeof(before));
        allocation_index = 0; fail_at = failure;
        GmLiveBase *copy = gm_live_base_select_id(base, rows[1].id);
        fail_at = 0;
        if (!copy) { assert(gm_live_store_error(store) == 1); assert(!memcmp(before, gm_live_store_memory(), sizeof(before))); }
        else {
            assert(gm_live_base_ids(copy, NULL, 0) == 1);
            gm_live_base_point(copy, rows[1].id, &state); gm_live_base_state(copy, &coverage);
            assert(state.present && !state.observation && state.receipt.sequence == 10 && coverage.snapshot_time == 10 && coverage.complete);
            gm_live_base_destroy(copy); break;
        }
        assert(failure < 100);
    }
    GmLiveBase *copy = gm_live_base_clone(base); assert(copy && gm_live_base_bytes(copy) == gm_live_base_bytes(base));
    assert(gm_live_base_ids(copy, ids, 3) == 3 && ids[0] == rows[0].id && ids[1] == rows[2].id && ids[2] == rows[1].id);
    GmLiveBase *selected = gm_live_base_select_id(base, rows[0].id); assert(selected);
    gm_live_base_destroy(base); gm_live_admission_destroy(input);
    gm_live_base_point(selected, ids[0], &state); assert(state.present && state.observation && state.lifetime == info.sequence);
    gm_live_base_destroy(selected); gm_live_base_destroy(copy); gm_live_store_destroy(store);
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "transactions")) transactions();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "nested")) nested();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "event-order")) event_order();
    else if (!strcmp(argv[1], "selected-state")) selected_state();
    else return 1;
    puts("ok"); return 0;
}
