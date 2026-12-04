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

static void driver_put32(unsigned char *bytes, uint32_t at, uint32_t value) { memcpy(bytes + at, &value, 4); }
static void driver_put64(unsigned char *bytes, uint32_t at, double value) { memcpy(bytes + at, &value, 8); }
static uint32_t driver_get32(const unsigned char *bytes, uint32_t at) { uint32_t value; memcpy(&value, bytes + at, 4); return value; }
static double driver_get64(const unsigned char *bytes, uint32_t at) { double value; memcpy(&value, bytes + at, 8); return value; }

static unsigned char *input(GmLiveStore *store, int batch, uint32_t count, double time) {
    uint32_t size = 8 + 48 + count * 144;
    unsigned char *bytes = gm_live_store_reserve(store, size);
    assert(bytes);
    memset(bytes, 0, size);
    driver_put32(bytes, 0, 1);
    driver_put32(bytes, 8, size - 8);
    driver_put32(bytes, 12, (uint32_t)batch);
    driver_put32(bytes, 16, count);
    driver_put32(bytes, 20, 1);
    driver_put64(bytes, 24, time);
    driver_put64(bytes, 32, time);
    for (uint32_t row = 0; row < count; ++row) {
        unsigned char *value = bytes + 56 + row * 144;
        driver_put32(value, 0, 144);
        driver_put32(value, 8, 1);
        driver_put64(value, 16, row + 1);
        driver_put64(value, 56, row + 10);
        if (batch) { driver_put32(value, 96, 1); driver_put64(value, 24, time); }
    }
    return bytes;
}

static void value_is(GmLiveStore *store, int clock, double id, double longitude) {
    GmLiveSelection *selected = gm_live_store_query(store, clock, 1, id, NULL, 0, -1);
    assert(selected);
    assert(gm_live_selection_info(selected)[3] == 1);
    const unsigned char *bytes = gm_live_selection_read(selected, 0, 1);
    assert(bytes && driver_get32(bytes, 0) == 1 && driver_get64(bytes, 8 + 56) == longitude);
    gm_live_selection_destroy(selected);
}

static void empty_memory(void) {
    const double *memory = gm_live_store_memory();
    for (unsigned index = 0; index < 10; ++index) assert(memory[index] == 0);
}

static void snapshot(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    unsigned char *bytes = input(store, 0, 2, 100);
    assert(gm_live_store_accept(store, 344) == 0);
    memset(bytes, 0, 344);
    value_is(store, 0, 1, 10);
    value_is(store, 1, 2, 11);
    const double *info = gm_live_store_info(store);
    assert(info[0] == 2 && info[1] == 2 && info[3] == 1 && info[5] == 100);
    GmLiveSelection *selected = gm_live_store_select(store, 0, -1, 0, 0);
    assert(selected && gm_live_selection_info(selected)[3] == 2);
    gm_live_store_destroy(store);
    const unsigned char *out = gm_live_selection_read(selected, 0, 2);
    assert(out && driver_get64(out, 8 + 56) == 10);
    gm_live_selection_destroy(selected);
    empty_memory();
}

static void batch(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    input(store, 0, 2, 100);
    assert(gm_live_store_accept(store, 344) == 0);
    unsigned char *bytes = input(store, 1, 3, 200);
    driver_put64(bytes, 56 + 16, 1);
    driver_put64(bytes, 56 + 56, 30);
    memset(bytes + 200, 0, 144);
    driver_put32(bytes + 200, 0, 144); driver_put32(bytes + 200, 4, 1); driver_put32(bytes + 200, 8, 1);
    driver_put64(bytes + 200, 16, 2); driver_put64(bytes + 200, 24, 200); driver_put32(bytes + 200, 96, 1);
    driver_put64(bytes + 344, 16, 2); driver_put64(bytes + 344, 56, 40);
    assert(gm_live_store_accept(store, 488) == 0);
    value_is(store, 0, 1, 30);
    value_is(store, 1, 2, 40);
    gm_live_store_destroy(store);
    empty_memory();
}

static void invalid(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    input(store, 0, 1, 100);
    assert(gm_live_store_accept(store, 200) == 0);
    unsigned char *bytes = input(store, 1, 2, 200);
    driver_put64(bytes + 56, 56, 30);
    driver_put64(bytes + 200, 64, 91);
    assert(gm_live_store_accept(store, 344) < 0);
    value_is(store, 0, 1, 10);
    assert(gm_live_store_info(store)[5] == 100);
    gm_live_store_destroy(store);
    empty_memory();
}

static void allocation(void) {
    for (unsigned fail = 1; fail < 1000; ++fail) {
        GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
        assert(store);
        input(store, 0, 1, 100);
        assert(gm_live_store_accept(store, 200) == 0);
        GmLiveSelection *baseline = gm_live_store_select(store, 0, 1000, 1, 0);
        assert(baseline); gm_live_selection_destroy(baseline);
        unsigned char *bytes = input(store, 1, 2, 200);
        driver_put64(bytes + 56, 56, 30);
        allocation_index = 0; fail_at = fail;
        int result = gm_live_store_accept(store, 344);
        fail_at = 0;
        if (result == 0) {
            value_is(store, 0, 1, 30);
            gm_live_store_destroy(store);
            empty_memory();
            return;
        }
        assert(result == 1);
        assert(store->cursor->visible->count == 1 && store->dirty_count == 0);
        value_is(store, 0, 1, 10);
        assert(gm_live_store_info(store)[5] == 100);
        assert(gm_live_store_accept(store, 344) == 0);
        value_is(store, 0, 1, 30);
        gm_live_store_destroy(store);
        empty_memory();
    }
    assert(0 && "Allocation fault traversal did not complete");
}

static void dirty(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    input(store, 0, 1000, 0);
    assert(gm_live_store_accept(store, 56 + 1000 * 144) == 0);
    GmLiveSelection *selected = gm_live_store_select(store, 0, 1000, 1, 0);
    assert(selected && gm_live_selection_info(selected)[3] == 1000);
    assert(gm_live_selection_info(selected)[5] == 1 && gm_live_selection_info(selected)[7] == 1000);
    gm_live_selection_destroy(selected);
    unsigned char *bytes = input(store, 1, 1, 1);
    driver_put64(bytes + 56, 16, 7); driver_put64(bytes + 56, 56, 55);
    assert(gm_live_store_accept(store, 200) == 0);
    selected = gm_live_store_select(store, 0, 1000, 1, 0);
    assert(selected && gm_live_selection_info(selected)[3] == 1);
    assert(gm_live_selection_info(selected)[5] == 0 && gm_live_selection_info(selected)[6] == 1);
    assert(gm_live_selection_info(selected)[7] == 1000 && gm_live_selection_info(selected)[15] == 1000);
    gm_live_selection_destroy(selected);
    input(store, 1, 0, 1001);
    assert(gm_live_store_accept(store, 56) == 0);
    selected = gm_live_store_select(store, 0, 1000, 1, 0);
    assert(selected && gm_live_selection_info(selected)[3] == 999);
    assert(gm_live_selection_info(selected)[6] == 999 && gm_live_selection_info(selected)[15] == 1);
    const unsigned char *out = gm_live_selection_read(selected, 0, 1);
    assert(out && driver_get32(out, 12) == 1);
    gm_live_selection_destroy(selected);
    gm_live_store_destroy(store);
    empty_memory();
}

static void deadlines(void) {
    GmLiveStore *store = gm_live_store_create(10, 300000, 0);
    assert(store);
    input(store, 0, 1, 0);
    assert(gm_live_store_accept(store, 200) == 0);
    unsigned char *bytes = input(store, 1, 1, 10);
    memset(bytes + 56, 0, 144);
    driver_put32(bytes + 56, 0, 144); driver_put32(bytes + 56, 4, 1); driver_put32(bytes + 56, 8, 1);
    driver_put64(bytes + 56, 16, 1); driver_put64(bytes + 56, 24, 10); driver_put32(bytes + 56, 96, 1);
    assert(gm_live_store_accept(store, 200) == 0);
    assert(gm_live_store_info(store)[2] == 1);
    input(store, 1, 0, 20);
    assert(gm_live_store_accept(store, 56) == 0);
    assert(gm_live_store_info(store)[2] == 1);
    input(store, 1, 0, 21);
    assert(gm_live_store_accept(store, 56) == 0);
    assert(gm_live_store_info(store)[2] == 0);
    gm_live_store_destroy(store);
    empty_memory();
}

static void timeless(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    unsigned char *bytes = input(store, 0, 1, 100);
    driver_put32(bytes + 56, 96, 64); driver_put32(bytes + 56, 132, 3);
    assert(gm_live_store_accept(store, 200) == 0);
    input(store, 1, 1, 200);
    assert(gm_live_store_accept(store, 200) < 0);
    assert(gm_live_store_info(store)[5] == 100);
    gm_live_store_destroy(store);
    empty_memory();
}

static void sequence(void) {
    GmLiveStore *a = gm_live_store_create(600000, 300000, 0);
    GmLiveStore *b = gm_live_store_create(600000, 300000, 0);
    assert(a && b);
    input(a, 0, 1, 100);
    GmLiveAdmission *pending = gm_live_store_prepare(a, 200);
    assert(pending);
    input(b, 0, 1, 100);
    assert(gm_live_store_accept(b, 200) == 0);
    assert(gm_live_store_commit(pending) == 2);
    assert(gm_live_store_info(a)[3] == 0);
    gm_live_admission_destroy(pending);
    gm_live_store_destroy(a); gm_live_store_destroy(b);
    empty_memory();
}

static void diagnostics(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    unsigned char *bytes = input(store, 1, 2, 100);
    driver_put64(bytes + 200, 56, NAN);
    assert(gm_live_store_accept(store, 344) == -2);
    bytes = input(store, 0, 2, 100);
    driver_put64(bytes + 200, 16, 1);
    assert(gm_live_store_accept(store, 344) == -2);
    input(store, 1, 2, 100);
    bytes = gm_live_store_reserve(store, 368);
    memset(bytes + 344, 0, 24);
    driver_put32(bytes, 8, 352); driver_put32(bytes + 200, 0, 160);
    driver_put32(bytes + 200, 136, 16);
    driver_put32(bytes + 344, 0, 16); driver_put32(bytes + 344, 8, 5);
    assert(gm_live_store_accept(store, 360) == -2);
    input(store, 1, 2, 100);
    bytes = gm_live_store_reserve(store, 352);
    memset(bytes + 344, 0, 8);
    driver_put32(bytes, 8, 344); driver_put32(bytes + 200, 0, 152);
    driver_put32(bytes + 200, 8, 2); driver_put32(bytes + 200, 12, 1);
    driver_put64(bytes + 200, 16, 0); bytes[344] = 0x80;
    assert(gm_live_store_accept(store, 352) == -2);
    gm_live_store_destroy(store);
    empty_memory();
}

static void selection_allocation(void) {
    for (unsigned fail = 1; fail < 1000; ++fail) {
        GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
        assert(store);
        input(store, 0, 16, 0);
        assert(gm_live_store_accept(store, 56 + 16 * 144) == 0);
        GmLiveSelection *baseline = gm_live_store_select(store, 0, 1000, 1, 0);
        assert(baseline); gm_live_selection_destroy(baseline);
        unsigned char *bytes = input(store, 1, 2, 1);
        driver_put64(bytes + 56, 16, 17); driver_put64(bytes + 200, 16, 18);
        assert(gm_live_store_accept(store, 344) == 0);
        double before = gm_live_store_info(store)[9];
        allocation_index = 0; fail_at = fail;
        GmLiveSelection *selection = gm_live_store_select(store, 0, 1000, 1, 0);
        fail_at = 0;
        int complete = selection != NULL;
        if (!selection) {
            assert(gm_live_store_error(store) == 1);
            assert(store->cursor->visible->count == 16 && store->dirty_count == 2);
            assert(gm_live_store_info(store)[9] == before);
            selection = gm_live_store_select(store, 0, 1000, 1, 0);
        }
        assert(selection && gm_live_selection_info(selection)[3] == 2);
        assert(gm_live_selection_info(selection)[15] == 18);
        gm_live_selection_destroy(selection); gm_live_store_destroy(store); empty_memory();
        if (complete) return;
    }
    assert(0);
}

static void canonical(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    GmLiveSelection *first = NULL;
    assert(store);
    for (unsigned index = 0; index < 200; ++index) {
        input(store, 0, 1, index);
        unsigned char *bytes = gm_live_store_reserve(store, 208);
        driver_put32(bytes, 8, 200); driver_put32(bytes + 56, 0, 152);
        driver_put32(bytes + 56, 8, 2); driver_put32(bytes + 56, 12, 8); driver_put64(bytes + 56, 16, 0);
        char name[9]; snprintf(name, sizeof(name), "%08u", index); memcpy(bytes + 200, name, 8);
        assert(gm_live_store_accept(store, 208) == 0);
        if (!index) { first = gm_live_store_select(store, 0, -1, 0, 0); assert(first); }
        assert(gm_live_store_memory()[4] == (index ? 2 : 1));
    }
    gm_live_store_destroy(store);
    assert(gm_live_store_memory()[0] == 0 && gm_live_store_memory()[4] == 1);
    const unsigned char *out = gm_live_selection_read(first, 0, 1);
    assert(out && !memcmp(out + 8 + 192, "00000000", 8));
    gm_live_selection_destroy(first); empty_memory();
}

static void limits(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    live_sequence = LIVE_SAFE - 1;
    input(store, 0, 1, 100);
    assert(gm_live_store_accept(store, 200) == 0);
    GmLiveSelection *selection = gm_live_store_select(store, 0, -1, 0, 0);
    assert(selection);
    const unsigned char *out = gm_live_selection_read(selection, 0, 1);
    assert(out && driver_get64(out, 8 + 160) == (double)LIVE_SAFE);
    gm_live_selection_destroy(selection);
    input(store, 1, 0, 200);
    assert(gm_live_store_accept(store, 56) == 2 && gm_live_store_info(store)[5] == 100);
    LiveObservation *value = store->views[0]->first->observation;
    uint32_t references = value->references; value->references = UINT32_MAX;
    assert(!gm_live_store_select(store, 0, -1, 0, 0) && gm_live_store_error(store) == 2);
    value->references = references;
    gm_live_store_destroy(store); empty_memory();
}

static void capacity_ids(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    input(store, 0, GM_LIVE_MAX_SUBJECTS, 0);
    assert(gm_live_store_accept(store, 56 + GM_LIVE_MAX_SUBJECTS * 144) == 0);
    assert(gm_live_store_info(store)[0] == GM_LIVE_MAX_SUBJECTS);
    unsigned char *bytes = input(store, 1, 1, 1);
    driver_put64(bytes + 56, 16, GM_LIVE_MAX_SUBJECTS + 1);
    assert(gm_live_store_accept(store, 200) == 1);
    assert(gm_live_store_info(store)[0] == GM_LIVE_MAX_SUBJECTS && gm_live_store_info(store)[5] == 0);
    memset(bytes + 56, 0, 144);
    driver_put32(bytes + 56, 0, 144); driver_put32(bytes + 56, 4, 1); driver_put32(bytes + 56, 8, 1);
    driver_put64(bytes + 56, 16, GM_LIVE_MAX_SUBJECTS + 1); driver_put64(bytes + 56, 24, 1); driver_put32(bytes + 56, 96, 1);
    assert(gm_live_store_accept(store, 200) == 1);
    assert(gm_live_store_info(store)[2] == 0 && gm_live_store_info(store)[5] == 0);
    gm_live_store_destroy(store); empty_memory();

    store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    uint32_t count = GM_LIVE_MAX_SUBJECTS + 1;
    bytes = input(store, 1, count, 100);
    for (uint32_t index = 0; index < count; ++index) driver_put64(bytes + 56 + index * 144, 16, 1);
    assert(gm_live_store_accept(store, 56 + count * 144) == 0);
    assert(gm_live_store_info(store)[0] == 1 && gm_live_store_info(store)[1] == 1);
    value_is(store, 0, 1, count + 9);
    gm_live_store_destroy(store); empty_memory();
}

static uint32_t large_attribute(GmLiveStore *store, int batch, uint32_t length, double time) {
    input(store, batch, 1, time);
    uint32_t attributes = (17 + length + 7) & ~7u;
    unsigned char *bytes = gm_live_store_reserve(store, 200 + attributes);
    assert(bytes);
    memset(bytes + 200, 0, attributes);
    driver_put32(bytes, 8, 192 + attributes); driver_put32(bytes + 56, 0, 144 + attributes);
    driver_put32(bytes + 56, 136, attributes);
    driver_put32(bytes + 200, 0, attributes); driver_put32(bytes + 200, 4, 1);
    driver_put32(bytes + 200, 8, 4); driver_put32(bytes + 200, 12, length);
    bytes[216] = 'x'; memset(bytes + 217, 'a', length);
    return 200 + attributes;
}

static void capacity_bytes(void) {
    /* JSON([1,10,0,0,[["x",""]],null,null,null]) is 36 bytes. A fresh
     * incremental view starts at 2 and adds raw JSON plus its comma charge. */
    uint32_t length = GM_LIVE_MEMBERSHIP_MAX_BYTES - 3 - 36;
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    uint32_t size = large_attribute(store, 1, length, 0);
    assert(gm_live_store_accept(store, size) == 0);
    assert(store->views[0]->bytes == GM_LIVE_MEMBERSHIP_MAX_BYTES);
    uint64_t sequence = live_sequence;
    double logical = gm_live_store_info(store)[9];
    size = large_attribute(store, 1, length + 1, 100);
    assert(gm_live_store_accept(store, size) == 1);
    assert(live_sequence == sequence && gm_live_store_info(store)[5] == 0 && gm_live_store_info(store)[9] == logical);
    /* A complete snapshot has no incremental 32 MiB membership ceiling. */
    size = large_attribute(store, 0, length + 100, 200);
    assert(gm_live_store_accept(store, size) == 0);
    assert(store->views[0]->bytes > GM_LIVE_MEMBERSHIP_MAX_BYTES);
    gm_live_store_destroy(store); empty_memory();
}

static void signed_zero(void) {
    GmLiveStore *store = gm_live_store_create(600000, 300000, 0);
    assert(store);
    unsigned char *bytes = input(store, 0, 1, 100);
    driver_put64(bytes + 56, 16, -0.0);
    driver_put32(bytes + 56, 100, 1); driver_put64(bytes + 56, 88, -0.0);
    assert(gm_live_store_accept(store, 200) == 0);
    GmLiveSelection *original = gm_live_store_query(store, 0, 1, 0, NULL, 0, -1);
    assert(original && gm_live_selection_info(original)[3] == 1);
    const unsigned char *out = gm_live_selection_read(original, 0, 1);
    assert(out && signbit(driver_get64(out, 8 + 16)) && signbit(driver_get64(out, 8 + 88)));
    assert(driver_get32(out, 8 + 96) == 1);
    bytes = input(store, 1, 1, 200);
    driver_put64(bytes + 56, 16, 0); driver_put32(bytes + 56, 100, 1); driver_put64(bytes + 56, 88, 0);
    assert(gm_live_store_accept(store, 200) == 0);
    assert(gm_live_store_info(store)[0] == 1 && gm_live_store_info(store)[1] == 1);
    assert(gm_live_store_memory()[4] == 1);
    GmLiveSelection *current = gm_live_store_query(store, 1, 1, -0.0, NULL, 0, -1);
    assert(current && gm_live_selection_info(current)[3] == 1);
    out = gm_live_selection_read(current, 0, 1);
    assert(out && !signbit(driver_get64(out, 8 + 16)) && !signbit(driver_get64(out, 8 + 88)));
    gm_live_selection_destroy(current);
    bytes = input(store, 1, 1, 300);
    driver_put64(bytes + 56, 16, -0.0); driver_put32(bytes + 56, 100, 1);
    assert(gm_live_store_accept(store, 200) == 0);
    current = gm_live_store_query(store, 0, 1, 0, NULL, 0, -1);
    assert(current);
    out = gm_live_selection_read(current, 0, 1);
    assert(out && signbit(driver_get64(out, 8 + 16)) && !signbit(driver_get64(out, 8 + 88)));
    gm_live_selection_destroy(current);
    gm_live_store_destroy(store);
    out = gm_live_selection_read(original, 0, 1);
    assert(out && signbit(driver_get64(out, 8 + 16)) && signbit(driver_get64(out, 8 + 88)));
    gm_live_selection_destroy(original); empty_memory();
}

static void controls(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    input(store, 0, 1, 100);
    assert(gm_live_store_accept(store, 200) == 0);
    GmLiveSelection *kept = gm_live_store_select(store, 0, -1, 1, 0);
    assert(kept && gm_live_selection_info(kept)[12] == 1);
    double before[12], memory[10];
    memcpy(before, gm_live_store_info(store), sizeof(before));
    memcpy(memory, gm_live_store_memory(), sizeof(memory));
    uint64_t sequence = live_sequence;
    GmLiveAdmission *candidate = gm_live_store_begin(store);
    assert(candidate);
    assert(gm_live_admission_policy(candidate, 1, 1) == 0);
    assert(gm_live_admission_gap(candidate) == 0);
    assert(gm_live_admission_continuity(candidate, 1, 2) == 0);
    assert(!memcmp(before, gm_live_store_info(store), sizeof(before)));
    gm_live_admission_destroy(candidate);
    assert(!memcmp(before, gm_live_store_info(store), sizeof(before)));
    assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)));
    assert(live_sequence == sequence && store->retention == 100 && store->valid_time == 0);

    candidate = gm_live_store_begin(store);
    assert(candidate && gm_live_admission_resume(candidate, 2, 2) == 0);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_store_commit(candidate) == 0 && allocation_index == 0);
    fail_at = 0;
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[6] == 0 && gm_live_store_info(store)[10] == 2);
    assert(store->cursor && gm_live_store_info(store)[9] == before[9]);
    GmLiveSelection *resumed = gm_live_store_select(store, 0, -1, 0, 0);
    assert(resumed && gm_live_selection_info(resumed)[12] == 0 && gm_live_selection_info(resumed)[13] == 1);
    assert(gm_live_selection_info(kept)[12] == 1);
    gm_live_selection_destroy(resumed);
    input(store, 0, 1, 1);
    assert(gm_live_store_accept(store, 200) == 0);
    resumed = gm_live_store_select(store, 1, -1, 0, 0);
    assert(resumed && gm_live_selection_info(resumed)[0] == 1 && gm_live_selection_info(resumed)[13] == 2);
    assert(gm_live_selection_info(resumed)[12] == 1);
    gm_live_selection_destroy(resumed);

    candidate = gm_live_store_begin(store);
    assert(candidate && gm_live_admission_reset(candidate, 3, 3) == 0);
    assert(gm_live_store_info(store)[0] == 1);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[0] == 0 && gm_live_store_info(store)[1] == 0);
    assert(gm_live_store_info(store)[9] == 0 && gm_live_store_info(store)[10] == 3);
    assert(!store->cursor && !store->deleted);
    resumed = gm_live_store_select(store, 0, -1, 1, 0);
    assert(resumed && gm_live_selection_info(resumed)[2] == 2 && gm_live_selection_info(resumed)[13] == 3);
    gm_live_selection_destroy(resumed);
    gm_live_store_destroy(store);
    assert(gm_live_selection_read(kept, 0, 1));
    gm_live_selection_destroy(kept); empty_memory();
}

static void staged_controls(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    input(store, 0, 1, 100);
    assert(gm_live_store_accept(store, 200) == 0);
    unsigned char *bytes = input(store, 0, 1, 50);
    driver_put64(bytes, 32, 200);
    GmLiveAdmission *candidate = gm_live_store_parse(store, 200);
    assert(candidate);
    GmLiveAdmissionState state;
    gm_live_admission_state(candidate, &state);
    assert(state.has_received && state.last_received == 100 && !state.uncertain);
    assert(gm_live_admission_policy(candidate, 1, 1) == 0);
    assert(gm_live_admission_stage(candidate, 1, 1) == 0);
    gm_live_admission_state(candidate, &state);
    assert(state.uncertain && state.last_received == 50 && state.reliable_received == 100 && !state.future);
    assert(gm_live_admission_gap(candidate) == 0);
    assert(gm_live_admission_continuity(candidate, 1, 2) == 0);
    assert(gm_live_store_info(store)[7] == 0 && store->valid_time == 0);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[7] == 1 && store->valid_time == 1 && store->retention == 1);
    GmLiveSelection *selected = gm_live_store_select(store, 1, -1, 0, 0);
    assert(selected && gm_live_selection_info(selected)[0] == 200 && gm_live_selection_info(selected)[12] == 0);
    gm_live_selection_destroy(selected);
    input(store, 0, 1, 60);
    assert(gm_live_store_accept(store, 200) == 0);
    selected = gm_live_store_select(store, 0, -1, 0, 0);
    assert(selected && gm_live_selection_info(selected)[12] == 1);
    gm_live_selection_destroy(selected);
    candidate = gm_live_store_begin(store);
    assert(candidate && gm_live_admission_clear(candidate) == 0);
    assert(gm_live_store_info(store)[0] == 1);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[7] == 1 && gm_live_store_info(store)[6] == 1 && gm_live_store_info(store)[5] == 60);
    assert(gm_live_store_info(store)[9] == 0 && gm_live_store_info(store)[10] == 1);
    gm_live_store_destroy(store); empty_memory();
}

static void snapshot_continuity(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    input(store, 0, 2, 100);
    assert(gm_live_store_accept(store, 344) == 0);
    uint64_t birth = live_sequence;
    GmLiveAdmission *candidate = gm_live_store_begin(store);
    assert(candidate && gm_live_admission_gap(candidate) == 0);
    assert(gm_live_admission_continuity(candidate, 1, 2) == 0 && gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    unsigned char *bytes = input(store, 1, 1, 110);
    driver_put64(bytes + 56, 16, 2);
    assert(gm_live_store_accept(store, 200) == 0);
    uint64_t updated = live_sequence;
    input(store, 0, 2, 120);
    assert(gm_live_store_accept(store, 344) == 0);
    for (int clock = 0; clock < 2; ++clock) {
        GmLiveSelection *selected = gm_live_store_select(store, clock, -1, 0, 0);
        assert(selected && gm_live_selection_info(selected)[3] == 2);
        const unsigned char *out = gm_live_selection_read(selected, 0, 2);
        assert(out && driver_get64(out, 8 + 160) == (double)birth);
        assert(driver_get64(out, 8 + 192 + 160) == (double)updated);
        gm_live_selection_destroy(selected);
    }
    gm_live_store_destroy(store); empty_memory();
}

static void skipped_admission(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0);
    assert(store);
    input(store, 0, 1, 100);
    assert(gm_live_store_accept(store, 200) == 0);
    GmLiveSelection *selected = gm_live_store_select(store, 0, -1, 1, 0);
    assert(selected); gm_live_selection_destroy(selected);
    uint64_t sequence_before = live_sequence, revision_before = store->revision;
    unsigned char *bytes = input(store, 0, 1, 1);
    driver_put64(bytes + 56, 56, 90);
    GmLiveAdmission *candidate = gm_live_store_parse(store, 200);
    assert(candidate);
    GmLiveReceiptInfo info;
    gm_live_receipt_info(gm_live_admission_receipt(candidate, 0), &info);
    assert(info.sequence == 0 && info.received == 1 && info.count == 1);
    GmLiveReceiptRow row;
    assert(gm_live_receipt_row(gm_live_admission_receipt(candidate, 0), 0, &row));
    assert(row.observation && row.sequence == 0);
    allocation_index = 0; fail_at = 1;
    assert(gm_live_admission_skip(candidate) == 0 && allocation_index == 0);
    assert(gm_live_store_commit(candidate) == 0 && allocation_index == 0);
    fail_at = 0;
    gm_live_admission_destroy(candidate);
    assert(live_sequence == sequence_before && store->revision == revision_before);
    assert(store->last_received == 100 && !store->uncertain && !store->future);
    value_is(store, 0, 1, 10); value_is(store, 1, 1, 10);
    selected = gm_live_store_select(store, 0, -1, 1, 0);
    assert(selected && gm_live_selection_info(selected)[2] == 0 && gm_live_selection_info(selected)[3] == 0);
    gm_live_selection_destroy(selected);

    unsigned char receipts[3 * 192];
    for (uint32_t index = 0; index < 3; ++index) {
        bytes = input(store, 0, 1, index == 1 ? 110 : 0);
        driver_put64(bytes + 56, 56, 20 + index);
        memcpy(receipts + index * 192, bytes + 8, 192);
    }
    bytes = gm_live_store_reserve(store, sizeof(receipts) + 8); assert(bytes);
    memset(bytes, 0, 8); driver_put32(bytes, 0, 3); memcpy(bytes + 8, receipts, sizeof(receipts));
    candidate = gm_live_store_parse(store, sizeof(receipts) + 8); assert(candidate);
    assert(gm_live_admission_skip(candidate) == 0);
    assert(gm_live_admission_stage(candidate, 1, 1) == 0);
    assert(gm_live_admission_skip(candidate) == 0);
    assert(gm_live_admission_skip(candidate) == 2);
    assert(gm_live_store_commit(candidate) == 0);
    assert(gm_live_admission_skip(candidate) == 2);
    gm_live_admission_destroy(candidate);
    assert(live_sequence == sequence_before + 1 && store->revision == revision_before + 1);
    assert(store->last_received == 110 && !store->uncertain);
    value_is(store, 0, 1, 21); value_is(store, 1, 1, 21);

    live_sequence = LIVE_SAFE; store->revision = LIVE_SAFE;
    bytes = input(store, 0, 1, 0);
    candidate = gm_live_store_parse(store, 200); assert(candidate);
    assert(gm_live_admission_skip(candidate) == 0);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    assert(live_sequence == LIVE_SAFE && store->revision == LIVE_SAFE);
    driver_put64(bytes + 56, 64, 91);
    assert(!gm_live_store_parse(store, 200) && gm_live_store_error(store) == -1);
    input(store, 0, 1, 120);
    candidate = gm_live_store_parse(store, 200); assert(candidate);
    assert(gm_live_admission_stage(candidate, 1, 1) == 2);
    gm_live_admission_destroy(candidate);
    assert(store->last_received == 110);
    gm_live_store_destroy(store); empty_memory();
}


static void reconstructed_event(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    input(store, 0, 2, 100); assert(gm_live_store_accept(store, 344) == 0);
    GmLiveSelection *selected = gm_live_store_select(store, 1, 5, 1, 0); assert(selected);
    gm_live_selection_destroy(selected);
    uint64_t revision = store->revision;
    unsigned char *bytes = input(store, 1, 1, 110); driver_put64(bytes + 56, 24, 50); driver_put64(bytes, 32, 50);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 200); assert(candidate);
    GmLiveKey *ids[2] = {NULL, NULL};
    assert(gm_live_admission_ids(candidate, 1, NULL, 0) == 2);
    assert(gm_live_admission_ids(candidate, 1, ids, 1) == 2 && !ids[0]);
    assert(gm_live_admission_ids(candidate, 1, ids, 2) == 2);
    GmLivePointState first, second;
    gm_live_admission_point_state(candidate, 1, ids[0], &first);
    gm_live_admission_point_state(candidate, 1, ids[1], &second);
    assert(first.present && first.observation && first.receipt.event == 100 && first.receipt.sequence == 1);
    first.lifetime = 7;
    second.observation = NULL; second.lifetime = 0;
    assert(gm_live_admission_event_point(candidate, ids[0], &first) == 0);
    assert(gm_live_admission_event_point(candidate, ids[1], &second) == 0);
    assert(gm_live_admission_gap(candidate) == 0);
    assert(gm_live_admission_event_coverage(candidate, 1, 100) == 0);
    assert(gm_live_store_commit(candidate) == 2 && store->revision == revision);
    assert(gm_live_store_info(store)[1] == 2 && gm_live_store_info(store)[2] == 0);
    assert(gm_live_admission_finalize(candidate) == 0);
    fail_at = 1; allocation_index = 0;
    assert(gm_live_store_commit(candidate) == 0 && allocation_index == 0); fail_at = 0;
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[1] == 1 && gm_live_store_info(store)[2] == 1);
    selected = gm_live_store_select(store, 1, 5, 1, 0);
    assert(selected && gm_live_selection_info(selected)[2] == 0 && gm_live_selection_info(selected)[3] == 2);
    assert(gm_live_selection_info(selected)[12] == 1);
    const unsigned char *out = gm_live_selection_read(selected, 0, 2); assert(out);
    assert(driver_get64(out, 8 + 160) == 7);
    gm_live_selection_destroy(selected);
    value_is(store, 0, 2, 11);
    input(store, 1, 0, 201); assert(gm_live_store_accept(store, 56) == 0);
    assert(gm_live_store_info(store)[2] == 0);
    gm_live_store_destroy(store); empty_memory();
}


static void reconstructed_collection(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    input(store, 0, 2, 100); assert(gm_live_store_accept(store, 344) == 0);
    unsigned char receipts[2 * 336];
    for (uint32_t index = 0; index < 2; ++index) {
        unsigned char *raw = input(store, 0, 2, 110 + index * 40);
        driver_put64(raw, 32, index ? 150 : 50);
        memcpy(receipts + index * 336, raw + 8, 336);
    }
    unsigned char *raw = gm_live_store_reserve(store, sizeof(receipts) + 8); assert(raw);
    memset(raw, 0, 8); driver_put32(raw, 0, 2); memcpy(raw + 8, receipts, sizeof(receipts));
    GmLiveAdmission *candidate = gm_live_store_parse(store, sizeof(receipts) + 8); assert(candidate);
    assert(gm_live_admission_stage(candidate, 1, 1) == 0);
    GmLiveKey *ids[2]; assert(gm_live_admission_ids(candidate, 1, ids, 2) == 2);
    GmLivePointState first, second;
    gm_live_admission_point_state(candidate, 1, ids[0], &first);
    gm_live_admission_point_state(candidate, 1, ids[1], &second);
    first.lifetime = 2; second.observation = NULL; second.lifetime = 0;
    assert(gm_live_admission_event_point(candidate, ids[0], &first) == 0);
    assert(gm_live_admission_event_point(candidate, ids[1], &second) == 0);
    assert(gm_live_admission_stage(candidate, 1, 1) == 0);
    assert(gm_live_admission_finalize(candidate) == 0);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    GmLiveSelection *selected = gm_live_store_select(store, 1, -1, 0, 0); assert(selected);
    const unsigned char *out = gm_live_selection_read(selected, 0, 2); assert(out);
    assert(driver_get64(out, 8 + 160) == 2 && driver_get64(out, 8 + 192 + 160) == 3);
    assert(gm_live_store_info(store)[2] == 0);
    gm_live_selection_destroy(selected); gm_live_store_destroy(store); empty_memory();
}


static void reconstructed_without_event(void) {
    GmLiveStore *store = gm_live_store_create(100, 10, 0); assert(store);
    unsigned char *raw = input(store, 0, 1, 100); driver_put32(raw, 20, 0);
    assert(gm_live_store_accept(store, 200) == 0);
    raw = input(store, 1, 0, 110); driver_put32(raw, 20, 0);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 56); assert(candidate);
    GmLiveKey *id = gm_live_store_identity(store, 1, 1, NULL, 0); assert(id);
    GmLivePointState value; gm_live_admission_point_state(candidate, 0, id, &value);
    assert(gm_live_admission_event_point(candidate, id, &value) == -1);
    assert(gm_live_admission_event_coverage(candidate, 1, 100) == -1);
    assert(gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    assert(gm_live_store_info(store)[4] == 0);
    gm_live_store_destroy(store); empty_memory();
}


static void display_lifetime(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    input(store, 0, 2, 100); assert(gm_live_store_accept(store, 344) == 0);
    GmLiveKey *id = gm_live_store_identity(store, 1, 1, NULL, 0); assert(id);
    unsigned char *raw = input(store, 0, 0, 110); driver_put64(raw, 32, 50);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 56); assert(candidate);
    assert(gm_live_admission_event_lifetime(candidate, id, 2) == 0);
    GmLivePointState native, latest;
    gm_live_admission_point_state(candidate, 1, id, &native);
    gm_live_admission_latest_point_state(candidate, 1, id, &latest);
    assert(native.lifetime == 1 && latest.lifetime == 2);
    assert(gm_live_admission_finalize(candidate) == 0 && gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    GmLiveSelection *selected = gm_live_store_select(store, 1, -1, 0, 0); assert(selected);
    const unsigned char *out = gm_live_selection_read(selected, 0, 2); assert(out && driver_get64(out, 8 + 160) == 2);
    gm_live_selection_destroy(selected);
    raw = input(store, 1, 1, 120); driver_put64(raw + 56, 16, 2); driver_put64(raw + 56, 24, 30); driver_put64(raw, 32, 30);
    assert(gm_live_store_accept(store, 200) == 0);
    selected = gm_live_store_select(store, 1, -1, 0, 0); assert(selected);
    out = gm_live_selection_read(selected, 0, 2); assert(out && driver_get64(out, 8 + 160) == 1);
    gm_live_selection_destroy(selected);
    raw = input(store, 0, 0, 130); driver_put64(raw, 32, 50);
    candidate = gm_live_store_prepare(store, 56); assert(candidate);
    assert(gm_live_admission_event_lifetime(candidate, id, 4) == 0);
    assert(gm_live_admission_finalize(candidate) == 0 && gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    input(store, 0, 2, 140); assert(gm_live_store_accept(store, 344) == 0);
    selected = gm_live_store_select(store, 1, -1, 0, 0); assert(selected);
    out = gm_live_selection_read(selected, 0, 2); assert(out && driver_get64(out, 8 + 160) == 4);
    gm_live_selection_destroy(selected);
    input(store, 1, 0, 150); assert(gm_live_store_accept(store, 56) == 0);
    selected = gm_live_store_select(store, 1, -1, 0, 0); assert(selected);
    out = gm_live_selection_read(selected, 0, 2); assert(out && driver_get64(out, 8 + 160) == 4);
    gm_live_selection_destroy(selected); gm_live_store_destroy(store); empty_memory();
}

static void reconstructed_boundary(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    input(store, 0, 2, 100); assert(gm_live_store_accept(store, 344) == 0);
    unsigned char *raw = input(store, 1, 1, 200); driver_put64(raw + 56, 16, 2);
    assert(gm_live_store_accept(store, 200) == 0);
    raw = input(store, 1, 1, 210); driver_put64(raw + 56, 24, 50); driver_put64(raw, 32, 50);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 200); assert(candidate);
    assert(gm_live_admission_event_coverage(candidate, 1, 150) == 0);
    assert(gm_live_admission_finalize(candidate) == 0 && gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    raw = input(store, 1, 1, 220); driver_put64(raw + 56, 24, 140); driver_put64(raw, 32, 140);
    driver_put64(raw + 56, 56, 99);
    assert(gm_live_store_accept(store, 200) == 0);
    value_is(store, 1, 1, 10);
    gm_live_store_destroy(store); empty_memory();
}

static void reconstructed_order_limit(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    input(store, 0, 1, 100); assert(gm_live_store_accept(store, 200) == 0);
    store->views[1]->next_order = UINT64_MAX;
    unsigned char *raw = input(store, 0, 0, 110); driver_put64(raw, 32, 50);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 56); assert(candidate);
    GmLiveKey *id = gm_live_store_identity(store, 1, 1, NULL, 0); assert(id);
    GmLivePointState before, after; gm_live_admission_point_state(candidate, 1, id, &before);
    after = before; after.lifetime = 2;
    assert(gm_live_admission_event_point(candidate, id, &after) == 2);
    gm_live_admission_point_state(candidate, 1, id, &after);
    assert(after.lifetime == before.lifetime && after.observation == before.observation);
    gm_live_admission_destroy(candidate);
    uint64_t revision = store->revision, sequence = live_sequence;
    for (int deleted = 0; deleted < 2; ++deleted) {
        raw = input(store, 1, 1, 120);
        if (deleted) { driver_put32(raw + 56, 4, 1); memset(raw + 56 + 32, 0, 112); driver_put32(raw + 56, 96, 1); }
        else driver_put64(raw + 56, 16, 2);
        assert(gm_live_store_accept(store, 200) == 2);
        assert(store->revision == revision && live_sequence == sequence);
        value_is(store, 1, 1, 10);
    }
    gm_live_store_destroy(store); empty_memory();
}

static void selection_rows(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    const unsigned char text_id[] = {'A', 0, 0xe7, 0x8c, 0xab};
    uint32_t lengths[] = {176, 152, 152, 144};
    unsigned char *input_bytes = gm_live_store_reserve(store, 680); assert(input_bytes);
    memset(input_bytes, 0, 680);
    driver_put32(input_bytes, 0, 1); driver_put32(input_bytes, 8, 672);
    driver_put32(input_bytes, 16, 4); driver_put32(input_bytes, 20, 7);
    driver_put64(input_bytes, 24, 100); driver_put64(input_bytes, 32, 80); driver_put64(input_bytes, 40, 90);
    uint32_t at = 56;
    for (uint32_t index = 0; index < 4; ++index) {
        unsigned char *row = input_bytes + at;
        driver_put32(row, 0, lengths[index]); driver_put32(row, 8, index ? 2 : 1);
        if (!index) {
            driver_put64(row, 16, -0.0);
            driver_put64(row, 32, -0.0); driver_put64(row, 40, 200); driver_put64(row, 48, -0.0);
            for (uint32_t axis = 0; axis < 3; ++axis) driver_put64(row, 56 + axis * 8, -0.0);
            driver_put64(row, 88, -0.0); driver_put32(row, 96, 2 | 4 | 8 | 64); driver_put32(row, 100, 1);
            driver_put32(row, 136, 32);
            driver_put32(row, 144, 32); driver_put32(row, 148, 1); driver_put32(row, 152, 3); driver_put32(row, 156, 8);
            row[160] = 'z'; driver_put64(row, 161, -0.0);
        } else if (index < 3) {
            uint32_t length = index == 1 ? 1 : sizeof(text_id);
            driver_put32(row, 12, length);
            memcpy(row + 144, index == 1 ? (const unsigned char *)"0" : text_id, length);
        }
        at += lengths[index];
    }
    assert(at == 680 && gm_live_store_accept(store, at) == 0);
    GmLiveSelection *raw = gm_live_store_select(store, 1, -1, 0, 0); assert(raw);
    assert(gm_live_selection_count(raw) == 4 && gm_live_selection_count(NULL) == 0);
    GmLiveSelectionRow row;
    assert(gm_live_selection_row(raw, 0, &row));
    assert(row.id.type == 1 && row.id.number == 0 && !signbit(row.id.number));
    assert(row.id.length == 0 && !row.id.text);
    assert(row.state.present == 1 && row.state.observation && row.state.normalized == 0);
    assert(row.state.lifetime == 1 && signbit(row.age_basis));
    assert(row.state.receipt.sequence == 1 && row.state.receipt.generation == 1 && row.state.receipt.segment == 1);
    assert(row.state.receipt.received == 100 && row.state.receipt.event == 80 && row.state.receipt.issued == 90);
    assert(row.state.receipt.flags == 7 && row.state.receipt.arrival == 1 && row.state.receipt.event_eligible == 1);
    assert(!row.state.receipt.full_bytes && !row.state.receipt.operation_bytes && !row.state.receipt.previous_arrival);
    assert(!row.state.receipt.kind && !row.state.receipt.count);
    GmLiveObservation *original = row.state.observation;
    GmLiveObservationDetails details;
    assert(gm_live_observation_details(original, &details));
    assert(signbit(details.id.number) && signbit(details.segment.number));
    assert(signbit(details.observed) && signbit(details.metadata.issued_time));
    for (uint32_t axis = 0; axis < 3; ++axis) assert(signbit(details.position[axis]));
    assert(details.attributes && details.attributes->immutable && signbit(driver_get64(details.attributes->data, 17)));
    assert(gm_live_selection_row(raw, 1, &row) && row.id.type == 2 && row.id.length == 1 && row.id.text[0] == '0');
    assert(gm_live_selection_row(raw, 2, &row) && row.id.type == 2 && row.id.length == sizeof(text_id));
    assert(!memcmp(row.id.text, text_id, sizeof(text_id)));
    assert(gm_live_selection_row(raw, 3, &row) && row.id.type == 2 && row.id.length == 0);

    input(store, 1, 0, 110);
    GmLiveAdmission *candidate = gm_live_store_prepare(store, 56); assert(candidate);
    GmLiveKey *id = gm_live_store_identity(store, 1, 0, NULL, 0); assert(id);
    GmLivePointState updated;
    gm_live_admission_point_state(candidate, 1, id, &updated);
    updated.normalized = 1; updated.lifetime = LIVE_SAFE;
    assert(gm_live_admission_event_point(candidate, id, &updated) == 0);
    assert(gm_live_admission_finalize(candidate) == 0 && gm_live_store_commit(candidate) == 0);
    gm_live_admission_destroy(candidate);
    GmLiveSelection *normalized = gm_live_store_query(store, 1, 1, 0, NULL, 0, -1); assert(normalized);
    assert(gm_live_selection_row(normalized, 0, &row) && row.state.normalized == 1);
    assert(row.state.lifetime == LIVE_SAFE && row.state.observation == original && signbit(row.age_basis));
    assert(gm_live_selection_row(raw, 0, &row) && row.state.normalized == 0 && row.state.lifetime == 1);
    gm_live_store_destroy(store);

    /* Borrowed access neither acquires references nor allocates serialized output,
     * even when every relevant reference counter has reached its upper bound. */
    uint32_t key_references = id->references, observation_references = original->references;
    uint32_t attribute_references = details.attributes->references;
    id->references = original->references = details.attributes->references = UINT32_MAX;
    double memory[10], work[8];
    memcpy(memory, gm_live_store_memory(), sizeof(memory));
    memcpy(work, gm_live_store_observe(1), sizeof(work));
    fail_at = 1; allocation_index = 0;
    for (unsigned repeat = 0; repeat < 100; ++repeat) {
        assert(gm_live_selection_count(raw) == 4 && gm_live_selection_count(normalized) == 1);
        assert(gm_live_selection_row(normalized, 0, &row) && row.state.observation == original && row.state.normalized == 1);
        assert(gm_live_selection_row(raw, 2, &row) && !memcmp(row.id.text, text_id, sizeof(text_id)));
    }
    assert(allocation_index == 0); fail_at = 0;
    assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)));
    assert(!memcmp(work, gm_live_store_observe(0), sizeof(work)));
    assert(id->references == UINT32_MAX && original->references == UINT32_MAX && details.attributes->references == UINT32_MAX);
    assert(!raw->output && !normalized->output && !raw->output_capacity && !normalized->output_capacity);
    assert(gm_live_observation_details(original, &details) && signbit(details.position[0]));
    assert(signbit(driver_get64(details.attributes->data, 17)));
    id->references = key_references; original->references = observation_references;
    details.attributes->references = attribute_references;
    gm_live_selection_destroy(raw); gm_live_selection_destroy(normalized); empty_memory();
}

static void selection_changes(void) {
    GmLiveStore *store = gm_live_store_create(1000, 10, 0); assert(store);
    input(store, 0, 2, 100); assert(gm_live_store_accept(store, 344) == 0);
    GmLiveSelection *initial = gm_live_store_select(store, 0, 10, 1, 0); assert(initial);
    assert(gm_live_selection_count(initial) == 2);
    unsigned char *bytes = input(store, 1, 2, 105);
    memset(bytes + 56 + 32, 0, 112); driver_put32(bytes + 56, 4, 1); driver_put32(bytes + 56, 96, 1);
    GmLiveSelectionRow row;
    assert(gm_live_store_accept(store, 344) == 0);
    GmLiveSelection *changed = gm_live_store_select(store, 0, 10, 1, 0); assert(changed);
    assert(gm_live_selection_count(changed) == 2);
    unsigned deletes = 0, updates = 0;
    for (uint32_t index = 0; index < gm_live_selection_count(changed); ++index) {
        assert(gm_live_selection_row(changed, index, &row));
        assert(row.state.present == 1 && row.id.type == 1);
        if (!row.state.observation) {
            ++deletes; assert(row.id.number == 1 && row.state.lifetime == 0 && row.age_basis == 0);
            GmLiveReceiptInfo absent = {0};
            assert(!memcmp(&row.state.receipt, &absent, sizeof(absent)) && !row.state.normalized);
        } else {
            ++updates; assert(row.id.number == 2 && row.state.receipt.received == 105 && row.age_basis == 105);
        }
    }
    assert(deletes == 1 && updates == 1);
    GmLiveSelection *missing = gm_live_store_query(store, 0, 1, 1, NULL, 0, -1); assert(missing);
    assert(gm_live_selection_count(missing) == 0);
    input(store, 1, 0, 116); assert(gm_live_store_accept(store, 56) == 0);
    GmLiveSelection *expired = gm_live_store_select(store, 0, 10, 1, 0); assert(expired);
    assert(gm_live_selection_count(expired) == 1);
    assert(gm_live_selection_row(expired, 0, &row) && row.id.number == 2 && row.state.present && !row.state.observation);
    assert(row.state.receipt.sequence == 0 && row.state.lifetime == 0);
    gm_live_store_destroy(store);
    unsigned char saved[sizeof(row)];
    memset(&row, 0x5a, sizeof(row)); memcpy(saved, &row, sizeof(row));
    double memory[10], work[8];
    memcpy(memory, gm_live_store_memory(), sizeof(memory)); memcpy(work, gm_live_store_observe(1), sizeof(work));
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_selection_row(NULL, 0, &row));
    assert(!gm_live_selection_row(initial, 0, NULL));
    assert(!gm_live_selection_row(initial, 2, &row));
    assert(!gm_live_selection_row(initial, UINT32_MAX, &row));
    assert(!gm_live_selection_row(missing, 0, &row));
    assert(!memcmp(saved, &row, sizeof(row)) && allocation_index == 0); fail_at = 0;
    assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)) && !memcmp(work, gm_live_store_observe(0), sizeof(work)));
    assert(gm_live_selection_row(initial, 0, &row) && row.state.observation && row.id.number == 1);
    gm_live_selection_destroy(initial); gm_live_selection_destroy(changed);
    gm_live_selection_destroy(missing); gm_live_selection_destroy(expired); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "snapshot")) snapshot();
    else if (!strcmp(argv[1], "batch")) batch();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "dirty")) dirty();
    else if (!strcmp(argv[1], "deadlines")) deadlines();
    else if (!strcmp(argv[1], "timeless")) timeless();
    else if (!strcmp(argv[1], "sequence")) sequence();
    else if (!strcmp(argv[1], "diagnostics")) diagnostics();
    else if (!strcmp(argv[1], "selection-allocation")) selection_allocation();
    else if (!strcmp(argv[1], "canonical")) canonical();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "capacity-ids")) capacity_ids();
    else if (!strcmp(argv[1], "capacity-bytes")) capacity_bytes();
    else if (!strcmp(argv[1], "signed-zero")) signed_zero();
    else if (!strcmp(argv[1], "controls")) controls();
    else if (!strcmp(argv[1], "staged-controls")) staged_controls();
    else if (!strcmp(argv[1], "snapshot-continuity")) snapshot_continuity();
    else if (!strcmp(argv[1], "skipped-admission")) skipped_admission();
    else if (!strcmp(argv[1], "reconstructed-event")) reconstructed_event();
    else if (!strcmp(argv[1], "reconstructed-collection")) reconstructed_collection();
    else if (!strcmp(argv[1], "reconstructed-without-event")) reconstructed_without_event();
    else if (!strcmp(argv[1], "display-lifetime")) display_lifetime();
    else if (!strcmp(argv[1], "reconstructed-boundary")) reconstructed_boundary();
    else if (!strcmp(argv[1], "reconstructed-order-limit")) reconstructed_order_limit();
    else if (!strcmp(argv[1], "selection-rows")) selection_rows();
    else if (!strcmp(argv[1], "selection-changes")) selection_changes();
    else return 1;
    puts("ok");
    return 0;
}
