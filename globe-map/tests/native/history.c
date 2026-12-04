#include "history.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Fault injection covers owner allocations without replacing the attribute tests.
static int fail_after = -1, allocations;
static int reject(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject() ? NULL : calloc(count, bytes); }
#define malloc checked_malloc
#define calloc checked_calloc
#include "../../native/history.c"
#undef malloc
#undef calloc

static void put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void put64(unsigned char *p, double value) { memcpy(p, &value, 8); }

typedef struct {
    double id, time, end, issued, x, y, z, height;
    uint32_t flags, segment, unit, reference, placement, kind, interpolation, basis, deleted;
    const char *text;
    int attribute;
} Input;

static int append(GmHistory *h, const Input *input, uint32_t count) {
    uint32_t bytes = 8;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t length = input[i].text ? (uint32_t)strlen(input[i].text) : 0;
        bytes += 120 + ((length + 7u) & ~7u) + (input[i].attribute ? 32 : 0);
    }
    unsigned char *buffer = gm_history_reserve(h, bytes); if (!buffer) return 1;
    memset(buffer, 0, bytes); put32(buffer, count);
    uint32_t at = 8;
    for (uint32_t i = 0; i < count; ++i) {
        const Input *r = input + i; unsigned char *p = buffer + at;
        uint32_t length = r->text ? (uint32_t)strlen(r->text) : 0;
        uint32_t attributes = r->attribute ? 32 : 0, size = 120 + ((length + 7u) & ~7u) + attributes;
        put32(p, size); put32(p + 4, r->deleted); put32(p + 8, r->text ? 2 : 1); put32(p + 12, length);
        put64(p + 16, r->id); put64(p + 24, r->time); put64(p + 32, r->end); put64(p + 40, r->issued);
        put64(p + 48, r->x); put64(p + 56, r->y); put64(p + 64, r->z); put64(p + 72, r->height);
        put32(p + 80, r->segment); put32(p + 84, r->flags); put32(p + 88, r->reference);
        put32(p + 92, r->unit); put32(p + 96, r->placement); put32(p + 100, r->kind);
        put32(p + 104, r->interpolation); put32(p + 108, r->basis); put32(p + 112, attributes);
        if (length) memcpy(p + 120, r->text, length);
        if (attributes) {
            unsigned char *a = p + 120 + ((length + 7u) & ~7u);
            put32(a, 32); put32(a + 4, 1); put32(a + 8, 3); put32(a + 12, 8);
            a[16] = 'v'; put64(a + 17, r->attribute);
        }
        at += size;
    }
    return gm_history_append(h, bytes);
}

static GmHistory *history(const Input *records, uint32_t count) {
    GmHistory *h = gm_history_create(); assert(h); assert(append(h, records, count) == 0); return h;
}

static GmHistoryFrame *frame(GmHistory *h, double time, double age, double gap) {
    GmHistoryFrame *f = NULL; assert(gm_history_evaluate(h, time, age, gap, &f) == 0 && f); return f;
}

static const GmHistoryPoint *numeric(const GmHistoryFrame *f, double number) {
    GmHistoryId id = {1, 0, number, NULL}; return gm_history_frame_find(f, &id);
}

static void empty_memory(void) {
    const double *memory = gm_history_memory();
    for (int i = 0; i < 6; ++i) assert(memory[i] == 0);
}

static void ordering(void) {
    Input records[] = {
        {.id=1,.time=20,.x=20}, {.text="1",.time=0,.x=2},
        {.id=1,.time=0,.x=0}, {.id=1,.time=20,.x=21},
        {.id=1,.time=20,.deleted=1}, {.id=1,.time=20,.x=22},
        {.text="",.time=20,.x=3}
    };
    GmHistory *h = history(records, 7); assert(gm_history_seal(h) == 0);
    const double *info = gm_history_info(h); assert(info && info[0] == 7 && info[1] == 3 && info[2] == 3);
    assert(info[3] == 1 && info[4] == 0 && info[5] == 20 && info[7] == 20 && info[9] == 0);
    assert(gm_history_times_count(h) == 2); const double *times = gm_history_times_pointer(h); assert(times[0] == 0 && times[1] == 20);
    assert(gm_history_contains(h, 1, 1, NULL, 0)); assert(gm_history_contains(h, 2, 0, (const unsigned char *)"1", 1));
    assert(!gm_history_contains(h, 1, 9, NULL, 0));
    GmHistoryFrame *f = frame(h, 20, -1, -1); uint32_t count = 0;
    const GmHistoryPoint *points = gm_history_frame_points(f, &count);
    assert(count == 3 && points[0].id.type == 1 && points[1].id.type == 2 && points[2].id.length == 0);
    assert(points[0].position[0] == 22 && points[0].lifetime == 2);
    gm_history_frame_destroy(f); f = frame(h, 10, -1, -1);
    assert(numeric(f, 1)->position[0] == 0); gm_history_frame_destroy(f);
    f = frame(h, 21, -1, -1); assert(gm_history_frame_info(f)[1] == 2); gm_history_frame_destroy(f);
    assert(gm_history_seal(h) == 0); gm_history_destroy(h); empty_memory();
}

static void validity(void) {
    Input records[] = {
        {.id=1,.time=0,.end=10,.flags=GM_HISTORY_FLAG_END,.x=1},
        {.id=1,.time=20,.x=2}, {.id=1,.time=30,.deleted=1}, {.id=1,.time=40,.x=3},
        {.id=2,.time=10,.end=10,.flags=GM_HISTORY_FLAG_END|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_END_INCLUSIVE,.kind=2},
        {.id=3,.time=10,.flags=GM_HISTORY_FLAG_METADATA,.kind=1}, {.id=9,.time=50,.deleted=1}
    };
    GmHistory *h = history(records, 7); assert(gm_history_seal(h) == 0);
    GmHistoryFrame *f = frame(h, 10, -1, -1);
    assert(!numeric(f, 1) && numeric(f, 2) && numeric(f, 3)); assert(gm_history_frame_info(f)[3] == 1);
    gm_history_frame_destroy(f); f = frame(h, 11, -1, -1);
    assert(gm_history_frame_info(f)[2] == 0 && gm_history_frame_info(f)[3] == 3); gm_history_frame_destroy(f);
    f = frame(h, 20, -1, 100); assert(numeric(f, 1)->lifetime == 2); gm_history_frame_destroy(f);
    f = frame(h, 25, 5, -1); assert(numeric(f, 1)); gm_history_frame_destroy(f);
    f = frame(h, 26, 5, -1); assert(!numeric(f, 1)); gm_history_frame_destroy(f);
    f = frame(h, 40, -1, -1); assert(numeric(f, 1)->lifetime == 3); gm_history_frame_destroy(f);
    gm_history_destroy(h); empty_memory();
}

static void publications(void) {
    uint32_t version = GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED;
    Input records[] = {
        {.id=1,.time=0,.x=1,.end=100,.issued=10,.flags=GM_HISTORY_FLAG_END|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED},
        {.id=1,.time=0,.x=2,.end=10,.issued=20,.flags=GM_HISTORY_FLAG_END|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED},
        {.id=1,.time=0,.x=3},
        {.id=2,.time=0,.x=4,.issued=20,.flags=version}, {.id=2,.time=0,.deleted=1},
        {.id=3,.x=5,.issued=20,.flags=GM_HISTORY_FLAG_TIMELESS|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED,.basis=3},
        {.id=3,.x=6,.issued=10,.flags=GM_HISTORY_FLAG_TIMELESS|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED,.basis=3},
        {.id=3,.x=7,.issued=20,.flags=GM_HISTORY_FLAG_TIMELESS|GM_HISTORY_FLAG_METADATA|GM_HISTORY_FLAG_ISSUED,.basis=3}
    };
    GmHistory *h = history(records, 8); assert(gm_history_seal(h) == 0);
    const double *info = gm_history_info(h); assert(info[1] == 3 && info[5] == 10);
    GmHistoryFrame *f = frame(h, 5, -1, -1); uint32_t count;
    const GmHistoryPoint *points = gm_history_frame_points(f, &count);
    assert(count == 2 && points[0].id.number == 3 && points[0].position[0] == 7 && points[0].timeless);
    assert(numeric(f, 1)->position[0] == 2 && !numeric(f, 2)); gm_history_frame_destroy(f);
    f = frame(h, 1000, 0, 0); assert(gm_history_frame_info(f)[1] == 0 && gm_history_frame_info(f)[2] == 1);
    gm_history_frame_destroy(f); gm_history_destroy(h); empty_memory();
}

static void interpolation(void) {
    uint32_t height = GM_HISTORY_FLAG_HEIGHT|GM_HISTORY_FLAG_HEIGHT_VALUE;
    Input records[] = {
        {.id=1,.time=0,.x=170,.z=10,.height=100,.reference=1,.unit=1,.flags=height,.segment=1},
        {.id=1,.time=1000,.x=-170,.z=30,.height=200,.reference=1,.unit=1,.flags=height,.segment=1},
        {.id=2,.time=0,.x=-45,.y=60,.flags=GM_HISTORY_FLAG_METADATA,.interpolation=1},
        {.id=2,.time=1000,.x=45,.y=60,.flags=GM_HISTORY_FLAG_METADATA,.kind=1},
        {.id=3,.time=0,.x=0}, {.id=3,.time=1000,.x=180},
        {.id=4,.time=0,.x=0,.segment=1}, {.id=4,.time=1000,.x=20,.segment=2},
        {.id=5,.time=0,.x=0,.height=10,.reference=1,.flags=height},
        {.id=5,.time=1000,.x=20,.height=20,.reference=2,.flags=height}
    };
    GmHistory *h = history(records, 10); assert(gm_history_seal(h) == 0);
    const double *work = gm_history_observe(1); double before[4]; memcpy(before, work, sizeof(before));
    GmHistoryFrame *f = frame(h, 500, -1, 1000);
    const GmHistoryPoint *p = numeric(f, 1); assert(p->interpolated && fabs(fabs(p->position[0]) - 180) < 1e-10);
    assert(p->position[2] == 20 && p->height.value == 150 && p->height.unit == 1);
    assert(p->observed_time == 0 && p->interpolation_end == 1000);
    p = numeric(f, 2); assert(p->interpolated && p->position[0] == 0 && p->position[1] == 60);
    for (int id = 3; id <= 5; ++id) assert(!numeric(f, id)->interpolated && numeric(f, id)->position[0] == 0);
    assert(work[0] - before[0] == 5 && work[1] - before[1] == 10 && work[2] - before[2] == 2 && work[3] - before[3] == 5);
    gm_history_frame_destroy(f); f = frame(h, 500, -1, 999);
    assert(!numeric(f, 1)->interpolated && numeric(f, 2)->interpolated); gm_history_frame_destroy(f);
    gm_history_observe(0); memcpy(before, work, sizeof(before)); f = frame(h, 500, -1, 1000);
    assert(!memcmp(before, work, sizeof(before))); gm_history_frame_destroy(f); gm_history_destroy(h); empty_memory();
}

static void ownership(void) {
    Input records[] = {{.text="point",.time=0,.x=10,.attribute=7}, {.text="point",.time=100,.x=20,.attribute=8}};
    GmHistory *h = history(records, 2); assert(gm_history_seal(h) == 0);
    GmHistoryFrame *f = frame(h, 0, -1, -1); gm_history_destroy(h);
    GmHistoryId id = {2, 5, 0, (const unsigned char *)"point"};
    const GmHistoryPoint *point = gm_history_frame_find(f, &id); assert(point && point->position[0] == 10);
    unsigned char attrs[32]; assert(gm_attributes_write(point->attributes, attrs, 0, 0, 0) == 32);
    double value; memcpy(&value, attrs + 17, 8); assert(value == 7);
    const unsigned char *wire = gm_history_frame_read(f, 0, 1); assert(wire);
    uint32_t count, size; memcpy(&count, wire, 4); memcpy(&size, wire + 4, 4);
    assert(count == 1 && size == 8 + 144 + 8 + 32);
    wire = gm_history_frame_query(f, 2, 0, (const unsigned char *)"absent", 6); assert(wire);
    memcpy(&count, wire, 4); memcpy(&size, wire + 4, 4);
    assert(count == 0 && size == 8);
    assert(gm_history_memory()[0] == 0 && gm_history_memory()[1] == 0 && gm_history_memory()[4] == 0);
    assert(gm_history_memory()[2] == 1 && gm_history_memory()[3] > 0 && gm_history_memory()[5] > 0);
    gm_history_frame_destroy(f); empty_memory();
}

static void invalid_input(void) {
    const Input initial = {.id=1,.time=0,.x=1};
    GmHistory *h = history(&initial, 1);
    Input bad[] = {{.id=2,.time=1,.x=2}, {.id=3,.time=.5,.x=3}};
    assert(append(h, bad, 2) == -2);
    assert(gm_history_error(h) == 1);
    bad[1].time = 2; bad[1].y = 91; assert(append(h, bad, 2) == -2);
    bad[1].y = 0; bad[1].flags = GM_HISTORY_FLAG_END; bad[1].end = 1; assert(append(h, bad, 2) == -2);
    Input mixed = {.id=1,.flags=GM_HISTORY_FLAG_TIMELESS}; assert(append(h, &mixed, 1) < 0);
    assert(gm_history_error(h) == 2);
    assert(gm_history_seal(h) == 0 && gm_history_info(h)[0] == 1);
    assert(gm_history_error(h) == 0 && gm_history_error(NULL) == 0);
    GmHistoryFrame *unchanged = (GmHistoryFrame *)(uintptr_t)1;
    assert(gm_history_evaluate(h, NAN, -1, -1, &unchanged) < 0 && unchanged == (GmHistoryFrame *)(uintptr_t)1);
    assert(gm_history_evaluate(h, 0, .5, -1, &unchanged) < 0);
    assert(gm_history_evaluate(h, 0, -1, -2, &unchanged) < 0);
    assert(!gm_history_reserve(h, UINT32_MAX));
    gm_history_destroy(h);
    Input overlap[] = {{.id=1,.time=0,.end=10,.flags=GM_HISTORY_FLAG_END}, {.id=1,.time=5}};
    h = history(overlap, 2); assert(gm_history_seal(h) == -2 && !gm_history_info(h));
    assert(gm_history_error(h) == 3);
    allocations = 0; fail_after = 0; assert(gm_history_seal(h) == 1); fail_after = -1;
    assert(gm_history_error(h) == 0);
    gm_history_destroy(h);
    h = gm_history_create(); assert(h);
    Input mixed_batch[] = {{.id=1,.time=0}, {.id=1,.flags=GM_HISTORY_FLAG_TIMELESS}};
    assert(append(h, mixed_batch, 2) == -2 && gm_history_error(h) == 2 && h->count == 0);
    allocations = 0; fail_after = 0; assert(append(h, &initial, 1) == 1); fail_after = -1;
    assert(gm_history_error(h) == 0 && h->count == 0);
    assert(append(h, &initial, 1) == 0 && gm_history_error(h) == 0);
    gm_history_destroy(h); empty_memory();
}

static void allocation(void) {
    Input initial = {.id=1,.time=0,.x=1}, more[] = {{.id=2,.time=0,.x=2}, {.id=3,.time=0,.x=3}};
    int succeeded = 0;
    for (int fail = 0; fail < 40 && !succeeded; ++fail) {
        GmHistory *h = history(&initial, 1);
        assert(gm_history_reserve(h, 8 + 2 * 120)); allocations = 0; fail_after = fail;
        int result = append(h, more, 2); fail_after = -1;
        assert(result == 0 || result == 1); succeeded = result == 0;
        assert(gm_history_seal(h) == 0); assert(gm_history_info(h)[0] == (result == 0 ? 3 : 1));
        GmHistoryFrame *f = frame(h, 0, -1, -1); assert(numeric(f, 1)->position[0] == 1);
        gm_history_frame_destroy(f); gm_history_destroy(h); empty_memory();
    }
    assert(succeeded); succeeded = 0;
    for (int fail = 0; fail < 20 && !succeeded; ++fail) {
        GmHistory *h = history(more, 2); allocations = 0; fail_after = fail;
        int result = gm_history_seal(h); fail_after = -1; assert(result == 0 || result == 1); succeeded = result == 0;
        if (result) assert(!gm_history_info(h));
        assert(gm_history_seal(h) == 0); gm_history_destroy(h); empty_memory();
    }
    assert(succeeded); succeeded = 0;
    for (int fail = 0; fail < 20 && !succeeded; ++fail) {
        GmHistory *h = history(more, 2); assert(gm_history_seal(h) == 0);
        GmHistoryFrame *f = NULL; allocations = 0; fail_after = fail;
        int result = gm_history_evaluate(h, 0, -1, -1, &f); fail_after = -1;
        assert(result == 0 || result == 1); succeeded = result == 0;
        if (result) assert(!f); else gm_history_frame_destroy(f);
        f = frame(h, 0, -1, -1); assert(numeric(f, 2)->position[0] == 2);
        allocations = 0; fail_after = 0; assert(!gm_history_frame_read(f, 0, 2)); fail_after = -1;
        assert(numeric(f, 2)->position[0] == 2);
        gm_history_frame_destroy(f); gm_history_destroy(h); empty_memory();
    }
    assert(succeeded);
}

static void limits(void) {
    GmHistory *h = gm_history_create(); assert(h);
    uint32_t available = GM_HISTORY_MAX_BYTES - (uint32_t)gm_history_memory()[1];
    void *input = gm_history_reserve(h, available); assert(input);
    assert(gm_history_memory()[1] == GM_HISTORY_MAX_BYTES);
    assert(!gm_history_reserve(h, available + 1)); assert(gm_history_reserve(h, available) == input);
    gm_history_destroy(h); empty_memory();
    Input *records = calloc(50000, sizeof(*records)); assert(records);
    for (uint32_t i = 0; i < 50000; ++i) records[i].id = i;
    h = history(records, 50000);
    for (uint32_t i = 0; i < 50000; ++i) records[i].id += 50000;
    assert(append(h, records, 50000) == 0); free(records);
    Input overflow = {.id=100000}; assert(append(h, &overflow, 1) == 1);
    assert(gm_history_seal(h) == 0); assert(gm_history_info(h)[2] == GM_HISTORY_MAX_SUBJECTS);
    assert(gm_history_info(h)[8] <= GM_HISTORY_MAX_BYTES);
    GmHistoryFrame *f = frame(h, 0, -1, -1);
    assert(gm_history_frame_info(f)[2] == GM_HISTORY_MAX_SUBJECTS && numeric(f, 99999));
    gm_history_destroy(h); assert(numeric(f, 0) && numeric(f, 99999));
    gm_history_frame_destroy(f); empty_memory();
}

static void adjacent(void) {
    GmHistory *empty = gm_history_create(); assert(empty);
    assert(!gm_history_adjacent(NULL, 0, 1));
    assert(!gm_history_adjacent(empty, 0, 1));
    assert(gm_history_seal(empty) == 0);
    const double *out = gm_history_adjacent(empty, 0.5, -1);
    assert(out && out[0] == 0 && out[1] == 0 && !signbit(out[1]));
    gm_history_destroy(empty); empty_memory();

    Input records[] = {
        {.id=1,.time=-8640000000000000.0}, {.id=1,.time=-2},
        {.id=1,.time=-0.0}, {.id=2,.time=0}, {.id=1,.time=10},
        {.id=1,.time=10,.deleted=1}, {.id=3,.time=20,.end=30,.flags=GM_HISTORY_FLAG_END},
        {.id=4,.time=8640000000000000.0}, {.id=5,.time=99,.flags=GM_HISTORY_FLAG_TIMELESS}
    };
    GmHistory *h = history(records, 9); assert(gm_history_seal(h) == 0);
    const double *times = gm_history_times_pointer(h);
    assert(gm_history_times_count(h) == 6);
    assert(times[0] == -8640000000000000.0 && times[1] == -2 && times[2] == 0 &&
        times[3] == 10 && times[4] == 20 && times[5] == 8640000000000000.0);
    double queries[] = {-8640000000000000.0, -8639999999999999.0, -2.5, -2, -0.5,
        -0.0, 0, 0.5, 10, 10.5, 20, 29.5, 30, 8639999999999999.0, 8640000000000000.0};
    double memory_before[6]; memcpy(memory_before, gm_history_memory(), sizeof(memory_before));
    allocations = 0; fail_after = 0;
    for (unsigned q = 0; q < sizeof(queries) / sizeof(*queries); ++q) for (int direction = -1; direction <= 1; direction += 2) {
        int found = 0; double expected = 0;
        for (unsigned i = 0; i < 6; ++i) {
            int eligible = direction < 0 ? times[i] < queries[q] : times[i] > queries[q];
            if (eligible && (!found || (direction < 0 ? times[i] > expected : times[i] < expected))) { found = 1; expected = times[i]; }
        }
        out = gm_history_adjacent(h, queries[q], direction);
        assert(out && out[0] == found && !memcmp(out + 1, &expected, sizeof(expected)));
    }
    double invalid[] = {NAN, INFINITY, -INFINITY, 8640000000000001.0, -8640000000000001.0};
    for (unsigned i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) assert(!gm_history_adjacent(h, invalid[i], 1));
    assert(!gm_history_adjacent(h, 0, 0) && !gm_history_adjacent(h, 0, 2));
    out = gm_history_adjacent(h, 10, -1); assert(out && out[0] == 1 && !memcmp(out + 1, times + 2, sizeof(double)));
    assert(allocations == 0 && !memcmp(memory_before, gm_history_memory(), sizeof(memory_before))); fail_after = -1;
    Input singleton = {.id=1,.time=777}; GmHistory *other = history(&singleton, 1); assert(gm_history_seal(other) == 0);
    double saved[2]; memcpy(saved, out, sizeof(saved));
    const double *independent = gm_history_adjacent(other, 776.5, 1); assert(independent && independent[0] == 1 && independent[1] == 777);
    assert(!memcmp(saved, out, sizeof(saved)));
    out = gm_history_adjacent(other, 777, 1); assert(out && out[0] == 0 && out[1] == 0);
    gm_history_destroy(other); gm_history_destroy(h); empty_memory();
}

static void adjacent_scale(void) {
    Input *records = calloc(100000, sizeof(*records)); assert(records);
    for (unsigned i = 0; i < 100000; ++i) records[i].time = i;
    GmHistory *h = history(records, 100000); free(records); assert(gm_history_seal(h) == 0);
    double memory_before[6], work_before[4];
    memcpy(memory_before, gm_history_memory(), sizeof(memory_before));
    memcpy(work_before, gm_history_observe(1), sizeof(work_before));
    allocations = 0; fail_after = 0;
    for (unsigned i = 0; i < 100; ++i) {
        double query = i * 997 + 0.5;
        const double *out = gm_history_adjacent(h, query, -1); assert(out && out[0] == 1 && out[1] == i * 997);
        out = gm_history_adjacent(h, query, 1); assert(out && out[0] == 1 && out[1] == i * 997 + 1);
    }
    assert(allocations == 0); fail_after = -1;
    const double *work_after = gm_history_observe(0);
    assert(work_after[1] > work_before[1] && work_after[1] - work_before[1] < 4000);
    for (unsigned i = 0; i < 4; ++i) if (i != 1) assert(work_after[i] == work_before[i]);
    memcpy(work_before, work_after, sizeof(work_before));
    const double *out = gm_history_adjacent(h, 0.5, 1); assert(out && out[0] == 1 && out[1] == 1);
    assert(!memcmp(work_before, gm_history_observe(0), sizeof(work_before)));
    assert(!memcmp(memory_before, gm_history_memory(), sizeof(memory_before)));
    gm_history_destroy(h); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "ordering")) ordering();
    else if (!strcmp(argv[1], "validity")) validity();
    else if (!strcmp(argv[1], "publications")) publications();
    else if (!strcmp(argv[1], "interpolation")) interpolation();
    else if (!strcmp(argv[1], "ownership")) ownership();
    else if (!strcmp(argv[1], "invalid")) invalid_input();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "adjacent")) adjacent();
    else if (!strcmp(argv[1], "adjacent-scale")) adjacent_scale();
    else return 2;
    puts("ok"); return 0;
}
