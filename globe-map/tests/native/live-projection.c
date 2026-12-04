#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int fail_after = -1, allocations;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
static void *checked_realloc(void *pointer, size_t bytes) { return reject_allocation() ? NULL : realloc(pointer, bytes); }
#define malloc checked_malloc
#define calloc checked_calloc
#define realloc checked_realloc
// Include scalar owners in the same fault sequence as projection and source
// admission; private decoding names are isolated from the source driver below.
#define u32 attributes_u32
#define f64 attributes_f64
#define aligned attributes_aligned
#include "attributes.c"
#undef u32
#undef f64
#undef aligned
#include "points.c"
#include "state.c"
#define equal_id projection_id_equal
#include "../../native/live-projection.c"
#undef equal_id
#undef malloc
#undef calloc
#undef realloc

static uint32_t input(GmLiveProjection *owner, double x, double version,
    double lifetime, int invalid_tail, int height, int attribute) {
    uint32_t count = invalid_tail ? 2 : 1;
    uint32_t stride = GM_PROJECTION_RECORD + (attribute ? 32 : 0);
    uint32_t bytes = 3 * GM_ITEM_SIZE + GM_PROJECTION_HEADER + count * stride;
    unsigned char *input = gm_live_projection_reserve(owner, bytes); assert(input); memset(input, 0, bytes);
    for (uint32_t axis = 0; axis < 3; ++axis) {
        unsigned char *item = input + axis * GM_ITEM_SIZE;
        set_u32(item, GM_ITEM_SET); set_u32(item + GM_ITEM_MODE, 1); set_f64(item + GM_ITEM_DURATION, 1000);
    }
    unsigned char *raw = input + 3 * GM_ITEM_SIZE; set_u32(raw, count);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = raw + GM_PROJECTION_HEADER + i * stride;
        set_u32(r, stride); set_u32(r + GM_PROJECTION_ID_TYPE, 1); set_f64(r + GM_PROJECTION_ID_NUMBER, i + 1);
        set_f64(r + GM_PROJECTION_LIFETIME, lifetime); set_f64(r + GM_PROJECTION_VERSION, version);
        set_f64(r + GM_PROJECTION_LONGITUDE, x); set_f64(r + GM_PROJECTION_LATITUDE, i ? 100 : 0);
        if (height) {
            set_u32(r + GM_PROJECTION_HEIGHT_FLAGS, 3); set_f64(r + GM_PROJECTION_HEIGHT, 100);
            set_u32(r + GM_PROJECTION_REFERENCE, 1); set_u32(r + GM_PROJECTION_UNIT, height == 2);
        }
        if (attribute) {
            set_u32(r + GM_PROJECTION_ATTRIBUTES, 32);
            unsigned char *a = r + GM_PROJECTION_RECORD;
            set_u32(a, 32); set_u32(a + 4, 1); set_u32(a + 8, 3); set_u32(a + 12, 8);
            a[16] = 'v'; set_f64(a + 17, x);
        }
    }
    return bytes;
}

static GmLivePreparation *prepare(GmLiveProjection *owner, double x, double version,
    double lifetime, int snapshot, int invalid_tail, int height, int attribute) {
    uint32_t bytes = input(owner, x, version, lifetime, invalid_tail, height, attribute);
    return gm_live_projection_prepare(owner, bytes, 100, 0, -1, -1, 0, 0, snapshot);
}

static void apply(GmLivePreparation *p, int snapshot) {
    assert(p);
    if (snapshot) assert(gm_live_projection_apply(p, GM_REPLACE) == 0);
    else {
        assert(gm_live_projection_apply(p, GM_REMOVE) == 0);
        assert(gm_live_projection_apply(p, GM_ADD) == 0);
        assert(gm_live_projection_apply(p, GM_UPDATE) == 0);
    }
    gm_live_projection_discard(p);
}

static void allocation_failures(const char *scenario) {
    int accepted = 0, rejected = 0;
    for (int site = 0; site < 200 && !accepted; ++site) {
        GmState *s = gm_state_create(); assert(s);
        GmLiveProjection *owner = gm_live_projection_create(s); assert(owner);
        apply(prepare(owner, 0, 1, 1, 1, 0, 0, 1), 1);
        int preparing = !strcmp(scenario, "prepare-allocation");
        uint32_t operation = !strcmp(scenario, "replace-allocation") ? GM_REPLACE :
            !strcmp(scenario, "add-allocation") ? GM_ADD : GM_UPDATE;
        GmLivePreparation *p = preparing ? NULL : prepare(owner, 10, 2, operation == GM_ADD ? 2 : 1,
            operation == GM_REPLACE, 0, 0, 1);
        if (!preparing && operation != GM_REPLACE) {
            assert(p && gm_live_projection_apply(p, GM_REMOVE) == 0);
            if (operation == GM_UPDATE) assert(gm_live_projection_apply(p, GM_ADD) == 0);
        }
        if (!preparing && operation == GM_UPDATE) gm_clock_publish(s->clock, 1);
        uint32_t count = s->count, generation = s->generation;
        GmValue value = s->values[0]; GmClock clock = *s->clock;
        uint64_t serial = owner->serial;
        double memory[17]; memcpy(memory, gm_live_projection_memory(), sizeof(memory));
        double attribute_memory[2]; memcpy(attribute_memory, gm_attributes_memory(), sizeof(attribute_memory));
        allocations = 0; fail_after = site;
        int status;
        if (preparing) {
            p = prepare(owner, 10, 2, 1, 0, 0, 0, 1);
            status = p ? 0 : gm_live_projection_error(owner);
        } else status = gm_live_projection_apply(p, operation);
        fail_after = -1;
        if (!preparing) assert(s->attribute_work_used == 0);
        if (status) {
            assert(status == 1); ++rejected;
            assert(!memcmp(memory, gm_live_projection_memory(), sizeof(memory)));
            assert(!memcmp(attribute_memory, gm_attributes_memory(), sizeof(attribute_memory)));
            assert(s->count == count && s->generation == generation && owner->serial == serial);
            assert(!memcmp(&value, &s->values[0], sizeof(value)) && !memcmp(&clock, s->clock, sizeof(clock)));
            assert(!s->pending);
            // The same owner/preparation remains usable after the rejected allocation.
            if (preparing) {
                p = prepare(owner, 10, 2, 1, 0, 0, 0, 1); assert(p);
                apply(p, 0); p = NULL;
            } else assert(gm_live_projection_apply(p, operation) == 0);
        } else accepted = 1;
        gm_live_projection_discard(p);
        gm_live_projection_destroy(owner); gm_state_destroy(s);
        for (unsigned i = 0; i < 17; ++i) assert(gm_live_projection_memory()[i] == 0);
        assert(gm_attributes_memory()[0] == 0 && gm_attributes_memory()[1] == 0);
    }
    assert(accepted && rejected > 0);
}

static void source_command(GmState *s, uint32_t operation, double x, double time) {
    uint32_t bytes = GM_HEADER + GM_RECORD;
    unsigned char *data = gm_state_reserve(s, 0, bytes); assert(data); memset(data, 0, bytes);
    set_u32(data, bytes); set_u32(data + 4, 1);
    unsigned char *r = data + GM_HEADER;
    set_u32(r, GM_RECORD); set_u32(r + GM_OP, operation);
    set_u32(r + GM_ID_TYPE, 1); set_f64(r + GM_ID_NUMBER, 1); set_f64(r + GM_TIME, time);
    if (operation != GM_REMOVE) {
        set_u32(r + GM_FLAGS, operation == GM_ADD ? GM_POSITION : 1);
        uint32_t axes = operation == GM_ADD ? 3 : 1;
        for (uint32_t axis = 0; axis < axes; ++axis) {
            unsigned char *item = r + GM_ITEMS + axis * GM_ITEM_SIZE;
            set_u32(item, GM_ITEM_HAS_VALUE); set_f64(item + GM_ITEM_VALUE, axis ? 0 : x);
        }
    }
    assert(gm_state_apply(s, bytes) == 0);
}

static void malformed_input(GmLiveProjection *owner, const char *scenario) {
    GmState *s = owner->state;
    GmLivePreparation *older = prepare(owner, 5, 2, 1, 0, 0, 0, 0); assert(older);
    int duplicate = !strcmp(scenario, "duplicate-ids");
    uint32_t bytes = input(owner, 10, 3, 1, duplicate, 0, !duplicate);
    unsigned char *r = owner->input + 3 * GM_ITEM_SIZE + GM_PROJECTION_HEADER;
    if (duplicate) {
        set_f64(r + GM_PROJECTION_RECORD + GM_PROJECTION_LATITUDE, 0);
        set_f64(r + GM_PROJECTION_RECORD + GM_PROJECTION_ID_NUMBER, 1);
    } else if (!strcmp(scenario, "utf8-id") || !strcmp(scenario, "utf8-segment")) {
        set_u32(r + GM_PROJECTION_ATTRIBUTES, 0);
        if (!strcmp(scenario, "utf8-id")) {
            set_u32(r + GM_PROJECTION_ID_TYPE, 2); set_u32(r + GM_PROJECTION_ID_LENGTH, 25);
        } else {
            set_u32(r + GM_PROJECTION_SEGMENT_TYPE, 2); set_u32(r + GM_PROJECTION_SEGMENT_LENGTH, 25);
        }
        memset(r + GM_PROJECTION_RECORD, 0, 32); r[GM_PROJECTION_RECORD] = 0xc0;
    } else if (!strcmp(scenario, "utf8-key")) r[GM_PROJECTION_RECORD + 16] = 0xc0;
    else {
        unsigned char *a = r + GM_PROJECTION_RECORD;
        set_u32(a + 8, 4); a[17] = 0xed; a[18] = 0xa0; a[19] = 0x80;
    }
    uint64_t serial = owner->serial;
    assert(!gm_live_projection_prepare(owner, bytes, 100, 0, -1, -1, 0, 0, 0));
    assert(gm_live_projection_error(owner) < 0 && owner->serial == serial);
    assert(s->count == 1 && s->values[0].target == 0);
    apply(older, 0); assert(s->values[0].target == 5);
}

static void time_contract(GmLiveProjection *owner) {
    GmState *s = owner->state;
    source_command(s, GM_UPDATE, 0, 300);
    assert(s->clock->accepted == 300);
    // A same-target selection generates no UPDATE and does not advance the clock.
    apply(prepare(owner, 0, 2, 1, 0, 0, 0, 0), 0);
    assert(s->clock->accepted == 300);
    assert(!prepare(owner, 10, 3, 1, 0, 0, 0, 0));
    assert(s->values[0].target == 0 && s->clock->accepted == 300);
    uint32_t bytes = input(owner, 10, 3, 1, 1, 0, 0);
    unsigned char *r = owner->input + 3 * GM_ITEM_SIZE + GM_PROJECTION_HEADER;
    memset(r + GM_PROJECTION_LIFETIME, 0, GM_PROJECTION_RECORD - GM_PROJECTION_LIFETIME);
    set_u32(r + GM_PROJECTION_OPERATION, 1);
    set_f64(r + GM_PROJECTION_RECORD + GM_PROJECTION_LATITUDE, 0);
    apply(gm_live_projection_prepare(owner, bytes, 100, 0, -1, -1, 0, 0, 0), 0);
    assert(s->count == 1 && s->clock->accepted == 300);
    apply(prepare(owner, 10, 4, 1, 1, 0, 0, 0), 1);
    assert(s->values[0].target == 10 && s->clock->accepted == 300);
    bytes = input(owner, 10, 5, 1, 0, 0, 0);
    for (uint32_t i = 0; i < 3; ++i) {
        double invalid = i == 0 ? NAN : i == 1 ? INFINITY : -1;
        assert(!gm_live_projection_prepare(owner, bytes, invalid, 0, -1, -1, 0, 0, 0));
        assert(s->values[0].target == 10 && s->clock->accepted == 300);
    }
}

static void phase_recheck(GmLiveProjection *owner, const char *scenario) {
    GmState *s = owner->state;
    int readded = !strcmp(scenario, "readded-target");
    GmLivePreparation *p = prepare(owner, readded ? 10 : 0, readded ? 2 : 1, 1, 0, 0, 0, 0); assert(p);
    assert(gm_live_projection_apply(p, GM_REMOVE) == 0);
    if (readded) {
        source_command(s, GM_REMOVE, 0, 0);
        source_command(s, GM_ADD, 99, 0);
    }
    uint32_t generation = s->features[0].generation;
    assert(gm_live_projection_apply(p, GM_ADD) == 0);
    source_command(s, GM_UPDATE, 99, !strcmp(scenario, "phase-time") ? 200 : 50);
    GmValue before = s->values[0]; GmClock clock = *s->clock;
    int status = gm_live_projection_apply(p, GM_UPDATE);
    if (!strcmp(scenario, "phase-time")) {
        assert(status < 0 && !memcmp(&before, &s->values[0], sizeof(before)));
        assert(!memcmp(&clock, s->clock, sizeof(clock)) && p->phase == GM_UPDATE);
    } else {
        assert(status == 0 && s->values[0].target == (readded ? 10 : 0));
        assert(s->features[0].generation == generation);
    }
    gm_live_projection_discard(p);
}

static void overflow_preflight(GmLiveProjection *owner) {
    GmState *s = owner->state;
    apply(prepare(owner, -DBL_MAX, 2, 1, 1, 0, 0, 0), 1);
    uint64_t serial = owner->serial;
    assert(!prepare(owner, DBL_MAX, 3, 1, 0, 0, 0, 0));
    assert(gm_live_projection_error(owner) < 0 && owner->serial == serial);
    assert(s->count == 1 && s->values[0].target == -DBL_MAX);
    uint32_t bytes = input(owner, -DBL_MAX, 3, 1, 0, 0, 0);
    set_f64(owner->input + GM_ITEM_DURATION, NAN);
    assert(!gm_live_projection_prepare(owner, bytes, 100, 0, -1, -1, 0, 0, 0));
    assert(s->values[0].target == -DBL_MAX);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (strstr(argv[1], "allocation")) { allocation_failures(argv[1]); puts("ok"); return 0; }
    GmState *s = gm_state_create(); assert(s);
    GmLiveProjection *owner = gm_live_projection_create(s); assert(owner);
    int height = !strcmp(argv[1], "height");
    int attributes = !strcmp(argv[1], "attributes") || !strcmp(argv[1], "owner-lifetime") || !strcmp(argv[1], "observation");
    apply(prepare(owner, 0, 1, 1, 1, 0, height, attributes), 1);
    uint32_t generation = s->features[0].generation;
    if (!strcmp(argv[1], "observation")) {
        const double *work = gm_live_projection_observe(1);
        apply(prepare(owner, 10, 2, 1, 0, 0, 0, 1), 0);
        assert(work[0] == 1 && work[1] == 0 && work[2] == 0);
        assert(work[3] > 0 && work[4] > 0 && work[5] > 0);
        assert(work[8] == 1 && work[13] == 1 && work[18] == 2);
        assert(work[19] == 2 && work[21] == 1);
        assert(work[6] == 0 && work[7] == 0);
        double previous[28]; memcpy(previous, gm_live_projection_observe(0), sizeof(previous));
        apply(prepare(owner, 20, 3, 1, 0, 0, 0, 1), 0);
        assert(!memcmp(previous, work, sizeof(previous)) && s->values[0].target == 20);
    } else if (!strncmp(argv[1], "utf8-", 5) || !strcmp(argv[1], "duplicate-ids")) malformed_input(owner, argv[1]);
    else if (!strcmp(argv[1], "time-contract")) time_contract(owner);
    else if (!strcmp(argv[1], "external-target") || !strcmp(argv[1], "readded-target") || !strcmp(argv[1], "phase-time")) phase_recheck(owner, argv[1]);
    else if (!strcmp(argv[1], "derived-overflow")) overflow_preflight(owner);
    else if (!strcmp(argv[1], "owner-lifetime")) {
        GmLivePreparation *old = prepare(owner, 1, 2, 1, 0, 0, 0, 0); assert(old);
        GmLivePreparation *latest = prepare(owner, 2, 3, 1, 0, 0, 0, 0); assert(latest);
        assert(gm_live_projection_apply(old, GM_REMOVE) == 2);
        gm_live_projection_discard(old);
        // Destroying the owner also discards latest, while source-owned attributes survive.
        gm_live_projection_destroy(owner);
        assert(s->count == 1 && s->values[0].target == 0);
        unsigned char out[32]; assert(gm_attributes_write(s->features[0].attributes, out, 0, 0, 0) == 32);
        assert(f64(out + 17) == 0);
        gm_state_destroy(s); puts("ok"); return 0;
    } else if (!strcmp(argv[1], "completed-phase")) {
        GmLivePreparation *p = prepare(owner, 10, 2, 1, 1, 0, 0, 0); assert(p);
        assert(gm_live_projection_apply(p, GM_REPLACE) == 0);
        assert(gm_live_projection_apply(p, 0) < 0);
        assert(gm_live_projection_apply(p, UINT32_MAX) < 0);
        assert(s->count == 1 && s->values[0].target == 10);
        gm_live_projection_discard(p);
    } else if (!strcmp(argv[1], "same-snapshot")) {
        assert(gm_state_changes(s));
        apply(prepare(owner, 0, 2, 1, 1, 0, 0, 0), 1);
        assert(!gm_state_changes(s));
    } else if (!strcmp(argv[1], "invalid-tail")) {
        assert(!prepare(owner, 10, 2, 1, 0, 1, 0, 0));
        assert(gm_live_projection_error(owner) < 0);
        assert(s->count == 1 && s->values[0].target == 0 && s->features[0].generation == generation);
    } else if (!strcmp(argv[1], "lifetime")) {
        GmLivePreparation *p = prepare(owner, 10, 2, 2, 0, 0, 0, 0); assert(p);
        assert(gm_live_projection_apply(p, GM_REMOVE) == 0); assert(s->count == 0);
        assert(gm_live_projection_apply(p, GM_ADD) == 0); assert(s->count == 1);
        assert(s->features[0].generation != generation && s->values[0].current == 10);
        assert(gm_live_projection_apply(p, GM_UPDATE) == 0); gm_live_projection_discard(p);
    } else if (!strcmp(argv[1], "reentry")) {
        GmLivePreparation *p = prepare(owner, 10, 2, 1, 0, 0, 0, 0); assert(p);
        assert(gm_live_projection_apply(p, GM_REMOVE) == 0);
        apply(prepare(owner, 20, 3, 1, 0, 0, 0, 0), 0);
        assert(gm_live_projection_apply(p, GM_ADD) == 2);
        assert(s->values[0].target == 20); gm_live_projection_discard(p);
    } else if (height) {
        apply(prepare(owner, 10, 2, 1, 0, 0, 2, 0), 0);
        assert(s->values[0].current == 10 && s->values[0].target == 10);
        assert(fabs(s->values[2 * s->capacity].target - 30.48) < 1e-12);
    } else {
        apply(prepare(owner, 10, 2, 1, 0, 0, 0, attributes), 0);
        assert(s->values[0].current == 0 && s->values[0].target == 10);
        GmValue before = s->values[0];
        apply(prepare(owner, 10, 3, 1, 0, 0, 0, attributes), 0);
        assert(!memcmp(&before, &s->values[0], sizeof(before)));
        if (attributes) {
            unsigned char out[32]; assert(gm_attributes_write(s->features[0].attributes, out, 0, 0, 0) == 32);
            assert(f64(out + 17) == 10);
        }
    }
    gm_live_projection_destroy(owner); gm_state_destroy(s);
    for (unsigned i = 0; i < 17; ++i) assert(gm_live_projection_memory()[i] == 0);
    assert(gm_attributes_memory()[0] == 0 && gm_attributes_memory()[1] == 0);
    puts("ok"); return 0;
}
