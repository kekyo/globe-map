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
#include "../../native/live-coverage.c"
#undef malloc
#undef calloc

static void driver_put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_put64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static GmLiveObservation *observation(GmLiveStore *store, double id, int observed_present,
    double observed, double end, double issued, int timeless) {
    unsigned char *p = gm_live_store_reserve(store, 200); assert(p); memset(p, 0, 200);
    driver_put32(p, 1); driver_put32(p + 8, 192); driver_put32(p + 16, 1);
    unsigned char *row = p + 56;
    driver_put32(row, 144); driver_put32(row + 8, 1); driver_put64(row + 16, id);
    driver_put64(row + 32, observed_present ? observed : 0); driver_put64(row + 40, isfinite(end) ? end : 0);
    driver_put64(row + 48, isfinite(issued) ? issued : 0);
    driver_put32(row + 96, 64 | (observed_present ? 2 : 0) | (isfinite(end) ? 4 : 0) | (isfinite(issued) ? 8 : 0) |
        (isfinite(end) && end == (observed_present ? observed : 0) ? 128 : 0));
    driver_put32(row + 132, timeless ? 3 : 0);
    GmLiveAdmission *input = gm_live_store_parse(store, 200); assert(input);
    GmLiveReceiptRow result; assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), 0, &result));
    assert(gm_live_observation_retain(result.observation)); gm_live_admission_destroy(input); return result.observation;
}
static GmLiveCoverageCandidate *adopt(GmLiveCoverageEdit *edit) {
    assert(edit); GmLiveCoverageCandidate *candidate = gm_live_coverage_edit_handle(edit); assert(candidate);
    assert(!gm_live_coverage_publish(edit)); gm_live_coverage_finish(edit, 1); return candidate;
}
static void remove_candidate(GmLiveCoverage *owner, GmLiveCoverageCandidate *candidate) {
    GmLiveCoverageEdit *edit = gm_live_coverage_prepare_remove(owner, candidate); assert(edit);
    assert(!gm_live_coverage_publish(edit)); gm_live_coverage_finish(edit, 1);
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_coverage_memory()[i] == 0);
}
static void publications(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    GmLiveObservation *old = observation(store, 1, 1, 0, 1000, 10, 0);
    GmLiveObservation *newer = observation(store, 1, 1, 0, 100, 20, 0);
    GmLiveKey *id = gm_live_observation_id(old);
    GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, old));
    assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    GmLiveCoverageCandidate *fresh = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, newer));
    assert(gm_live_coverage_generation_end(owner, 1) == 100);
    GmLiveCoverageCandidate *late = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 3, id, old));
    assert(gm_live_coverage_observation(owner, 1, 0, id) == newer);
    remove_candidate(owner, fresh);
    assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    assert(gm_live_coverage_observation(owner, 1, 0, id) == old);
    remove_candidate(owner, late);
    assert(gm_live_coverage_count(owner) == 1);
    gm_live_observation_destroy(old); gm_live_observation_destroy(newer); gm_live_store_destroy(store);
    assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    gm_live_coverage_destroy(owner); empty_memory();
}
static void adoption_rules(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *values[6] = {
        observation(store, 1, 1, 0, 100, 20, 0),
        observation(store, 1, 1, 1, 200, 5, 0),
        observation(store, 1, 0, 0, 300, 1, 0),
        observation(store, 1, 0, 0, 400, -INFINITY, 0),
        observation(store, 1, 0, 0, 500, 30, 1),
        observation(store, 1, 1, 0, -0.0, 100, 0),
    };
    GmLiveKey *id = gm_live_observation_id(values[0]); GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    for (unsigned i = 0; i < 3; ++i) {
        adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, i + 1, id, values[i]));
        assert(gm_live_coverage_observation(owner, 1, 0, id) == values[i]);
        assert(gm_live_coverage_generation_end(owner, 1) == (i + 1) * 100);
    }
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 4, id, values[3]));
    assert(gm_live_coverage_observation(owner, 1, 0, id) == values[2]);
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 5, id, values[4]));
    assert(gm_live_coverage_observation(owner, 1, 0, id) == values[4]);
    assert(gm_live_coverage_generation_end(owner, 1) == -INFINITY);
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 6, id, NULL));
    assert(!gm_live_coverage_observation(owner, 1, 0, id));
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 7, id, values[3]));
    assert(gm_live_coverage_generation_end(owner, 1) == 400);
    adopt(gm_live_coverage_prepare_add_operation(owner, 2, -0.0, 1, id, values[5]));
    assert(gm_live_coverage_generation_end(owner, 2) == 0 && !signbit(gm_live_coverage_generation_end(owner, 2)));
    assert(gm_live_coverage_observation(owner, 2, 0, id) == values[5]);
    for (unsigned i = 0; i < 6; ++i) gm_live_observation_destroy(values[i]);
    gm_live_store_destroy(store); gm_live_coverage_destroy(owner); empty_memory();
}
static void snapshots(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *a = observation(store, 1, 1, 0, 1000, 10, 0);
    GmLiveObservation *b = observation(store, 2, 1, 0, 2000, 10, 0);
    GmLiveObservation *c = observation(store, 1, 1, 0, 100, 20, 0);
    GmLiveKey *id = gm_live_observation_id(a), *other = gm_live_observation_id(b);
    GmLiveReceiptRow rows[2] = {{.id = id, .observation = a}, {.id = other, .observation = b}};
    GmLiveSnapshot *first = NULL, *second = NULL;
    assert(!gm_live_snapshot_patch(NULL, rows, 2, 1, &first));
    rows[0].observation = c; assert(!gm_live_snapshot_patch(NULL, rows, 1, 1, &second));
    GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    GmLiveCoverageCandidate *baseline = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 10, 10, first));
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 10, 20, other, NULL));
    GmLiveCoverageCandidate *fresh = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 10, 30, second));
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 10, 40, id, a));
    assert(gm_live_coverage_generation_end(owner, 1) == 100);
    assert(!gm_live_coverage_observation(owner, 1, 10, other));
    /* Merge late deletions in sequence order around the current snapshot (30) and operation (40). */
    GmLiveCoverageCandidate *before_snapshot = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 10, 15, id, NULL));
    assert(gm_live_coverage_observation(owner, 1, 10, id) == c);
    GmLiveCoverageCandidate *before_operation = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 10, 35, id, NULL));
    assert(gm_live_coverage_observation(owner, 1, 10, id) == a);
    remove_candidate(owner, before_operation);
    assert(gm_live_coverage_observation(owner, 1, 10, id) == c);
    remove_candidate(owner, before_snapshot);
    remove_candidate(owner, fresh);
    assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    GmLiveCoverageCandidate *empty = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 10, 45, NULL));
    assert(gm_live_coverage_generation_end(owner, 1) == -INFINITY);
    /* Inserting an older snapshot cannot displace the later complete replacement. */
    GmLiveCoverageCandidate *earlier = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 10, 25, second));
    assert(!gm_live_coverage_observation(owner, 1, 10, id));
    remove_candidate(owner, empty);
    assert(gm_live_coverage_generation_end(owner, 1) == 100);
    remove_candidate(owner, earlier); remove_candidate(owner, baseline);
    assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    GmLiveCoverageCandidate *group = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 20, 1, first));
    assert(gm_live_coverage_generation_end(owner, 1) == 2000);
    remove_candidate(owner, group); assert(gm_live_coverage_generation_end(owner, 1) == 1000);
    gm_live_snapshot_destroy(first); gm_live_snapshot_destroy(second);
    gm_live_observation_destroy(a); gm_live_observation_destroy(b); gm_live_observation_destroy(c);
    gm_live_store_destroy(store); gm_live_coverage_destroy(owner); empty_memory();
}
static void transactions(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *value = observation(store, 1, 0, 0, 100, 1, 0);
    GmLiveKey *id = gm_live_observation_id(value);
    GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    GmLiveCoverageCandidate *initial = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, value));
    GmLiveCoverageEdit *a = gm_live_coverage_prepare_remove(owner, initial); assert(a);
    assert(gm_live_coverage_generation_end(owner, 1) == 100 && gm_live_coverage_count(owner) == 1);
    assert(!gm_live_coverage_publish(a));
    GmLiveCoverageEdit *b = gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, value); assert(b);
    assert(!gm_live_coverage_publish(b));
    GmLiveCoverageCandidate *replacement = gm_live_coverage_edit_handle(b);
    GmLiveCoverageEdit *c = gm_live_coverage_prepare_remove(owner, replacement); assert(c);
    assert(!gm_live_coverage_publish(c));
    gm_live_coverage_finish(a, 0); assert(gm_live_coverage_error(owner) == 2);
    fail_at = 1; allocation_index = 0;
    gm_live_coverage_finish(c, 0); assert(gm_live_coverage_count(owner) == 1);
    gm_live_coverage_finish(b, 1); assert(gm_live_coverage_error(owner) == 2);
    gm_live_coverage_finish(b, 0); assert(gm_live_coverage_count(owner) == 0);
    gm_live_coverage_finish(a, 0);
    assert(allocation_index == 0); fail_at = 0;
    assert(gm_live_coverage_observation(owner, 1, 0, id) == value && gm_live_coverage_count(owner) == 1);
    a = gm_live_coverage_prepare_add_operation(owner, 1, 10, 2, id, value);
    b = gm_live_coverage_prepare_add_operation(owner, 2, 10, 2, id, value); assert(a && b);
    assert(!gm_live_coverage_publish(a)); assert(gm_live_coverage_publish(b) == 2);
    gm_live_coverage_destroy(owner); assert(gm_live_coverage_error(owner) == 2);
    gm_live_coverage_finish(b, 0); gm_live_coverage_finish(a, 1);
    assert(gm_live_coverage_generation_end(owner, 1) == 100 && gm_live_coverage_generation_end(owner, 2) == -INFINITY);
    gm_live_observation_destroy(value); gm_live_store_destroy(store); gm_live_coverage_destroy(owner); empty_memory();
}
static void allocation(void) {
    for (unsigned attempt = 1; attempt <= 3; ++attempt) {
        fail_at = attempt; allocation_index = 0;
        GmLiveCoverage *owner = gm_live_coverage_create(); fail_at = 0;
        assert((owner != NULL) == (attempt == 3)); gm_live_coverage_destroy(owner); empty_memory();
    }
    for (unsigned mode = 0; mode < 6; ++mode) {
        unsigned failures = 0;
        for (unsigned attempt = 1; attempt < 100; ++attempt) {
            GmLiveStore *store = gm_live_store_create(100, 10, 0);
            GmLiveObservation *a = observation(store, 1, 0, 0, 100, 10, 0);
            GmLiveObservation *b = observation(store, 2, 0, 0, 200, 20, 0);
            GmLiveObservation *c = observation(store, 1, 0, 0, 50, 30, 0);
            GmLiveKey *id = gm_live_observation_id(a);
            GmLiveReceiptRow row = {.id = id, .observation = a}; GmLiveSnapshot *root = NULL;
            assert(!gm_live_snapshot_patch(NULL, &row, 1, 1, &root));
            GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
            GmLiveCoverageCandidate *snapshot = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 0, 1, root));
            GmLiveCoverageCandidate *operation = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, c));
            double before[18]; memcpy(before, gm_live_store_memory(), 80);
            memcpy(before + 10, gm_live_snapshot_memory(), 24); memcpy(before + 13, gm_live_coverage_memory(), 40);
            fail_at = attempt; allocation_index = 0; GmLiveCoverageEdit *edit;
            if (mode == 0) edit = gm_live_coverage_prepare_add_operation(owner, 2, 10, 3, id, a);
            else if (mode == 1) edit = gm_live_coverage_prepare_add_operation(owner, 1, 0, 3, gm_live_observation_id(b), b);
            else if (mode == 2) edit = gm_live_coverage_prepare_add_operation(owner, 1, 0, 3, id, a);
            else if (mode == 3) edit = gm_live_coverage_prepare_add_snapshot(owner, 1, 0, 3, root);
            else edit = gm_live_coverage_prepare_remove(owner, mode == 4 ? operation : snapshot);
            fail_at = 0;
            if (!edit) { ++failures; assert(gm_live_coverage_error(owner) == 1); }
            else {
                assert(gm_live_coverage_generation_end(owner, 1) == 50 && gm_live_coverage_count(owner) == 2);
                fail_at = 1; allocation_index = 0;
                assert(!gm_live_coverage_publish(edit)); gm_live_coverage_finish(edit, 0);
                assert(allocation_index == 0); fail_at = 0;
            }
            assert(gm_live_coverage_generation_end(owner, 1) == 50 && gm_live_coverage_count(owner) == 2);
            assert(gm_live_coverage_observation(owner, 1, 0, id) == c);
            assert(!memcmp(before, gm_live_store_memory(), 80));
            assert(!memcmp(before + 10, gm_live_snapshot_memory(), 24));
            assert(!memcmp(before + 13, gm_live_coverage_memory(), 40));
            gm_live_coverage_destroy(owner); gm_live_snapshot_destroy(root);
            gm_live_observation_destroy(a); gm_live_observation_destroy(b); gm_live_observation_destroy(c);
            gm_live_store_destroy(store); empty_memory();
            if (edit) break;
        }
        assert(failures > 0 && failures < 99);
    }
}
static void invalid_and_exhausted(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *a = observation(store, 1, 0, 0, 100, 1, 0);
    GmLiveObservation *b = observation(store, 2, 0, 0, 100, 1, 0);
    GmLiveKey *id = gm_live_observation_id(a); GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    assert(!gm_live_coverage_prepare_add_operation(owner, 0, 0, 1, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, UINT64_C(9007199254740992), 0, 1, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, NAN, 1, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0.5, 1, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 8640000000000001.0, 1, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 0, id, a));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, b));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, NULL, NULL));
    assert(gm_live_coverage_error(owner) == -1);
    GmLiveCoverageEdit *pending = gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, a); assert(pending);
    assert(!gm_live_coverage_prepare_remove(owner, gm_live_coverage_edit_handle(pending)));
    gm_live_coverage_finish(pending, 0);
    uint32_t refs = a->references; a->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, a));
    assert(gm_live_coverage_error(owner) == 2); a->references = refs;
    refs = id->references; id->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, NULL));
    assert(gm_live_coverage_error(owner) == 2); id->references = refs;
    GmLiveReceiptRow row = {.id = id, .observation = a}; GmLiveSnapshot *root = NULL;
    assert(!gm_live_snapshot_patch(NULL, &row, 1, 1, &root));
    refs = root->references; root->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_add_snapshot(owner, 1, 0, 1, root));
    assert(gm_live_coverage_error(owner) == 2); root->references = refs;
    GmLiveCoverageCandidate *candidate = adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 0, 1, root));
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, -0.0, 1, id, a));
    assert(gm_live_coverage_error(owner) == -1);
    GmLiveCoverage *other = gm_live_coverage_create(); assert(other);
    assert(!gm_live_coverage_prepare_remove(other, candidate));
    assert(gm_live_coverage_error(other) == -1);
    assert(gm_live_coverage_generation_end(owner, 0) == -INFINITY && gm_live_coverage_error(owner) == -1);
    assert(!gm_live_coverage_observation(owner, 1, INFINITY, id) && gm_live_coverage_error(owner) == -1);
    assert(gm_live_coverage_count(owner) == 1);
    gm_live_coverage_destroy(other); gm_live_coverage_destroy(owner); gm_live_snapshot_destroy(root);
    gm_live_observation_destroy(a); gm_live_observation_destroy(b); gm_live_store_destroy(store); empty_memory();
}
static void retained_edits(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *value = observation(store, 1, 0, 0, 100, 1, 0);
    GmLiveKey *id = gm_live_observation_id(value); GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    GmLiveCoverageCandidate *initial = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, value));
    GmLiveCoverageEdit *waiting = gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, value); assert(waiting);
    GmLiveCoverageEdit *deleting = gm_live_coverage_prepare_remove(owner, initial); assert(deleting);
    remove_candidate(owner, initial);
    assert(gm_live_coverage_count(owner) == 0 && gm_live_coverage_generation_end(owner, 1) == -INFINITY);
    GmLiveCoverageCandidate *replacement = adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 1, id, value));
    assert(gm_live_coverage_publish(waiting) == 2 && gm_live_coverage_publish(deleting) == 2);
    gm_live_coverage_finish(waiting, 0); gm_live_coverage_finish(deleting, 0);
    assert(gm_live_coverage_observation(owner, 1, 0, id) == value);
    uint32_t refs = replacement->references; replacement->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_remove(owner, replacement) && gm_live_coverage_error(owner) == 2); replacement->references = refs;
    refs = replacement->group->references; replacement->group->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, value) && gm_live_coverage_error(owner) == 2); replacement->group->references = refs;
    refs = replacement->id->references; replacement->id->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, value) && gm_live_coverage_error(owner) == 2); replacement->id->references = refs;
    refs = replacement->group->adopted->references; replacement->group->adopted->references = UINT32_MAX;
    assert(!gm_live_coverage_prepare_remove(owner, replacement) && gm_live_coverage_error(owner) == 2); replacement->group->adopted->references = refs;
    owner->revision = UINT64_MAX;
    assert(!gm_live_coverage_prepare_remove(owner, replacement) && gm_live_coverage_error(owner) == 2); owner->revision = 3;
    owner->count = UINT64_MAX;
    assert(!gm_live_coverage_prepare_add_operation(owner, 1, 0, 2, id, value) && gm_live_coverage_error(owner) == 2); owner->count = 1;
    owner->edits = UINT32_MAX;
    assert(!gm_live_coverage_prepare_remove(owner, replacement) && gm_live_coverage_error(owner) == 2); owner->edits = 0;
    deleting = gm_live_coverage_prepare_remove(owner, replacement); assert(deleting);
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_coverage_publish(deleting)); gm_live_coverage_finish(deleting, 1);
    assert(!allocation_index); fail_at = 0;
    assert(!gm_live_coverage_count(owner));
    gm_live_observation_destroy(value); gm_live_store_destroy(store); gm_live_coverage_destroy(owner); empty_memory();
}
static void sparse(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    uint32_t count = 100000, bytes = 56 + count * 144;
    unsigned char *p = gm_live_store_reserve(store, bytes); assert(p); memset(p, 0, bytes);
    driver_put32(p, 1); driver_put32(p + 8, bytes - 8); driver_put32(p + 16, count);
    for (unsigned i = 0; i < count; ++i) {
        unsigned char *row = p + 56 + i * 144;
        driver_put32(row, 144); driver_put32(row + 8, 1); driver_put64(row + 16, i);
        driver_put32(row + 96, 4); driver_put64(row + 40, i + 100);
    }
    GmLiveAdmission *input = gm_live_store_parse(store, bytes); assert(input);
    GmLiveReceiptRow *rows = calloc(count, sizeof(*rows)); assert(rows);
    for (unsigned i = 0; i < count; ++i) assert(gm_live_receipt_row(gm_live_admission_receipt(input, 0), i, &rows[i]));
    GmLiveSnapshot *root = NULL; assert(!gm_live_snapshot_patch(NULL, rows, count, 1, &root));
    GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 0, 1, root));
    double memory = gm_live_snapshot_memory()[1];
    for (unsigned i = 2; i < 32; ++i) adopt(gm_live_coverage_prepare_add_snapshot(owner, 1, 0, i, root));
    assert(gm_live_snapshot_memory()[1] == memory);
    for (unsigned i = 1; i <= 4096; ++i)
        adopt(gm_live_coverage_prepare_add_operation(owner, i % 2 + 1, i, 1, rows[0].id, rows[0].observation));
    double before[5], snapshot_before[3]; memcpy(before, gm_live_coverage_observe(1), sizeof(before));
    memcpy(snapshot_before, gm_live_snapshot_observe(1), sizeof(snapshot_before));
    adopt(gm_live_coverage_prepare_add_operation(owner, 1, 0, 32, rows[count - 1].id, NULL));
    assert(gm_live_coverage_generation_end(owner, 1) == 100098);
    assert(gm_live_coverage_generation_end(owner, 2) == 100);
    const double *work = gm_live_coverage_observe(0), *snapshot_work = gm_live_snapshot_observe(0);
    assert(work[0] - before[0] < 100 && work[1] - before[1] < 100);
    assert(work[2] - before[2] == 1 && work[3] == before[3]);
    assert(snapshot_work[0] - snapshot_before[0] < 100 && snapshot_work[1] - snapshot_before[1] < 100);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_coverage_generation_end(owner, 1) == 100098);
    assert(gm_live_coverage_observation(owner, 1, 0, rows[1234].id) == rows[1234].observation);
    assert(allocation_index == 0); fail_at = 0;
    gm_live_snapshot_destroy(root); gm_live_admission_destroy(input); free(rows); gm_live_store_destroy(store);
    assert(gm_live_coverage_generation_end(owner, 1) == 100098);
    gm_live_coverage_destroy(owner); empty_memory();
}
typedef struct {
    GmLiveCoverageCandidate *handle;
    unsigned generation, time, sequence, id, snapshot, value, active;
} ModelCandidate;
static int model_order(const void *a, const void *b) {
    unsigned left = ((const ModelCandidate *)a)->sequence, right = ((const ModelCandidate *)b)->sequence;
    return left < right ? -1 : left > right;
}
static unsigned model_next(uint32_t *state) { *state = *state * UINT32_C(1664525) + UINT32_C(1013904223); return *state >> 8; }
static void model(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    GmLiveObservation *values[16]; GmLiveKey *ids[4];
    for (unsigned i = 0; i < 16; ++i) {
        values[i] = observation(store, i % 4 + 1, i % 3 != 0, i % 5,
            i == 0 ? -0.0 : i % 7 ? i * 100 : -INFINITY, i % 6 ? i % 5 : -INFINITY, i % 7 == 0);
        ids[i % 4] = gm_live_observation_id(values[i]);
    }
    GmLiveSnapshot *roots[5] = {NULL};
    for (unsigned i = 1; i < 5; ++i) {
        GmLiveReceiptRow rows[4] = {{0}};
        for (unsigned j = 0; j < i; ++j) rows[j] = (GmLiveReceiptRow){.id = ids[j], .observation = values[(i - 1) * 4 + j]};
        assert(!gm_live_snapshot_patch(NULL, rows, i, 1, &roots[i]));
    }
    GmLiveCoverage *owner = gm_live_coverage_create(); assert(owner);
    ModelCandidate candidates[64] = {{0}}; uint32_t random = UINT32_C(0x5133dc);
    unsigned count = 0;
    for (unsigned step = 1; step <= 1000; ++step) {
        int removing = count && (count >= 40 || model_next(&random) % 3 == 0);
        unsigned index = model_next(&random) % 64;
        while (candidates[index].active != (unsigned)removing) index = (index + 1) % 64;
        ModelCandidate before = candidates[index]; GmLiveCoverageEdit *edit;
        if (removing) {
            edit = gm_live_coverage_prepare_remove(owner, before.handle);
            candidates[index].active = 0; --count;
        } else {
            unsigned generation = model_next(&random) % 2 + 1, time = model_next(&random) % 3;
            unsigned id = model_next(&random) % 4, value = model_next(&random) % 5;
            unsigned snapshot = model_next(&random) % 4 == 0 ? model_next(&random) % 5 + 1 : 0;
            edit = snapshot ? gm_live_coverage_prepare_add_snapshot(owner, generation, time, step, roots[snapshot - 1]) :
                gm_live_coverage_prepare_add_operation(owner, generation, time, step, ids[id], value == 4 ? NULL : values[value * 4 + id]);
            candidates[index] = (ModelCandidate){gm_live_coverage_edit_handle(edit), generation, time, step, id, snapshot, value, 1}; ++count;
        }
        assert(edit && !gm_live_coverage_publish(edit));
        int commit = model_next(&random) % 5 != 0;
        gm_live_coverage_finish(edit, commit);
        if (!commit) { candidates[index] = before; if (removing) ++count; else --count; }
        assert(gm_live_coverage_count(owner) == count);
        for (unsigned generation = 1; generation <= 2; ++generation) {
            double end = -INFINITY;
            for (unsigned time = 0; time < 3; ++time) {
                ModelCandidate ordered[64]; unsigned length = 0;
                for (unsigned i = 0; i < 64; ++i)
                    if (candidates[i].active && candidates[i].generation == generation && candidates[i].time == time) ordered[length++] = candidates[i];
                qsort(ordered, length, sizeof(*ordered), model_order);
                GmLiveObservation *expected[4] = {NULL};
                for (unsigned i = 0; i < length; ++i) {
                    const ModelCandidate *at = &ordered[i];
                    if (at->snapshot) {
                        memset(expected, 0, sizeof(expected)); unsigned root_index = at->snapshot - 1;
                        for (unsigned j = 0; j < root_index; ++j) expected[j] = values[(root_index - 1) * 4 + j];
                    } else if (at->value == 4) expected[at->id] = NULL;
                    else {
                        GmLiveObservation *value = values[at->value * 4 + at->id], *old = expected[at->id];
                        int same_observed = old && (value->flags & 2) == (old->flags & 2) && (!(value->flags & 2) || value->observed == old->observed);
                        double issued = value->metadata.issued_present ? value->metadata.issued_time : -INFINITY;
                        double old_issued = old && old->metadata.issued_present ? old->metadata.issued_time : -INFINITY;
                        if (!old || (!(value->metadata.time_basis == 3 || same_observed) || issued >= old_issued)) expected[at->id] = value;
                    }
                }
                for (unsigned id = 0; id < 4; ++id) {
                    assert(gm_live_coverage_observation(owner, generation, time, ids[id]) == expected[id]);
                    if (expected[id] && expected[id]->metadata.time_basis != 3 && (expected[id]->flags & 4))
                        end = fmax(end, expected[id]->end == 0 ? 0 : expected[id]->end);
                }
            }
            double actual = gm_live_coverage_generation_end(owner, generation);
            assert(actual == end && (actual != 0 || !signbit(actual)));
        }
    }
    for (unsigned i = 0; i < 16; ++i) gm_live_observation_destroy(values[i]);
    for (unsigned i = 0; i < 5; ++i) gm_live_snapshot_destroy(roots[i]);
    gm_live_store_destroy(store); gm_live_coverage_destroy(owner); empty_memory();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "publications")) publications();
    else if (!strcmp(argv[1], "adoption-rules")) adoption_rules();
    else if (!strcmp(argv[1], "snapshots")) snapshots();
    else if (!strcmp(argv[1], "transactions")) transactions();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "invalid-and-exhausted")) invalid_and_exhausted();
    else if (!strcmp(argv[1], "retained-edits")) retained_edits();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "model")) model();
    else return 1;
    puts("ok"); return 0;
}
