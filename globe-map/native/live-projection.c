// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-projection.h"
#include "allocation-observation.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define PROJECTION_BUCKETS 8192u
#define MAXIMUM_BYTES (64u * 1024u * 1024u)
#define MAXIMUM_POINTS 100000u

typedef struct Observation {
    struct Observation *next, *selected_next, *partial_next;
    GmHistoryPoint point;
    GmHistoryId segment;
    double lifetime, version;
    uint32_t remove, generation, added, retire, policy[5];
    double z;
    GmPointPlacement placement;
    size_t bytes;
    double received, age_basis;
    uint64_t sequence, recording_generation, continuity;
    uint32_t references, has_observed, normalized;
} Observation;

struct GmLiveProjection {
    GmState *state;
    Observation *buckets[PROJECTION_BUCKETS];
    Observation *selected[PROJECTION_BUCKETS], *partial[PROJECTION_BUCKETS];
    GmLivePreparation *preparations;
    unsigned char *input, *output;
    uint32_t capacity, count, selected_count, partial_count, tracked_count, output_capacity;
    size_t retained;
    size_t selected_bytes, partial_bytes, tracked_bytes;
    uint64_t serial;
    int error;
};

struct GmLivePreparation {
    GmLiveProjection *owner;
    GmLivePreparation *next, *previous;
    Observation **rows, **before;
    size_t row_capacity;
    uint32_t count, phase;
    uint64_t serial;
    double time, info[4];
    unsigned char configurations[3 * GM_ITEM_SIZE];
    int snapshot, full, native_input, committed;
};

static double projection_memory[17], projection_work[28];
static int projection_observing;
static void projection_count(unsigned index, double amount) {
    if (projection_observing) projection_work[index] += amount;
}
static unsigned phase_counter(uint32_t operation) {
    return operation == GM_REMOVE ? 8 : operation == GM_ADD ? 13 : operation == GM_UPDATE ? 18 : 23;
}
static int state_target(GmState *state, const GmHistoryId *id, GmStateTarget *target) {
    projection_count(4, 1);
    return gm_state_target(state, id, target);
}
static uint32_t attribute_difference(const GmAttributes *current, const GmAttributes *next,
    unsigned char *output, uint32_t capacity) {
    uint32_t comparisons = 0;
    uint32_t result = gm_attributes_difference(current, next, output, capacity,
        projection_observing ? &comparisons : NULL);
    projection_count(5, comparisons);
    return result;
}
static Observation **seen_create(void) {
    Observation **seen = calloc(PROJECTION_BUCKETS, sizeof(*seen));
    if (seen) {
        projection_memory[8] += PROJECTION_BUCKETS * sizeof(*seen);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, PROJECTION_BUCKETS * sizeof(*seen));
    }
    return seen;
}
static void seen_destroy(Observation **seen) {
    if (seen) {
        projection_memory[8] -= PROJECTION_BUCKETS * sizeof(*seen);
        gm_allocation_remove(GM_ALLOCATION_PROJECTION, PROJECTION_BUCKETS * sizeof(*seen)); free(seen);
    }
}

static uint32_t read32(const unsigned char *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static double read64(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void write32(unsigned char *p, uint32_t v) { memcpy(p, &v, 4); }
static void write64(unsigned char *p, double v) { memcpy(p, &v, 8); }
static uint32_t padding(uint32_t n) { return (n + 7u) & ~7u; }

static int utf8(const unsigned char *p, uint32_t size) {
    for (uint32_t at = 0; at < size;) {
        uint32_t c = p[at++], remaining, minimum;
        if (c < 0x80) continue;
        if (c >= 0xc2 && c <= 0xdf) { remaining = 1; minimum = 0x80; c &= 31; }
        else if (c >= 0xe0 && c <= 0xef) { remaining = 2; minimum = 0x800; c &= 15; }
        else if (c >= 0xf0 && c <= 0xf4) { remaining = 3; minimum = 0x10000; c &= 7; }
        else return 0;
        if (remaining > size - at) return 0;
        while (remaining--) { uint32_t next = p[at++]; if ((next & 0xc0) != 0x80) return 0; c = (c << 6) | (next & 63); }
        if (c < minimum || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return 0;
    }
    return 1;
}

static uint32_t hash(const GmHistoryId *id) {
    uint32_t result = 2166136261u ^ id->type;
    double number = id->number == 0 ? 0 : id->number;
    const unsigned char *p = id->type == 1 ? (const unsigned char *)&number : id->text;
    uint32_t size = id->type == 1 ? 8 : id->length;
    for (uint32_t i = 0; i < size; ++i) result = (result ^ p[i]) * 16777619u;
    return result & (PROJECTION_BUCKETS - 1);
}

static int equal_id(const GmHistoryId *a, const GmHistoryId *b) {
    projection_count(3, 1);
    return a->type == b->type && (a->type == 0 || (a->type == 1 ? a->number == b->number :
        a->length == b->length && (!a->length || !memcmp(a->text, b->text, a->length))));
}

static Observation **locate(GmLiveProjection *owner, const GmHistoryId *id) {
    Observation **entry = &owner->buckets[hash(id)];
    while (*entry && !equal_id(&(*entry)->point.id, id)) entry = &(*entry)->next;
    return entry;
}

static Observation **next_link(Observation *row, unsigned kind) {
    return kind == 1 ? &row->selected_next : kind == 2 ? &row->partial_next : &row->next;
}
static Observation **locate_kind(GmLiveProjection *owner, const GmHistoryId *id, unsigned kind) {
    Observation **entry = &(kind == 1 ? owner->selected : kind == 2 ? owner->partial : owner->buckets)[hash(id)];
    while (*entry && !equal_id(&(*entry)->point.id, id)) entry = next_link(*entry, kind);
    return entry;
}
static Observation *compared_row(GmLiveProjection *owner, const GmHistoryId *id) {
    Observation *partial = *locate_kind(owner, id, 2);
    return partial ? partial : *locate(owner, id);
}

static void release(Observation *row) {
    if (!row || --row->references) return;
    --projection_memory[4];
    projection_memory[5] -= sizeof(*row) + (size_t)row->point.id.length + row->segment.length;
    gm_attributes_destroy(row->point.attributes);
    gm_allocation_remove(GM_ALLOCATION_PROJECTION, sizeof(*row) + (size_t)row->point.id.length + row->segment.length);
    free(row);
}

// Only the current preparation can acquire index references for its new rows.
// A later preparation checks baseline reference capacity and supersedes it,
// preventing an older publication from acquiring another index reference.
static void cache(GmLiveProjection *owner, const GmHistoryId *id, Observation *row, unsigned kind) {
    Observation *before = kind == 1 ? NULL : compared_row(owner, id);
    size_t before_bytes = before ? before->bytes : 0;
    int had_before = before != NULL;
    Observation **entry = locate_kind(owner, id, kind), *old = *entry;
    size_t *bytes = kind == 1 ? &owner->selected_bytes : kind == 2 ? &owner->partial_bytes : &owner->retained;
    uint32_t *count = kind == 1 ? &owner->selected_count : kind == 2 ? &owner->partial_count : &owner->count;
    unsigned counter = 9 + kind * 2;
    if (old) {
        *entry = *next_link(old, kind); *bytes -= old->bytes; --*count;
        --projection_memory[counter]; projection_memory[counter + 1] -= old->bytes;
    }
    if (row) {
        ++row->references; *next_link(row, kind) = *entry; *entry = row;
        *bytes += row->bytes; ++*count;
        ++projection_memory[counter]; projection_memory[counter + 1] += row->bytes;
    }
    if (kind != 1) {
        Observation *after = compared_row(owner, id);
        owner->tracked_bytes = owner->tracked_bytes - before_bytes + (after ? after->bytes : 0);
        owner->tracked_count = owner->tracked_count - (uint32_t)had_before + (uint32_t)(after != NULL);
        projection_memory[15] += (after != NULL) - had_before;
        projection_memory[16] += (double)(after ? after->bytes : 0) - (double)before_bytes;
    }
    release(old);
}
static void clear_kind(GmLiveProjection *owner, unsigned kind) {
    Observation **buckets = kind == 1 ? owner->selected : kind == 2 ? owner->partial : owner->buckets;
    for (uint32_t i = 0; i < PROJECTION_BUCKETS; ++i) {
        while (buckets[i]) cache(owner, &buckets[i]->point.id, NULL, kind);
    }
}

static int remember_before(GmLivePreparation *p) {
    for (uint32_t i = 0; i < p->count; ++i) {
        Observation *before = compared_row(p->owner, &p->rows[i]->point.id);
        if (before) {
            if (before->references == UINT32_MAX) return 0;
            ++before->references; p->before[i] = before;
        }
    }
    return 1;
}

GmLiveProjection *gm_live_projection_create(GmState *state) {
    if (!state) return NULL;
    GmLiveProjection *owner = calloc(1, sizeof(*owner));
    if (owner) {
        owner->state = state; ++projection_memory[0]; projection_memory[1] += sizeof(*owner);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, sizeof(*owner));
    }
    return owner;
}

void *gm_live_projection_reserve(GmLiveProjection *owner, uint32_t bytes) {
    if (!owner || bytes > MAXIMUM_BYTES + 3 * GM_ITEM_SIZE) return NULL;
    if (bytes > owner->capacity) {
        unsigned char *input = realloc(owner->input, bytes);
        if (!input) return NULL;
        projection_memory[6] += bytes - owner->capacity;
        gm_allocation_add(GM_ALLOCATION_PROJECTION, bytes - owner->capacity);
        owner->input = input; owner->capacity = bytes;
    }
    return owner->input;
}

static int boundary(const Observation *a, const Observation *b) {
    return a && (a->lifetime != b->lifetime || !equal_id(&a->segment, &b->segment));
}

static int meaning(const Observation *a, const Observation *b) {
    if (!a) return 1;
    const GmHistoryHeight *x = &a->point.height, *y = &b->point.height;
    return x->present != y->present || x->value_present != y->value_present ||
        x->unit != y->unit || x->reference != y->reference || x->placement != y->placement ||
        memcmp(a->policy, b->policy, sizeof(a->policy)) ||
        memcmp(&a->placement, &b->placement, sizeof(a->placement));
}

static int matches(const Observation *row, const GmStateTarget *actual) {
    return actual->targets[0] == row->point.position[0] && actual->targets[1] == row->point.position[1] &&
        actual->targets[2] == row->z && !memcmp(&actual->placement, &row->placement, sizeof(row->placement)) &&
        attribute_difference(actual->attributes, row->point.attributes, NULL, 0) == 0;
}

static int unchanged(const Observation *a, const Observation *b, const GmStateTarget *actual) {
    return a && a->generation == actual->generation && a->version == b->version &&
        !boundary(a, b) && !meaning(a, b) && a->z == b->z &&
        a->point.position[0] == b->point.position[0] && a->point.position[1] == b->point.position[1] &&
        a->point.position[2] == b->point.position[2] && a->point.height.value == b->point.height.value &&
        gm_attributes_equal(a->point.attributes, b->point.attributes, 0) && matches(b, actual);
}

static void normalize_attributes(unsigned char *data, uint32_t bytes) {
    for (uint32_t at = 0; at < bytes; at += read32(data + at)) if (read32(data + at + 8) == 3) {
        unsigned char *number = data + at + 16 + read32(data + at + 4);
        if (read64(number) == 0) write64(number, 0);
    }
}

// Each phase is rebuilt from current native targets. The source input buffer is
// private scratch, so callbacks between phases cannot leave stale command pointers.
static int commands(GmLivePreparation *p, uint32_t operation, uint32_t *bytes, uint32_t *written) {
    GmLiveProjection *owner = p->owner;
    uint32_t at = GM_HEADER, count = 0, capacity = GM_HEADER;
    unsigned counter = phase_counter(operation);
    unsigned char *input = gm_state_reserve(owner->state, 0, capacity);
    if (!input) return 1;
    for (uint32_t i = 0; i < p->count; ++i) {
        projection_count(counter, 1);
        Observation *row = p->rows[i], *before = p->before[i];
        if (operation == GM_ADD) row->added = 0;
        if (operation == GM_REMOVE) row->retire = 0;
        GmStateTarget actual = {0};
        int exists = state_target(owner->state, &row->point.id, &actual);
        int restart = boundary(before, row);
        if (operation == GM_REMOVE) {
            if (!before || (!row->remove && !restart)) continue;
            row->retire = 1;
            if (!exists) continue;
        } else {
            if (row->remove || (operation == GM_ADD && exists) ||
                (operation == GM_UPDATE && !exists) ||
                (operation == GM_UPDATE && row->added && row->generation == actual.generation && matches(row, &actual)) ||
                (operation == GM_UPDATE && unchanged(before, row, &actual))) continue;
        }
        uint32_t flags = 0, attr = 0;
        int initial = operation == GM_ADD || operation == GM_REPLACE;
        int reset = meaning(before, row) || (exists && memcmp(&actual.placement, &row->placement, sizeof(row->placement)));
        if (operation != GM_REMOVE) {
            for (uint32_t axis = 0; axis < 3; ++axis) {
                double value = axis == 2 ? row->z : row->point.position[axis];
                if (initial || reset || actual.targets[axis] != value) flags |= 1u << axis;
            }
            attr = attribute_difference(initial ? NULL : actual.attributes, row->point.attributes, NULL, 0);
            if (attr == UINT32_MAX) return 1;
            if (attr) flags |= GM_ATTRIBUTES;
            if (initial || reset) flags |= GM_PLACEMENT;
            if (operation == GM_REPLACE && restart) flags |= GM_RESET_GENERATION;
            if (!flags) continue;
        }
        uint32_t id_bytes = padding(row->point.id.length);
        uint64_t length = (uint64_t)GM_RECORD + id_bytes + attr;
        if (length > MAXIMUM_BYTES - at) return 1;
        uint32_t needed = at + (uint32_t)length;
        if (needed > capacity) {
            capacity = capacity < 2048 ? 4096 : capacity > MAXIMUM_BYTES / 2 ? MAXIMUM_BYTES : capacity * 2;
            if (capacity < needed) capacity = needed;
            input = gm_state_reserve(owner->state, 0, capacity);
            if (!input) return 1;
        }
        unsigned char *r = input + at; memset(r, 0, (size_t)length);
        write32(r, (uint32_t)length); write32(r + GM_OP, operation); write32(r + GM_FLAGS, flags);
        write32(r + GM_ID_TYPE, row->point.id.type); write64(r + GM_ID_NUMBER, row->point.id.number);
        write32(r + GM_ID_OFFSET, GM_RECORD); write32(r + GM_ID_LENGTH, row->point.id.length);
        if (row->point.id.length) memcpy(r + GM_RECORD, row->point.id.text, row->point.id.length);
        write64(r + GM_TIME, p->time);
        for (uint32_t axis = 0; axis < 3; ++axis) if (flags & (1u << axis)) {
            unsigned char *item = r + GM_ITEMS + axis * GM_ITEM_SIZE;
            if (!initial && !reset) memcpy(item, p->configurations + axis * GM_ITEM_SIZE, GM_ITEM_SIZE);
            write32(item, GM_ITEM_HAS_VALUE | (initial ? 0 : reset ? GM_ITEM_CLEAR : read32(item)));
            write64(item + GM_ITEM_VALUE, axis == 2 ? row->z : row->point.position[axis]);
        }
        if (flags & GM_PLACEMENT) {
            write32(r + GM_PLACEMENT_ITEM, row->placement.mode);
            write32(r + GM_PLACEMENT_ITEM + 4, row->placement.present);
            write32(r + GM_PLACEMENT_ITEM + 8, row->placement.reference);
            write32(r + GM_PLACEMENT_ITEM + 12, row->placement.model);
        }
        if (attr) {
            write32(r + GM_ATTR_OFFSET, GM_RECORD + id_bytes); write32(r + GM_ATTR_LENGTH, attr);
            if (attribute_difference(initial ? NULL : actual.attributes, row->point.attributes,
                r + GM_RECORD + id_bytes, attr) != attr) return 1;
            if (row->normalized) normalize_attributes(r + GM_RECORD + id_bytes, attr);
        }
        at += (uint32_t)length; ++count;
        projection_count(counter + 1, 1); projection_count(counter + 2, (double)length);
        if (operation == GM_ADD) row->added = 1;
    }
    write32(input, at); write32(input + 4, count); write32(input + GM_BATCH_OP, operation); write32(input + 12, 0);
    projection_count(counter + 2, GM_HEADER);
    *bytes = at; *written = count; return 0;
}

GmLivePreparation *gm_live_projection_prepare(GmLiveProjection *owner, uint32_t bytes,
    double time, uint32_t flags, int placement, int unit, uint32_t reference,
    uint32_t correction, int snapshot) {
    if (!owner) return NULL;
    owner->error = -1;
    if (bytes < 3 * GM_ITEM_SIZE + GM_PROJECTION_HEADER || bytes > owner->capacity ||
        !isfinite(time) || time < 0 || (flags & ~15u) || placement < -1 || placement > 2 ||
        unit < -1 || unit > 1 || (snapshot != 0 && snapshot != 1)) return NULL;
    if (owner->serial == UINT64_MAX) { owner->error = 2; return NULL; }
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const unsigned char *item = owner->input + axis * GM_ITEM_SIZE;
        if ((read32(item) & ~(GM_ITEM_SET | GM_ITEM_CLEAR)) ||
            !gm_value_validate(item, 0, -DBL_MAX, DBL_MAX)) return NULL;
    }
    const unsigned char *raw = owner->input + 3 * GM_ITEM_SIZE;
    uint32_t count = read32(raw), size = bytes - 3 * GM_ITEM_SIZE;
    if (read32(raw + 4) || count > MAXIMUM_POINTS || count > (size - GM_PROJECTION_HEADER) / GM_PROJECTION_RECORD) return NULL;
    owner->error = 1;
    GmLivePreparation *p = calloc(1, sizeof(*p)); if (!p) return NULL;
    ++projection_memory[2]; projection_memory[3] += sizeof(*p);
    gm_allocation_add(GM_ALLOCATION_PROJECTION, sizeof(*p));
    p->owner = owner; p->time = time; p->snapshot = p->full = snapshot;
    p->phase = snapshot ? GM_REPLACE : GM_REMOVE;
    memcpy(p->configurations, owner->input, sizeof(p->configurations));
    p->row_capacity = count ? count : 1;
    p->rows = calloc(p->row_capacity, sizeof(*p->rows));
    if (p->rows) {
        projection_memory[3] += p->row_capacity * sizeof(*p->rows);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->rows));
    }
    p->before = calloc(p->row_capacity, sizeof(*p->before));
    if (p->before) {
        projection_memory[3] += p->row_capacity * sizeof(*p->before);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->before));
    }
    Observation **seen = seen_create();
    if (!p->rows || !p->before || !seen) { seen_destroy(seen); gm_live_projection_discard(p); return NULL; }
    uint32_t at = GM_PROJECTION_HEADER, next_count = snapshot ? 0 : owner->tracked_count;
    size_t retained = snapshot ? 0 : owner->tracked_bytes;
    for (uint32_t i = 0; i < count; ++i) {
        projection_count(0, 1);
        owner->error = -(int)i - 1;
        if (size - at < GM_PROJECTION_RECORD) goto failed;
        const unsigned char *r = raw + at;
        uint32_t length = read32(r), operation = read32(r + GM_PROJECTION_OPERATION);
        uint32_t id_type = read32(r + GM_PROJECTION_ID_TYPE), id_length = read32(r + GM_PROJECTION_ID_LENGTH);
        uint32_t segment_type = read32(r + GM_PROJECTION_SEGMENT_TYPE), segment_length = read32(r + GM_PROJECTION_SEGMENT_LENGTH);
        uint32_t attr = read32(r + GM_PROJECTION_ATTRIBUTES), height = read32(r + GM_PROJECTION_HEIGHT_FLAGS);
        if (length < GM_PROJECTION_RECORD || length > size - at || length % 8 ||
            operation > 1 || (snapshot && operation) || id_type < 1 || id_type > 2 || segment_type > 2 ||
            id_length > length - GM_PROJECTION_RECORD || segment_length > length - GM_PROJECTION_RECORD ||
            (uint64_t)GM_PROJECTION_RECORD + padding(id_length) + padding(segment_length) + attr != length ||
            (id_type == 1 && (id_length || !isfinite(read64(r + GM_PROJECTION_ID_NUMBER)))) ||
            (segment_type != 2 && segment_length) || !isfinite(read64(r + GM_PROJECTION_SEGMENT_NUMBER)) ||
            !utf8(r + GM_PROJECTION_RECORD, id_length) ||
            !utf8(r + GM_PROJECTION_RECORD + padding(id_length), segment_length) ||
            read32(r + GM_PROJECTION_RESERVED) || (height & ~3u)) goto failed;
        double lifetime = read64(r + GM_PROJECTION_LIFETIME), version = read64(r + GM_PROJECTION_VERSION);
        if (!operation && (lifetime < 1 || lifetime > 9007199254740991.0 || floor(lifetime) != lifetime ||
            version < 1 || version > 9007199254740991.0 || floor(version) != version)) goto failed;
        if (operation) {
            for (uint32_t j = GM_PROJECTION_LIFETIME; j < GM_PROJECTION_RECORD; ++j) if (r[j]) goto failed;
        }
        size_t allocated = sizeof(Observation) + (size_t)id_length + segment_length;
        owner->error = 1;
        Observation *row = calloc(1, allocated); if (!row) goto failed;
        ++projection_memory[4]; projection_memory[5] += allocated;
        gm_allocation_add(GM_ALLOCATION_PROJECTION, allocated);
        row->references = 1;
        p->rows[p->count++] = row;
        unsigned char *text = (unsigned char *)(row + 1);
        if (id_length) memcpy(text, r + GM_PROJECTION_RECORD, id_length);
        if (segment_length) memcpy(text + id_length, r + GM_PROJECTION_RECORD + padding(id_length), segment_length);
        row->point.id = (GmHistoryId){id_type, id_length, read64(r + GM_PROJECTION_ID_NUMBER), text};
        row->segment = (GmHistoryId){segment_type, segment_length, read64(r + GM_PROJECTION_SEGMENT_NUMBER), text + id_length};
        row->lifetime = lifetime; row->version = version; row->remove = operation;
        row->policy[0] = flags; row->policy[1] = (uint32_t)placement; row->policy[2] = (uint32_t)unit;
        row->policy[3] = reference; row->policy[4] = correction;
        uint32_t bucket = hash(&row->point.id);
        owner->error = -(int)i - 1;
        for (Observation *other = seen[bucket]; other; other = other->next)
            if (equal_id(&other->point.id, &row->point.id)) goto failed;
        row->next = seen[bucket]; seen[bucket] = row;
        if (!operation) {
            for (uint32_t axis = 0; axis < 3; ++axis) {
                row->point.position[axis] = read64(r + GM_PROJECTION_LONGITUDE + axis * 8);
                if (!isfinite(row->point.position[axis]) || (axis == 1 && fabs(row->point.position[axis]) > 90)) goto failed;
            }
            row->point.height = (GmHistoryHeight){read64(r + GM_PROJECTION_HEIGHT), height & 1, (height >> 1) & 1,
                read32(r + GM_PROJECTION_UNIT), read32(r + GM_PROJECTION_REFERENCE), read32(r + GM_PROJECTION_PLACEMENT)};
            if (!gm_state_interpret_height(&row->point, flags, placement, unit, reference, correction, &row->z, &row->placement)) goto failed;
            const unsigned char *attributes = r + GM_PROJECTION_RECORD + padding(id_length) + padding(segment_length);
            int result = gm_attributes_static(attributes, attr, &row->point.attributes);
            if (result != 1) { if (!result) owner->error = 1; goto failed; }
            for (uint32_t j = 0; j < attr; j += read32(attributes + j)) {
                const unsigned char *a = attributes + j;
                if (!utf8(a + 16, read32(a + 4)) || (read32(a + 8) == 4 &&
                    !utf8(a + 16 + read32(a + 4), read32(a + 12)))) goto failed;
            }
        }
        row->bytes = allocated + gm_attributes_bytes(row->point.attributes);
        Observation *before = snapshot ? NULL : compared_row(owner, &row->point.id);
        if (before) { retained -= before->bytes; --next_count; }
        if (!operation) { retained += row->bytes; ++next_count; }
        at += length;
    }
    if (at != size) { owner->error = -1; goto failed; }
    if (retained > MAXIMUM_BYTES || next_count > MAXIMUM_POINTS) { owner->error = 1; goto failed; }
    if (!remember_before(p)) { owner->error = 2; goto failed; }
    // Preview all potentially interpolated updates before the first removal.
    // New lifetimes have only finite immediate values; snapshots use the same
    // complete validation as their eventual atomic replacement.
    uint32_t command_bytes, command_count;
    owner->error = commands(p, snapshot ? GM_REPLACE : GM_UPDATE, &command_bytes, &command_count);
    if (!owner->error) owner->error = gm_state_validate(owner->state, command_bytes, snapshot ? GM_REPLACE : GM_UPDATE);
    if (owner->error) goto failed;
    p->serial = ++owner->serial; p->info[0] = count;
    p->next = owner->preparations; if (p->next) p->next->previous = p;
    owner->preparations = p; seen_destroy(seen); return p;
failed:
    seen_destroy(seen); gm_live_projection_discard(p); return NULL;
}

int gm_live_projection_error(const GmLiveProjection *owner) { return owner ? owner->error : -1; }

static double positive_zero(double value) { return value == 0 ? 0 : value; }

static Observation *native_row(const GmLiveEvaluationRow *value, const GmHistoryId *removed,
    uint32_t flags, int placement, int unit, uint32_t reference, uint32_t correction, int *error) {
    const GmHistoryId *id = value ? &value->id : removed;
    uint32_t segment_length = value ? value->segment.length : 0;
    uint64_t allocated = sizeof(Observation) + (uint64_t)id->length + segment_length;
    if (allocated > SIZE_MAX || allocated > MAXIMUM_BYTES) { *error = 1; return NULL; }
    Observation *row = calloc(1, (size_t)allocated); if (!row) { *error = 1; return NULL; }
    ++projection_memory[4]; projection_memory[5] += (double)allocated;
    gm_allocation_add(GM_ALLOCATION_PROJECTION, (size_t)allocated);
    row->references = 1; row->bytes = (size_t)allocated; row->remove = value == NULL;
    row->point.id = *id; row->point.id.text = (unsigned char *)(row + 1);
    if (id->length) memcpy((void *)row->point.id.text, id->text, id->length);
    if (!value) return row;
    row->segment = value->segment;
    row->segment.text = row->point.id.text + id->length;
    if (segment_length) memcpy((void *)row->segment.text, value->segment.text, segment_length);
    memcpy(row->point.position, value->position, sizeof(row->point.position));
    row->point.height = value->height; row->point.metadata = value->metadata;
    row->point.observed_time = value->observed;
    row->point.interpolated = value->interpolated;
    row->point.interpolation_start = value->interpolation_start; row->point.interpolation_end = value->interpolation_end;
    row->received = value->received; row->age_basis = value->age_basis;
    row->lifetime = (double)value->lifetime; row->version = 1;
    row->sequence = value->sequence; row->recording_generation = value->generation; row->continuity = value->continuity;
    row->has_observed = value->has_observed; row->normalized = value->normalized;
    row->policy[0] = flags; row->policy[1] = (uint32_t)placement; row->policy[2] = (uint32_t)unit;
    row->policy[3] = reference; row->policy[4] = correction;
    if (!gm_state_interpret_height(&row->point, flags, placement, unit, reference, correction, &row->z, &row->placement)) {
        *error = -1; release(row); return NULL;
    }
    if (!gm_attributes_retain(value->attributes)) { *error = 2; release(row); return NULL; }
    row->point.attributes = value->attributes;
    row->bytes += gm_attributes_bytes(value->attributes);
    return row;
}

static GmLiveEvaluationRow latest_value(const GmLiveSelectionRow *selected) {
    GmLiveObservationDetails details; gm_live_observation_details(selected->state.observation, &details);
    GmLiveEvaluationRow value = {.id = details.id, .segment = details.segment, .height = details.height,
        .metadata = details.metadata, .attributes = details.attributes, .observed = details.observed,
        .received = selected->state.receipt.received, .age_basis = selected->age_basis,
        .lifetime = selected->state.lifetime, .sequence = selected->state.receipt.sequence,
        .generation = selected->state.receipt.generation, .continuity = selected->state.receipt.segment,
        .has_observed = details.has_observed, .normalized = selected->state.normalized};
    memcpy(value.position, details.position, sizeof(value.position));
    if (value.normalized) {
        value.id.number = positive_zero(value.id.number); value.segment.number = positive_zero(value.segment.number);
        value.observed = positive_zero(value.observed); value.height.value = positive_zero(value.height.value);
        value.metadata.issued_time = positive_zero(value.metadata.issued_time);
        for (unsigned axis = 0; axis < 3; ++axis) value.position[axis] = positive_zero(value.position[axis]);
        if (value.has_observed) value.age_basis = positive_zero(value.age_basis);
    }
    return value;
}

static GmLivePreparation *prepare_native(GmLiveProjection *owner, const GmLiveSelection *selection,
    const GmLiveEvaluation *evaluation, double time, uint32_t flags, int placement, int unit,
    uint32_t reference, uint32_t correction, int full, int snapshot) {
    if (!owner) return NULL;
    owner->error = -1;
    if ((!selection && !evaluation) || owner->capacity < 3 * GM_ITEM_SIZE || !isfinite(time) || time < 0 ||
        (flags & ~15u) || placement < -1 || placement > 2 || unit < -1 || unit > 1 ||
        (full != 0 && full != 1) || (snapshot != 0 && snapshot != 1) || (snapshot && !full)) return NULL;
    if (owner->serial == UINT64_MAX) { owner->error = 2; return NULL; }
    for (unsigned axis = 0; axis < 3; ++axis) {
        const unsigned char *item = owner->input + axis * GM_ITEM_SIZE;
        if ((read32(item) & ~(GM_ITEM_SET | GM_ITEM_CLEAR)) || !gm_value_validate(item, 0, -DBL_MAX, DBL_MAX)) return NULL;
    }
    uint32_t count = selection ? gm_live_selection_count(selection) : gm_live_evaluation_count(evaluation);
    owner->error = 1;
    // A delta may include expired removals as well as the next visible points.
    // Retained membership is checked separately after applying the delta.
    if (full && count > MAXIMUM_POINTS) return NULL;
    uint64_t capacity = count + (full && !snapshot ? (uint64_t)owner->tracked_count : 0);
    if (capacity > SIZE_MAX / sizeof(Observation *)) return NULL;
    GmLivePreparation *p = calloc(1, sizeof(*p)); if (!p) return NULL;
    ++projection_memory[2]; projection_memory[3] += sizeof(*p);
    gm_allocation_add(GM_ALLOCATION_PROJECTION, sizeof(*p));
    p->owner = owner; p->time = time; p->snapshot = snapshot; p->full = full; p->native_input = 1;
    p->phase = snapshot ? GM_REPLACE : GM_REMOVE;
    memcpy(p->configurations, owner->input, sizeof(p->configurations));
    p->row_capacity = capacity ? (size_t)capacity : 1;
    p->rows = calloc(p->row_capacity, sizeof(*p->rows));
    if (p->rows) {
        projection_memory[3] += p->row_capacity * sizeof(*p->rows);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->rows));
    }
    p->before = calloc(p->row_capacity, sizeof(*p->before));
    if (p->before) {
        projection_memory[3] += p->row_capacity * sizeof(*p->before);
        gm_allocation_add(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->before));
    }
    Observation **seen = seen_create();
    if (!p->rows || !p->before || !seen) { seen_destroy(seen); gm_live_projection_discard(p); return NULL; }
    uint32_t next_count = full ? 0 : owner->tracked_count;
    uint64_t retained = full ? 0 : owner->tracked_bytes;
    uint32_t selected_count = full ? 0 : owner->selected_count;
    uint64_t selected_bytes = full ? 0 : owner->selected_bytes;
    for (uint32_t i = 0; i < count; ++i) {
        projection_count(selection ? 1 : 2, 1);
        GmLiveEvaluationRow value;
        GmLiveSelectionRow selected;
        int removed = 0;
        if (selection) {
            if (!gm_live_selection_row(selection, i, &selected)) { owner->error = -(int)i - 1; goto failed; }
            removed = !selected.state.observation;
            if (removed && full) { owner->error = -(int)i - 1; goto failed; }
            if (!removed) value = latest_value(&selected);
        } else if (!gm_live_evaluation_row(evaluation, i, &value)) { owner->error = -(int)i - 1; goto failed; }
        Observation *row = native_row(removed ? NULL : &value, removed ? &selected.id : NULL,
            flags, placement, unit, reference, correction, &owner->error);
        if (!row) goto failed;
        p->rows[p->count++] = row;
        uint32_t bucket = hash(&row->point.id);
        for (Observation *other = seen[bucket]; other; other = other->next)
            if (equal_id(&row->point.id, &other->point.id)) { owner->error = -(int)i - 1; goto failed; }
        row->next = seen[bucket]; seen[bucket] = row;
        Observation *before = full ? NULL : compared_row(owner, &row->point.id);
        if (before) { retained -= before->bytes; --next_count; }
        if (!removed) { retained += row->bytes; ++next_count; }
        Observation *confirmed = full ? NULL : *locate_kind(owner, &row->point.id, 1);
        if (confirmed) { selected_bytes -= confirmed->bytes; --selected_count; }
        if (!removed) { selected_bytes += row->bytes; ++selected_count; }
    }
    if (retained > MAXIMUM_BYTES || next_count > MAXIMUM_POINTS ||
        selected_bytes > MAXIMUM_BYTES || selected_count > MAXIMUM_POINTS) { owner->error = 1; goto failed; }
    if (full && !snapshot) for (unsigned kind = 0; kind <= 2; kind += 2) {
        Observation **buckets = kind ? owner->partial : owner->buckets;
        for (uint32_t bucket = 0; bucket < PROJECTION_BUCKETS; ++bucket)
            for (Observation *old = buckets[bucket]; old; old = *next_link(old, kind)) {
                Observation *found = seen[bucket];
                while (found && !equal_id(&old->point.id, &found->point.id)) found = found->next;
                if (found) continue;
                Observation *row = native_row(NULL, &old->point.id, flags, placement, unit, reference, correction, &owner->error);
                if (!row) goto failed;
                p->rows[p->count++] = row; row->next = seen[bucket]; seen[bucket] = row;
            }
    }
    if (!remember_before(p)) { owner->error = 2; goto failed; }
    uint32_t bytes, commands_count;
    owner->error = commands(p, snapshot ? GM_REPLACE : GM_UPDATE, &bytes, &commands_count);
    if (!owner->error) owner->error = gm_state_validate(owner->state, bytes, snapshot ? GM_REPLACE : GM_UPDATE);
    if (owner->error) goto failed;
    p->serial = ++owner->serial; p->info[0] = count;
    p->next = owner->preparations; if (p->next) p->next->previous = p;
    owner->preparations = p; seen_destroy(seen); return p;
failed:
    seen_destroy(seen); gm_live_projection_discard(p); return NULL;
}

GmLivePreparation *gm_live_projection_prepare_selection(GmLiveProjection *owner, const GmLiveSelection *selection,
    double time, uint32_t flags, int placement, int unit, uint32_t reference, uint32_t correction, int full, int snapshot) {
    return prepare_native(owner, selection, NULL, time, flags, placement, unit, reference, correction, full, snapshot);
}
GmLivePreparation *gm_live_projection_prepare_evaluation(GmLiveProjection *owner, const GmLiveEvaluation *evaluation,
    double time, uint32_t flags, int placement, int unit, uint32_t reference, uint32_t correction, int snapshot) {
    return prepare_native(owner, NULL, evaluation, time, flags, placement, unit, reference, correction, 1, snapshot);
}

int gm_live_projection_selected(const GmLiveProjection *owner, const GmHistoryId *id, GmLiveEvaluationRow *out) {
    if (!owner || !id || !out || (id->type != 1 && id->type != 2) ||
        (id->type == 1 && (id->length || !isfinite(id->number))) || (id->type == 2 && id->length && !id->text)) return 0;
    const Observation *row = owner->selected[hash(id)];
    while (row && !equal_id(&row->point.id, id)) row = row->selected_next;
    if (!row) return 0;
    GmLiveEvaluationRow value = {.id = row->point.id, .segment = row->segment,
        .height = row->point.height, .metadata = row->point.metadata, .attributes = row->point.attributes,
        .observed = row->point.observed_time, .received = row->received, .age_basis = row->age_basis,
        .interpolation_start = row->point.interpolation_start, .interpolation_end = row->point.interpolation_end,
        .lifetime = (uint64_t)row->lifetime, .sequence = row->sequence, .generation = row->recording_generation,
        .continuity = row->continuity, .has_observed = row->has_observed,
        .interpolated = row->point.interpolated, .normalized = row->normalized};
    memcpy(value.position, row->point.position, sizeof(value.position)); *out = value; return 1;
}

const unsigned char *gm_live_projection_query(GmLiveProjection *owner, uint32_t type,
    double number, const unsigned char *text, uint32_t length) {
    if (!owner) return NULL;
    owner->error = -1;
    if ((type != 1 && type != 2) || (type == 1 && (length || !isfinite(number))) ||
        (type == 2 && ((length && !text) || !utf8(text, length)))) return NULL;
    GmHistoryId id = {type, length, number, text}; GmLiveEvaluationRow value;
    int found = gm_live_projection_selected(owner, &id, &value);
    uint64_t total = 8;
    uint32_t attrs = 0, attr_at = 0;
    if (found) {
        attrs = gm_attributes_write(value.attributes, NULL, 0, 0, 0);
        uint64_t prefix = GM_LIVE_EVALUATION_RECORD + (uint64_t)padding(value.id.length) + padding(value.segment.length);
        total += prefix + attrs;
        if (total > MAXIMUM_BYTES) { owner->error = 1; return NULL; }
        attr_at = (uint32_t)prefix;
    }
    if (total > owner->output_capacity) {
        unsigned char *output = realloc(owner->output, (size_t)total);
        if (!output) { owner->error = 1; return NULL; }
        projection_memory[7] += (double)total - owner->output_capacity;
        gm_allocation_add(GM_ALLOCATION_PROJECTION, (size_t)total - owner->output_capacity);
        owner->output = output; owner->output_capacity = (uint32_t)total;
    }
    memset(owner->output, 0, (size_t)total);
    write32(owner->output, (uint32_t)found); write32(owner->output + 4, (uint32_t)total);
    if (found) {
        unsigned char *row = owner->output + 8;
        write32(row, (uint32_t)total - 8); write32(row + 8, value.id.type); write32(row + 12, value.id.length);
        write64(row + 16, value.id.number); write64(row + 32, value.observed); write64(row + 48, value.metadata.issued_time);
        for (unsigned axis = 0; axis < 3; ++axis) write64(row + 56 + axis * 8, value.position[axis]);
        write64(row + 80, value.height.value); write64(row + 88, value.segment.number);
        uint32_t flags = (value.has_observed ? 2 : 0) | (value.metadata.issued_present ? 8 : 0) |
            (value.height.present ? 16 : 0) | (value.height.value_present ? 32 : 0) |
            (value.metadata.present ? 64 : 0) | (value.metadata.end_inclusive ? 128 : 0);
        write32(row + 96, flags); write32(row + 100, value.segment.type); write32(row + 104, value.segment.length);
        write32(row + 108, value.height.reference); write32(row + 116, value.height.unit); write32(row + 120, value.height.placement);
        write32(row + 124, value.metadata.kind); write32(row + 128, value.metadata.interpolation); write32(row + 132, value.metadata.time_basis);
        write32(row + 136, attrs); write64(row + 144, value.received); write64(row + 152, value.age_basis);
        write64(row + 160, (double)value.lifetime); write64(row + 168, (double)value.sequence);
        write64(row + 176, (double)value.generation); write64(row + 184, (double)value.continuity);
        write64(row + GM_LIVE_EVALUATION_START, value.interpolation_start);
        write64(row + GM_LIVE_EVALUATION_END, value.interpolation_end);
        write32(row + GM_LIVE_EVALUATION_INTERPOLATED, value.interpolated);
        if (value.id.length) memcpy(row + GM_LIVE_EVALUATION_RECORD, value.id.text, value.id.length);
        if (value.segment.length) memcpy(row + GM_LIVE_EVALUATION_RECORD + padding(value.id.length), value.segment.text, value.segment.length);
        gm_attributes_write(value.attributes, row + attr_at, 0, 0, 0);
        if (value.normalized) normalize_attributes(row + attr_at, attrs);
    }
    projection_count(6, found); projection_count(7, (double)total);
    owner->error = 0; return owner->output;
}

static void adopt(GmLivePreparation *p, unsigned kind) {
    GmLiveProjection *owner = p->owner;
    if (p->full) {
        clear_kind(owner, kind);
        if (!kind) clear_kind(owner, 2);
    }
    for (uint32_t i = 0; i < p->count; ++i) {
        Observation *row = p->rows[i];
        if (!kind && !row->remove) {
            GmStateTarget target = {0}; state_target(owner->state, &row->point.id, &target);
            row->generation = target.generation;
        }
        cache(owner, &row->point.id, row->remove ? NULL : row, kind);
        if (!kind) cache(owner, &row->point.id, NULL, 2);
    }
}

int gm_live_projection_apply(GmLivePreparation *p, uint32_t operation) {
    if (!p || !p->phase || p->phase != operation ||
        (operation != GM_REMOVE && operation != GM_ADD && operation != GM_UPDATE && operation != GM_REPLACE)) return -1;
    GmLiveProjection *owner = p->owner;
    if (p->serial != owner->serial) return 2;
    uint32_t bytes, count;
    int result = commands(p, operation, &bytes, &count);
    if (result) return result;
    if (operation == GM_ADD) {
        size_t partial_bytes = owner->partial_bytes;
        uint32_t partial_count = owner->partial_count;
        for (uint32_t i = 0; i < p->count; ++i) if (p->rows[i]->added) {
            Observation *row = p->rows[i], *old = *locate_kind(owner, &row->point.id, 2);
            if (old) partial_bytes -= old->bytes;
            else ++partial_count;
            partial_bytes += row->bytes;
        }
        if (partial_bytes > MAXIMUM_BYTES || partial_count > MAXIMUM_POINTS) return 1;
    }
    result = gm_state_apply(owner->state, bytes);
    if (result) return result;
    unsigned counter = phase_counter(operation);
    projection_count(counter + 3, count); projection_count(counter + 4, bytes);
    if (operation == GM_REMOVE) for (uint32_t i = 0; i < p->count; ++i) if (p->rows[i]->retire)
        cache(owner, &p->rows[i]->point.id, NULL, 2);
    if (operation == GM_ADD) for (uint32_t i = 0; i < p->count; ++i) if (p->rows[i]->added) {
        GmStateTarget target = {0}; state_target(owner->state, &p->rows[i]->point.id, &target);
        p->rows[i]->generation = target.generation;
        // Keep partially published identities and their meaning independently of
        // the preparation, so an aborted ADD cannot become an untracked orphan.
        cache(owner, &p->rows[i]->point.id, p->rows[i], 2);
    }
    p->info[operation == GM_REMOVE ? 1 : operation == GM_UPDATE ? 3 : 2] = count;
    p->phase = operation == GM_REMOVE ? GM_ADD : operation == GM_ADD ? GM_UPDATE : 0;
    if (!p->phase) adopt(p, 0);
    return 0;
}

int gm_live_projection_commit_selected(GmLivePreparation *p) {
    if (!p || p->phase || !p->native_input || p->committed) return -1;
    if (p->serial != p->owner->serial) return 2;
    adopt(p, 1); p->committed = 1; return 0;
}

const double *gm_live_projection_info(const GmLivePreparation *p) { return p ? p->info : NULL; }
const double *gm_live_projection_observe(int enabled) { projection_observing = enabled != 0; return projection_work; }
const double *gm_live_projection_memory(void) { return projection_memory; }

void gm_live_projection_discard(GmLivePreparation *p) {
    if (!p) return;
    if (p->previous) p->previous->next = p->next;
    else if (p->owner->preparations == p) p->owner->preparations = p->next;
    if (p->next) p->next->previous = p->previous;
    for (uint32_t i = 0; i < p->count; ++i) {
        release(p->rows[i]);
        if (p->before) release(p->before[i]);
    }
    if (p->rows) {
        projection_memory[3] -= p->row_capacity * sizeof(*p->rows);
        gm_allocation_remove(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->rows));
    }
    if (p->before) {
        projection_memory[3] -= p->row_capacity * sizeof(*p->before);
        gm_allocation_remove(GM_ALLOCATION_PROJECTION, p->row_capacity * sizeof(*p->before));
    }
    --projection_memory[2]; projection_memory[3] -= sizeof(*p);
    gm_allocation_remove(GM_ALLOCATION_PROJECTION, sizeof(*p));
    free(p->rows); free(p->before); free(p);
}

void gm_live_projection_destroy(GmLiveProjection *owner) {
    if (!owner) return;
    while (owner->preparations) gm_live_projection_discard(owner->preparations);
    clear_kind(owner, 0); clear_kind(owner, 1); clear_kind(owner, 2);
    --projection_memory[0]; projection_memory[1] -= sizeof(*owner);
    projection_memory[6] -= owner->capacity; projection_memory[7] -= owner->output_capacity;
    gm_allocation_remove(GM_ALLOCATION_PROJECTION, sizeof(*owner) + (size_t)owner->capacity + owner->output_capacity);
    free(owner->input); free(owner->output); free(owner);
}
