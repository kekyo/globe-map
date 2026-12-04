// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-store.h"
#include "allocation-observation.h"
#include "live-base.h"
#include "json-size.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define LIVE_SAFE UINT64_C(9007199254740991)
#define LIVE_DATE 8640000000000000.0
#define LIVE_BUCKETS 8192u
#define LIVE_ID_NEGATIVE_ZERO 256u
#define LIVE_SEGMENT_NEGATIVE_ZERO 512u

typedef struct LiveKey LiveKey;
typedef struct LiveObservation LiveObservation;
typedef struct LiveEntry LiveEntry;
typedef struct LiveDelta LiveDelta;
typedef struct LiveDeadline LiveDeadline;
typedef struct LiveDeadlines LiveDeadlines;
typedef struct LiveDirty LiveDirty;

typedef union {
    struct { size_t size; uint32_t category; } data;
    double alignment;
    void *pointer_alignment;
} LiveAllocation;

static double live_memory[10], live_work[8];
static int live_observing;
static uint64_t live_sequence;

static void *live_alloc(size_t size, uint32_t category) {
    if (size > SIZE_MAX - sizeof(LiveAllocation)) return NULL;
    LiveAllocation *block = malloc(sizeof(*block) + size);
    if (!block) return NULL;
    block->data.size = sizeof(*block) + size;
    block->data.category = category;
    gm_allocation_add(GM_ALLOCATION_STORE, block->data.size);
    live_memory[category] += (double)block->data.size;
    memset(block + 1, 0, size);
    return block + 1;
}

static void live_category(void *pointer, uint32_t category) {
    if (!pointer) return;
    LiveAllocation *block = (LiveAllocation *)pointer - 1;
    live_memory[block->data.category] -= (double)block->data.size;
    block->data.category = category;
    live_memory[category] += (double)block->data.size;
}

static void live_free(void *pointer) {
    if (!pointer) return;
    LiveAllocation *block = (LiveAllocation *)pointer - 1;
    live_memory[block->data.category] -= (double)block->data.size;
    gm_allocation_remove(GM_ALLOCATION_STORE, block->data.size);
    free(block);
}

static uint32_t live_u32(const unsigned char *p) { uint32_t n; memcpy(&n, p, 4); return n; }
static double live_f64(const unsigned char *p) { double n; memcpy(&n, p, 8); return n; }
static void live_put32(unsigned char *p, uint32_t n) { memcpy(p, &n, 4); }
static void live_put64(unsigned char *p, double n) { memcpy(p, &n, 8); }
static uint64_t live_align(uint64_t n) { return (n + 7) & ~UINT64_C(7); }
static int live_utc(double n) { return isfinite(n) && floor(n) == n && fabs(n) <= LIVE_DATE; }
static int live_nonnegative(double n) { return isfinite(n) && floor(n) == n && n >= 0 && n <= (double)LIVE_SAFE; }

struct LiveKey {
    GmLiveStore *registry;
    LiveKey *next;
    uint32_t references, hash, type, length;
    double number;
    uint64_t json_bytes;
    const void *validation_owner;
    int validation_timeless;
    uint32_t validation_receipt;
    unsigned char text[];
};

struct LiveObservation {
    uint32_t references, flags;
    LiveKey *id, *segment;
    double position[3], observed, end;
    GmHistoryHeight height;
    GmHistoryMetadata metadata;
    GmAttributes *attributes;
    uint64_t raw_bytes, point_bytes, height_bytes, metadata_bytes;
};

typedef struct {
    uint64_t sequence, generation, segment;
    double received, event, issued;
    uint32_t flags; /* event=1, issued property=2, issued value=4, uncertain=8. */
} LiveStamp;

struct LiveEntry {
    LiveEntry *hash_next, *previous, *next;
    LiveKey *key;
    LiveObservation *observation;
    LiveStamp stamp;
    uint64_t lifetime, order, display_sequence, display_lifetime;
    uint32_t normalized;
};

typedef struct {
    LiveEntry **buckets, *first, *last;
    uint32_t count, deleted;
    uint64_t bytes, next_order, shared_snapshot, display_clear_sequence;
    double snapshot_time;
    LiveStamp latest;
    int present, complete;
} LiveView;

typedef struct {
    LiveKey *id;
    LiveObservation *observation;
    LiveStamp stamp;
    uint32_t eligible;
} LiveOperation;

struct GmLiveReceipt {
    uint32_t references, count, kind, first_row, arrival, event_eligible;
    uint64_t previous_arrival;
    LiveStamp stamp;
    LiveOperation *operations;
    uint64_t full_bytes, operation_bytes;
};

struct LiveDelta {
    LiveDelta *hash_next;
    LiveEntry *before, *after;
    int exists, dirty_planned;
};

typedef struct {
    LiveView *base;
    LiveDelta **buckets, *deltas;
    uint32_t count, capacity, bucket_count;
    LiveView summary;
} LiveOverlay;

struct LiveDeadline {
    LiveDeadline *next;
    LiveKey *key;
    double time;
    uint32_t index;
};

struct LiveDeadlines {
    LiveDeadline **buckets, **items;
    uint32_t count, capacity, finite;
};

typedef struct {
    LiveKey *key;
    double time; /* NaN removes membership; infinity is a visible point with no deadline. */
    LiveDeadline *created;
} LiveDeadlineChange;

typedef struct {
    LiveDeadlines *base, *created;
    LiveDeadline **replacement;
    uint32_t capacity, count;
    LiveDeadlineChange *changes;
} LiveDeadlinePlan;

struct LiveDirty {
    LiveDirty *hash_next, *next;
    LiveKey *key;
};

typedef struct {
    LiveDeadlines *visible;
    int clock;
    double age, time;
    uint64_t generation;
} LiveCursor;

struct GmLiveAdmission {
    GmLiveStore *store;
    uint64_t sequence, final_sequence, revision, generation, segment;
    GmLiveReceipt **receipts;
    uint32_t count, staged, skipped;
    LiveView *snapshots[2];
    LiveOverlay overlays[2];
    LiveDeadlinePlan deletion_plan;
    LiveDirty *dirty, *dirty_last;
    uint32_t dirty_count;
    LiveKey **expired;
    uint32_t expired_count;
    int reset_cursor;
    double last_received, reliable_received, retention;
    int has_received, has_reliable, uncertain, future, batch, completed;
    int valid_time, incomplete[2], resume, reset, event_dirty;
};

typedef struct {
    LiveKey *id;
    LiveObservation *observation;
    LiveStamp stamp;
    uint64_t lifetime;
    double age_basis;
    uint32_t normalized;
} LiveSelected;

struct GmLiveSelection {
    double info[16];
    LiveSelected *rows;
    uint32_t count;
    unsigned char *output;
    uint32_t output_capacity;
};

struct GmLiveStore {
    LiveKey **keys;
    LiveView *views[2];
    unsigned char *input;
    uint32_t input_capacity;
    double retention, tolerance, last_received, reliable_received, info[12];
    uint64_t generation, segment, revision;
    LiveDeadlines *deleted;
    LiveCursor *cursor;
    LiveDirty **dirty_buckets, *dirty, *dirty_last;
    uint32_t dirty_count;
    int valid_time, has_received, has_reliable, uncertain, future, error, input_error;
};

static uint32_t live_hash(uint32_t type, double number, const unsigned char *text, uint32_t length) {
    uint32_t hash = UINT32_C(2166136261) ^ type;
    if (type == 1) {
        if (number == 0) number = 0;
        unsigned char bytes[8]; memcpy(bytes, &number, 8);
        for (uint32_t i = 0; i < 8; ++i) hash = (hash ^ bytes[i]) * UINT32_C(16777619);
    } else for (uint32_t i = 0; i < length; ++i) hash = (hash ^ text[i]) * UINT32_C(16777619);
    return hash;
}

static LiveKey *live_key_find(const GmLiveStore *store, uint32_t type, double number,
    const unsigned char *text, uint32_t length, uint32_t hash) {
    for (LiveKey *key = store->keys[hash % LIVE_BUCKETS]; key; key = key->next) {
        if (live_observing) ++live_work[4];
        if (key->hash == hash && key->type == type &&
            (type == 1 ? key->number == number : key->length == length && (!length || !memcmp(key->text, text, length)))) return key;
    }
    return NULL;
}

GmLiveKey *gm_live_store_identity(GmLiveStore *store, uint32_t type,
    double number, const unsigned char *text, uint32_t length) {
    if (!store) return NULL;
    store->error = -1;
    if ((type != 1 && type != 2) || (type == 1 && !isfinite(number)) ||
        (type == 2 && ((!text && length) || gm_json_utf8_size(text, length) == GM_JSON_SIZE_INVALID))) return NULL;
    store->error = 0;
    return live_key_find(store, type, number, text, length, live_hash(type, number, text, length));
}

static int live_key_retain(LiveKey *key) {
    if (!key) return 1;
    if (key->references == UINT32_MAX) return 0;
    ++key->references;
    return 1;
}

static void live_key_release(LiveKey *key) {
    if (!key || --key->references) return;
    if (key->registry) {
        LiveKey **link = &key->registry->keys[key->hash % LIVE_BUCKETS];
        while (*link != key) link = &(*link)->next;
        *link = key->next;
    }
    --live_memory[4];
    live_free(key);
}

static LiveDeadline *live_deadline_find(const LiveDeadlines *heap, const LiveKey *key) {
    if (!heap) return NULL;
    for (LiveDeadline *item = heap->buckets[key->hash % LIVE_BUCKETS]; item; item = item->next)
        if (item->key == key) return item;
    return NULL;
}

static LiveDeadlines *live_deadlines_create(uint32_t category) {
    LiveDeadlines *heap = live_alloc(sizeof(*heap), category);
    if (!heap) return NULL;
    heap->buckets = live_alloc(LIVE_BUCKETS * sizeof(*heap->buckets), category);
    if (!heap->buckets) { live_free(heap); return NULL; }
    return heap;
}

static void live_deadlines_destroy(LiveDeadlines *heap) {
    if (!heap) return;
    for (uint32_t index = 0; index < heap->count; ++index) {
        live_key_release(heap->items[index]->key); live_free(heap->items[index]);
    }
    live_free(heap->items); live_free(heap->buckets); live_free(heap);
}

static void live_deadline_swap(LiveDeadlines *heap, uint32_t a, uint32_t b) {
    LiveDeadline *item = heap->items[a]; heap->items[a] = heap->items[b]; heap->items[b] = item;
    heap->items[a]->index = a; heap->items[b]->index = b;
}

static void live_deadline_balance(LiveDeadlines *heap, uint32_t index) {
    if (index >= heap->count) return;
    while (index && heap->items[index]->time < heap->items[(index - 1) / 2]->time) {
        uint32_t parent = (index - 1) / 2; live_deadline_swap(heap, index, parent); index = parent;
    }
    for (;;) {
        uint32_t child = index * 2 + 1;
        if (child >= heap->count) break;
        if (child + 1 < heap->count && heap->items[child + 1]->time < heap->items[child]->time) ++child;
        if (heap->items[child]->time >= heap->items[index]->time) break;
        live_deadline_swap(heap, index, child); index = child;
    }
}

static void live_deadline_remove(LiveDeadlines *heap, LiveDeadline *item) {
    LiveDeadline **link = &heap->buckets[item->key->hash % LIVE_BUCKETS];
    while (*link != item) link = &(*link)->next;
    *link = item->next;
    if (isfinite(item->time)) --heap->finite;
    uint32_t index = item->index;
    --heap->count;
    if (index < heap->count) { heap->items[index] = heap->items[heap->count]; heap->items[index]->index = index; live_deadline_balance(heap, index); }
    live_key_release(item->key); live_free(item);
}

static uint32_t live_deadline_due(const LiveDeadlines *heap, uint32_t index, double time, int inclusive, LiveKey **out, uint32_t *at) {
    if (!heap || index >= heap->count) return 0;
    if (live_observing) ++live_work[5];
    if (inclusive ? heap->items[index]->time > time : heap->items[index]->time >= time) return 0;
    if (out) out[(*at)++] = heap->items[index]->key;
    return 1 + live_deadline_due(heap, index * 2 + 1, time, inclusive, out, at) +
        live_deadline_due(heap, index * 2 + 2, time, inclusive, out, at);
}

static void live_deadline_plan_destroy(LiveDeadlinePlan *plan) {
    for (uint32_t index = 0; plan->changes && index < plan->count; ++index) if (plan->changes[index].created) {
        live_key_release(plan->changes[index].created->key); live_free(plan->changes[index].created);
    }
    live_deadlines_destroy(plan->created); live_free(plan->replacement); live_free(plan->changes);
}

static int live_deadline_plan_prepare(GmLiveStore *store, LiveDeadlinePlan *plan, LiveDeadlines *base) {
    plan->base = base;
    uint32_t count = base ? base->count : 0;
    for (uint32_t index = 0; index < plan->count; ++index) {
        LiveDeadlineChange *change = &plan->changes[index];
        LiveDeadline *before = live_deadline_find(base, change->key);
        if (isnan(change->time)) { if (before) --count; continue; }
        if (before) continue;
        LiveDeadline *created = live_alloc(sizeof(*created), 9);
        if (!created) { store->error = 1; return 0; }
        if (!live_key_retain(change->key)) { live_free(created); store->error = 2; return 0; }
        created->key = change->key; created->time = change->time; change->created = created; ++count;
    }
    if (!base) {
        plan->created = live_deadlines_create(9);
        if (!plan->created) { store->error = 1; return 0; }
    }
    uint32_t capacity = base ? base->capacity : 0;
    if (count > capacity) {
        uint32_t next = capacity ? capacity : 16;
        while (next < count && next <= UINT32_MAX / 2) next *= 2;
        if (next < count || sizeof(*plan->replacement) > SIZE_MAX / next) { store->error = 1; return 0; }
        plan->replacement = live_alloc((size_t)next * sizeof(*plan->replacement), 9);
        if (!plan->replacement) { store->error = 1; return 0; }
        if (base && base->count) memcpy(plan->replacement, base->items, base->count * sizeof(*base->items));
        plan->capacity = next;
    }
    return 1;
}

static LiveDeadlines *live_deadline_plan_commit(LiveDeadlinePlan *plan) {
    LiveDeadlines *heap = plan->base ? plan->base : plan->created;
    if (plan->created) { live_category(heap, 1); live_category(heap->buckets, 1); plan->created = NULL; }
    if (plan->replacement) {
        live_free(heap->items); heap->items = plan->replacement; heap->capacity = plan->capacity;
        live_category(heap->items, 1); plan->replacement = NULL;
    }
    /* Remove first: an atomic replacement must not need capacity for both the
     * outgoing and incoming memberships at once. */
    for (uint32_t index = 0; index < plan->count; ++index) if (isnan(plan->changes[index].time)) {
        LiveDeadline *before = live_deadline_find(heap, plan->changes[index].key);
        if (before) live_deadline_remove(heap, before);
    }
    for (uint32_t index = 0; index < plan->count; ++index) {
        LiveDeadlineChange *change = &plan->changes[index];
        if (isnan(change->time)) continue;
        LiveDeadline *item = live_deadline_find(heap, change->key);
        if (!item) {
            item = change->created; change->created = NULL; live_category(item, 1);
            item->next = heap->buckets[item->key->hash % LIVE_BUCKETS]; heap->buckets[item->key->hash % LIVE_BUCKETS] = item;
            item->index = heap->count; heap->items[heap->count++] = item;
            if (isfinite(item->time)) ++heap->finite;
        } else {
            if (isfinite(item->time)) --heap->finite;
            item->time = change->time;
            if (isfinite(item->time)) ++heap->finite;
        }
        live_deadline_balance(heap, item->index);
    }
    return heap;
}

static void live_cursor_destroy(LiveCursor *cursor) {
    if (!cursor) return;
    live_deadlines_destroy(cursor->visible); live_free(cursor);
}

static void live_dirty_destroy(LiveDirty *dirty) {
    while (dirty) { LiveDirty *next = dirty->next; live_key_release(dirty->key); live_free(dirty); dirty = next; }
}

static void live_dirty_clear(GmLiveStore *store) {
    live_dirty_destroy(store->dirty); store->dirty = store->dirty_last = NULL; store->dirty_count = 0;
    if (store->dirty_buckets) memset(store->dirty_buckets, 0, LIVE_BUCKETS * sizeof(*store->dirty_buckets));
}

static int live_dirty_has(const GmLiveStore *store, LiveKey *key) {
    if (!store->dirty_buckets) return 0;
    for (LiveDirty *dirty = store->dirty_buckets[key->hash % LIVE_BUCKETS]; dirty; dirty = dirty->hash_next)
        if (dirty->key == key) return 1;
    return 0;
}

static LiveKey *live_key(GmLiveStore *store, uint32_t type, double number, const unsigned char *text, uint32_t length) {
    uint64_t json = type == 1 ? gm_json_number_size(number) : gm_json_utf8_size(text, length);
    if ((type != 1 && type != 2) || (type == 1 && (!isfinite(number) || length)) || json == GM_JSON_SIZE_INVALID) {
        store->error = -1; return NULL;
    }
    uint32_t hash = live_hash(type, number, text, length);
    LiveKey *key = live_key_find(store, type, number, text, length, hash);
    if (key) {
        if (!live_key_retain(key)) { store->error = 2; return NULL; }
        return key;
    }
    if ((uint64_t)length + sizeof(*key) > SIZE_MAX) { store->error = 1; return NULL; }
    key = live_alloc(sizeof(*key) + length, 5);
    if (!key) { store->error = 1; return NULL; }
    ++live_memory[4];
    key->registry = store; key->references = 1; key->hash = hash;
    key->type = type; key->number = number == 0 ? 0 : number; key->length = length; key->json_bytes = json;
    if (length) memcpy(key->text, text, length);
    key->next = store->keys[hash % LIVE_BUCKETS]; store->keys[hash % LIVE_BUCKETS] = key;
    return key;
}

static int live_observation_retain(LiveObservation *observation) {
    if (!observation) return 1;
    if (observation->references == UINT32_MAX) return 0;
    ++observation->references;
    return 1;
}

static void live_observation_release(LiveObservation *observation) {
    if (!observation || --observation->references) return;
    live_key_release(observation->id); live_key_release(observation->segment);
    live_memory[8] -= (double)gm_attributes_bytes(observation->attributes);
    gm_attributes_destroy(observation->attributes);
    --live_memory[2]; live_free(observation);
}

static LiveView *live_view_create(uint32_t category) {
    LiveView *view = live_alloc(sizeof(*view), category);
    if (!view) return NULL;
    view->buckets = live_alloc(LIVE_BUCKETS * sizeof(*view->buckets), category);
    if (!view->buckets) { live_free(view); return NULL; }
    view->bytes = 2; view->snapshot_time = -INFINITY;
    return view;
}

static LiveEntry *live_entry_find(const LiveView *view, const LiveKey *key) {
    if (!view) return NULL;
    for (LiveEntry *entry = view->buckets[key->hash % LIVE_BUCKETS]; entry; entry = entry->hash_next) {
        if (live_observing) ++live_work[4];
        if (entry->key == key) return entry;
    }
    return NULL;
}

int gm_live_store_contains(const GmLiveStore *store, int clock, const GmLiveKey *id, uint64_t generation) {
    if (!store || !id || (clock != 0 && clock != 1)) return 0;
    const LiveView *view = store->views[clock];
    if (!view || !view->present || view->latest.generation != generation) return 0;
    const LiveEntry *entry = live_entry_find(view, id);
    return entry && entry->observation;
}

static void live_entry_release(LiveEntry *entry) {
    if (!entry) return;
    live_key_release(entry->key); live_observation_release(entry->observation); live_free(entry);
}

static LiveEntry *live_entry_create(GmLiveStore *store, LiveKey *key, LiveObservation *observation, uint32_t category) {
    LiveEntry *entry = live_alloc(sizeof(*entry), category);
    if (!entry) { store->error = 1; return NULL; }
    if (!live_key_retain(key)) { live_free(entry); store->error = 2; return NULL; }
    if (!live_observation_retain(observation)) { live_key_release(key); live_free(entry); store->error = 2; return NULL; }
    entry->key = key; entry->observation = observation;
    return entry;
}

static void live_entry_link(LiveView *view, LiveEntry *entry) {
    entry->hash_next = view->buckets[entry->key->hash % LIVE_BUCKETS];
    view->buckets[entry->key->hash % LIVE_BUCKETS] = entry;
    entry->previous = view->last; entry->next = NULL;
    if (view->last) view->last->next = entry; else view->first = entry;
    view->last = entry;
}

static void live_entry_unlink(LiveView *view, LiveEntry *entry) {
    LiveEntry **link = &view->buckets[entry->key->hash % LIVE_BUCKETS];
    while (*link != entry) link = &(*link)->hash_next;
    *link = entry->hash_next;
    if (entry->previous) entry->previous->next = entry->next; else view->first = entry->next;
    if (entry->next) entry->next->previous = entry->previous; else view->last = entry->previous;
}

static void live_view_destroy(LiveView *view) {
    if (!view) return;
    LiveEntry *entry = view->first;
    while (entry) { LiveEntry *next = entry->next; live_entry_release(entry); entry = next; }
    live_free(view->buckets); live_free(view);
}

static void live_view_category(LiveView *view, uint32_t category) {
    if (!view) return;
    live_category(view, category); live_category(view->buckets, category);
    for (LiveEntry *entry = view->first; entry; entry = entry->next) live_category(entry, category);
}

static double live_expiry(const LiveObservation *value, double basis) {
    if (value->metadata.present && value->metadata.time_basis == 3) return INFINITY;
    if (value->metadata.present && (value->metadata.kind == 1 || value->metadata.interpolation == 3))
        return basis >= LIVE_DATE ? INFINITY : basis + 1;
    if (!(value->flags & 4)) return INFINITY;
    return value->metadata.end_inclusive ? value->end >= LIVE_DATE ? INFINITY : value->end + 1 : value->end;
}

static double live_time(const LiveStamp *stamp, int clock) { return clock ? stamp->event : stamp->received; }

static int live_scalar_sizes(const unsigned char *bytes, uint32_t length, uint64_t *pairs, uint64_t *object) {
    if (!gm_attributes_validate(bytes, length)) return 0;
    uint64_t left = 2, right = 2;
    uint32_t count = 0;
    for (uint32_t at = 0; at < length; at += live_u32(bytes + at)) {
        const unsigned char *item = bytes + at;
        uint32_t key_length = live_u32(item + 4), type = live_u32(item + 8), value_length = live_u32(item + 12);
        uint64_t key = gm_json_utf8_size(item + 16, key_length), value;
        if (type == 1) value = 4;
        else if (type == 2) value = item[16 + key_length] ? 4 : 5;
        else if (type == 3) value = gm_json_number_size(live_f64(item + 16 + key_length));
        else if (type == 4) value = gm_json_utf8_size(item + 16 + key_length, value_length);
        else return 0;
        if (key == GM_JSON_SIZE_INVALID || value == GM_JSON_SIZE_INVALID) return 0;
        left += key + value + 3 + (count != 0);
        right += key + value + 1 + (count != 0);
        ++count;
    }
    *pairs = left; *object = right;
    return 1;
}

static LiveObservation *live_parse_observation(GmLiveStore *store, const unsigned char *row,
    LiveKey *id, LiveKey *segment, const unsigned char *reference, const unsigned char *attributes) {
    uint32_t flags = live_u32(row + 96), reference_units = live_u32(row + 112), attribute_bytes = live_u32(row + 136);
    uint64_t pairs, object;
    if (!live_scalar_sizes(attributes, attribute_bytes, &pairs, &object)) { store->error = -1; return NULL; }
    LiveObservation *value = live_alloc(sizeof(*value), 3);
    if (!value) { store->error = 1; return NULL; }
    value->references = 1; ++live_memory[2];
    if (!live_key_retain(id)) { store->error = 2; live_observation_release(value); return NULL; }
    value->id = id;
    if (!live_key_retain(segment)) { store->error = 2; live_observation_release(value); return NULL; }
    value->segment = segment; value->flags = flags & ~1u;
    /* Identity uses SameValueZero, while an original observation preserves its
     * numeric spelling's zero sign. Private bits never enter the public wire. */
    if (id->type == 1 && id->number == 0 && signbit(live_f64(row + 16))) value->flags |= LIVE_ID_NEGATIVE_ZERO;
    if (segment && segment->type == 1 && segment->number == 0 && signbit(live_f64(row + 88))) value->flags |= LIVE_SEGMENT_NEGATIVE_ZERO;
    value->observed = live_f64(row + 32); value->end = live_f64(row + 40);
    for (unsigned axis = 0; axis < 3; ++axis) value->position[axis] = live_f64(row + 56 + axis * 8);
    value->height = (GmHistoryHeight){live_f64(row + 80), !!(flags & 16), !!(flags & 32),
        live_u32(row + 116), live_u32(row + 108), live_u32(row + 120)};
    value->metadata = (GmHistoryMetadata){live_f64(row + 48), !!(flags & 64), live_u32(row + 124),
        !!(flags & 128), live_u32(row + 128), live_u32(row + 132), !!(flags & 8)};
    if (!isfinite(value->position[0]) || !isfinite(value->position[1]) || !isfinite(value->position[2]) ||
        fabs(value->position[1]) > 90 || ((flags & 2) && !live_utc(value->observed)) ||
        ((flags & 4) && !live_utc(value->end)) || ((flags & 8) && !live_utc(value->metadata.issued_time)) ||
        ((flags & 32) && (!(flags & 16) || !isfinite(value->height.value))) ||
        ((flags & 16) && (!value->height.reference || !reference_units || value->height.unit > 1 || value->height.placement > 2)) ||
        (!(flags & 16) && (reference_units || value->height.reference || value->height.unit || value->height.placement || live_f64(row + 80) != 0)) ||
        ((flags & 64) ? value->metadata.kind > 2 || value->metadata.interpolation > 3 || value->metadata.time_basis > 3 :
            (flags & (8 | 128)) || value->metadata.kind || value->metadata.interpolation || value->metadata.time_basis)) {
        store->error = -1; live_observation_release(value); return NULL;
    }
    int result = gm_attributes_static(attributes, attribute_bytes, &value->attributes);
    if (result != 1) { store->error = result ? -1 : 1; live_observation_release(value); return NULL; }
    live_memory[8] += (double)gm_attributes_bytes(value->attributes);
    if (flags & 64) {
        static const char *kinds[] = {"sample", "instant", "interval"};
        static const char *interpolations[] = {"application", "linear", "step", "discrete"};
        static const char *bases[] = {"source", "constant", "arrival", "timeless"};
        value->metadata_bytes = 2 + 4 + 7 + strlen(kinds[value->metadata.kind]) + 2 +
            15 + (value->metadata.end_inclusive ? 4 : 5) + 16 + strlen(interpolations[value->metadata.interpolation]) + 2 +
            12 + strlen(bases[value->metadata.time_basis]) + 2 + 18 + ((flags & 8) ? gm_json_number_size(value->metadata.issued_time) : 4);
    }
    if (flags & 16) {
        static const char *placements[] = {"absolute", "clamp-to-terrain", "relative-to-terrain"};
        uint64_t name_bytes = gm_json_utf16_size((const uint16_t *)reference, reference_units);
        value->height_bytes = 2 + 3 + 8 + ((flags & 32) ? gm_json_number_size(value->height.value) : 4) +
            7 + (value->height.unit ? 6 : 8) + 12 + name_bytes + 12 + strlen(placements[value->height.placement]) + 2;
    }
    uint64_t coordinates = gm_json_number_size(value->position[0]) + gm_json_number_size(value->position[1]) + gm_json_number_size(value->position[2]);
    value->raw_bytes = 2 + 7 + id->json_bytes + coordinates + pairs + ((flags & 2) ? gm_json_number_size(value->observed) : 4) +
        ((flags & 4) ? gm_json_number_size(value->end) : 4) + (segment ? segment->json_bytes : 4);
    if (flags & 16) value->raw_bytes += 2 + ((flags & 64) ? value->metadata_bytes : 4) + value->height_bytes;
    else if (flags & 64) value->raw_bytes += 1 + value->metadata_bytes;
    value->point_bytes = 2 + 4 + 5 + id->json_bytes + 6 + gm_json_number_size(value->position[0]) +
        6 + gm_json_number_size(value->position[1]) + 4 + gm_json_number_size(value->position[2]) + 13 + object;
    if (flags & 16) value->point_bytes += 10 + value->height_bytes;
    return value;
}

int gm_live_receipt_retain(GmLiveReceipt *receipt) {
    if (!receipt || receipt->references == UINT32_MAX) return 0;
    ++receipt->references; return 1;
}

void gm_live_receipt_destroy(GmLiveReceipt *receipt) {
    if (!receipt || --receipt->references) return;
    for (uint32_t index = 0; index < receipt->count; ++index) {
        live_key_release(receipt->operations[index].id);
        live_observation_release(receipt->operations[index].observation);
    }
    live_free(receipt->operations); live_free(receipt);
}

static uint64_t live_display_lifetime(const LiveView *view, const LiveEntry *entry) {
    return entry->display_sequence > view->display_clear_sequence ? entry->display_lifetime : entry->lifetime;
}

static LiveView *live_snapshot(GmLiveStore *store, const LiveView *previous, GmLiveReceipt *receipt, int clock, uint32_t first_row) {
    LiveView *view = live_view_create(9);
    if (!view) { store->error = 1; return NULL; }
    view->latest = receipt->stamp; view->present = view->complete = 1;
    view->snapshot_time = live_time(&receipt->stamp, clock); view->shared_snapshot = receipt->stamp.sequence;
    view->bytes = receipt->full_bytes;
    for (uint32_t index = 0; index < receipt->count; ++index) {
        LiveOperation *operation = &receipt->operations[index];
        if (live_entry_find(view, operation->id)) { store->error = -(int)(first_row + index) - 1; live_view_destroy(view); return NULL; }
        LiveEntry *entry = live_entry_create(store, operation->id, operation->observation, 9);
        if (!entry) { live_view_destroy(view); return NULL; }
        entry->stamp = receipt->stamp; entry->lifetime = receipt->stamp.sequence;
        LiveEntry *before = live_entry_find(previous, operation->id);
        if (before && before->observation && previous->latest.generation == receipt->stamp.generation &&
            previous->latest.segment == receipt->stamp.segment && (!(before->observation->flags & 4) || before->observation->end > view->snapshot_time)) entry->lifetime = live_display_lifetime(previous, before);
        entry->order = ++view->next_order; live_entry_link(view, entry); ++view->count;
    }
    return view;
}

static LiveDelta *live_delta(GmLiveStore *store, LiveOverlay *overlay, LiveKey *key) {
    for (LiveDelta *delta = overlay->buckets[key->hash % overlay->bucket_count]; delta; delta = delta->hash_next)
        if (delta->after->key == key) return delta;
    if (overlay->count == overlay->capacity) { store->error = 1; return NULL; }
    LiveDelta *delta = &overlay->deltas[overlay->count++];
    delta->before = live_entry_find(overlay->base, key);
    delta->after = live_entry_create(store, key, delta->before ? delta->before->observation : NULL, 9);
    if (!delta->after) { --overlay->count; return NULL; }
    if (delta->before) {
        delta->after->stamp = delta->before->stamp; delta->after->lifetime = delta->before->lifetime;
        delta->after->order = delta->before->order; delta->exists = 1;
        delta->after->display_sequence = delta->before->display_sequence;
        delta->after->display_lifetime = delta->before->display_lifetime;
        delta->after->normalized = delta->before->normalized;
    }
    delta->hash_next = overlay->buckets[key->hash % overlay->bucket_count]; overlay->buckets[key->hash % overlay->bucket_count] = delta;
    if (live_observing) ++live_work[1];
    return delta;
}

int gm_live_observation_accepts(const GmLiveObservation *old, const GmLiveObservation *value) {
    return !value || !old || !(((value->metadata.present && value->metadata.time_basis == 3) ||
        ((value->flags & 2) == (old->flags & 2) && (!(value->flags & 2) || value->observed == old->observed))) &&
        (value->metadata.issued_present ? value->metadata.issued_time : -INFINITY) <
        (old->metadata.issued_present ? old->metadata.issued_time : -INFINITY));
}

static int live_apply_operation(GmLiveStore *store, LiveOverlay *overlay, LiveOperation *operation, int clock) {
    LiveDelta *delta = live_delta(store, overlay, operation->id);
    if (!delta) return 0;
    LiveEntry *entry = delta->after;
    LiveObservation *old = delta->exists ? entry->observation : NULL;
    double time = live_time(&operation->stamp, clock);
    if (clock && (time < overlay->summary.snapshot_time || (delta->exists &&
        (time < entry->stamp.event || (time == entry->stamp.event && operation->stamp.sequence < entry->stamp.sequence))))) return 1;
    LiveObservation *value = operation->observation;
    if (!gm_live_observation_accepts(old, value)) return 1;
    /* Historical folds can exceed live membership policy limits, but their
       live/deleted union must still fit the shared uint32 identity enumeration. */
    if (!delta->exists && (value || clock) &&
        (uint64_t)overlay->summary.count + overlay->summary.deleted >= UINT32_MAX) { store->error = 2; return 0; }
    int new_order = (value && (!delta->exists || !old)) || (!value && clock && (!delta->exists || old));
    if (new_order && overlay->summary.next_order == UINT64_MAX) { store->error = 2; return 0; }
    if (value && !live_observation_retain(value)) { store->error = 2; return 0; }
    if (old) { overlay->summary.bytes -= old->raw_bytes + 1; --overlay->summary.count; }
    else if (delta->exists) --overlay->summary.deleted;
    uint64_t lifetime = entry->lifetime;
    if (value && (!old || time >= live_expiry(old, live_time(&entry->stamp, clock)) || entry->stamp.segment != operation->stamp.segment)) lifetime = operation->stamp.sequence;
    if (new_order) entry->order = ++overlay->summary.next_order;
    live_observation_release(entry->observation); entry->observation = value;
    entry->stamp = operation->stamp; entry->lifetime = value ? lifetime : 0;
    entry->display_sequence = entry->display_lifetime = 0; entry->normalized = 0;
    delta->exists = value || clock;
    if (value) { overlay->summary.bytes += value->raw_bytes + 1; ++overlay->summary.count; }
    else if (clock) ++overlay->summary.deleted;
    return 1;
}

static int live_overlay_init(GmLiveStore *store, LiveOverlay *overlay, LiveView *base, uint32_t capacity) {
    overlay->base = base; overlay->capacity = capacity;
    if (base) overlay->summary = *base;
    else { overlay->summary.bytes = 2; overlay->summary.snapshot_time = -INFINITY; }
    overlay->bucket_count = 16;
    while (overlay->bucket_count < LIVE_BUCKETS && overlay->bucket_count < (uint64_t)capacity * 2) overlay->bucket_count *= 2;
    overlay->buckets = live_alloc(overlay->bucket_count * sizeof(*overlay->buckets), 9);
    if (capacity && sizeof(*overlay->deltas) > SIZE_MAX / capacity) { store->error = 1; return 0; }
    overlay->deltas = capacity ? live_alloc((size_t)capacity * sizeof(*overlay->deltas), 9) : NULL;
    if (!overlay->buckets || (capacity && !overlay->deltas)) { store->error = 1; return 0; }
    return 1;
}

static void live_overlay_destroy(LiveOverlay *overlay) {
    for (uint32_t index = 0; index < overlay->count; ++index) live_entry_release(overlay->deltas[index].after);
    live_free(overlay->buckets); live_free(overlay->deltas);
}

static int live_order_compare(const void *a, const void *b) {
    const LiveDelta *left = a, *right = b;
    return left->after->order < right->after->order ? -1 : left->after->order > right->after->order;
}

static void live_overlay_commit(LiveOverlay *overlay, LiveView *view) {
    for (uint32_t index = 0; index < overlay->count; ++index) {
        LiveDelta *delta = &overlay->deltas[index];
        LiveEntry *before = delta->before, *after = delta->after;
        if (before && delta->exists && before->order == after->order) {
            live_observation_release(before->observation); before->observation = after->observation; after->observation = NULL;
            before->stamp = after->stamp; before->lifetime = after->lifetime;
            before->display_sequence = after->display_sequence; before->display_lifetime = after->display_lifetime;
            before->normalized = after->normalized;
        } else {
            if (before) { live_entry_unlink(view, before); live_entry_release(before); }
            if (delta->exists) { live_entry_link(view, after); live_category(after, 1); delta->after = NULL; }
        }
    }
    view->count = overlay->summary.count; view->deleted = overlay->summary.deleted;
    view->bytes = overlay->summary.bytes; view->next_order = overlay->summary.next_order;
    view->latest = overlay->summary.latest; view->present = overlay->summary.present;
    view->complete = overlay->summary.complete; view->shared_snapshot = 0;
    view->snapshot_time = overlay->summary.snapshot_time;
    view->display_clear_sequence = overlay->summary.display_clear_sequence;
}

struct GmLiveBase {
    GmLiveStore *store;
    LiveView *view;
    GmLiveBaseEdit *top;
    uint64_t revision;
    int clock;
};

typedef struct {
    LiveEntry *previous, *next;
} LiveBasePosition;

struct GmLiveBaseEdit {
    GmLiveBase *base;
    GmLiveBaseEdit *previous;
    uint64_t revision;
    LiveView *replacement, *retired, summary;
    LiveOverlay overlay;
    LiveBasePosition *positions;
    int published;
};

static LiveStamp live_receipt_stamp(const GmLiveReceiptInfo *receipt) {
    return (LiveStamp){receipt->sequence, receipt->generation, receipt->segment,
        receipt->received, receipt->event, receipt->issued, receipt->flags};
}

static void live_entry_insert(LiveView *view, LiveEntry *entry, LiveEntry *previous, LiveEntry *next) {
    uint32_t bucket = entry->key->hash % LIVE_BUCKETS;
    entry->hash_next = view->buckets[bucket]; view->buckets[bucket] = entry;
    entry->previous = previous; entry->next = next;
    if (previous) previous->next = entry; else view->first = entry;
    if (next) next->previous = entry; else view->last = entry;
}

static void live_point_state(const LiveEntry *entry, GmLivePointState *out) {
    memset(out, 0, sizeof(*out));
    if (!entry) return;
    out->present = 1; out->observation = entry->observation; out->lifetime = entry->lifetime;
    out->normalized = entry->normalized;
    out->receipt.sequence = entry->stamp.sequence; out->receipt.generation = entry->stamp.generation;
    out->receipt.segment = entry->stamp.segment; out->receipt.received = entry->stamp.received;
    out->receipt.event = entry->stamp.event; out->receipt.issued = entry->stamp.issued;
    out->receipt.flags = entry->stamp.flags; out->receipt.arrival = !(entry->stamp.flags & 8);
    out->receipt.event_eligible = !!(entry->stamp.flags & 1);
}

static uint32_t live_view_ids(const LiveView *view, GmLiveKey **out, uint32_t capacity) {
    uint32_t count = view ? view->count + view->deleted : 0;
    if (!out || capacity < count) return count;
    uint32_t at = 0;
    for (int deleted = 0; deleted < 2; ++deleted)
        for (LiveEntry *entry = view ? view->first : NULL; entry; entry = entry->next)
            if ((!entry->observation) == deleted) out[at++] = entry->key;
    return count;
}

static LiveView *live_view_copy(GmLiveStore *store, const LiveView *source,
    const LiveKey *id, int selected, uint32_t category) {
    LiveView *copy = live_view_create(category);
    if (!copy) { store->error = 1; return NULL; }
    if (!source) return copy;
    copy->latest = source->latest; copy->present = source->present; copy->complete = source->complete;
    copy->snapshot_time = source->snapshot_time; copy->next_order = source->next_order;
    copy->bytes = selected ? 2 : source->bytes;
    copy->shared_snapshot = selected ? 0 : source->shared_snapshot;
    copy->display_clear_sequence = source->display_clear_sequence;
    for (LiveEntry *entry = selected ? live_entry_find(source, id) : source->first; entry; entry = selected ? NULL : entry->next) {
        LiveEntry *next = live_entry_create(store, entry->key, entry->observation, category);
        if (!next) { live_view_destroy(copy); return NULL; }
        next->stamp = entry->stamp; next->lifetime = entry->lifetime; next->order = entry->order;
        next->display_sequence = entry->display_sequence; next->display_lifetime = entry->display_lifetime;
        next->normalized = entry->normalized;
        live_entry_link(copy, next);
        if (next->observation) {
            ++copy->count;
            if (selected) copy->bytes += next->observation->raw_bytes + 1;
        } else ++copy->deleted;
    }
    store->error = 0; return copy;
}

GmLiveBase *gm_live_base_create(GmLiveStore *store, int clock) {
    if (!store) return NULL;
    if (clock != 0 && clock != 1) { store->error = -1; return NULL; }
    GmLiveBase *base = live_alloc(sizeof(*base), 1);
    if (!base) { store->error = 1; return NULL; }
    base->store = store; base->clock = clock; base->view = live_view_create(1);
    if (!base->view) { live_free(base); store->error = 1; return NULL; }
    store->error = 0; return base;
}

static GmLiveBase *live_base_copy(const GmLiveBase *base, const GmLiveKey *id, int selected) {
    if (!base || (selected && !id)) return NULL;
    GmLiveBase *copy = live_alloc(sizeof(*copy), 1);
    if (!copy) { base->store->error = 1; return NULL; }
    copy->store = base->store; copy->clock = base->clock;
    copy->view = live_view_copy(base->store, base->view, id, selected, 1);
    if (!copy->view) { live_free(copy); return NULL; }
    return copy;
}
GmLiveBase *gm_live_base_select_id(const GmLiveBase *base, const GmLiveKey *id) { return live_base_copy(base, id, 1); }
GmLiveBase *gm_live_base_clone(const GmLiveBase *base) { return live_base_copy(base, NULL, 0); }
void gm_live_base_point(const GmLiveBase *base, const GmLiveKey *id, GmLivePointState *out) {
    if (out) live_point_state(base && id ? live_entry_find(base->view, id) : NULL, out);
}
void gm_live_base_state(const GmLiveBase *base, GmLiveBaseState *out) {
    if (out) *out = (GmLiveBaseState){base ? base->view->snapshot_time : -INFINITY, base && base->view->complete};
}
uint32_t gm_live_base_ids(const GmLiveBase *base, GmLiveKey **out, uint32_t capacity) {
    return live_view_ids(base ? base->view : NULL, out, capacity);
}

GmLiveBaseEdit *gm_live_base_prepare(GmLiveBase *base, const GmLiveReceiptInfo *receipt,
    const GmLiveReceiptRow *rows, uint32_t count, int snapshot) {
    if (!base) return NULL;
    GmLiveStore *store = base->store;
    if (!receipt || (!rows && count) || (snapshot != 0 && snapshot != 1)) { store->error = -1; return NULL; }
    GmLiveBaseEdit *edit = live_alloc(sizeof(*edit), 9);
    if (!edit) { store->error = 1; return NULL; }
    edit->base = base; edit->previous = base->top; edit->revision = base->revision;
    LiveStamp stamp = live_receipt_stamp(receipt);
    if (snapshot) {
        double time = live_time(&stamp, base->clock);
        if (time < base->view->snapshot_time) { store->error = 0; return edit; }
        LiveView *view = edit->replacement = live_view_create(9);
        if (!view) { store->error = 1; goto failure; }
        view->latest = stamp; view->present = view->complete = 1; view->snapshot_time = time;
        for (uint32_t index = 0; index < count; ++index) {
            const GmLiveReceiptRow *row = &rows[index];
            if (!row->observation || row->id != row->observation->id || live_entry_find(view, row->id)) { store->error = -1; goto failure; }
            LiveEntry *entry = live_entry_create(store, row->id, row->observation, 9);
            if (!entry) goto failure;
            entry->stamp = stamp; entry->lifetime = stamp.sequence;
            LiveEntry *before = live_entry_find(base->view, row->id);
            if (before && before->observation && before->stamp.segment == stamp.segment &&
                (!(before->observation->flags & 4) || before->observation->end > time))
                entry->lifetime = before->lifetime < stamp.sequence ? before->lifetime : stamp.sequence;
            entry->order = ++view->next_order; live_entry_link(view, entry); ++view->count;
            view->bytes += row->observation->raw_bytes + 1;
        }
    } else {
        if (!live_overlay_init(store, &edit->overlay, base->view, count)) goto failure;
        for (uint32_t index = 0; index < count; ++index) {
            const GmLiveReceiptRow *row = &rows[index];
            if (!row->id || (row->observation && row->id != row->observation->id)) { store->error = -1; goto failure; }
            LiveOperation operation = {row->id, row->observation, stamp, row->eligible};
            operation.stamp.sequence = row->sequence; operation.stamp.event = row->event;
            operation.stamp.flags = (stamp.flags & ~1u) | !!row->has_event;
            LiveDelta *delta = live_delta(store, &edit->overlay, row->id);
            if (!delta) goto failure;
            uint64_t lifetime = delta->after->lifetime;
            int continuous = delta->exists && delta->after->observation &&
                delta->after->stamp.segment == stamp.segment &&
                live_time(&operation.stamp, base->clock) < live_expiry(delta->after->observation,
                    live_time(&delta->after->stamp, base->clock));
            if (!live_apply_operation(store, &edit->overlay, &operation, base->clock)) goto failure;
            if (continuous && row->observation && delta->after->stamp.sequence == row->sequence) {
                /* Event-order replay can encounter an earlier received sample
                 * after a later received snapshot established this lifetime. */
                uint64_t birth = lifetime < row->sequence ? lifetime : row->sequence;
                if (birth < delta->after->lifetime) delta->after->lifetime = birth;
            }
        }
        if (edit->overlay.count) {
            qsort(edit->overlay.deltas, edit->overlay.count, sizeof(LiveDelta), live_order_compare);
            edit->positions = live_alloc((size_t)edit->overlay.count * sizeof(*edit->positions), 9);
            if (!edit->positions) { store->error = 1; goto failure; }
        }
    }
    const LiveView *view = edit->replacement ? edit->replacement :
        edit->overlay.buckets ? &edit->overlay.summary : base->view;
    if (view->bytes > LIVE_SAFE - ((uint64_t)view->count + view->deleted) * 96) { store->error = 2; goto failure; }
    store->error = 0; return edit;
failure:
    gm_live_base_finish(edit, 0); return NULL;
}

int gm_live_base_publish(GmLiveBaseEdit *edit) {
    if (!edit || edit->published || edit->base->revision != edit->revision || edit->base->revision == LIVE_SAFE) return 2;
    GmLiveBase *base = edit->base;
    edit->summary = *base->view;
    if (edit->replacement) {
        edit->retired = base->view; base->view = edit->replacement;
        live_view_category(base->view, 1);
    } else if (edit->overlay.buckets) {
        LiveView *view = base->view;
        for (uint32_t index = 0; index < edit->overlay.count; ++index) {
            LiveDelta *delta = &edit->overlay.deltas[index];
            LiveEntry *before = delta->before, *after = delta->after;
            if (before) {
                edit->positions[index] = (LiveBasePosition){before->previous, before->next};
                live_entry_unlink(view, before);
            }
            if (delta->exists) {
                if (before && before->order == after->order)
                    live_entry_insert(view, after, edit->positions[index].previous, edit->positions[index].next);
                else live_entry_link(view, after);
                live_category(after, 1);
            }
        }
        LiveEntry *first = view->first, *last = view->last;
        *view = edit->overlay.summary; view->first = first; view->last = last;
    }
    edit->published = 1; base->top = edit; ++base->revision;
    return 0;
}

void gm_live_base_finish(GmLiveBaseEdit *edit, int commit) {
    if (!edit) return;
    GmLiveBase *base = edit->base;
    if (edit->published) {
        if (base->top != edit) { base->store->error = 2; return; }
        if (edit->replacement) {
            if (commit) { live_view_destroy(edit->retired); edit->replacement = NULL; }
            else base->view = edit->retired;
        } else if (edit->overlay.buckets) {
            for (uint32_t index = edit->overlay.count; index; --index) {
                LiveDelta *delta = &edit->overlay.deltas[index - 1];
                if (commit) {
                    live_entry_release(delta->before);
                    if (delta->exists) delta->after = NULL;
                } else {
                    if (delta->exists) live_entry_unlink(base->view, delta->after);
                    if (delta->before) live_entry_insert(base->view, delta->before,
                        edit->positions[index - 1].previous, edit->positions[index - 1].next);
                }
            }
            if (!commit) *base->view = edit->summary;
        }
        base->top = edit->previous;
        if (!commit) base->revision = edit->revision;
    }
    live_view_destroy(edit->replacement); live_overlay_destroy(&edit->overlay);
    live_free(edit->positions); live_free(edit);
}

uint64_t gm_live_base_bytes(const GmLiveBase *base) {
    return base ? base->view->bytes + ((uint64_t)base->view->count + base->view->deleted) * 96 : 0;
}

uint32_t gm_live_base_count(const GmLiveBase *base) { return base ? base->view->count : 0; }
int gm_live_base_contains(const GmLiveBase *base, const GmLiveKey *id) {
    LiveEntry *entry = base && id ? live_entry_find(base->view, id) : NULL;
    return entry && entry->observation;
}

void gm_live_base_destroy(GmLiveBase *base) {
    if (!base) return;
    if (base->top) { base->store->error = 2; return; }
    live_view_destroy(base->view); live_free(base);
}

GmLiveStore *gm_live_store_create(double retention_ms, double future_tolerance_ms, int valid_time) {
    if (!live_nonnegative(retention_ms) || !live_nonnegative(future_tolerance_ms) || (valid_time != 0 && valid_time != 1)) return NULL;
    GmLiveStore *store = live_alloc(sizeof(*store), 1);
    if (!store) return NULL;
    ++live_memory[0];
    store->keys = live_alloc(LIVE_BUCKETS * sizeof(*store->keys), 1);
    store->dirty_buckets = live_alloc(LIVE_BUCKETS * sizeof(*store->dirty_buckets), 1);
    if (!store->keys || !store->dirty_buckets) { gm_live_store_destroy(store); return NULL; }
    store->retention = retention_ms; store->tolerance = future_tolerance_ms; store->valid_time = valid_time;
    store->generation = store->segment = 1;
    return store;
}

void *gm_live_store_reserve(GmLiveStore *store, uint32_t bytes) {
    if (!store || bytes > GM_LIVE_INPUT_MAX_BYTES) return NULL;
    if (bytes <= store->input_capacity) return store->input;
    unsigned char *input = live_alloc(bytes, 1);
    if (!input) return NULL;
    if (store->input_capacity) memcpy(input, store->input, store->input_capacity);
    live_free(store->input); store->input = input; store->input_capacity = bytes;
    return input;
}

GmLiveAdmission *gm_live_store_begin(GmLiveStore *store) {
    if (!store) return NULL;
    GmLiveAdmission *admission = live_alloc(sizeof(*admission), 9);
    if (!admission) { store->error = 1; return NULL; }
    admission->store = store; admission->sequence = admission->final_sequence = live_sequence; admission->revision = store->revision;
    admission->generation = store->generation; admission->segment = store->segment;
    admission->last_received = store->last_received; admission->reliable_received = store->reliable_received;
    admission->has_received = store->has_received; admission->has_reliable = store->has_reliable;
    admission->uncertain = store->uncertain; admission->future = store->future;
    admission->retention = store->retention; admission->valid_time = store->valid_time;
    store->error = 0;
    return admission;
}

GmLiveAdmission *gm_live_store_parse(GmLiveStore *store, uint32_t bytes) {
    if (!store) return NULL;
    store->input_error = 0;
    store->error = -1;
    if (bytes < 8 || bytes > store->input_capacity || live_u32(store->input + 4)) return NULL;
    uint32_t count = live_u32(store->input);
    if (count > (bytes - 8) / 48) return NULL;
    GmLiveAdmission *admission = gm_live_store_begin(store);
    if (!admission) return NULL;
    admission->count = count;
    admission->receipts = count ? live_alloc((size_t)count * sizeof(*admission->receipts), 9) : NULL;
    if (count && !admission->receipts) { store->error = 1; goto failure; }
    uint32_t at = 8, row_index = 0;
    for (uint32_t receipt_index = 0; receipt_index < count; ++receipt_index) {
        if (bytes - at < 48) goto header_invalid;
        const unsigned char *input = store->input + at;
        uint32_t size = live_u32(input), kind = live_u32(input + 4), rows = live_u32(input + 8), flags = live_u32(input + 12);
        if (size < 48 || size % 8 || size > bytes - at || kind > 1 || (kind && count != 1) || flags > 7 ||
            ((flags & 4) && !(flags & 2)) || (kind && (flags & 6)) || live_u32(input + 40) || live_u32(input + 44) ||
            rows > (size - 48) / 144 || !live_utc(live_f64(input + 16)) ||
            ((flags & 1) && !live_utc(live_f64(input + 24))) || ((flags & 4) && !live_utc(live_f64(input + 32)))) goto header_invalid;
        if (!kind && rows > GM_LIVE_MAX_SUBJECTS) { store->input_error = 2; goto header_invalid; }
        GmLiveReceipt *receipt = live_alloc(sizeof(*receipt), 9);
        if (!receipt) { store->error = 1; goto failure; }
        admission->receipts[receipt_index] = receipt; receipt->references = 1; receipt->kind = kind; receipt->count = rows;
        receipt->operations = rows ? live_alloc((size_t)rows * sizeof(*receipt->operations), 9) : NULL;
        if (rows && !receipt->operations) { receipt->count = 0; store->error = 1; goto failure; }
        double received = live_f64(input + 16), event = live_f64(input + 24);
        receipt->stamp = (LiveStamp){0, 0, 0, received, event, live_f64(input + 32), flags};
        receipt->first_row = row_index;
        receipt->full_bytes = 2;
        uint32_t row_at = 48;
        for (uint32_t index = 0; index < rows; ++index, ++row_index) {
            if (size - row_at < 144) goto invalid;
            const unsigned char *row = input + row_at;
            uint32_t row_size = live_u32(row), op = live_u32(row + 4), id_length = live_u32(row + 12), row_flags = live_u32(row + 96);
            uint32_t segment_type = live_u32(row + 100), segment_length = live_u32(row + 104), reference_units = live_u32(row + 112), attrs = live_u32(row + 136);
            uint64_t segment_at = 144 + live_align(id_length), reference_at = segment_at + live_align(segment_length);
            uint64_t attribute_at = reference_at + live_align((uint64_t)reference_units * 2);
            if (row_size < 144 || row_size % 8 || row_size > size - row_at || attribute_at + attrs != row_size || op > 1 ||
                (!kind && (op || (row_flags & 1))) || row_flags > 255 || live_u32(row + 140) || segment_type > 2 ||
                (!segment_type && (segment_length || live_f64(row + 88) != 0)) ||
                ((row_flags & 1) && !live_utc(live_f64(row + 24)))) goto invalid;
            LiveOperation *operation = &receipt->operations[index];
            operation->id = live_key(store, live_u32(row + 8), live_f64(row + 16), row + 144, id_length);
            if (!operation->id) { if (store->error < 0) goto invalid; goto failure; }
            if (op) {
                if (row_flags & ~1u) goto invalid;
                for (uint32_t offset = 32; offset < 96; ++offset) if (row[offset]) goto invalid;
                for (uint32_t offset = 100; offset < 144; ++offset) if (row[offset]) goto invalid;
            } else {
                LiveKey *segment = segment_type ? live_key(store, segment_type, live_f64(row + 88), row + segment_at, segment_length) : NULL;
                if (segment_type && !segment) { if (store->error < 0) goto invalid; goto failure; }
                operation->observation = live_parse_observation(store, row, operation->id, segment, row + reference_at, row + attribute_at);
                live_key_release(segment);
                if (!operation->observation) { if (store->error < 0) goto invalid; goto failure; }
                double fallback = kind ? (row_flags & 1) ? live_f64(row + 24) : received : (flags & 1) ? event : received;
                double basis = (row_flags & 2) ? operation->observation->observed : fallback;
                if ((row_flags & 4) && (operation->observation->end < basis || (operation->observation->end == basis && !(row_flags & 128)))) goto invalid;
                receipt->full_bytes += operation->observation->raw_bytes + (index != 0);
            }
            int timeless = operation->observation && operation->observation->metadata.present && operation->observation->metadata.time_basis == 3;
            LiveKey *identity = operation->id;
            if (identity->validation_owner == admission && identity->validation_timeless != timeless) { store->input_error = 1; goto invalid; }
            if (!kind && identity->validation_owner == admission && identity->validation_receipt == receipt_index) goto invalid;
            identity->validation_owner = admission; identity->validation_timeless = timeless; identity->validation_receipt = receipt_index;
            LiveEntry *existing = live_entry_find(store->views[0], identity);
            if (existing && existing->observation && timeless != (existing->observation->metadata.present && existing->observation->metadata.time_basis == 3)) { store->input_error = 1; goto invalid; }
            existing = live_entry_find(store->views[1], identity);
            if (timeless && existing && !existing->observation) { store->input_error = 1; goto invalid; }
            operation->stamp = receipt->stamp;
            if (kind) {
                operation->stamp.event = live_f64(row + 24);
                operation->stamp.flags = (operation->stamp.flags & ~1u) | (row_flags & 1);
            }
            if (live_observing) ++live_work[0];
            row_at += row_size;
        }
        if (row_at != size) goto header_invalid;
        at += size;
    }
    if (at != bytes) goto header_invalid;
    for (uint32_t index = 0; index < admission->count; ++index)
        for (uint32_t row = 0; row < admission->receipts[index]->count; ++row)
            admission->receipts[index]->operations[row].id->validation_owner = NULL;
    store->error = 0;
    return admission;
invalid:
    store->error = -(int)row_index - 1;
    goto failure;
header_invalid:
    store->error = -1;
failure:
    gm_live_admission_destroy(admission);
    return NULL;
}

int gm_live_admission_continuity(GmLiveAdmission *admission, uint64_t generation, uint64_t segment) {
    if (!admission || admission->completed || !generation || generation > LIVE_SAFE || !segment || segment > LIVE_SAFE) return 2;
    admission->generation = generation; admission->segment = segment; return 0;
}

int gm_live_admission_policy(GmLiveAdmission *admission, double retention_ms, int valid_time) {
    if (!admission || admission->completed) return 2;
    if (!live_nonnegative(retention_ms) || (valid_time != 0 && valid_time != 1)) return -1;
    admission->retention = retention_ms; admission->valid_time = valid_time;
    return 0;
}

int gm_live_admission_gap(GmLiveAdmission *admission) {
    if (!admission || admission->completed) return 2;
    admission->incomplete[0] = admission->incomplete[1] = 1;
    return 0;
}

int gm_live_admission_resume(GmLiveAdmission *admission, uint64_t generation, uint64_t segment) {
    if (!admission || admission->count || gm_live_admission_continuity(admission, generation, segment)) return 2;
    admission->resume = 1;
    admission->has_received = admission->has_reliable = admission->uncertain = 0;
    admission->last_received = admission->reliable_received = 0;
    return gm_live_admission_gap(admission);
}

int gm_live_admission_reset(GmLiveAdmission *admission, uint64_t generation, uint64_t segment) {
    if (gm_live_admission_resume(admission, generation, segment)) return 2;
    admission->reset = admission->reset_cursor = 1; admission->future = 0;
    return 0;
}

int gm_live_admission_clear(GmLiveAdmission *admission) {
    if (!admission || admission->completed || admission->count) return 2;
    admission->reset = admission->reset_cursor = 1;
    return 0;
}

void gm_live_admission_state(const GmLiveAdmission *admission, GmLiveAdmissionState *out) {
    if (!out) return;
    *out = admission ? (GmLiveAdmissionState){admission->last_received, admission->reliable_received,
        admission->has_received, admission->has_reliable, admission->uncertain, admission->future} : (GmLiveAdmissionState){0};
}

static void live_latest_info(const LiveView *view, GmLiveLatestInfo *out) {
    memset(out, 0, sizeof(*out));
    if (!view || !view->present) return;
    out->receipt.sequence = view->latest.sequence; out->receipt.generation = view->latest.generation;
    out->receipt.segment = view->latest.segment; out->receipt.received = view->latest.received;
    out->receipt.event = view->latest.event; out->receipt.issued = view->latest.issued;
    out->receipt.flags = view->latest.flags; out->receipt.arrival = !(view->latest.flags & 8);
    out->receipt.event_eligible = !!(view->latest.flags & 1);
    out->present = 1; out->complete = view->complete; out->count = view->count;
    out->deleted = view->deleted; out->bytes = view->bytes;
}

void gm_live_store_latest(const GmLiveStore *store, int clock, GmLiveLatestInfo *out) {
    if (!out) return;
    live_latest_info(store && (clock == 0 || clock == 1) ? store->views[clock] : NULL, out);
}

uint32_t gm_live_store_latest_points(const GmLiveStore *store, int clock, int timeless_only,
    GmLivePointState *out, uint32_t capacity) {
    if (!store || (clock != 0 && clock != 1) || (timeless_only != 0 && timeless_only != 1)) return 0;
    const LiveView *view = store->views[clock]; uint32_t count = 0;
    for (const LiveEntry *entry = view ? view->first : NULL; entry; entry = entry->next)
        if (entry->observation && (!timeless_only || gm_live_observation_timeless(entry->observation))) ++count;
    if (!out || capacity < count) return count;
    uint32_t at = 0;
    for (const LiveEntry *entry = view ? view->first : NULL; entry; entry = entry->next) {
        if (!entry->observation || (timeless_only && !gm_live_observation_timeless(entry->observation))) continue;
        live_point_state(entry, out + at); out[at++].lifetime = live_display_lifetime(view, entry);
    }
    return count;
}

void gm_live_admission_latest(const GmLiveAdmission *admission, int clock, GmLiveLatestInfo *out) {
    if (!out) return;
    const LiveView *view = NULL;
    if (admission && !admission->reset && (clock == 0 || clock == 1))
        view = admission->overlays[clock].buckets ? &admission->overlays[clock].summary :
            admission->snapshots[clock] ? admission->snapshots[clock] : admission->store->views[clock];
    live_latest_info(view, out);
    if (view && admission->incomplete[clock]) out->complete = 0;
    if (view && admission->resume) out->deleted = 0;
}

static double live_admission_floor(const GmLiveAdmission *admission, double time) {
    return admission->valid_time ? -INFINITY : time - admission->retention;
}

static int live_admission_future(const GmLiveAdmission *admission, double time, double reference) {
    return !admission->valid_time && time - reference > admission->store->tolerance;
}

int gm_live_admission_skip(GmLiveAdmission *admission) {
    if (!admission || admission->completed || admission->staged >= admission->count) return 2;
    ++admission->staged; ++admission->skipped;
    admission->store->error = 0;
    return 0;
}

int gm_live_admission_stage(GmLiveAdmission *admission, uint64_t generation, uint64_t segment) {
    if (!admission || admission->completed || admission->staged >= admission->count ||
        !generation || generation > LIVE_SAFE || !segment || segment > LIVE_SAFE) return 2;
    GmLiveStore *store = admission->store;
    GmLiveReceipt *receipt = admission->receipts[admission->staged];
    uint32_t kind = receipt->kind, rows = receipt->count, flags = receipt->stamp.flags;
    /* Suppressed parsed receipts never consume sequence capacity. Check only
     * immediately before the accepted receipt changes candidate state. */
    if (admission->final_sequence > LIVE_SAFE - 1 - (kind ? rows : 0)) return store->error = 2;
    gm_live_admission_continuity(admission, generation, segment);
    double received = receipt->stamp.received, event = receipt->stamp.event;
    if (admission->has_received && received < admission->last_received) admission->uncertain = 1;
    if (!admission->uncertain) { admission->has_reliable = 1; admission->reliable_received = received; }
    admission->has_received = 1; admission->last_received = received;
    LiveView *prior[2] = {admission->snapshots[0] ? admission->snapshots[0] : store->views[0],
        admission->snapshots[1] ? admission->snapshots[1] : store->views[1]};
    double prior_event = prior[1] && prior[1]->present ? prior[1]->latest.event : -INFINITY;
    double reference = admission->uncertain ? fmax(admission->has_reliable ? admission->reliable_received : received, prior_event) : received;
    receipt->previous_arrival = prior[0] && prior[0]->present ? prior[0]->latest.sequence : 0;
    receipt->stamp.sequence = ++admission->final_sequence;
    receipt->stamp.generation = generation; receipt->stamp.segment = segment;
    receipt->stamp.flags = flags | (admission->uncertain ? 8u : 0u);
    receipt->arrival = !admission->uncertain;
    receipt->operation_bytes = 2;
    admission->future = 0;
    double newest_event = -INFINITY;
    for (uint32_t index = 0; index < rows; ++index) {
        LiveOperation *operation = &receipt->operations[index];
        double operation_event = operation->stamp.event;
        uint32_t operation_flags = operation->stamp.flags;
        operation->stamp = receipt->stamp;
        if (kind) {
            operation->stamp.sequence = ++admission->final_sequence;
            operation->stamp.event = operation_event;
            operation->stamp.flags = (operation->stamp.flags & ~1u) | (operation_flags & 1);
            int future = (operation_flags & 1) && live_admission_future(admission, operation_event, reference);
            admission->future |= future;
            operation->eligible = (operation_flags & 1) && !future && operation_event >= live_admission_floor(admission, prior_event);
            if (operation->eligible) newest_event = fmax(newest_event, operation_event);
            receipt->operation_bytes += 2 + 4 + 1 + (operation->observation ? operation->observation->raw_bytes : operation->id->json_bytes) +
                ((operation_flags & 1) ? gm_json_number_size(operation_event) : 4) + (operation->eligible ? 4 : 5) +
                gm_json_number_size((double)operation->stamp.sequence) + (index != 0);
        }
    }
        if (!kind) {
            admission->reset_cursor = 1;
            admission->future = (flags & 1) && live_admission_future(admission, event, reference);
            LiveView *arrival = live_snapshot(store, prior[0], receipt, 0, receipt->first_row);
            if (!arrival) goto failure;
            live_view_destroy(admission->snapshots[0]); admission->snapshots[0] = arrival;
            admission->incomplete[0] = 0;
            if ((flags & 1) && !admission->future && (!prior[1] || prior[1]->latest.generation != generation || event >= prior_event)) {
                LiveView *event_view = live_snapshot(store, prior[1], receipt, 1, receipt->first_row);
                if (!event_view) goto failure;
                live_view_destroy(admission->snapshots[1]); admission->snapshots[1] = event_view;
                admission->incomplete[1] = 0;
            }
        } else {
            admission->batch = 1;
            if (!rows && (flags & 1) && !live_admission_future(admission, event, reference) && event >= live_admission_floor(admission, prior_event)) newest_event = event;
            receipt->stamp.event = isfinite(newest_event) ? newest_event : 0;
            receipt->stamp.flags = (receipt->stamp.flags & ~1u) | (isfinite(newest_event) ? 1u : 0u);
            if (isfinite(newest_event)) {
                double floor = live_admission_floor(admission, fmax(newest_event, prior_event));
                admission->expired_count = live_deadline_due(store->deleted, 0, floor, 0, NULL, NULL);
                if (admission->expired_count) {
                    admission->expired = live_alloc((size_t)admission->expired_count * sizeof(*admission->expired), 9);
                    if (!admission->expired) { store->error = 1; goto failure; }
                    uint32_t expired_at = 0;
                    live_deadline_due(store->deleted, 0, floor, 0, admission->expired, &expired_at);
                }
            }
            for (int clock = 0; clock < 2; ++clock) {
                if (clock && !isfinite(newest_event)) continue;
                if (!live_overlay_init(store, &admission->overlays[clock], prior[clock], rows + (clock ? admission->expired_count : 0))) goto failure;
                if (!prior[clock]) {
                    admission->snapshots[clock] = live_view_create(9);
                    if (!admission->snapshots[clock]) { store->error = 1; goto failure; }
                }
                LiveOverlay *overlay = &admission->overlays[clock];
                /* An eligible batch replaces display-only lifetime corrections for
                 * every ID, including IDs untouched by or ignored in this batch. */
                if (clock) overlay->summary.display_clear_sequence = receipt->stamp.sequence;
                if (clock) for (uint32_t index = 0; index < admission->expired_count; ++index) {
                    LiveDelta *delta = live_delta(store, overlay, admission->expired[index]);
                    if (!delta) goto failure;
                    if (delta->exists && !delta->after->observation) { delta->exists = 0; --overlay->summary.deleted; }
                }
                for (uint32_t index = 0; index < rows; ++index) if (!clock || receipt->operations[index].eligible) {
                    if (live_observing) ++live_work[clock ? 3 : 2];
                    if (!live_apply_operation(store, overlay, &receipt->operations[index], clock)) goto failure;
                }
                if ((uint64_t)overlay->summary.count + overlay->summary.deleted > GM_LIVE_MAX_SUBJECTS ||
                    overlay->summary.bytes + (uint64_t)overlay->summary.deleted * 96 > GM_LIVE_MEMBERSHIP_MAX_BYTES) { store->error = 1; goto failure; }
                if (!clock || !prior[clock] || newest_event >= prior_event) overlay->summary.latest = receipt->stamp;
                if (clock) overlay->summary.latest.event = fmax(newest_event, prior_event);
                overlay->summary.present = 1;
                if (clock) {
                    LiveDeadlinePlan *plan = &admission->deletion_plan;
                    plan->count = overlay->count;
                    plan->changes = plan->count ? live_alloc((size_t)plan->count * sizeof(*plan->changes), 9) : NULL;
                    if (plan->count && !plan->changes) { store->error = 1; goto failure; }
                    for (uint32_t index = 0; index < plan->count; ++index) {
                        LiveDelta *delta = &overlay->deltas[index];
                        plan->changes[index].key = delta->after->key;
                        plan->changes[index].time = delta->exists && !delta->after->observation ? delta->after->stamp.event : NAN;
                    }
                    if (!live_deadline_plan_prepare(store, plan, store->deleted)) goto failure;
                }
            }
        }
    receipt->event_eligible = (receipt->stamp.flags & 1) && (kind || !admission->future);
    ++admission->staged;
    if (admission->staged != admission->count) { store->error = 0; return 0; }
    if (admission->batch && store->cursor) {
        LiveOverlay *overlay = &admission->overlays[0];
        for (uint32_t index = 0; index < overlay->count; ++index) {
            LiveKey *key = overlay->deltas[index].after->key;
            if (live_dirty_has(store, key)) continue;
            if (store->dirty_count + admission->dirty_count == GM_LIVE_MAX_SUBJECTS) { admission->reset_cursor = 1; break; }
            LiveDirty *dirty = live_alloc(sizeof(*dirty), 9);
            if (!dirty) { store->error = 1; goto failure; }
            if (!live_key_retain(key)) { live_free(dirty); store->error = 2; goto failure; }
            dirty->key = key;
            if (admission->dirty_last) admission->dirty_last->next = dirty; else admission->dirty = dirty;
            admission->dirty_last = dirty; ++admission->dirty_count;
        }
    }
    for (int clock = 0; clock < 2; ++clock) {
        LiveOverlay *overlay = &admission->overlays[clock];
        if (overlay->count <= 1) continue;
        qsort(overlay->deltas, overlay->count, sizeof(LiveDelta), live_order_compare);
        /* Sorting moves delta records. Rebuild links before composition queries. */
        memset(overlay->buckets, 0, overlay->bucket_count * sizeof(*overlay->buckets));
        for (uint32_t index = 0; index < overlay->count; ++index) {
            LiveDelta *delta = &overlay->deltas[index];
            uint32_t bucket = delta->after->key->hash % overlay->bucket_count;
            delta->hash_next = overlay->buckets[bucket]; overlay->buckets[bucket] = delta;
        }
    }
    store->error = 0;
    return 0;
failure:
    return store->error;
}

GmLiveAdmission *gm_live_store_prepare(GmLiveStore *store, uint32_t bytes) {
    GmLiveAdmission *admission = gm_live_store_parse(store, bytes);
    if (!admission) return NULL;
    while (admission->staged < admission->count)
        if (gm_live_admission_stage(admission, store->generation, store->segment)) {
            gm_live_admission_destroy(admission); return NULL;
        }
    return admission;
}

uint32_t gm_live_admission_count(const GmLiveAdmission *admission) { return admission ? admission->count : 0; }

void gm_live_receipt_info(const GmLiveReceipt *receipt, GmLiveReceiptInfo *out) {
    if (!receipt || !out) return;
    *out = (GmLiveReceiptInfo){receipt->stamp.sequence, receipt->stamp.generation, receipt->stamp.segment,
        receipt->full_bytes, receipt->operation_bytes, receipt->previous_arrival,
        receipt->stamp.received, receipt->stamp.event, receipt->stamp.issued,
        receipt->kind, receipt->count, receipt->stamp.flags, receipt->arrival, receipt->event_eligible};
}

int gm_live_receipt_row(const GmLiveReceipt *receipt, uint32_t index, GmLiveReceiptRow *out) {
    if (!receipt || !out || index >= receipt->count) return 0;
    const LiveOperation *row = &receipt->operations[index];
    *out = (GmLiveReceiptRow){row->id, row->observation, row->stamp.sequence,
        row->stamp.event, row->stamp.flags & 1, row->eligible};
    return 1;
}

static LiveDelta *live_overlay_find(const LiveOverlay *overlay, const LiveKey *key) {
    if (!overlay->buckets) return NULL;
    for (LiveDelta *delta = overlay->buckets[key->hash % overlay->bucket_count]; delta; delta = delta->hash_next)
        if (delta->after->key == key) return delta;
    return NULL;
}

static const LiveView *live_candidate_view(const GmLiveAdmission *admission, int clock) {
    if (!admission || admission->completed || admission->reset || (clock != 0 && clock != 1)) return NULL;
    return admission->overlays[clock].buckets ? &admission->overlays[clock].summary :
        admission->snapshots[clock] ? admission->snapshots[clock] : admission->store->views[clock];
}
static LiveEntry *live_candidate_entry(const GmLiveAdmission *admission, int clock, const LiveKey *key) {
    if (!key || !live_candidate_view(admission, clock)) return NULL;
    LiveDelta *delta = live_overlay_find(&admission->overlays[clock], key);
    LiveEntry *entry = delta ? delta->exists ? delta->after : NULL :
        live_entry_find(admission->snapshots[clock] ? admission->snapshots[clock] : admission->store->views[clock], key);
    return admission->resume && entry && !entry->observation ? NULL : entry;
}
void gm_live_admission_point_state(const GmLiveAdmission *admission, int clock,
    const GmLiveKey *id, GmLivePointState *out) {
    if (out) live_point_state(live_candidate_entry(admission, clock, id), out);
}
void gm_live_admission_latest_point_state(const GmLiveAdmission *admission, int clock,
    const GmLiveKey *id, GmLivePointState *out) {
    if (!out) return;
    const LiveEntry *entry = live_candidate_entry(admission, clock, id);
    live_point_state(entry, out);
    if (entry) out->lifetime = live_display_lifetime(live_candidate_view(admission, clock), entry);
}
static void live_candidate_sift(const GmLiveAdmission *admission, int clock, LiveKey **keys,
    uint32_t count, uint32_t at) {
    while (at < count / 2) {
        uint32_t child = at * 2 + 1;
        if (child + 1 < count && live_candidate_entry(admission, clock, keys[child])->order <
            live_candidate_entry(admission, clock, keys[child + 1])->order) ++child;
        if (live_candidate_entry(admission, clock, keys[at])->order >=
            live_candidate_entry(admission, clock, keys[child])->order) break;
        LiveKey *key = keys[at]; keys[at] = keys[child]; keys[child] = key; at = child;
    }
}
static void live_candidate_sort(const GmLiveAdmission *admission, int clock, LiveKey **keys, uint32_t count) {
    for (uint32_t index = count / 2; index; --index) live_candidate_sift(admission, clock, keys, count, index - 1);
    for (uint32_t remaining = count; remaining > 1; --remaining) {
        LiveKey *key = keys[0]; keys[0] = keys[remaining - 1]; keys[remaining - 1] = key;
        live_candidate_sift(admission, clock, keys, remaining - 1, 0);
    }
}
uint32_t gm_live_admission_ids(const GmLiveAdmission *admission, int clock, GmLiveKey **out, uint32_t capacity) {
    const LiveView *view = live_candidate_view(admission, clock);
    uint32_t count = view ? view->count + (admission->resume ? 0 : view->deleted) : 0;
    if (!out || capacity < count || !view) return count;
    const LiveOverlay *overlay = &admission->overlays[clock];
    if (!overlay->buckets && !admission->resume) return live_view_ids(view, out, capacity);
    const LiveView *base = overlay->buckets ? overlay->base : view;
    uint32_t at = 0;
    for (int deleted = 0; deleted < (admission->resume ? 1 : 2); ++deleted) {
        uint32_t start = at;
        for (const LiveEntry *before = base ? base->first : NULL; before; before = before->next) {
            LiveEntry *entry = live_candidate_entry(admission, clock, before->key);
            if (entry && (!entry->observation) == deleted) out[at++] = entry->key;
        }
        for (uint32_t index = 0; index < overlay->count; ++index) {
            const LiveDelta *delta = &overlay->deltas[index];
            if (!delta->before && delta->exists && (!delta->after->observation) == deleted) out[at++] = delta->after->key;
        }
        live_candidate_sort(admission, clock, out + start, at - start);
    }
    return count;
}

static int live_overlay_reserve(GmLiveStore *store, LiveOverlay *overlay) {
    if (overlay->count < overlay->capacity) return 1;
    uint32_t capacity = overlay->capacity ? overlay->capacity * 2 : 16;
    if (capacity <= overlay->capacity || sizeof(*overlay->deltas) > SIZE_MAX / capacity) { store->error = 1; return 0; }
    LiveDelta *deltas = live_alloc((size_t)capacity * sizeof(*deltas), 9);
    if (!deltas) { store->error = 1; return 0; }
    if (overlay->count) memcpy(deltas, overlay->deltas, (size_t)overlay->count * sizeof(*deltas));
    live_free(overlay->deltas); overlay->deltas = deltas; overlay->capacity = capacity;
    memset(overlay->buckets, 0, overlay->bucket_count * sizeof(*overlay->buckets));
    for (uint32_t index = 0; index < overlay->count; ++index) {
        LiveDelta *delta = &overlay->deltas[index];
        uint32_t bucket = delta->after->key->hash % overlay->bucket_count;
        delta->hash_next = overlay->buckets[bucket]; overlay->buckets[bucket] = delta;
    }
    return 1;
}
static LiveView *live_event_candidate(GmLiveAdmission *admission) {
    GmLiveStore *store = admission->store;
    const LiveView *current = live_candidate_view(admission, 1);
    if (!current || !current->present) { store->error = -1; return NULL; }
    if (admission->batch) {
        LiveOverlay *overlay = &admission->overlays[1];
        if (!overlay->buckets && !live_overlay_init(store, overlay,
            admission->snapshots[1] ? admission->snapshots[1] : store->views[1], 16)) return NULL;
        return &overlay->summary;
    }
    if (!admission->snapshots[1]) {
        LiveView *copy = live_view_copy(store, store->views[1], NULL, 0, 9);
        if (!copy) return NULL;
        admission->snapshots[1] = copy;
    }
    return admission->snapshots[1];
}
int gm_live_admission_event_point(GmLiveAdmission *admission, GmLiveKey *id, const GmLivePointState *state) {
    if (!admission || admission->completed || !admission->staged || admission->staged == admission->skipped) return 2;
    GmLiveStore *store = admission->store;
    if (!id || !state || state->present > 1 || (state->observation && (!state->present || state->observation->id != id)) ||
        (state->present && (!state->receipt.sequence || state->receipt.sequence > LIVE_SAFE || !state->receipt.generation ||
            state->receipt.generation > LIVE_SAFE || !state->receipt.segment || state->receipt.segment > LIVE_SAFE ||
            !live_utc(state->receipt.received) || !live_utc(state->receipt.event))) || state->lifetime > LIVE_SAFE) return store->error = -1;
    const LiveView *current = live_candidate_view(admission, 1);
    if (state->present && current && current->next_order == UINT64_MAX) return store->error = 2;
    LiveView *view = live_event_candidate(admission);
    if (!view) return store->error;
    LiveDelta *delta = NULL;
    LiveEntry *entry;
    if (admission->batch) {
        LiveOverlay *overlay = &admission->overlays[1];
        delta = live_overlay_find(overlay, id);
        if (!delta && !live_overlay_reserve(store, overlay)) return store->error;
        if (!delta) delta = live_delta(store, overlay, id);
        if (!delta) return store->error;
        entry = delta->after;
    } else entry = live_entry_find(view, id);
    int present = delta ? delta->exists : entry != NULL;
    if (state->observation && !live_observation_retain(state->observation)) return store->error = 2;
    if (!entry && state->present) {
        entry = live_entry_create(store, id, NULL, 9);
        if (!entry) { live_observation_release(state->observation); return store->error; }
    }
    if (present) {
        if (entry->observation) { view->bytes -= entry->observation->raw_bytes + 1; --view->count; }
        else --view->deleted;
    }
    if (entry) {
        if (!delta && present) live_entry_unlink(view, entry);
        live_observation_release(entry->observation); entry->observation = state->observation;
        entry->stamp = live_receipt_stamp(&state->receipt); entry->lifetime = state->lifetime;
        entry->display_sequence = entry->display_lifetime = 0; entry->normalized = state->normalized;
        if (state->present) {
            entry->order = ++view->next_order;
            if (!delta) live_entry_link(view, entry);
        } else if (!delta) { live_entry_release(entry); entry = NULL; }
    }
    if (delta) delta->exists = state->present;
    if (state->present) {
        if (state->observation) { view->bytes += state->observation->raw_bytes + 1; ++view->count; }
        else ++view->deleted;
    }
    view->shared_snapshot = 0; admission->event_dirty = 1;
    return store->error = 0;
}
int gm_live_admission_event_lifetime(GmLiveAdmission *admission, GmLiveKey *id, uint64_t lifetime) {
    if (!admission || admission->completed || !admission->staged || admission->staged == admission->skipped) return 2;
    if (admission->batch || !id || !lifetime || lifetime > LIVE_SAFE) return admission->store->error = -1;
    const LiveEntry *before = live_candidate_entry(admission, 1, id);
    if (!before || !before->observation) return admission->store->error = -1;
    LiveView *view = live_event_candidate(admission);
    if (!view) return admission->store->error;
    LiveEntry *entry = live_entry_find(view, id);
    entry->display_sequence = admission->receipts[admission->staged - 1]->stamp.sequence;
    entry->display_lifetime = lifetime; admission->event_dirty = 1;
    return admission->store->error = 0;
}
int gm_live_admission_event_coverage(GmLiveAdmission *admission, int complete, double snapshot_time) {
    if (!admission || admission->completed || !admission->staged || admission->staged == admission->skipped) return 2;
    if ((complete != 0 && complete != 1) || (snapshot_time != -INFINITY && !live_utc(snapshot_time))) return admission->store->error = -1;
    LiveView *view = live_event_candidate(admission);
    if (!view) return admission->store->error;
    view->complete |= complete; view->snapshot_time = fmax(view->snapshot_time, snapshot_time);
    view->display_clear_sequence = admission->receipts[admission->staged - 1]->stamp.sequence;
    if (complete) admission->incomplete[1] = 0;
    admission->event_dirty = 1; return admission->store->error = 0;
}
int gm_live_admission_finalize(GmLiveAdmission *admission) {
    if (!admission || admission->completed || admission->staged != admission->count) return 2;
    if (!admission->event_dirty) return admission->store->error = 0;
    GmLiveStore *store = admission->store;
    LiveOverlay *overlay = &admission->overlays[1];
    const LiveView *view = live_candidate_view(admission, 1);
    if (!view || (uint64_t)view->count + view->deleted > GM_LIVE_MAX_SUBJECTS ||
        (admission->batch && view->bytes + (uint64_t)view->deleted * 96 > GM_LIVE_MEMBERSHIP_MAX_BYTES)) return store->error = 1;
    if (admission->batch && store->cursor && !admission->reset_cursor) {
        for (uint32_t index = 0; index < overlay->count; ++index) {
            LiveDelta *delta = &overlay->deltas[index];
            LiveKey *key = delta->after->key;
            if (delta->dirty_planned || live_dirty_has(store, key) || live_overlay_find(&admission->overlays[0], key)) continue;
            if (store->dirty_count + admission->dirty_count == GM_LIVE_MAX_SUBJECTS) { admission->reset_cursor = 1; break; }
            LiveDirty *dirty = live_alloc(sizeof(*dirty), 9);
            if (!dirty) return store->error = 1;
            if (!live_key_retain(key)) { live_free(dirty); return store->error = 2; }
            dirty->key = key;
            if (admission->dirty_last) admission->dirty_last->next = dirty; else admission->dirty = dirty;
            admission->dirty_last = dirty; ++admission->dirty_count; delta->dirty_planned = 1;
        }
    }
    LiveDeadlinePlan *plan = &admission->deletion_plan;
    live_deadline_plan_destroy(plan); memset(plan, 0, sizeof(*plan));
    plan->count = admission->batch ? overlay->count : view->deleted;
    plan->changes = plan->count ? live_alloc((size_t)plan->count * sizeof(*plan->changes), 9) : NULL;
    if (plan->count && !plan->changes) return store->error = 1;
    if (admission->batch) {
        for (uint32_t index = 0; index < overlay->count; ++index) {
            LiveDelta *delta = &overlay->deltas[index];
            plan->changes[index].key = delta->after->key;
            plan->changes[index].time = delta->exists && !delta->after->observation ? delta->after->stamp.event : NAN;
        }
    } else {
        uint32_t at = 0;
        for (const LiveEntry *entry = view->first; entry; entry = entry->next) if (!entry->observation)
            plan->changes[at++] = (LiveDeadlineChange){entry->key, entry->stamp.event, NULL};
    }
    if (!live_deadline_plan_prepare(store, plan, admission->batch ? store->deleted : NULL)) return store->error;
    if (overlay->count > 1) {
        qsort(overlay->deltas, overlay->count, sizeof(*overlay->deltas), live_order_compare);
        memset(overlay->buckets, 0, overlay->bucket_count * sizeof(*overlay->buckets));
        for (uint32_t index = 0; index < overlay->count; ++index) {
            LiveDelta *delta = &overlay->deltas[index];
            uint32_t bucket = delta->after->key->hash % overlay->bucket_count;
            delta->hash_next = overlay->buckets[bucket]; overlay->buckets[bucket] = delta;
        }
    }
    admission->event_dirty = 0; return store->error = 0;
}

GmLiveObservation *gm_live_admission_point(const GmLiveAdmission *admission, const GmLiveKey *key) {
    if (!admission || !key || !admission->staged || admission->completed) return NULL;
    const LiveOverlay *overlay = &admission->overlays[0];
    LiveDelta *delta = live_overlay_find(overlay, key);
    if (delta) return delta->exists ? delta->after->observation : NULL;
    const LiveView *view = admission->snapshots[0] ? admission->snapshots[0] : admission->store->views[0];
    LiveEntry *entry = live_entry_find(view, key);
    return entry ? entry->observation : NULL;
}

uint32_t gm_live_admission_points(const GmLiveAdmission *admission, GmLiveObservation **out, uint32_t capacity) {
    if (!admission || !admission->staged || admission->completed) return 0;
    const LiveOverlay *overlay = &admission->overlays[0];
    const LiveView *view = overlay->buckets ? overlay->base :
        admission->snapshots[0] ? admission->snapshots[0] : admission->store->views[0];
    uint32_t count = overlay->buckets ? overlay->summary.count : view ? view->count : 0;
    if (!out || capacity < count) return count;
    uint32_t at = 0;
    for (LiveEntry *entry = view ? view->first : NULL; entry; entry = entry->next) {
        LiveDelta *delta = live_overlay_find(overlay, entry->key);
        if (delta) {
            if (delta->exists && delta->after->observation && delta->after->order == entry->order)
                out[at++] = delta->after->observation;
        } else if (entry->observation) out[at++] = entry->observation;
    }
    for (uint32_t index = 0; index < overlay->count; ++index) {
        const LiveDelta *delta = &overlay->deltas[index];
        if (delta->exists && delta->after->observation && (!delta->before || delta->before->order != delta->after->order))
            out[at++] = delta->after->observation;
    }
    return count;
}

uint32_t gm_live_key_hash(const GmLiveKey *key) { return key ? key->hash : 0; }
uint64_t gm_live_key_bytes(const GmLiveKey *key) { return key ? key->json_bytes : 0; }
int gm_live_key_retain(GmLiveKey *key) { return live_key_retain(key); }
void gm_live_key_destroy(GmLiveKey *key) { live_key_release(key); }
GmLiveKey *gm_live_observation_id(const GmLiveObservation *value) { return value ? value->id : NULL; }
int gm_live_observation_details(const GmLiveObservation *value, GmLiveObservationDetails *out) {
    if (!value || !out) return 0;
    GmLiveObservationDetails result = {0};
    result.id = (GmHistoryId){value->id->type, value->id->length,
        value->flags & LIVE_ID_NEGATIVE_ZERO ? -0.0 : value->id->number, value->id->text};
    if (value->segment) result.segment = (GmHistoryId){value->segment->type, value->segment->length,
        value->flags & LIVE_SEGMENT_NEGATIVE_ZERO ? -0.0 : value->segment->number, value->segment->text};
    memcpy(result.position, value->position, sizeof(result.position));
    result.observed = value->observed; result.end = value->end;
    result.height = value->height; result.metadata = value->metadata; result.attributes = value->attributes;
    result.has_observed = (value->flags & 2) != 0; result.has_end = (value->flags & 4) != 0;
    result.point_bytes = value->point_bytes; result.height_bytes = value->height_bytes; result.metadata_bytes = value->metadata_bytes;
    *out = result; return 1;
}
uint64_t gm_live_observation_bytes(const GmLiveObservation *value) { return value ? value->raw_bytes : 0; }
int gm_live_observation_timeless(const GmLiveObservation *value) {
    return value && value->metadata.present && value->metadata.time_basis == 3;
}
int gm_live_observation_end(const GmLiveObservation *value, double *end) {
    if (!value || !(value->flags & 4)) return 0;
    if (end) *end = value->end;
    return 1;
}
int gm_live_observation_versioned_end(const GmLiveObservation *value) {
    return value && (value->flags & 4) && value->metadata.issued_present;
}
int gm_live_observation_interval(const GmLiveObservation *value) {
    return value && ((value->flags & 4) || value->segment || value->metadata.present);
}
int gm_live_observation_retain(GmLiveObservation *value) { return live_observation_retain(value); }
void gm_live_observation_destroy(GmLiveObservation *value) { live_observation_release(value); }

int gm_live_observation_equal(const GmLiveObservation *a, const GmLiveObservation *b) {
    if (a == b) return 1;
    if (!a || !b || a->id != b->id || a->segment != b->segment || (a->flags & 254) != (b->flags & 254)) return 0;
    for (unsigned axis = 0; axis < 3; ++axis) if (a->position[axis] != b->position[axis]) return 0;
    if (((a->flags & 2) && a->observed != b->observed) || ((a->flags & 4) && a->end != b->end)) return 0;
    if (a->height.present && (a->height.unit != b->height.unit || a->height.reference != b->height.reference ||
        a->height.placement != b->height.placement || (a->height.value_present && a->height.value != b->height.value))) return 0;
    if (a->metadata.present && (a->metadata.kind != b->metadata.kind || a->metadata.interpolation != b->metadata.interpolation ||
        a->metadata.time_basis != b->metadata.time_basis || (a->metadata.issued_present && a->metadata.issued_time != b->metadata.issued_time))) return 0;
    return gm_attributes_equal(a->attributes, b->attributes, 0);
}

int gm_live_store_commit(GmLiveAdmission *admission) {
    if (!admission || admission->completed || admission->event_dirty || admission->staged != admission->count || admission->store->revision != admission->revision ||
        live_sequence != admission->sequence) return 2;
    GmLiveStore *store = admission->store;
    if (admission->count && admission->skipped == admission->count &&
        admission->generation == store->generation && admission->segment == store->segment &&
        admission->retention == store->retention && admission->valid_time == store->valid_time &&
        !admission->incomplete[0] && !admission->incomplete[1] && !admission->resume && !admission->reset) {
        admission->completed = 1; store->error = 0; return 0;
    }
    if (store->revision == LIVE_SAFE) return 2;
    if (admission->resume || admission->reset) {
        /* Resume keeps original latest stamps and projection membership. Only
         * the reconstructible native baseline/deletion evidence is reset. */
        LiveView *event = store->views[1];
        for (uint32_t index = 0; event && store->deleted && index < store->deleted->count; ++index) {
            LiveEntry *entry = live_entry_find(event, store->deleted->items[index]->key);
            if (entry && !entry->observation) {
                live_entry_unlink(event, entry); live_entry_release(entry); --event->deleted;
            }
        }
        live_deadlines_destroy(store->deleted); store->deleted = NULL;
    }
    for (int clock = 0; clock < 2; ++clock) {
        if (admission->reset) { live_view_destroy(store->views[clock]); store->views[clock] = NULL; }
        if (admission->snapshots[clock]) {
            if (clock && !admission->batch) { live_deadlines_destroy(store->deleted); store->deleted = NULL; }
            live_view_destroy(store->views[clock]); store->views[clock] = admission->snapshots[clock];
            admission->snapshots[clock] = NULL; live_view_category(store->views[clock], 1);
        }
        if (admission->batch && admission->overlays[clock].buckets) live_overlay_commit(&admission->overlays[clock], store->views[clock]);
        if (store->views[clock]) {
            if (admission->incomplete[clock]) store->views[clock]->complete = 0;
            if (admission->resume) store->views[clock]->snapshot_time = -INFINITY;
        }
    }
    if (admission->deletion_plan.base || admission->deletion_plan.created)
        store->deleted = live_deadline_plan_commit(&admission->deletion_plan);
    if (admission->reset_cursor) { live_cursor_destroy(store->cursor); store->cursor = NULL; live_dirty_clear(store); }
    else while (admission->dirty) {
        LiveDirty *dirty = admission->dirty; admission->dirty = dirty->next;
        dirty->next = NULL;
        if (store->dirty_last) store->dirty_last->next = dirty; else store->dirty = dirty;
        store->dirty_last = dirty;
        dirty->hash_next = store->dirty_buckets[dirty->key->hash % LIVE_BUCKETS]; store->dirty_buckets[dirty->key->hash % LIVE_BUCKETS] = dirty;
        live_category(dirty, 1); ++store->dirty_count;
    }
    store->last_received = admission->last_received; store->reliable_received = admission->reliable_received;
    store->has_received = admission->has_received; store->has_reliable = admission->has_reliable;
    store->uncertain = admission->uncertain; store->future = admission->future;
    store->retention = admission->retention; store->valid_time = admission->valid_time;
    store->generation = admission->generation; store->segment = admission->segment;
    live_sequence = admission->final_sequence; ++store->revision; admission->completed = 1; store->error = 0;
    return 0;
}

GmLiveReceipt *gm_live_admission_receipt(const GmLiveAdmission *admission, uint32_t index) {
    return admission && index < admission->count ? admission->receipts[index] : NULL;
}

void gm_live_admission_destroy(GmLiveAdmission *admission) {
    if (!admission) return;
    for (uint32_t index = 0; admission->receipts && index < admission->count; ++index) {
        GmLiveReceipt *receipt = admission->receipts[index];
        for (uint32_t row = 0; receipt && row < receipt->count; ++row) {
            LiveKey *key = receipt->operations[row].id;
            if (key && key->validation_owner == admission) key->validation_owner = NULL;
        }
    }
    for (uint32_t index = 0; admission->receipts && index < admission->count; ++index) gm_live_receipt_destroy(admission->receipts[index]);
    for (int clock = 0; clock < 2; ++clock) { live_view_destroy(admission->snapshots[clock]); live_overlay_destroy(&admission->overlays[clock]); }
    live_deadline_plan_destroy(&admission->deletion_plan);
    live_dirty_destroy(admission->dirty); live_free(admission->expired);
    live_free(admission->receipts); live_free(admission);
}

int gm_live_store_accept(GmLiveStore *store, uint32_t bytes) {
    GmLiveAdmission *admission = gm_live_store_prepare(store, bytes);
    if (!admission) return store ? store->error : -1;
    int result = gm_live_store_commit(admission);
    gm_live_admission_destroy(admission); store->error = result;
    return result;
}

int gm_live_store_error(const GmLiveStore *store) { return store ? store->error : -1; }
int gm_live_store_input_error(const GmLiveStore *store) { return store ? store->input_error : 0; }

const double *gm_live_store_info(GmLiveStore *store) {
    if (!store) return NULL;
    LiveView *arrival = store->views[0], *event = store->views[1];
    double latest = arrival ? (double)arrival->bytes + 96 : 0;
    if (event) latest += arrival && event->shared_snapshot && event->shared_snapshot == arrival->shared_snapshot ? 96 : (double)event->bytes + 96;
    if (store->cursor) latest += (double)store->cursor->visible->count * 24 + (double)store->cursor->visible->finite * 48;
    latest += (double)store->dirty_count * 24 + (store->deleted ? (double)store->deleted->count * 48 : 0);
    store->info[0] = arrival ? arrival->count : 0; store->info[1] = event ? event->count : 0;
    store->info[2] = event ? event->deleted : 0; store->info[3] = !!arrival; store->info[4] = !!event;
    store->info[5] = store->last_received; store->info[6] = store->has_received; store->info[7] = store->uncertain;
    store->info[8] = store->future; store->info[9] = latest; store->info[10] = (double)store->generation; store->info[11] = (double)store->segment;
    return store->info;
}

static int live_visible(const LiveEntry *entry, int clock, double time, double max_age, double *basis) {
    const LiveObservation *value = entry->observation;
    *basis = (value->flags & 2) ? value->observed : live_time(&entry->stamp, clock);
    return !(max_age >= 0 && !(value->metadata.present && value->metadata.time_basis == 3) && time - *basis > max_age) && time < live_expiry(value, *basis);
}

static GmLiveSelection *live_select(GmLiveStore *store, int clock, double max_age, LiveKey *key, int query) {
    if (!store || (clock != 0 && clock != 1) || (max_age != -1 && !live_nonnegative(max_age))) { if (store) store->error = -1; return NULL; }
    LiveView *view = store->views[clock];
    uint32_t capacity = view ? query ? (key ? 1 : 0) : view->count : 0;
    GmLiveSelection *selection = live_alloc(sizeof(*selection), 7);
    if (!selection) { store->error = 1; return NULL; }
    ++live_memory[6];
    selection->rows = capacity ? live_alloc((size_t)capacity * sizeof(*selection->rows), 7) : NULL;
    if (capacity && !selection->rows) { store->error = 1; gm_live_selection_destroy(selection); return NULL; }
    selection->info[2] = 2;
    selection->info[13] = (double)store->generation;
    selection->info[14] = (double)store->segment;
    if (view) {
        double time = live_time(&view->latest, clock);
        selection->info[0] = time; selection->info[1] = 1; selection->info[2] = 1;
        selection->info[8] = view->latest.received; selection->info[9] = view->latest.event;
        selection->info[10] = !!(view->latest.flags & 1); selection->info[11] = !!(view->latest.flags & 8);
        selection->info[12] = view->complete; selection->info[13] = (double)view->latest.generation; selection->info[14] = (double)view->latest.segment;
        LiveEntry *entry = query ? key ? live_entry_find(view, key) : NULL : view->first;
        for (; entry; entry = query ? NULL : entry->next) if (entry->observation) {
            ++selection->info[6];
            double basis;
            if (!live_visible(entry, clock, time, max_age, &basis)) { ++selection->info[4]; continue; }
            if (!live_key_retain(entry->key)) { store->error = 2; gm_live_selection_destroy(selection); return NULL; }
            if (!live_observation_retain(entry->observation)) { live_key_release(entry->key); store->error = 2; gm_live_selection_destroy(selection); return NULL; }
            selection->rows[selection->count++] = (LiveSelected){entry->key, entry->observation, entry->stamp, live_display_lifetime(view, entry), basis, entry->normalized};
            if (live_observing) ++live_work[6];
        }
        selection->info[3] = selection->info[15] = selection->count;
        if (selection->count) selection->info[2] = 0;
    }
    store->error = 0;
    return selection;
}

static double live_selection_deadline(const LiveObservation *value, double basis, double max_age) {
    double end = live_expiry(value, basis);
    double age_end = max_age < 0 || (value->metadata.present && value->metadata.time_basis == 3) ? INFINITY : basis + max_age;
    return fmin(end, age_end >= LIVE_DATE ? INFINITY : age_end + 1);
}

static int live_selected_copy(GmLiveStore *store, GmLiveSelection *selection, const LiveView *view, LiveKey *key, const LiveEntry *entry, double basis) {
    if (!live_key_retain(key)) { store->error = 2; return 0; }
    LiveObservation *value = entry ? entry->observation : NULL;
    if (!live_observation_retain(value)) { live_key_release(key); store->error = 2; return 0; }
    LiveSelected *row = &selection->rows[selection->count++];
    row->id = key; row->observation = value; row->age_basis = basis;
    if (entry) { row->stamp = entry->stamp; row->lifetime = live_display_lifetime(view, entry); row->normalized = entry->normalized; }
    if (live_observing && value) ++live_work[6];
    return 1;
}

static GmLiveSelection *live_changes(GmLiveStore *store, int clock, double age, int force) {
    if (!store || (clock != 0 && clock != 1) || (age != -1 && !live_nonnegative(age))) { if (store) store->error = -1; return NULL; }
    LiveView *view = store->views[clock];
    LiveCursor *cursor = store->cursor;
    double time = view ? live_time(&view->latest, clock) : 0;
    int reset = !view || force || !cursor || cursor->clock != clock || cursor->age != age ||
        cursor->generation != view->latest.generation || time < cursor->time;
    GmLiveSelection *selection = NULL;
    LiveCursor *created = NULL;
    LiveDeadlinePlan plan = {0};
    LiveKey **candidates = NULL;
    uint32_t candidate_count = 0;
    if (reset) {
        selection = live_select(store, clock, age, NULL, 0);
        if (!selection) return NULL;
        selection->info[5] = 1;
        if (!view) {
            live_cursor_destroy(store->cursor); store->cursor = NULL; live_dirty_clear(store);
            return selection;
        }
        created = live_alloc(sizeof(*created), 9);
        if (!created) { store->error = 1; goto failure; }
        created->clock = clock; created->age = age; created->time = time; created->generation = view->latest.generation;
        plan.count = selection->count;
        plan.changes = plan.count ? live_alloc((size_t)plan.count * sizeof(*plan.changes), 9) : NULL;
        if (plan.count && !plan.changes) { store->error = 1; goto failure; }
        for (uint32_t index = 0; index < selection->count; ++index) {
            LiveSelected *row = &selection->rows[index];
            plan.changes[index].key = row->id;
            plan.changes[index].time = live_selection_deadline(row->observation, row->age_basis, age);
        }
        if (!live_deadline_plan_prepare(store, &plan, NULL)) goto failure;
    } else {
        uint32_t due = live_deadline_due(cursor->visible, 0, time, 1, NULL, NULL);
        uint32_t capacity = store->dirty_count + due;
        candidates = capacity ? live_alloc((size_t)capacity * sizeof(*candidates), 9) : NULL;
        if (capacity && !candidates) { store->error = 1; goto failure; }
        uint32_t copied = 0;
        for (LiveDirty *dirty = store->dirty; dirty; dirty = dirty->next) candidates[copied++] = dirty->key;
        live_deadline_due(cursor->visible, 0, time, 1, candidates, &copied);
        selection = live_alloc(sizeof(*selection), 7);
        if (!selection) { store->error = 1; goto failure; }
        ++live_memory[6];
        for (uint32_t index = 0; index < copied; ++index) {
            LiveKey *key = candidates[index];
            if (key->validation_owner != selection) { key->validation_owner = selection; candidates[candidate_count++] = key; }
        }
        selection->rows = candidate_count ? live_alloc((size_t)candidate_count * sizeof(*selection->rows), 7) : NULL;
        plan.count = candidate_count;
        plan.changes = candidate_count ? live_alloc((size_t)candidate_count * sizeof(*plan.changes), 9) : NULL;
        if (candidate_count && (!selection->rows || !plan.changes)) { store->error = 1; goto failure; }
        selection->info[0] = time; selection->info[1] = 1; selection->info[6] = candidate_count;
        selection->info[8] = view->latest.received; selection->info[9] = view->latest.event;
        selection->info[10] = !!(view->latest.flags & 1); selection->info[11] = !!(view->latest.flags & 8);
        selection->info[12] = view->complete; selection->info[13] = (double)view->latest.generation; selection->info[14] = (double)view->latest.segment;
        for (uint32_t index = 0; index < candidate_count; ++index) {
            LiveKey *key = candidates[index]; LiveEntry *entry = live_entry_find(view, key);
            double basis = 0;
            int visible = entry && entry->observation && live_visible(entry, clock, time, age, &basis);
            plan.changes[index].key = key;
            plan.changes[index].time = visible ? live_selection_deadline(entry->observation, basis, age) : NAN;
            if (visible) {
                if (!live_selected_copy(store, selection, view, key, entry, basis)) goto failure;
            } else if (live_deadline_find(cursor->visible, key)) {
                if (!live_selected_copy(store, selection, view, key, NULL, 0)) goto failure;
            }
        }
        if (!live_deadline_plan_prepare(store, &plan, cursor->visible)) goto failure;
    }
    for (uint32_t index = 0; index < candidate_count; ++index) candidates[index]->validation_owner = NULL;
    if (created) {
        created->visible = live_deadline_plan_commit(&plan); live_category(created, 1);
        live_cursor_destroy(store->cursor); store->cursor = created; created = NULL;
    } else store->cursor->visible = live_deadline_plan_commit(&plan);
    store->cursor->time = time;
    selection->info[3] = selection->count;
    selection->info[15] = store->cursor->visible->count;
    selection->info[4] = view->count - store->cursor->visible->count;
    selection->info[7] = store->cursor->visible->finite;
    selection->info[2] = store->cursor->visible->count ? 0 : 1;
    live_dirty_clear(store); live_deadline_plan_destroy(&plan); live_free(candidates); store->error = 0;
    return selection;
failure:
    for (uint32_t index = 0; index < candidate_count; ++index) candidates[index]->validation_owner = NULL;
    live_cursor_destroy(created); live_deadline_plan_destroy(&plan); live_free(candidates); gm_live_selection_destroy(selection);
    return NULL;
}

GmLiveSelection *gm_live_store_select(GmLiveStore *store, int clock, double max_age, int changes, int reset) {
    if (changes != 0 && changes != 1) { if (store) store->error = -1; return NULL; }
    if (changes) return live_changes(store, clock, max_age, reset);
    return live_select(store, clock, max_age, NULL, 0);
}

GmLiveSelection *gm_live_store_query(GmLiveStore *store, int clock, uint32_t type, double number,
    const unsigned char *text, uint32_t length, double max_age) {
    if (!store) return NULL;
    if ((type != 1 && type != 2) || (type == 1 && (!isfinite(number) || length)) ||
        (type == 2 && gm_json_utf8_size(text, length) == GM_JSON_SIZE_INVALID)) { store->error = -1; return NULL; }
    LiveKey *key = live_key_find(store, type, number, text, length, live_hash(type, number, text, length));
    return live_select(store, clock, max_age, key, 1);
}

const double *gm_live_selection_info(const GmLiveSelection *selection) { return selection ? selection->info : NULL; }

uint32_t gm_live_selection_count(const GmLiveSelection *selection) { return selection ? selection->count : 0; }

int gm_live_selection_row(const GmLiveSelection *selection, uint32_t index, GmLiveSelectionRow *out) {
    if (!selection || !out || index >= selection->count) return 0;
    const LiveSelected *row = &selection->rows[index];
    GmLiveSelectionRow result = {0};
    result.id = (GmHistoryId){row->id->type, row->id->length, row->id->number,
        row->id->type == 2 ? row->id->text : NULL};
    result.state.observation = row->observation; result.state.present = 1;
    result.state.lifetime = row->lifetime; result.state.normalized = row->normalized;
    result.state.receipt.sequence = row->stamp.sequence; result.state.receipt.generation = row->stamp.generation;
    result.state.receipt.segment = row->stamp.segment; result.state.receipt.received = row->stamp.received;
    result.state.receipt.event = row->stamp.event; result.state.receipt.issued = row->stamp.issued;
    result.state.receipt.flags = row->stamp.flags;
    result.state.receipt.arrival = row->stamp.sequence && !(row->stamp.flags & 8);
    result.state.receipt.event_eligible = !!(row->stamp.flags & 1);
    result.age_basis = row->age_basis;
    *out = result;
    return 1;
}

static void live_normalize_zero(unsigned char *value) {
    if (live_f64(value) == 0) live_put64(value, 0);
}

const unsigned char *gm_live_selection_read(GmLiveSelection *selection, uint32_t first, uint32_t count) {
    if (!selection || first > selection->count || count > selection->count - first) return NULL;
    uint64_t total = 8;
    for (uint32_t index = first; index < first + count; ++index) {
        LiveSelected *row = &selection->rows[index]; LiveObservation *value = row->observation;
        total += 192 + live_align(row->id->length) + (value && value->segment ? live_align(value->segment->length) : 0) +
            (value ? gm_attributes_write(value->attributes, NULL, 0, 0, 0) : 0);
    }
    if (total > UINT32_MAX || total > SIZE_MAX) return NULL;
    if (total > selection->output_capacity) {
        unsigned char *output = live_alloc((size_t)total, 7);
        if (!output) return NULL;
        live_free(selection->output); selection->output = output; selection->output_capacity = (uint32_t)total;
    }
    memset(selection->output, 0, (size_t)total);
    live_put32(selection->output, count); live_put32(selection->output + 4, (uint32_t)total);
    uint32_t at = 8;
    for (uint32_t index = first; index < first + count; ++index) {
        LiveSelected *selected = &selection->rows[index]; LiveObservation *value = selected->observation;
        unsigned char *row = selection->output + at;
        uint32_t id_length = selected->id->length;
        uint32_t segment_length = value && value->segment ? value->segment->length : 0;
        uint32_t attr_at = (uint32_t)(192 + live_align(id_length) + live_align(segment_length));
        uint32_t attr_bytes = value ? gm_attributes_write(value->attributes, row + attr_at, 0, 0, 0) : 0;
        uint32_t row_size = attr_at + attr_bytes;
        live_put32(row, row_size); live_put32(row + 4, !value); live_put32(row + 8, selected->id->type);
        live_put32(row + 12, id_length);
        live_put64(row + 16, value && (value->flags & LIVE_ID_NEGATIVE_ZERO) ? -0.0 : selected->id->number);
        if (id_length) memcpy(row + 192, selected->id->text, id_length);
        if (value) {
            live_put64(row + 24, selected->stamp.event); live_put64(row + 32, value->observed); live_put64(row + 40, value->end);
            live_put64(row + 48, value->metadata.issued_time);
            for (unsigned axis = 0; axis < 3; ++axis) live_put64(row + 56 + axis * 8, value->position[axis]);
            live_put64(row + 80, value->height.value); live_put32(row + 96, (value->flags & 254u) | (selected->stamp.flags & 1));
            if (value->segment) {
                live_put64(row + 88, value->flags & LIVE_SEGMENT_NEGATIVE_ZERO ? -0.0 : value->segment->number);
                live_put32(row + 100, value->segment->type); live_put32(row + 104, segment_length);
                if (segment_length) memcpy(row + 192 + live_align(id_length), value->segment->text, segment_length);
            }
            live_put32(row + 108, value->height.reference); live_put32(row + 116, value->height.unit); live_put32(row + 120, value->height.placement);
            live_put32(row + 124, value->metadata.kind); live_put32(row + 128, value->metadata.interpolation); live_put32(row + 132, value->metadata.time_basis);
            live_put32(row + 136, attr_bytes);
        }
        live_put64(row + 144, selected->stamp.received); live_put64(row + 152, selected->age_basis); live_put64(row + 160, (double)selected->lifetime);
        live_put64(row + 168, (double)selected->stamp.sequence); live_put64(row + 176, (double)selected->stamp.generation); live_put64(row + 184, (double)selected->stamp.segment);
        if (value && selected->normalized) {
            /* Reconstruction formerly read JSON payloads. Normalize only their
             * numeric values in the output copy, leaving shared observations and
             * receipt times outside those payloads unchanged. */
            live_normalize_zero(row + 16);
            for (uint32_t offset = 32; offset <= 88; offset += 8) live_normalize_zero(row + offset);
            if (value->flags & 2) live_normalize_zero(row + 152);
            for (uint32_t offset = 0; offset < attr_bytes; offset += live_u32(row + attr_at + offset)) {
                unsigned char *attribute = row + attr_at + offset;
                if (live_u32(attribute + 8) == 3) live_normalize_zero(attribute + 16 + live_u32(attribute + 4));
            }
        }
        at += row_size;
    }
    if (live_observing) live_work[7] += count;
    return selection->output;
}

void gm_live_selection_destroy(GmLiveSelection *selection) {
    if (!selection) return;
    for (uint32_t index = 0; index < selection->count; ++index) {
        live_key_release(selection->rows[index].id); live_observation_release(selection->rows[index].observation);
    }
    live_free(selection->rows); live_free(selection->output); --live_memory[6]; live_free(selection);
}

const double *gm_live_store_observe(int enabled) { live_observing = enabled; return live_work; }
const double *gm_live_store_memory(void) { return live_memory; }

void gm_live_store_destroy(GmLiveStore *store) {
    if (!store) return;
    live_view_destroy(store->views[0]); live_view_destroy(store->views[1]);
    live_deadlines_destroy(store->deleted); live_cursor_destroy(store->cursor); live_dirty_clear(store);
    if (store->keys) for (uint32_t index = 0; index < LIVE_BUCKETS; ++index)
        for (LiveKey *key = store->keys[index]; key; key = key->next) key->registry = NULL;
    live_free(store->keys); live_free(store->dirty_buckets); live_free(store->input); --live_memory[0]; live_free(store);
}
