#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <float.h>
#include <assert.h>

// Include the private owners only in this host driver. Allocation failures and
// near-exhausted generations need no production-only test exports or huge heaps.
static int fail_after = -1, allocations;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
static void *checked_realloc(void *p, size_t bytes) { return reject_allocation() ? NULL : realloc(p, bytes); }
#define malloc checked_malloc
#define calloc checked_calloc
#define realloc checked_realloc
#include "points.c"
#include "state.c"
#undef malloc
#undef calloc
#undef realloc

static uint32_t command(GmState *s, uint32_t op, uint32_t count, double time) {
    uint32_t bytes = GM_HEADER + count * (GM_RECORD + 8);
    unsigned char *p = gm_state_reserve(s, 0, bytes);
    assert(p); memset(p, 0, bytes); set_u32(p, bytes); set_u32(p + 4, count);
    if (op == GM_REPLACE) set_u32(p + GM_BATCH_OP, op);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = p + GM_HEADER + i * (GM_RECORD + 8);
        set_u32(r, GM_RECORD + 8); set_u32(r + GM_OP, op);
        set_u32(r + GM_ID_TYPE, i == 1 ? 2 : 1); set_f64(r + GM_ID_NUMBER, i);
        if (i == 1) { set_u32(r + GM_ID_OFFSET, GM_RECORD); set_u32(r + GM_ID_LENGTH, 1); r[GM_RECORD] = '0'; }
        set_f64(r + GM_TIME, time);
        if (op == GM_ADD || op == GM_REPLACE) {
            set_u32(r + GM_FLAGS, GM_POSITION);
            for (uint32_t axis = 0; axis < 3; ++axis) {
                set_u32(r + GM_ITEMS + axis * GM_ITEM_SIZE, GM_ITEM_HAS_VALUE);
                set_f64(r + GM_ITEMS + axis * GM_ITEM_SIZE + GM_ITEM_VALUE, axis == 0 ? i : 0);
            }
        }
    }
    return bytes;
}

static GmState *fixture(void) {
    GmState *s = gm_state_create(); assert(s);
    assert(gm_state_bind_clock(s, &s->local_clock));
    uint32_t bytes = command(s, GM_ADD, 2, 0); assert(gm_state_apply(s, bytes) == 0);
    return s;
}

static GmCoordinateBatch *binding(GmState *s) {
    uint32_t bytes = command(s, GM_QUERY, 2, 0);
    GmCoordinateBatch *b = gm_state_batch_create(s, bytes); assert(b); return b;
}

static void settings(GmCoordinateBatch *b, uint32_t flags, uint32_t mode) {
    unsigned char *p = gm_state_batch_reserve(b, GM_ITEM_SIZE * 3); assert(p);
    memset(p, 0, GM_ITEM_SIZE * 3);
    set_u32(p + GM_ITEM_FLAGS, flags); set_u32(p + GM_ITEM_MODE, mode);
    set_f64(p + GM_ITEM_DURATION, 1000);
    assert(gm_state_batch_configure(b) == 0);
}

static int update(GmCoordinateBatch *b, double a, double z, double time, uint32_t flags) {
    double *p = gm_state_batch_reserve(b, 32); assert(p);
    p[0] = a; p[1] = a + 1; p[2] = z; p[3] = z;
    return gm_state_batch_apply(b, 2, 5, 0, time, flags);
}

typedef struct {
    Feature features[2];
    GmValue values[6];
    GmPointPosition positions[2];
    Pending pending[2];
    double accepted, evaluated;
    int queued;
} Snapshot;

static Snapshot snapshot(GmState *s) {
    Snapshot result = {0};
    memcpy(result.features, s->features, sizeof(result.features));
    for (uint32_t axis = 0; axis < 3; ++axis)
        memcpy(result.values + axis * 2, s->values + axis * s->capacity, 2 * sizeof(GmValue));
    memcpy(result.positions, gm_points_positions(s->points), sizeof(result.positions));
    for (uint32_t i = 0; i < 2; ++i) if (s->features[i].pending) result.pending[i] = *s->features[i].pending;
    result.accepted = s->clock->accepted; result.evaluated = s->clock->evaluated; result.queued = s->clock->queued;
    return result;
}

static void unchanged(GmState *s, const Snapshot *before) {
    Snapshot after = snapshot(s); assert(!memcmp(before, &after, sizeof(after)));
}

int main(int argc, char **argv) {
    assert(argc == 2);
    GmState *s = fixture(); GmCoordinateBatch *b = binding(s);
    if (!strcmp(argv[1], "values")) {
        double batches = gm_points_statistics(s->points)[1];
        assert(update(b, 1.234567890123, 19.123456789, 0, 0) == 0);
        assert(gm_points_statistics(s->points)[1] == batches + 1);
        assert(gm_points_get(s->points, 0)[0] == 1.234567890123);
        assert(gm_points_get(s->points, 1)[2] == 19.123456789);
        settings(b, GM_ITEM_SET, 2);
        unsigned char *p = gm_state_batch_reserve(b, 40); assert(p);
        set_u32(p, 1); set_u32(p + 4, 0); set_u32(p + 8, 1);
        set_f64(p + 16, 10); set_f64(p + 24, 20); set_f64(p + 32, 30);
        assert(gm_state_batch_apply(b, 3, 1, 1, 100, 0) == 0);
        assert(s->values[1].target == 30 && s->values[1].previous == 10 && s->values[1].resolved == 50);
        assert(s->values[0].target == 20);
    } else if (!strcmp(argv[1], "longitude-work")) {
        const uint32_t count = 100000;
        uint32_t bytes = command(s, GM_REPLACE, count + 1, 0);
        assert(gm_state_apply(s, bytes) == 0);
        // The preceding three-axis replacement has already reserved scratch.
        // Mark every slot and count the ones actually written by the update.
        unsigned char untouched[sizeof(GmValue)];
        memset(untouched, 0xa5, sizeof(untouched));
        size_t slots = (size_t)(count + 1) * 3;
        memset(s->work_values, 0xa5, slots * sizeof(GmValue));
        double *input = gm_state_reserve(s, 0, count * 2 * sizeof(double));
        assert(input);
        for (uint32_t i = 0; i < count; ++i) {
            input[i] = i + (i != 0); // Handle 1 belongs to a string ID.
            input[count + i] = 3;
        }
        assert(!gm_state_apply_longitudes(s, count, 1));
        size_t written = 0;
        for (size_t i = 0; i < slots; ++i)
            if (memcmp(s->work_values + i, untouched, sizeof(untouched))) ++written;
        assert(gm_points_get(s->points, count)[0] == 3);
        fprintf(stderr, "longitude scratch: %zu values, %zu bytes\n", written, written * sizeof(GmValue));
        assert(written == count);
    } else if (!strcmp(argv[1], "longitude-growth")) {
        const uint32_t count = 1024;
        for (uint32_t id = 2; id <= count; ++id) {
            uint32_t bytes = command(s, GM_ADD, 1, 0);
            set_f64(s->input + GM_HEADER + GM_ID_NUMBER, id);
            assert(!gm_state_apply(s, bytes));
        }
        double *input = gm_state_reserve(s, 0, count * 2 * sizeof(double));
        assert(input);
        for (uint32_t i = 0; i < count; ++i) {
            input[i] = i + (i != 0); input[count + i] = 10;
        }
        assert(!gm_state_apply_longitudes(s, count, 1));
        assert(s->work_value_capacity == count);
        uint32_t bytes = command(s, GM_UPDATE, count, 2);
        for (uint32_t i = 0; i < count; ++i) {
            unsigned char *r = s->input + GM_HEADER + i * (GM_RECORD + 8);
            set_u32(r + GM_FLAGS, GM_POSITION);
            for (uint32_t axis = 0; axis < 3; ++axis) {
                set_u32(r + GM_ITEMS + axis * GM_ITEM_SIZE, GM_ITEM_HAS_VALUE);
                set_f64(r + GM_ITEMS + axis * GM_ITEM_SIZE + GM_ITEM_VALUE, 20 + axis);
            }
        }
        Snapshot before = snapshot(s);
        allocations = 0; fail_after = 0;
        assert(gm_state_apply(s, bytes) == 1);
        fail_after = -1; unchanged(s, &before);
        assert(gm_points_get(s->points, count - 1)[0] == 10);
        assert(!gm_state_apply(s, bytes));
        const double *position = gm_points_get(s->points, count - 1);
        assert(position[0] == 20 && position[1] == 21 && position[2] == 22);
    } else if (!strcmp(argv[1], "invalid")) {
        assert(update(b, 2, 3, 100, 0) == 0);
        Snapshot before = snapshot(s);
        assert(update(b, 4, NAN, 200, 0) < 0); unchanged(s, &before);
        assert(update(b, 4, 5, 99, 0) < 0); unchanged(s, &before);
        assert(gm_state_batch_apply(b, UINT32_MAX, 7, 1, 200, 0) < 0); unchanged(s, &before);
        assert(!gm_state_batch_reserve(b, UINT32_MAX)); unchanged(s, &before);
        double *p = gm_state_batch_reserve(b, 16); p[0] = 10; p[1] = 91;
        assert(gm_state_batch_apply(b, 2, 2, 0, 200, 0) < 0); unchanged(s, &before);
        settings(b, GM_ITEM_SET, 2);
        p = gm_state_batch_reserve(b, 16); p[0] = 10; p[1] = DBL_MAX;
        assert(gm_state_batch_apply(b, 2, 1, 0, 200, 0) < 0); unchanged(s, &before);
    } else if (!strcmp(argv[1], "pending")) {
        gm_clock_publish(s->clock, 1); Snapshot before = snapshot(s);
        assert(update(b, 10, 20, 100, 0) == 0);
        assert(gm_points_get(s->points, 0)[0] == 0);
        Snapshot accepted = snapshot(s);
        assert(update(b, 30, NAN, 200, 0) < 0); unchanged(s, &accepted);
        assert(update(b, 30, 40, 200, 0) == 0);
        assert(s->features[0].pending->values[0].target == 30);
        assert(!memcmp(before.positions, gm_points_positions(s->points), sizeof(before.positions)));
        gm_clock_publish(s->clock, 0);
        double batches = gm_points_statistics(s->points)[1];
        allocations = 0; fail_after = 0;
        assert(gm_scene_tick(s->clock, 200) == 200); fail_after = -1;
        assert(gm_points_get(s->points, 0)[0] == 30 && gm_points_get(s->points, 0)[2] == 40);
        assert(gm_points_statistics(s->points)[1] == batches + 1);
    } else if (!strcmp(argv[1], "stale")) {
        uint32_t bytes = command(s, GM_REMOVE, 1, 0); assert(gm_state_apply(s, bytes) == 0);
        bytes = command(s, GM_ADD, 1, 0); assert(gm_state_apply(s, bytes) == 0);
        Snapshot before = snapshot(s); assert(update(b, 10, 20, 100, 0) == 2); unchanged(s, &before);
    } else if (!strcmp(argv[1], "attributes")) {
        unsigned char attr[24] = {0}; set_u32(attr, 24); set_u32(attr + 4, 1); set_u32(attr + 8, 1); attr[16] = 'x';
        GmAttributes *a; assert(gm_attributes_patch(NULL, attr, sizeof(attr), 0, 1, &a) == 1);
        s->features[1].attributes = a;
        Snapshot before = snapshot(s); assert(update(b, 10, 20, 100, 2) == 2); unchanged(s, &before);
        assert(update(b, 10, 20, 100, 0) == 0); assert(s->features[1].attributes == a);
        gm_attributes_destroy(a); s->features[1].attributes = NULL;
        gm_clock_publish(s->clock, 1); assert(update(b, 30, 40, 200, 0) == 0);
        assert(gm_attributes_patch(NULL, attr, sizeof(attr), 200, 1, &a) == 1);
        s->features[1].pending->attributes = a; s->features[1].pending->flags |= GM_ATTRIBUTES;
        before = snapshot(s); assert(update(b, 50, 60, 300, 2) == 2); unchanged(s, &before);
    } else if (!strcmp(argv[1], "allocation")) {
        gm_clock_publish(s->clock, 1); Snapshot before = snapshot(s);
        double *p = gm_state_batch_reserve(b, 32); p[0] = 10; p[1] = 11; p[2] = 20; p[3] = 21;
        allocations = 0; fail_after = 1;
        assert(gm_state_batch_apply(b, 2, 5, 0, 100, 0) == 1); fail_after = -1; unchanged(s, &before);
        assert(gm_state_batch_apply(b, 2, 5, 0, 100, 0) == 0);
        before = snapshot(s); allocations = 0; fail_after = 0;
        assert(!gm_state_batch_reserve(b, 1048576)); fail_after = -1; unchanged(s, &before);
    } else if (!strcmp(argv[1], "work-allocation")) {
        uint32_t count = 300, prefix = count * 4;
        unsigned char *p = gm_state_batch_reserve(b, prefix + count * 8); assert(p);
        for (uint32_t i = 0; i < count; ++i) { set_u32(p + i * 4, i % 2); set_f64(p + prefix + i * 8, i); }
        Snapshot before = snapshot(s);
        // Every allocation in reserve_work must fail without changing a point.
        for (int failure = 0; failure < 7; ++failure) {
            allocations = 0; fail_after = failure;
            assert(gm_state_batch_apply(b, count, 1, 1, 100, 0) == 1);
            fail_after = -1; unchanged(s, &before);
        }
        assert(gm_state_batch_apply(b, count, 1, 1, 100, 0) == 0);
        assert(s->values[0].target == 298 && s->values[1].target == 299);
        allocations = 0; fail_after = 0;
        assert(gm_state_batch_apply(b, count, 1, 1, 200, 0) == 0);
        assert(allocations == 0); fail_after = -1;
    } else if (!strcmp(argv[1], "existing-pending")) {
        gm_clock_publish(s->clock, 1);
        unsigned char *p = gm_state_batch_reserve(b, 32); assert(p);
        set_u32(p, 0); set_f64(p + 8, 10);
        assert(gm_state_batch_apply(b, 1, 1, 1, 100, 0) == 0);
        Snapshot before = snapshot(s);
        set_f64(p, 20); set_f64(p + 8, 30);
        allocations = 0; fail_after = 0;
        assert(gm_state_batch_apply(b, 2, 1, 0, 200, 0) == 1);
        fail_after = -1; unchanged(s, &before);
        assert(gm_state_batch_apply(b, 2, 1, 0, 200, 0) == 0);
        gm_clock_publish(s->clock, 0); assert(gm_scene_tick(s->clock, 200) == 200);
        assert(gm_points_get(s->points, 0)[0] == 20 && gm_points_get(s->points, 1)[0] == 30);
    } else if (!strcmp(argv[1], "generation")) {
        s->generation = UINT32_MAX; s->points->generation = UINT32_MAX;
        Snapshot before = snapshot(s);
        uint32_t bytes = command(s, GM_REPLACE, 2, 0);
        set_u32(s->input + GM_HEADER + GM_FLAGS, GM_POSITION | GM_RESET_GENERATION);
        assert(gm_state_apply(s, bytes) == 2); unchanged(s, &before);
        assert(update(b, 10, 20, 100, 0) == 0);
        GmPoints *p = gm_points_create(); assert(p); p->generation = UINT32_MAX - 1;
        uint32_t handles[2] = {0, 1}; double values[6] = {0};
        assert(!gm_points_put(p, values, handles, 2)); assert(p->generation == UINT32_MAX - 1);
        handles[1] = 0; assert(gm_points_put(p, values, handles, 2)); assert(p->generation == UINT32_MAX);
        handles[0] = 1; assert(!gm_points_put(p, values, handles, 1)); assert(p->generation == UINT32_MAX);
        gm_points_destroy(p);
        s->generation = s->points->generation = UINT32_MAX - 1;
        bytes = command(s, GM_ADD, 2, 0);
        for (uint32_t i = 0; i < 2; ++i) {
            unsigned char *r = s->input + GM_HEADER + i * (GM_RECORD + 8);
            set_u32(r + GM_ID_TYPE, 1); set_f64(r + GM_ID_NUMBER, i + 2);
        }
        before = snapshot(s); assert(gm_state_apply(s, bytes) == 2); unchanged(s, &before);
        bytes = command(s, GM_ADD, 1, 0); set_f64(s->input + GM_HEADER + GM_ID_NUMBER, 2);
        assert(gm_state_apply(s, bytes) == 0); assert(s->features[2].generation == UINT32_MAX);
        bytes = command(s, GM_ADD, 1, 0); set_f64(s->input + GM_HEADER + GM_ID_NUMBER, 3);
        assert(gm_state_apply(s, bytes) == 2); assert(gm_state_count(s) == 3);
    } else if (!strcmp(argv[1], "circle-allocation")) {
        gm_clock_publish(s->clock, 1);
        uint32_t bytes = command(s, GM_UPDATE, 1, 100);
        unsigned char *r = s->input + GM_HEADER;
        set_u32(r + GM_FLAGS, GM_HORIZONTAL);
        set_u32(r + GM_HORIZONTAL_ITEM, GM_ITEM_HAS_VALUE | GM_ITEM_SET);
        set_u32(r + GM_HORIZONTAL_ITEM + GM_ITEM_MODE, 1);
        set_f64(r + GM_HORIZONTAL_ITEM + GM_ITEM_DURATION, 1000);
        set_f64(r + GM_HORIZONTAL_ITEM + GM_ITEM_VALUE, 10);
        set_f64(r + GM_HORIZONTAL_LAT, 20);
        assert(gm_state_apply(s, bytes) == 0); assert(!s->circles);
        Snapshot before = snapshot(s);
        double *p = gm_state_batch_reserve(b, 16); p[0] = 10; p[1] = 20;
        allocations = 0; fail_after = 1;
        assert(gm_state_batch_apply(b, 2, 4, 0, 200, 0) == 1);
        fail_after = -1; unchanged(s, &before); assert(!s->circles);
        assert(gm_state_batch_apply(b, 2, 4, 0, 200, 0) == 0);
        assert(s->features[0].pending->circle.enabled);
        gm_clock_publish(s->clock, 0);
        allocations = 0; fail_after = 0;
        assert(gm_scene_tick(s->clock, 200) == 200); assert(allocations == 0); fail_after = -1;
        assert(gm_points_get(s->points, 0)[0] > 0 && gm_points_get(s->points, 0)[2] == 10);
    } else if (!strcmp(argv[1], "configuration")) {
        settings(b, GM_ITEM_SET, 2); assert(update(b, 10, 20, 100, 0) == 0);
        Snapshot before = snapshot(s); assert(update(b, 10, 20, 200, 1) == 0); unchanged(s, &before);
        unsigned char *p = gm_state_batch_reserve(b, GM_ITEM_SIZE * 3); memset(p, 0, GM_ITEM_SIZE * 3);
        set_u32(p, GM_ITEM_CLEAR); set_u32(p + 2 * GM_ITEM_SIZE, GM_ITEM_HAS_VALUE);
        assert(gm_state_batch_configure(b) < 0);
        assert(update(b, 20, 30, 200, 0) == 0); assert(s->values[0].configuration.mode == 2);
    } else if (!strcmp(argv[1], "binding")) {
        uint32_t bytes = command(s, GM_QUERY, 2, 0);
        set_u32(s->input + GM_HEADER + GM_RECORD + 8 + GM_ID_TYPE, 1);
        set_f64(s->input + GM_HEADER + GM_RECORD + 8 + GM_ID_NUMBER, 0);
        assert(!gm_state_batch_create(s, bytes));
        bytes = command(s, GM_QUERY, 1, 0); set_f64(s->input + GM_HEADER + GM_ID_NUMBER, 99);
        assert(!gm_state_batch_create(s, bytes));
        bytes = command(s, GM_QUERY, 0, 0);
        GmCoordinateBatch *empty = gm_state_batch_create(s, bytes); assert(empty);
        assert(gm_state_batch_apply(empty, 0, 1, 0, 0, 0) == 0);
        gm_state_batch_destroy(empty);
        assert(binding(s)); // The source also owns bindings not explicitly disposed.
    } else return 2;
    gm_state_batch_destroy(b); gm_state_destroy(s); puts("ok"); return 0;
}
