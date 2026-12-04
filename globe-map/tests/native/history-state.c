#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Keep allocation failure and generation exhaustion controls in this host driver.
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

typedef struct {
    double id, time, x, y, z, height;
    uint32_t flags, unit, reference, placement, deleted;
    const char *text;
    int attribute;
} Record;

static GmHistoryFrame *selection(const Record *records, uint32_t count, double time) {
    GmHistory *h = gm_history_create(); assert(h); uint32_t bytes = 8;
    for (uint32_t i = 0; i < count; ++i) bytes += 120 + (records[i].text ? aligned((uint32_t)strlen(records[i].text)) : 0) + (records[i].attribute ? 32 : 0);
    unsigned char *p = gm_history_reserve(h, bytes); assert(p); memset(p, 0, bytes); set_u32(p, count);
    uint32_t at = 8;
    for (uint32_t i = 0; i < count; ++i) {
        const Record *r = records + i; unsigned char *out = p + at;
        uint32_t length = r->text ? (uint32_t)strlen(r->text) : 0, attributes = r->attribute ? 32 : 0;
        uint32_t size = 120 + aligned(length) + attributes;
        set_u32(out, size); set_u32(out + 4, r->deleted); set_u32(out + 8, r->text ? 2 : 1); set_u32(out + 12, length);
        set_f64(out + 16, r->id); set_f64(out + 24, r->time);
        set_f64(out + 48, r->x); set_f64(out + 56, r->y); set_f64(out + 64, r->z); set_f64(out + 72, r->height);
        set_u32(out + 84, r->flags); set_u32(out + 88, r->reference); set_u32(out + 92, r->unit); set_u32(out + 96, r->placement);
        set_u32(out + 112, attributes);
        if (length) memcpy(out + 120, r->text, length);
        if (attributes) {
            unsigned char *a = out + 120 + aligned(length); set_u32(a, 32); set_u32(a + 4, 1); set_u32(a + 8, 3); set_u32(a + 12, 8);
            a[16] = 'v'; set_f64(a + 17, r->attribute);
        }
        at += size;
    }
    assert(gm_history_append(h, bytes) == 0 && gm_history_seal(h) == 0);
    GmHistoryFrame *result = NULL; assert(gm_history_evaluate(h, time, -1, -1, &result) == 0);
    gm_history_destroy(h); return result;
}

static const Record initial[] = {{.id=0,.x=10,.z=7,.attribute=9}, {.text="0",.x=20,.z=8}};
static int apply(GmState *s, const GmHistoryFrame *f, const GmHistoryFrame *previous) {
    return gm_state_history(s, f, previous, 8, -1, -1, 0, 0);
}
static uint32_t handle(GmState *s, double number, const char *text) {
    for (uint32_t i = 0; i < s->high; ++i) {
        const Feature *f = s->features + i;
        if ((!text && f->type == 1 && f->number == number) || (text && f->type == 2 && f->id_length == strlen(text) && !memcmp(f->id, text, f->id_length))) return i;
    }
    return NONE;
}
static GmState *fixture(const GmHistoryFrame *f) {
    GmState *s = gm_state_create(); assert(s); assert(gm_state_bind_clock(s, &s->local_clock)); assert(apply(s, f, NULL) == 0); return s;
}

typedef struct {
    Feature features[2]; GmValue values[6]; GmPointPosition positions[2]; Pending pending[2];
    GmClock clock; uint32_t count, high, generation, pending_count; double timestamp; int changes;
} Snapshot;
static Snapshot snapshot(GmState *s) {
    Snapshot result = {0}; memcpy(result.features, s->features, sizeof(result.features));
    for (uint32_t axis = 0; axis < 3; ++axis) memcpy(result.values + axis * 2, s->values + axis * s->capacity, 2 * sizeof(GmValue));
    memcpy(result.positions, gm_points_positions(s->points), sizeof(result.positions));
    for (uint32_t i = 0; i < 2; ++i) if (s->features[i].pending) result.pending[i] = *s->features[i].pending;
    result.clock = *s->clock; result.count = s->count; result.high = s->high; result.generation = s->generation;
    result.pending_count = s->pending_count; result.timestamp = s->timestamp; result.changes = s->changes; return result;
}
static void unchanged(GmState *s, const Snapshot *before) { Snapshot after = snapshot(s); assert(!memcmp(before, &after, sizeof(after))); }

static void replacement(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); GmState *s = fixture(f);
    assert(s->count == 2 && gm_state_changes(s) && gm_points_statistics(s->points)[1] == 1);
    uint32_t a = handle(s, 0, NULL), b = handle(s, 0, "0"); assert(a != b);
    assert(gm_points_get(s->points, a)[2] == 7 && gm_points_get(s->points, b)[2] == 8);
    uint32_t generation = s->features[a].generation; assert(gm_state_tick(s, 100) == 0);
    double puts = gm_points_statistics(s->points)[1]; assert(apply(s, f, f) == 0 && !gm_state_changes(s));
    assert(s->features[a].generation == generation && gm_points_statistics(s->points)[1] == puts);
    Record next[] = {{.id=0,.x=30,.z=9,.attribute=10}, {.text="0",.x=40,.z=10}};
    GmHistoryFrame *g = selection(next, 2, 0); assert(apply(s, g, f) == 0 && gm_state_changes(s));
    assert(gm_points_statistics(s->points)[1] == puts + 1 && s->features[a].generation == generation);
    assert(s->features[a].timestamp == 100 && s->clock->accepted == 0 && s->clock->evaluated == 100);
    gm_history_frame_destroy(f); gm_history_frame_destroy(g);
    unsigned char attr[32]; assert(gm_attributes_write(s->features[a].attributes, attr, 0, 0, 0) == 32 && f64(attr + 17) == 10);
    gm_state_destroy(s);
}

static void generations(void) {
    Record records[] = {{.id=0,.time=0,.x=10}, {.id=0,.time=10,.deleted=1}, {.id=0,.time=20,.x=10}};
    GmHistoryFrame *first = selection(records, 3, 0), *last = selection(records, 3, 20), *empty = selection(records, 3, 10);
    GmState *s = fixture(first); uint32_t before = s->features[handle(s, 0, NULL)].generation;
    assert(apply(s, last, first) == 0); uint32_t after = s->features[handle(s, 0, NULL)].generation; assert(after > before);
    assert(apply(s, empty, last) == 0 && s->count == 0);
    assert(apply(s, last, empty) == 0 && s->features[handle(s, 0, NULL)].generation > after);
    before = s->generation;
    assert(gm_state_history(s, last, NULL, 24, -1, -1, 0, 0) == 0 && s->generation == before + 1);
    gm_state_destroy(s); gm_history_frame_destroy(first); gm_history_frame_destroy(last); gm_history_frame_destroy(empty);
}

static void check_height(const Record *record, uint32_t flags, int placement, int unit, uint32_t reference, uint32_t correction,
    double z, uint32_t expected_mode, uint32_t expected_present, uint32_t expected_reference, uint32_t expected_correction) {
    GmHistoryFrame *f = selection(record, 1, 0); GmState *s = gm_state_create(); assert(s);
    assert(gm_state_history(s, f, NULL, flags, placement, unit, reference, correction) == 0);
    const GmPointPosition *point = gm_points_positions(s->points) + handle(s, record->id, record->text);
    assert(fabs(point->coordinates[2] - z) < 1e-10);
    GmPointPlacement expected = {expected_mode, expected_present, expected_reference, expected_correction};
    assert(!memcmp(&point->placement, &expected, sizeof(expected)));
    gm_state_destroy(s); gm_history_frame_destroy(f);
}
static void heights(void) {
    Record raw = {.id=0,.z=17}, missing = {.id=0,.z=17,.flags=GM_HISTORY_FLAG_HEIGHT,.reference=9,.unit=1};
    Record value = {.id=0,.flags=GM_HISTORY_FLAG_HEIGHT|GM_HISTORY_FLAG_HEIGHT_VALUE,.height=100,.reference=9,.unit=1,.placement=2};
    check_height(&raw, 8, -1, -1, 0, 0, 17, 0, 1, 0, 0);
    check_height(&raw, 9, -1, -1, 0, 0, 0, 0, 1, 0, 0);
    check_height(&raw, 1, -1, -1, 0, 0, 0, 1, 0, UINT32_MAX, 0);
    check_height(&missing, 8, -1, -1, 0, 0, 0, 0, 1, 0, 0);
    check_height(&missing, 1, -1, -1, 0, 0, 0, 1, 0, 9, 0);
    check_height(&value, 8, -1, -1, 0, 0, 30.48, 2, 1, 9, 0);
    check_height(&value, 1, 0, 0, 33, 77, 100, 0, 1, 33, 77);
    check_height(&value, 5, -1, -1, 0, 0, 0, 0, 1, 0, 0);
    check_height(&value, 3, 0, -1, 0, 0, 0, 0, 1, 0, 0);
    check_height(&value, 1, 1, -1, 0, 0, 30.48, 1, 1, 9, 0);
    missing.placement = 1; check_height(&missing, 8, -1, -1, 0, 0, 0, 1, 0, 9, 0);
}

static GmCoordinateBatch *pending(GmState *s, double time) {
    uint32_t bytes = GM_HEADER + 2 * (GM_RECORD + 8);
    unsigned char *input = gm_state_reserve(s, 0, bytes); assert(input); memset(input, 0, bytes); set_u32(input, bytes); set_u32(input + 4, 2);
    for (uint32_t i = 0; i < 2; ++i) {
        unsigned char *r = input + GM_HEADER + i * (GM_RECORD + 8); set_u32(r, GM_RECORD + 8); set_u32(r + GM_OP, GM_QUERY); set_u32(r + GM_ID_TYPE, i ? 2 : 1);
        if (i) { set_u32(r + GM_ID_OFFSET, GM_RECORD); set_u32(r + GM_ID_LENGTH, 1); r[GM_RECORD] = '0'; }
    }
    GmCoordinateBatch *b = gm_state_batch_create(s, bytes); assert(b);
    double *values = gm_state_batch_reserve(b, 16); assert(values); values[0] = 90; values[1] = 80;
    gm_clock_publish(s->clock, 1); assert(gm_state_batch_apply(b, 2, 1, 0, time, 0) == 0); return b;
}
static void invalid(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); GmState *s = fixture(f);
    GmCoordinateBatch *b = pending(s, 100); Snapshot before = snapshot(s);
    uint32_t count; GmHistoryPoint *points = (GmHistoryPoint *)gm_history_frame_points(f, &count);
    double value = points[1].position[2]; points[1].position[2] = NAN;
    assert(apply(s, f, f) == -2); unchanged(s, &before); points[1].position[2] = value;
    assert(gm_state_history(s, f, f, 32, -1, -1, 0, 0) < 0); unchanged(s, &before);
    assert(gm_state_history(s, f, f, 9, 3, -1, 0, 0) < 0); unchanged(s, &before);
    assert(gm_state_history(s, f, f, 9, -1, 2, 0, 0) < 0); unchanged(s, &before);
    assert(gm_state_history(s, f, f, 9, 1, -1, 0, 1) < 0); unchanged(s, &before);
    GmHistoryId saved_id = points[1].id; points[1].id = points[0].id;
    assert(apply(s, f, f) == -2); unchanged(s, &before); points[1].id = saved_id;
    // A retained frame must supply immutable attributes. A borrowed mutable
    // owner cannot be transferred, even after an earlier row retained safely.
    unsigned char encoded[32]; assert(gm_attributes_write(points[0].attributes, encoded, 0, 0, 0) == 32);
    GmAttributes *mutable = NULL; assert(gm_attributes_patch(NULL, encoded, sizeof(encoded), 0, 1, &mutable) == 1);
    points[1].attributes = mutable;
    assert(apply(s, f, f) == 1); unchanged(s, &before);
    points[1].attributes = NULL; gm_attributes_destroy(mutable);
    s->generation = UINT32_MAX; before = snapshot(s);
    assert(gm_state_history(s, f, f, 24, -1, -1, 0, 0) == 2); unchanged(s, &before);
    s->generation = 2; s->points->generation = UINT32_MAX; before = snapshot(s);
    assert(gm_state_history(s, f, f, 24, -1, -1, 0, 0) == 2); unchanged(s, &before);
    gm_state_batch_destroy(b); gm_state_destroy(s); gm_history_frame_destroy(f);
}

static void reorder(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); GmState *s = fixture(f);
    uint32_t numeric = handle(s, 0, NULL), text = handle(s, 0, "0");
    Record records[] = {{.text="0",.x=20,.z=8}, {.id=0,.x=10,.z=7,.attribute=11}, {.id=8,.x=80,.z=9}};
    GmHistoryFrame *g = selection(records, 3, 0); double puts = gm_points_statistics(s->points)[1];
    assert(apply(s, g, f) == 0 && s->count == 3);
    assert(handle(s, 0, NULL) == numeric && handle(s, 0, "0") == text);
    assert(gm_points_statistics(s->points)[1] == puts + 1);
    assert(gm_points_get(s->points, numeric)[0] == 10 && gm_points_get(s->points, text)[0] == 20);
    assert(gm_points_get(s->points, handle(s, 8, NULL))[0] == 80);
    // Exhaustion only prevents creation; unchanged existing identities remain valid.
    s->generation = s->points->generation = UINT32_MAX;
    assert(apply(s, g, g) == 0 && !gm_state_changes(s));
    records[0].x = 30; records[1].x = 40; records[2].x = 90;
    GmHistoryFrame *last = selection(records, 3, 0); assert(apply(s, last, g) == 0 && gm_state_changes(s));
    assert(gm_points_get(s->points, numeric)[0] == 40 && gm_points_get(s->points, text)[0] == 30);
    assert(gm_points_get(s->points, handle(s, 8, NULL))[0] == 90);
    gm_state_destroy(s); gm_history_frame_destroy(f); gm_history_frame_destroy(g); gm_history_frame_destroy(last);
}

static void empty_identity(void) {
    Record record = {.text="",.x=25,.z=7}; GmHistoryFrame *f = selection(&record, 1, 0); GmState *s = fixture(f);
    uint32_t bytes = GM_HEADER + GM_RECORD;
    unsigned char *input = gm_state_reserve(s, 0, bytes); assert(input); memset(input, 0, bytes);
    set_u32(input, bytes); set_u32(input + 4, 1);
    unsigned char *r = input + GM_HEADER; set_u32(r, GM_RECORD); set_u32(r + GM_OP, GM_QUERY);
    set_u32(r + GM_ID_TYPE, 2); set_u32(r + GM_ID_OFFSET, GM_RECORD);
    const uint32_t *handles = gm_state_resolve(s, bytes, 1); assert(handles && handles[0] != NONE);
    assert(gm_points_get(s->points, handles[0])[0] == 25);
    uint32_t output = gm_state_query(s, bytes, 0, 0); assert(output > GM_HEADER);
    assert(gm_state_reserve(s, 1, output) && gm_state_query(s, bytes, 0, 0) == output);
    uint32_t token = gm_state_subscribe(s, bytes, GM_FIELD_RAW); assert(token);
    set_u32(input + GM_BATCH_OP, GM_REPLACE); set_u32(r + GM_OP, GM_REPLACE); set_u32(r + GM_FLAGS, GM_POSITION);
    for (uint32_t axis = 0; axis < 3; ++axis) {
        set_u32(r + GM_ITEMS + axis * GM_ITEM_SIZE, GM_ITEM_HAS_VALUE);
        set_f64(r + GM_ITEMS + axis * GM_ITEM_SIZE + GM_ITEM_VALUE, axis == 0 ? 30 : 0);
    }
    assert(gm_state_apply(s, bytes) == 0 && s->count == 1 && gm_points_get(s->points, 0)[0] == 30);
    gm_state_unsubscribe(s, token); gm_state_destroy(s); gm_history_frame_destroy(f);
}

static void publication(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); GmState *s = fixture(f);
    GmCoordinateBatch *b = pending(s, 100); GmClock clock = *s->clock;
    assert(s->pending_count == 2 && apply(s, f, f) == 0 && gm_state_changes(s));
    assert(!s->pending && s->pending_count == 0 && !memcmp(&clock, s->clock, sizeof(clock)));
    assert(gm_points_get(s->points, handle(s, 0, NULL))[0] == 10);
    gm_clock_publish(s->clock, 0); assert(gm_scene_tick(s->clock, 100) == 100);
    assert(gm_points_get(s->points, handle(s, 0, NULL))[0] == 10);
    gm_state_batch_destroy(b); gm_state_destroy(s); gm_history_frame_destroy(f);
}

static void allocation(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); Record *records = calloc(300, sizeof(*records)); assert(records);
    for (uint32_t i = 0; i < 300; ++i) records[i] = (Record){.id=i,.x=i};
    records[1].text = "0"; GmHistoryFrame *g = selection(records, 300, 0); free(records);
    int success = 0;
    for (int fail = 0; fail < 60 && !success; ++fail) {
        GmState *s = fixture(f); GmCoordinateBatch *b = pending(s, 100); Snapshot before = snapshot(s);
        fail_after = fail; allocations = 0; int result = apply(s, g, f); fail_after = -1;
        assert(result == 0 || result == 1); success = result == 0;
        if (result) unchanged(s, &before);
        assert(apply(s, g, f) == 0 && s->count == 300 && !s->pending);
        gm_state_batch_destroy(b); gm_state_destroy(s);
    }
    assert(success); gm_history_frame_destroy(g); gm_history_frame_destroy(f);
}

static void isolation(void) {
    GmHistoryFrame *f = selection(initial, 2, 0); GmClock *clock = gm_clock_create(); assert(clock);
    GmState *a = gm_state_create(), *b = gm_state_create(); assert(a && b);
    assert(gm_state_bind_clock(a, clock) && gm_state_bind_clock(b, clock));
    assert(apply(a, f, NULL) == 0 && apply(b, f, NULL) == 0);
    GmCoordinateBatch *batch = pending(b, 50); Snapshot before = snapshot(b);
    GmHistoryFrame *empty = selection(NULL, 0, 0); assert(apply(a, empty, f) == 0 && a->count == 0);
    unchanged(b, &before); gm_clock_publish(clock, 0); assert(gm_scene_tick(clock, 50) == 50);
    assert(gm_points_get(b->points, handle(b, 0, NULL))[0] == 90);
    gm_state_batch_destroy(batch); gm_state_destroy(a); gm_state_destroy(b); gm_clock_destroy(clock);
    gm_history_frame_destroy(empty); gm_history_frame_destroy(f);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "replacement")) replacement();
    else if (!strcmp(argv[1], "generation")) generations();
    else if (!strcmp(argv[1], "height")) heights();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "reorder")) reorder();
    else if (!strcmp(argv[1], "empty-id")) empty_identity();
    else if (!strcmp(argv[1], "publication")) publication();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "isolation")) isolation();
    else return 2;
    const double *memory = gm_history_memory(); for (int i = 0; i < 6; ++i) assert(memory[i] == 0);
    puts("ok"); return 0;
}
