#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Exhaust native state/point allocation sites without changing production APIs.
static int fail_after = -1, allocations;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
static void *checked_realloc(void *pointer, size_t bytes) { return reject_allocation() ? NULL : realloc(pointer, bytes); }
#define malloc checked_malloc
#define calloc checked_calloc
#define realloc checked_realloc
#include "points.c"
#include "state.c"
#undef malloc
#undef calloc
#undef realloc

static uint32_t commands(GmState *s, uint32_t operation, uint32_t count, int horizontal, int attributes) {
    uint32_t size = GM_RECORD + (attributes ? 32 : 0), bytes = GM_HEADER + count * size;
    unsigned char *input = gm_state_reserve(s, 0, bytes); assert(input); memset(input, 0, bytes);
    set_u32(input, bytes); set_u32(input + 4, count);
    if (operation == GM_REPLACE) set_u32(input + GM_BATCH_OP, operation);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = input + GM_HEADER + i * size;
        set_u32(r, size); set_u32(r + GM_OP, operation); set_u32(r + GM_ID_TYPE, 1);
        set_f64(r + GM_ID_NUMBER, i + (operation == GM_ADD ? 10 : 0));
        set_u32(r + GM_ID_OFFSET, GM_RECORD); set_f64(r + GM_TIME, operation == GM_UPDATE ? 100 : 0);
        set_u32(r + GM_FLAGS, (horizontal ? GM_HORIZONTAL | 4 : GM_POSITION) | (attributes ? GM_ATTRIBUTES : 0));
        for (uint32_t axis = horizontal ? 2 : 0; axis < 3; ++axis) {
            unsigned char *v = r + GM_ITEMS + axis * GM_ITEM_SIZE;
            set_u32(v, GM_ITEM_HAS_VALUE); set_f64(v + GM_ITEM_VALUE, axis == 0 ? 30 + i : 0);
        }
        if (horizontal) {
            unsigned char *v = r + GM_HORIZONTAL_ITEM;
            set_u32(v, GM_ITEM_HAS_VALUE); set_f64(v + GM_ITEM_VALUE, 30 + i);
            set_f64(r + GM_HORIZONTAL_LAT, 0);
        }
        if (attributes) {
            set_u32(r + GM_ATTR_OFFSET, GM_RECORD); set_u32(r + GM_ATTR_LENGTH, 32);
            unsigned char *a = r + GM_RECORD;
            set_u32(a, 32); set_u32(a + 4, 1); set_u32(a + 8, 3); set_u32(a + 12, 8);
            a[16] = 'v'; set_f64(a + 17, 100 + i);
        }
    }
    return bytes;
}

static GmState *fixture(void) {
    GmState *s = gm_state_create(); assert(s);
    assert(gm_state_bind_clock(s, &s->local_clock));
    uint32_t bytes = commands(s, GM_ADD, 2, 0, 0);
    for (uint32_t i = 0; i < 2; ++i) set_f64(s->input + GM_HEADER + i * GM_RECORD + GM_ID_NUMBER, i);
    assert(gm_state_apply(s, bytes) == 0);
    // A previous successful historical publication has a pending change marker.
    s->changes = 1;
    return s;
}

typedef struct {
    uint32_t count, generation, pending_count, high, free_head, point_generation;
    Feature features[2];
    Pending pending[2];
    GmValue values[6];
    GmPointPosition points[2];
    GmClock clock;
    int changes;
} Visible;

static Visible visible(GmState *s) {
    Visible result = {0}; result.count = s->count; result.generation = s->generation;
    result.pending_count = s->pending_count; result.clock = *s->clock; result.changes = s->changes;
    result.high = s->high; result.free_head = s->free_head; result.point_generation = s->points->generation;
    memcpy(result.features, s->features, sizeof(result.features));
    memcpy(result.points, gm_points_positions(s->points), sizeof(result.points));
    for (uint32_t axis = 0; axis < 3; ++axis)
        memcpy(result.values + axis * 2, s->values + axis * s->capacity, 2 * sizeof(GmValue));
    for (uint32_t i = 0; i < 2; ++i) if (s->features[i].pending) result.pending[i] = *s->features[i].pending;
    return result;
}

static void atomic_allocations(uint32_t operation, int horizontal, int queued, uint32_t count) {
    int success = 0, rejected = 0;
    for (int site = 0; site < (int)count + 32 && !success; ++site) {
        GmState *s = fixture();
        uint32_t bytes = commands(s, operation, count, horizontal, 1);
        if (queued) gm_clock_publish(s->clock, 1);
        Visible before = visible(s);
        allocations = 0; fail_after = site;
        int result = gm_state_apply(s, bytes);
        fail_after = -1;
        if (result == 1) {
            Visible after = visible(s);
            assert(!memcmp(&before, &after, sizeof(before)));
            assert(s->pending == NULL);
            assert(s->attribute_work_used == 0);
            ++rejected;
        } else {
            assert(result == 0); success = 1;
            assert(s->count == (operation == GM_ADD ? count + 2 : 2u));
            if (queued) {
                assert(s->pending_count == count);
                assert(!s->circles);
                gm_clock_publish(s->clock, 0);
                assert(gm_scene_tick(s->clock, 100) == 100);
            }
            uint32_t handle = operation == GM_ADD ? 2 : 0;
            assert(gm_points_get(s->points, handle)[0] == 30);
        }
        gm_state_destroy(s);
    }
    assert(success && rejected > 0);
}

static void rejected_attributes(void) {
    GmState *s = fixture();
    uint32_t bytes = commands(s, GM_ADD, 2, 0, 1);
    unsigned char *last = s->input + GM_HEADER + GM_RECORD + 32;
    set_f64(last + GM_ITEMS + GM_ITEM_VALUE, NAN);
    Visible before = visible(s);
    assert(gm_state_apply(s, bytes) == -2);
    Visible after = visible(s); assert(!memcmp(&before, &after, sizeof(before)));
    assert(s->attribute_work_used == 0);
    set_f64(last + GM_ITEMS + GM_ITEM_VALUE, 31);
    s->generation = UINT32_MAX;
    before = visible(s);
    assert(gm_state_apply(s, bytes) == 2);
    after = visible(s); assert(!memcmp(&before, &after, sizeof(before)));
    assert(s->attribute_work_used == 0);
    s->generation = 2;
    assert(gm_state_apply(s, bytes) == 0);
    assert(s->count == 4 && gm_attributes_bytes(s->features[2].attributes) > 0);
    gm_state_destroy(s);
}

static void queued_retry(void) {
    GmState *s = fixture(); gm_clock_publish(s->clock, 1);
    uint32_t bytes = commands(s, GM_UPDATE, 1, 1, 1);
    assert(gm_state_apply(s, bytes) == 0 && !s->circles && s->pending_count == 1);
    Visible before = visible(s);
    bytes = commands(s, GM_UPDATE, 2, 1, 1);
    allocations = 0; fail_after = 1;
    assert(gm_state_apply(s, bytes) == 1); fail_after = -1;
    Visible after = visible(s); assert(!memcmp(&before, &after, sizeof(before)));
    assert(s->attribute_work_used == 0);
    assert(gm_state_apply(s, bytes) == 0 && !s->circles && s->pending_count == 2);
    gm_clock_publish(s->clock, 0);
    before = visible(s); allocations = 0; fail_after = 0;
    assert(gm_scene_tick(s->clock, 100) == -2); fail_after = -1;
    after = visible(s); assert(!memcmp(&before, &after, sizeof(before)));
    assert(!s->circles && s->pending_count == 2);
    assert(gm_scene_tick(s->clock, 100) == 100);
    assert(s->pending_count == 0 && s->circles);
    assert(gm_points_get(s->points, 0)[0] == 30 && gm_points_get(s->points, 1)[0] == 31);
    assert(gm_attributes_bytes(s->features[0].attributes) > 0 && gm_attributes_bytes(s->features[1].attributes) > 0);
    gm_state_destroy(s);
}

static void snapshot_capacity(int retiring) {
    GmState *s = gm_state_create(); assert(s);
    assert(gm_state_bind_clock(s, &s->local_clock));
    uint32_t count = retiring ? 256 : 100000;
    uint32_t bytes = commands(s, GM_REPLACE, count, 0, 0);
    assert(gm_state_apply(s, bytes) == 0);
    uint32_t feature_capacity = s->capacity, point_capacity = gm_points_capacity(gm_state_points(s));
    GmHistoryId first = {.type = 1, .number = 0}, last = {.type = 1, .number = count - 1};
    GmStateTarget first_before, last_before;
    assert(gm_state_target(s, &first, &first_before) && gm_state_target(s, &last, &last_before));
    if (!retiring) {
        bytes = commands(s, GM_REPLACE, 10000, 0, 0);
        assert(gm_state_apply(s, bytes) == 0);
        assert(gm_state_count(s) == 10000);
        GmStateTarget absent; assert(!gm_state_target(s, &last, &absent));
    }
    bytes = commands(s, GM_REPLACE, count, 0, 0);
    if (retiring) for (uint32_t i = 0; i < count; ++i)
        set_f64(s->input + GM_HEADER + i * GM_RECORD + GM_ID_NUMBER, count + i);
    assert(gm_state_apply(s, bytes) == 0);
    assert(gm_state_count(s) == count);
    for (uint32_t i = 0; i < count; ++i) {
        GmHistoryId id = {.type = 1, .number = i + (retiring ? count : 0)};
        GmStateTarget target; assert(gm_state_target(s, &id, &target));
        assert(target.targets[0] == 30 + i && target.targets[1] == 0 && target.targets[2] == 0);
        assert(!target.attributes && target.placement.mode == 0 && target.placement.present == 1);
        if (!retiring && !i) assert(target.generation == first_before.generation);
        if (i == count - 1) assert(target.generation > last_before.generation);
    }
    if (retiring) {
        GmStateTarget absent;
        assert(!gm_state_target(s, &first, &absent) && !gm_state_target(s, &last, &absent));
    }
    printf("{\"count\":%u,\"high\":%u,\"featuresBefore\":%u,\"featuresAfter\":%u,\"pointsBefore\":%u,\"pointsAfter\":%u}\n",
        count, s->high, feature_capacity, s->capacity, point_capacity, gm_points_capacity(gm_state_points(s)));
    gm_state_destroy(s);
}

static void snapshot_retry(void) {
    int success = 0, rejected = 0;
    for (int site = 0; site < 300 && !success; ++site) {
        GmState *s = fixture();
        uint32_t bytes = commands(s, GM_REPLACE, 1, 0, 0);
        assert(gm_state_apply(s, bytes) == 0 && gm_state_count(s) == 1);
        gm_clock_publish(s->clock, 1);
        bytes = commands(s, GM_UPDATE, 1, 1, 1);
        assert(gm_state_apply(s, bytes) == 0 && s->pending_count == 1);
        // The replacement reuses one vacancy and also genuinely needs new slots.
        bytes = commands(s, GM_REPLACE, 257, 0, 1);
        Visible before = visible(s);
        GmHistoryId id = {.type = 1, .number = 0};
        GmStateTarget target_before; assert(gm_state_target(s, &id, &target_before));
        allocations = 0; fail_after = site;
        int result = gm_state_apply(s, bytes);
        fail_after = -1;
        if (result == 1) {
            Visible after = visible(s); assert(!memcmp(&before, &after, sizeof(before)));
            GmStateTarget target_after; assert(gm_state_target(s, &id, &target_after));
            assert(!memcmp(target_before.targets, target_after.targets, sizeof(target_before.targets)));
            assert(target_before.attributes == target_after.attributes && target_before.generation == target_after.generation);
            assert(gm_state_count(s) == 1 && s->pending_count == 1 && s->attribute_work_used == 0);
            ++rejected;
            assert(gm_state_apply(s, bytes) == 0);
        } else { assert(result == 0); success = 1; }
        assert(gm_state_count(s) == 257 && s->pending_count == 0);
        assert(s->clock->accepted == before.clock.accepted && s->clock->evaluated == before.clock.evaluated);
        for (uint32_t i = 0; i < 257; ++i) {
            id.number = i; GmStateTarget target; assert(gm_state_target(s, &id, &target));
            assert(target.targets[0] == 30 + i && target.targets[1] == 0 && target.targets[2] == 0);
            assert(gm_attributes_bytes(target.attributes) > 0);
        }
        gm_state_destroy(s);
    }
    assert(success && rejected > 0);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "add")) atomic_allocations(GM_ADD, 0, 0, 2);
    else if (!strcmp(argv[1], "add-horizontal")) atomic_allocations(GM_ADD, 1, 0, 2);
    else if (!strcmp(argv[1], "add-growth")) atomic_allocations(GM_ADD, 0, 0, 257);
    else if (!strcmp(argv[1], "update-horizontal")) atomic_allocations(GM_UPDATE, 1, 0, 2);
    else if (!strcmp(argv[1], "queued-update")) atomic_allocations(GM_UPDATE, 0, 1, 2);
    else if (!strcmp(argv[1], "queued-horizontal")) atomic_allocations(GM_UPDATE, 1, 1, 2);
    else if (!strcmp(argv[1], "rejected-attributes")) rejected_attributes();
    else if (!strcmp(argv[1], "queued-retry")) queued_retry();
    else if (!strcmp(argv[1], "snapshot-vacancies")) { snapshot_capacity(0); return 0; }
    else if (!strcmp(argv[1], "snapshot-retiring")) { snapshot_capacity(1); return 0; }
    else if (!strcmp(argv[1], "snapshot-retry")) snapshot_retry();
    else return 2;
    puts("ok"); return 0;
}
