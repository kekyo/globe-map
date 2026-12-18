// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "state.h"
#include "layout.h"
#include "interpolation.h"
#include "great-circle.h"
#include "attributes.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define NONE UINT32_MAX
#define BUCKETS 8192u

typedef struct Pending {
    uint32_t handle, generation, flags;
    double time;
    GmValue values[3];
    GmGreatCircle circle;
    GmPointPlacement placement;
    GmAttributes *attributes;
    struct Pending *next;
} Pending;

typedef struct {
    Pending *pending;
    unsigned char *id;
    GmAttributes *attributes;
    uint32_t id_length, type, next, generation;
    uint32_t revisions[4], moving_next, moving_previous, moving_mask;
    double number, timestamp;
} Feature;

typedef struct {
    GmAttributes *value;
    int owned;
} AttributeWork;

typedef struct Subscription {
    GmPoints *drawing; /* Optional borrowed view for height fields. */
    unsigned char *record;
    uint32_t token, fields, generation, revisions[5];
    struct Subscription *next;
} Subscription;

struct GmCoordinateBatch {
    GmState *state;
    struct GmCoordinateBatch *next, *previous;
    uint32_t count, input_capacity;
    uint32_t *handles, *generations;
    unsigned char *input;
    uint32_t configuration_flags[3];
    GmInterpolation configurations[3];
};

struct GmState {
    GmStateDependent *dependents;
    GmClockMember member;
    Pending *pending;
    uint32_t pending_count;
    GmCoordinateBatch *batches;
    GmPoints *points;
    Feature *features;
    uint32_t capacity, high, count, generation, free_head;
    uint32_t buckets[BUCKETS];
    // Admission never invokes caller callbacks. Reuse this owner-local scratch
    // instead of nesting 32 KiB hash tables on the fixed Wasm stack.
    uint32_t work_seen[BUCKETS];
    unsigned char *input, *output;
    uint32_t input_capacity, output_capacity;
    uint32_t *handles, *offsets, *links, work_capacity;
    double *coordinates;
    GmValue *values, *work_values; // Persistent values are stored in axis planes.
    size_t work_value_capacity;
    GmPointPlacement *work_placements;
    GmGreatCircle *circles, *work_circles;
    AttributeWork *work_attributes;
    uint32_t attribute_work_used;
    uint32_t circle_work_capacity;
    double timestamp;
    GmClock local_clock, *clock;
    uint32_t moving_head, moving_count, next_token;
    Subscription *subscriptions;
    int changes;
    double picked_id[3];
};

static int flush(void *owner);

static void release_attribute_work(GmState *s) {
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) {
        if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
        s->work_attributes[i] = (AttributeWork){0};
    }
    s->attribute_work_used = 0;
}

static uint32_t u32(const unsigned char *p) { uint32_t value; memcpy(&value, p, 4); return value; }
static double f64(const unsigned char *p) { double value; memcpy(&value, p, 8); return value; }
static void set_u32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void set_f64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static uint32_t aligned(uint32_t value) { return (value + 7u) & ~7u; }

static uint32_t hash_identity(uint32_t type, double number, const unsigned char *id, uint32_t id_length) {
    uint32_t hash = 2166136261u ^ type;
    if (number == 0) number = 0; // Numeric -0 and +0 identify the same feature.
    const unsigned char *data = type == 1 ? (const unsigned char *)&number : id;
    uint32_t length = type == 1 ? 8 : id_length;
    for (uint32_t i = 0; i < length; ++i) hash = (hash ^ data[i]) * 16777619u;
    return hash & (BUCKETS - 1);
}

static uint32_t hash_id(const unsigned char *r) {
    return hash_identity(u32(r + GM_ID_TYPE), f64(r + GM_ID_NUMBER), r + u32(r + GM_ID_OFFSET), u32(r + GM_ID_LENGTH));
}

static int equal_id(const Feature *f, const unsigned char *r) {
    if (f->type != u32(r + GM_ID_TYPE)) return 0;
    if (f->type == 1) return f->number == f64(r + GM_ID_NUMBER);
    uint32_t length = u32(r + GM_ID_LENGTH);
    return f->id_length == length && (!length || !memcmp(f->id, r + u32(r + GM_ID_OFFSET), length));
}

static uint32_t lookup(GmState *s, const unsigned char *r) {
    for (uint32_t i = s->buckets[hash_id(r)]; i != NONE; i = s->features[i].next)
        if (equal_id(&s->features[i], r)) return i;
    return NONE;
}

static int same_record_id(const unsigned char *a, const unsigned char *b) {
    Feature f = {0};
    f.type = u32(a + GM_ID_TYPE); f.number = f64(a + GM_ID_NUMBER);
    f.id = (unsigned char *)a + u32(a + GM_ID_OFFSET); f.id_length = u32(a + GM_ID_LENGTH);
    return equal_id(&f, b);
}

static int reserve_work(GmState *s, uint32_t count, unsigned axes) {
    if (count <= s->work_capacity && (!axes || count <= s->work_value_capacity / axes)) return 1;
    uint32_t capacity = count < 256 ? 256 : count;
    // Preflight every plane before allocating or replacing any work buffer.
    if (sizeof(uint32_t) > SIZE_MAX / capacity || 3 * sizeof(double) > SIZE_MAX / capacity ||
        axes * sizeof(GmValue) > SIZE_MAX / capacity || sizeof(GmPointPlacement) > SIZE_MAX / capacity ||
        sizeof(AttributeWork) > SIZE_MAX / capacity) return 0;
    size_t value_count = (size_t)capacity * axes;
    GmValue *values = NULL;
    if (value_count > s->work_value_capacity) {
        values = malloc(value_count * sizeof(*values));
        if (!values) return 0;
    }
    // A full-coordinate batch can follow a packed longitude batch of the same size.
    if (count <= s->work_capacity) {
        free(s->work_values); s->work_values = values; s->work_value_capacity = value_count;
        return 1;
    }
    uint32_t *handles = malloc((size_t)capacity * 4), *offsets = malloc((size_t)capacity * 4), *links = malloc((size_t)capacity * 4);
    double *coordinates = malloc((size_t)capacity * 3 * sizeof(double));
    GmPointPlacement *placements = malloc((size_t)capacity * sizeof(*placements));
    AttributeWork *attributes = calloc(capacity, sizeof(AttributeWork));
    if (!attributes || !handles || !offsets || !links || !coordinates || !placements) { free(handles); free(offsets); free(links); free(coordinates); free(values); free(attributes); free(placements); return 0; }
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
    free(s->work_attributes); s->work_attributes = attributes; s->attribute_work_used = 0;
    free(s->handles); free(s->offsets); free(s->links); free(s->coordinates);
    if (values) { free(s->work_values); s->work_values = values; s->work_value_capacity = value_count; }
    free(s->work_placements); s->work_placements = placements;
    s->handles = handles; s->offsets = offsets; s->links = links; s->coordinates = coordinates; s->work_capacity = capacity;
    return 1;
}

static int reserve_circle_work(GmState *s) {
    if (s->circle_work_capacity >= s->work_capacity) return 1;
    GmGreatCircle *circles = calloc(s->work_capacity, sizeof(GmGreatCircle));
    if (!circles) return 0;
    free(s->work_circles); s->work_circles = circles; s->circle_work_capacity = s->work_capacity;
    return 1;
}

// Validate the complete transport and semantic contract before changing any feature.
static int validate(GmState *s, uint32_t bytes, uint32_t expected) {
    if (bytes < GM_HEADER || bytes > s->input_capacity || u32(s->input) != bytes) return -1;
    uint32_t count = u32(s->input + 4);
    if (count > (bytes - GM_HEADER) / GM_RECORD) return -1;
    if (!reserve_work(s, count, 3)) return 1;
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) {
        if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
        s->work_attributes[i] = (AttributeWork){0};
    }
    s->attribute_work_used = 0;
    if ((s->circles || s->work_circles) && !reserve_circle_work(s)) return 1;
    if (s->work_circles) memset(s->work_circles, 0, (size_t)count * sizeof(GmGreatCircle));
    uint32_t *seen = s->work_seen;
    memset(seen, 255, sizeof(s->work_seen));
    uint32_t at = GM_HEADER;
    for (uint32_t i = 0; i < count; ++i) {
        if (bytes - at < GM_RECORD) return -(int)i - 1;
        unsigned char *r = s->input + at;
        uint32_t length = u32(r), op = u32(r + GM_OP), flags = u32(r + GM_FLAGS), type = u32(r + GM_ID_TYPE);
        if (length < GM_RECORD || length % 8 || length > bytes - at || op != expected || type < 1 || type > 2) return -(int)i - 1;
        if (type == 1 && !isfinite(f64(r + GM_ID_NUMBER))) return -(int)i - 1;
        if (type == 2 && (u32(r + GM_ID_OFFSET) < GM_RECORD || u32(r + GM_ID_OFFSET) > length || u32(r + GM_ID_LENGTH) > length - u32(r + GM_ID_OFFSET))) return -(int)i - 1;
        double time = f64(r + GM_TIME);
        if (!isfinite(time) || time < 0 || (op == GM_UPDATE && (time < s->clock->evaluated || time < s->clock->accepted ||
            (i && time < f64(s->input + s->offsets[i - 1] + GM_TIME))))) return -(int)i - 1;
        if (flags & ~(GM_POSITION | GM_ATTRIBUTES | GM_HORIZONTAL | GM_PLACEMENT | (op == GM_REPLACE ? GM_RESET_GENERATION : 0))) return -(int)i - 1;
        GmPointPlacement placement = {u32(r + GM_PLACEMENT_ITEM), u32(r + GM_PLACEMENT_ITEM + 4),
            u32(r + GM_PLACEMENT_ITEM + 8), u32(r + GM_PLACEMENT_ITEM + 12)};
        if ((flags & GM_PLACEMENT) && !gm_point_placement_valid(&placement)) return -(int)i - 1;
        if ((flags & GM_HORIZONTAL) && (flags & 3)) return -(int)i - 1;
        int initial = op == GM_ADD || op == GM_REPLACE;
        if (initial && (!(flags & 4) || (!(flags & GM_HORIZONTAL) && (flags & 3) != 3))) return -(int)i - 1;
        if (op == GM_REPLACE && (flags & GM_HORIZONTAL)) return -(int)i - 1;
        const unsigned char *horizontal = r + GM_HORIZONTAL_ITEM;
        uint32_t horizontal_flags = u32(horizontal + GM_ITEM_FLAGS);
        if (!gm_value_validate(horizontal, op == GM_ADD && (flags & GM_HORIZONTAL), -DBL_MAX, DBL_MAX) ||
            !!(flags & GM_HORIZONTAL) != !!horizontal_flags || u32(horizontal + GM_ITEM_PATH) != 0 ||
            ((horizontal_flags & GM_ITEM_HAS_VALUE) && (!isfinite(f64(r + GM_HORIZONTAL_LAT)) || fabs(f64(r + GM_HORIZONTAL_LAT)) > 90))) return -(int)i - 1;
        if ((flags & GM_HORIZONTAL) && !reserve_circle_work(s)) return 1;
        for (uint32_t axis = 0; axis < 3; ++axis) {
            const unsigned char *item = r + GM_ITEMS + axis * GM_ITEM_SIZE;
            if (!gm_value_validate(item, initial && (axis == 2 || !(flags & GM_HORIZONTAL)), axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX) ||
                !!(flags & (1u << axis)) != !!u32(item + GM_ITEM_FLAGS)) return -(int)i - 1;
            if (op == GM_REPLACE && u32(item + GM_ITEM_FLAGS) != GM_ITEM_HAS_VALUE) return -(int)i - 1;
        }
        if (flags & GM_ATTRIBUTES) {
            uint32_t offset = u32(r + GM_ATTR_OFFSET), size = u32(r + GM_ATTR_LENGTH);
            if (offset < GM_RECORD || offset > length || size > length - offset || !gm_attributes_validate(r + offset, size)) return -(int)i - 1;
            if (op == GM_REPLACE) for (uint32_t attr = 0; attr < size; attr += u32(r + offset + attr)) {
                uint32_t attribute_type = u32(r + offset + attr + 8);
                if (!attribute_type || attribute_type == 5) return -(int)i - 1;
            }
        }
        uint32_t handle = lookup(s, r);
        if ((op == GM_ADD && handle != NONE) || ((op == GM_UPDATE || op == GM_REMOVE) && handle == NONE)) return -(int)i - 1;
        uint32_t hash = hash_id(r);
        if (op == GM_ADD || op == GM_REMOVE || op == GM_REPLACE)
            for (uint32_t j = seen[hash]; j != NONE; j = s->links[j])
                if (same_record_id(s->input + s->offsets[j], r)) return -(int)i - 1;
        if (op == GM_ADD || op == GM_UPDATE || op == GM_REPLACE) {
            uint32_t previous = NONE;
            if (op == GM_UPDATE) for (uint32_t j = seen[hash]; j != NONE; j = s->links[j])
                if (s->handles[j] == handle) { previous = j; break; }
            Pending *pending = op == GM_UPDATE ? s->features[handle].pending : NULL;
            s->work_placements[i] = initial ? (GmPointPlacement){0, 1, 0, 0} :
                previous != NONE ? s->work_placements[previous] : pending ? pending->placement :
                gm_points_positions(s->points)[handle].placement;
            if (flags & GM_PLACEMENT) s->work_placements[i] = placement;
            const GmAttributes *attributes = initial ? NULL : previous == NONE ? (pending ? pending->attributes : s->features[handle].attributes) : s->work_attributes[previous].value;
            if (flags & GM_ATTRIBUTES) {
                int patched = gm_attributes_patch(attributes, r + u32(r + GM_ATTR_OFFSET), u32(r + GM_ATTR_LENGTH), time, initial, &s->work_attributes[i].value);
                if (patched != 1) return patched == 0 ? 1 : -(int)i - 1;
                s->work_attributes[i].owned = 1; s->attribute_work_used = i + 1;
            } else s->work_attributes[i].value = (GmAttributes *)attributes;
            for (uint32_t axis = 0; axis < 3; ++axis) {
                GmValue *working = &s->work_values[i * 3 + axis];
                if (initial) memset(working, 0, sizeof(*working));
                else *working = previous == NONE ? (pending ? pending->values[axis] : s->values[axis * s->capacity + handle]) : s->work_values[previous * 3 + axis];
            }
            if (s->work_circles) {
                GmGreatCircle *g = &s->work_circles[i];
                if (op == GM_UPDATE) {
                    if (previous != NONE) *g = s->work_circles[previous];
                    else if (pending) *g = pending->circle;
                    else if (s->circles) *g = s->circles[handle];
                }
                if (flags & GM_HORIZONTAL) {
                    if (!g->enabled && op == GM_UPDATE) for (uint32_t axis = 0; axis < 2; ++axis) {
                        GmValue *v = &s->work_values[i * 3 + axis];
                        g->current[axis] = gm_value_evaluate(v, time, axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX);
                        g->target[axis] = v->target; g->previous[axis] = v->previous;
                    }
                    if (!gm_great_circle_apply(g, horizontal, time, op == GM_ADD)) return -(int)i - 1;
                    gm_great_circle_coordinates(g, s->work_values + i * 3);
                } else if (g->enabled && (flags & 3)) {
                    gm_great_circle_tick(g, time);
                    gm_great_circle_coordinates(g, s->work_values + i * 3);
                    for (uint32_t axis = 0; axis < 2; ++axis) {
                        GmValue *v = &s->work_values[i * 3 + axis];
                        v->target = v->previous = v->resolved = v->current;
                    }
                    memset(g, 0, sizeof(*g));
                }
            }
            for (uint32_t axis = 0; axis < 3; ++axis) {
                GmValue *working = &s->work_values[i * 3 + axis];
                if (!gm_value_apply(working, r + GM_ITEMS + axis * GM_ITEM_SIZE, time, initial,
                    axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX)) return -(int)i - 1;
            }
        }
        s->links[i] = seen[hash]; seen[hash] = i;
        s->handles[i] = handle; s->offsets[i] = at;
        at += length;
    }
    return at == bytes ? 0 : -1;
}

static int reserve_features(GmState *s, uint32_t capacity) {
    if (capacity <= s->capacity) return 1;
    uint32_t grown = s->capacity ? s->capacity : 256;
    while (grown < capacity) { if (grown > UINT32_MAX / 2) return 0; grown *= 2; }
    // The coordinate planes and optional spherical intervals share this grown
    // slot count; no individual allocation may wrap its byte multiplication.
    if (sizeof(Feature) > SIZE_MAX / grown || 3 * sizeof(GmValue) > SIZE_MAX / grown ||
        sizeof(GmGreatCircle) > SIZE_MAX / grown) return 0;
    Feature *features = realloc(s->features, (size_t)grown * sizeof(Feature));
    if (!features) return 0;
    memset(features + s->capacity, 0, (grown - s->capacity) * sizeof(Feature));
    s->features = features;
    GmValue *values = calloc((size_t)grown * 3, sizeof(GmValue));
    if (!values) return 0;
    for (uint32_t plane = 0; plane < 3; ++plane)
        if (s->capacity) memcpy(values + plane * grown, s->values + plane * s->capacity, (size_t)s->capacity * sizeof(GmValue));
    if (s->circles) {
        GmGreatCircle *circles = realloc(s->circles, (size_t)grown * sizeof(GmGreatCircle));
        if (!circles) { free(values); return 0; }
        memset(circles + s->capacity, 0, (size_t)(grown - s->capacity) * sizeof(GmGreatCircle));
        s->circles = circles;
    }
    free(s->values); s->values = values; s->capacity = grown;
    return 1;
}

static int frame(void *owner, double time) {
    int result = gm_state_tick(owner, time);
    return result < 0 ? result : result * 2;
}

const int *gm_state_result(GmState *s) { return &s->member.result; }

GmState *gm_state_create(void) {
    GmState *s = calloc(1, sizeof(GmState));
    if (!s) return NULL;
    s->points = gm_points_create();
    if (!s->points) { free(s); return NULL; }
    s->clock = &s->local_clock;
    memset(s->buckets, 255, sizeof(s->buckets)); s->free_head = NONE; s->moving_head = NONE;
    return s;
}

int gm_state_bind_clock(GmState *s, GmClock *clock) {
    if (!clock || s->count || s->subscriptions || s->clock != &s->local_clock) return 0;
    s->clock = clock;
    gm_clock_register(clock, &s->member, s, flush, frame);
    return 1;
}

void gm_state_destroy(GmState *s) {
    if (!s) return;
    gm_clock_unregister(s->clock, &s->member);
    while (s->batches) gm_state_batch_destroy(s->batches);
    while (s->pending) {
        Pending *next = s->pending->next;
        if (s->pending->flags & GM_ATTRIBUTES) gm_attributes_destroy(s->pending->attributes);
        free(s->pending); s->pending = next;
    }
    for (uint32_t i = 0; i < s->high; ++i) { free(s->features[i].id); gm_attributes_destroy(s->features[i].attributes); }
    while (s->subscriptions) {
        Subscription *next = s->subscriptions->next;
        free(s->subscriptions->record); free(s->subscriptions); s->subscriptions = next;
    }
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
    free(s->work_attributes);
    free(s->values); free(s->work_values); free(s->circles); free(s->work_circles);
    free(s->work_placements);
    gm_points_destroy(s->points); free(s->features); free(s->input); free(s->output);
    free(s->handles); free(s->offsets); free(s->links); free(s->coordinates); free(s);
}

void *gm_state_reserve(GmState *s, uint32_t kind, uint32_t bytes) {
    if (kind > 1 || bytes > INT32_MAX) return NULL;
    unsigned char **buffer = kind ? &s->output : &s->input;
    uint32_t *capacity = kind ? &s->output_capacity : &s->input_capacity;
    if (bytes > *capacity) {
        uint32_t grown = bytes < 256 ? 256 : bytes;
        unsigned char *next = realloc(*buffer, grown);
        if (!next) return NULL;
        *buffer = next; *capacity = grown;
    }
    return *buffer;
}

static void set_moving(GmState *s, uint32_t handle, uint32_t mask) {
    Feature *f = &s->features[handle];
    if (f->moving_mask && !mask) {
        if (f->moving_previous != NONE) s->features[f->moving_previous].moving_next = f->moving_next;
        else s->moving_head = f->moving_next;
        if (f->moving_next != NONE) s->features[f->moving_next].moving_previous = f->moving_previous;
        --s->moving_count;
    } else if (!f->moving_mask && mask) {
        f->moving_previous = NONE; f->moving_next = s->moving_head;
        if (s->moving_head != NONE) s->features[s->moving_head].moving_previous = handle;
        s->moving_head = handle; ++s->moving_count;
    }
    f->moving_mask = mask;
}

static void evaluate(GmState *s, uint32_t handle, double time, double *position) {
    memcpy(position, gm_points_get(s->points, handle), 24);
    for (uint32_t axis = 0; axis < 3; ++axis)
        if (s->features[handle].moving_mask & (1u << axis)) position[axis] = gm_value_evaluate(&s->values[axis * s->capacity + handle], time,
            axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX);
    if (s->features[handle].moving_mask & GM_HORIZONTAL) gm_great_circle_evaluate(&s->circles[handle], time, position);
}

int gm_state_tick(GmState *s, double time) {
    if (!isfinite(time) || time < 0) return -1;
    s->timestamp = gm_clock_tick(s->clock, time);
    if (!reserve_work(s, s->moving_count, 0)) return -2;
    uint32_t handle = s->moving_head, changed = 0, stride = s->moving_count;
    while (handle != NONE) {
        Feature *f = &s->features[handle];
        uint32_t next = f->moving_next, mask = 0;
        if (f->moving_mask & GM_HORIZONTAL) {
            GmGreatCircle *g = &s->circles[handle], before = *g;
            gm_great_circle_tick(g, s->timestamp);
            GmValue values[2]; gm_great_circle_coordinates(g, values);
            for (uint32_t axis = 0; axis < 2; ++axis) s->values[axis * s->capacity + handle] = values[axis];
            if (memcmp(&before, g, sizeof(*g))) ++f->revisions[3];
            if (g->duration > 0) mask |= GM_HORIZONTAL;
        }
        for (uint32_t axis = 0; axis < 3; ++axis) {
            GmValue *v = &s->values[axis * s->capacity + handle];
            if (!(f->moving_mask & (1u << axis))) continue;
            GmValue before = *v;
            gm_value_tick(v, s->timestamp, axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX);
            if (memcmp(&before, v, sizeof(*v))) ++f->revisions[3];
            if (v->duration > 0) mask |= 1u << axis;
        }
        if (f->moving_mask & GM_ATTRIBUTES) {
            int changes = gm_attributes_tick(f->attributes, s->timestamp);
            if (changes & 1) ++f->revisions[2];
            if (changes & 2) ++f->revisions[3];
            if (gm_attributes_moving(f->attributes)) mask |= GM_ATTRIBUTES;
        }
        f->timestamp = s->timestamp;
        // Reuse the committed item values; evaluating before tick would run each curve twice.
        double position[3];
        for (uint32_t axis = 0; axis < 3; ++axis) position[axis] = s->values[axis * s->capacity + handle].current;
        if (memcmp(position, gm_points_get(s->points, handle), 24)) {
            for (uint32_t axis = 0; axis < 3; ++axis) s->coordinates[axis * stride + changed] = position[axis];
            s->handles[changed++] = handle;
            ++f->revisions[0];
        }
        set_moving(s, handle, mask);
        handle = next;
    }
    if (changed) {
        if (!gm_points_put_strided(s->points, s->coordinates, s->handles, changed, stride)) return -2;
    }
    return s->moving_count != 0;
}

static int commit(GmState *s, uint32_t handle, uint32_t flags, const GmValue *values, unsigned value_axes, const GmGreatCircle *circle,
    const GmPointPlacement *placement, GmAttributes *attributes, double time, int initial, double *batched_position) {
    Feature *f = &s->features[handle];
    int changed_position = 0;
    if (flags & GM_ATTRIBUTES) {
        if (!gm_attributes_equal(f->attributes, attributes, 0)) ++f->revisions[2];
        if (!gm_attributes_equal(f->attributes, attributes, 1)) ++f->revisions[3];
        gm_attributes_destroy(f->attributes); f->attributes = attributes;
        set_moving(s, handle, (f->moving_mask & ~GM_ATTRIBUTES) | (gm_attributes_moving(attributes) ? GM_ATTRIBUTES : 0));
    }
    // Ordered patches were evaluated against transaction copies before commit.
    // An omitted item retains its interval, settings and last evaluated value.
    if (flags & (GM_POSITION | GM_HORIZONTAL)) {
        double position[3] = {0}, previous[3] = {0};
        if (!initial) memcpy(previous, gm_points_get(s->points, handle), 24);
        uint32_t mask = f->moving_mask & GM_ATTRIBUTES;
        if (circle && (circle->enabled || s->circles)) {
            if (!s->circles) {
                s->circles = calloc(s->capacity, sizeof(GmGreatCircle));
                if (!s->circles) return 0;
            }
            if (memcmp(&s->circles[handle], circle, sizeof(GmGreatCircle))) ++f->revisions[3];
            s->circles[handle] = *circle;
            if (circle->duration > 0) mask |= GM_HORIZONTAL;
        }
        for (uint32_t axis = 0; axis < 3; ++axis) {
            GmValue *v = &s->values[axis * s->capacity + handle];
            if (axis < value_axes) {
                const GmValue *working = &values[axis];
                if (initial || v->target != working->target) ++f->revisions[1];
                if (initial || memcmp(v, working, sizeof(*v))) ++f->revisions[3];
                *v = *working;
            }
            position[axis] = v->current;
            if (v->duration > 0) mask |= 1u << axis;
        }
        f->timestamp = initial ? s->timestamp : time;
        set_moving(s, handle, mask);
        if (initial || memcmp(previous, position, 24)) {
            if (batched_position) memcpy(batched_position, position, 24);
            else if (!gm_points_put(s->points, position, &handle, 1)) return 0;
            ++f->revisions[0];
            changed_position = 1;
        }
    }
    // A new batched slot becomes active only at the caller's bulk put. Its
    // placement is applied after that put, using the already-validated value.
    if ((initial || (flags & GM_PLACEMENT)) && !(initial && batched_position) &&
        !gm_points_set_placement(s->points, handle, placement)) return 0;
    return changed_position ? 2 : 1;
}

static int flush(void *owner) {
    GmState *s = owner;
    uint32_t stride = s->pending_count, changed = 0;
    if (!stride) return 1;
    // Reserve the complete publication before consuming any pending command.
    // Compact acceptance has already reserved this work; generic updates may
    // still need growth, but failure here leaves the pending publication intact.
    if (!reserve_work(s, stride, 0)) return 0;
    if (!s->circles) for (Pending *p = s->pending; p; p = p->next) {
        if (p->circle.enabled && s->features[p->handle].pending == p &&
            s->features[p->handle].generation == p->generation) {
            s->circles = calloc(s->capacity, sizeof(GmGreatCircle));
            if (!s->circles) return 0;
            break;
        }
    }
    while (s->pending) {
        Pending *p = s->pending;
        Feature *f = &s->features[p->handle];
        int success = 1;
        if (f->generation == p->generation && f->pending == p) {
            double position[3];
            f->pending = NULL;
            success = commit(s, p->handle, p->flags, p->values, 3, &p->circle, &p->placement, p->attributes, p->time, 0, position);
            if (success == 2) {
                for (uint32_t axis = 0; axis < 3; ++axis) s->coordinates[axis * stride + changed] = position[axis];
                s->handles[changed++] = p->handle;
            }
            p->flags &= ~GM_ATTRIBUTES; // Ownership transferred, including when a later allocation failed.
        }
        s->pending = p->next;
        --s->pending_count;
        if (p->flags & GM_ATTRIBUTES) gm_attributes_destroy(p->attributes);
        free(p);
        if (!success) return 0;
    }
    if (changed) {
        if (!gm_points_put_strided(s->points, s->coordinates, s->handles, changed, stride)) return 0;
    }
    return 1;
}

static void release_feature(GmState *s, uint32_t handle) {
    Feature *f = &s->features[handle];
    for (GmStateDependent *d = s->dependents; d; d = d->next) d->remove(d->owner, handle);
    set_moving(s, handle, 0);
    uint32_t *link = &s->buckets[hash_identity(f->type, f->number, f->id, f->id_length)];
    while (*link != handle) link = &s->features[*link].next;
    *link = f->next;
    free(f->id); gm_attributes_destroy(f->attributes); memset(f, 0, sizeof(*f));
    f->next = s->free_head; s->free_head = handle; --s->count;
}

static int snapshot_changed(GmState *s, uint32_t handle, const GmValue *values,
    const GmPointPlacement *placement, const GmAttributes *attributes) {
    if (handle == NONE) return 1;
    Feature *f = &s->features[handle];
    if (f->pending || !gm_attributes_equal(f->attributes, attributes, 0) ||
        !gm_attributes_equal(f->attributes, attributes, 1)) return 1;
    if (memcmp(&gm_points_positions(s->points)[handle].placement, placement, sizeof(GmPointPlacement))) return 1;
    for (uint32_t axis = 0; axis < 3; ++axis)
        if (memcmp(&s->values[axis * s->capacity + handle], values + axis, sizeof(GmValue))) return 1;
    GmGreatCircle empty = {0};
    return s->circles && memcmp(&s->circles[handle], &empty, sizeof(empty));
}

static int replacement_changed(GmState *s, uint32_t record) {
    return (u32(s->input + s->offsets[record] + GM_FLAGS) & GM_RESET_GENERATION) ||
        snapshot_changed(s, s->handles[record], s->work_values + record * 3,
            s->work_placements + record, s->work_attributes[record].value);
}

static int replace_snapshot(GmState *s, uint32_t bytes) {
    int status = validate(s, bytes, GM_REPLACE);
    if (status) return status;
    uint32_t count = u32(s->input + 4), old_high = s->high;
    if (!count && !s->count && !s->pending) { s->changes = 0; return 0; }
    unsigned char *kept = calloc(old_high ? old_high : 1, 1);
    unsigned char **ids = calloc(count ? count : 1, sizeof(*ids));
    uint32_t *removed = malloc((size_t)(old_high ? old_high : 1) * sizeof(*removed));
    uint32_t added = 0, removed_count = 0;
    int success = 0, changed = 0, failure = 1;
    if (!kept || !ids || !removed) goto cleanup;
    for (uint32_t i = 0; i < count; ++i) {
        const unsigned char *r = s->input + s->offsets[i];
        uint32_t handle = s->handles[i];
        changed |= replacement_changed(s, i);
        if (handle != NONE && !(u32(r + GM_FLAGS) & GM_RESET_GENERATION)) {
            kept[handle] = 1;
            continue;
        }
        ++added;
        s->handles[i] = NONE;
        uint32_t length = u32(r + GM_ID_TYPE) == 2 ? u32(r + GM_ID_LENGTH) : 0;
        ids[i] = malloc((size_t)length + 1);
        if (!ids[i]) goto cleanup;
        if (length) memcpy(ids[i], r + u32(r + GM_ID_OFFSET), length);
    }
    for (uint32_t handle = 0; handle < old_high; ++handle)
        if (s->features[handle].type && !kept[handle]) removed[removed_count++] = handle;
    changed |= removed_count != 0;
    if (!changed) { s->changes = 0; success = 1; goto cleanup; }

    if (added > UINT32_MAX - s->generation || !gm_points_generations_available(s->points, added)) {
        failure = 2; goto cleanup;
    }

    // Allocate every new resource before retiring any identity. Commit below
    // only transfers ownership and updates already-reserved coordinate slots.
    // Insertions reuse both existing vacancies and the identities retired here.
    uint32_t available = old_high - s->count + removed_count;
    uint32_t extra = added > available ? added - available : 0;
    if (extra > UINT32_MAX - old_high || !reserve_features(s, old_high + extra) ||
        !gm_points_reserve(s->points, old_high + extra)) goto cleanup;
    while (s->pending) {
        Pending *pending = s->pending;
        s->pending = pending->next;
        --s->pending_count;
        if (s->features[pending->handle].pending == pending) s->features[pending->handle].pending = NULL;
        if (pending->flags & GM_ATTRIBUTES) gm_attributes_destroy(pending->attributes);
        free(pending);
    }
    for (uint32_t i = 0; i < removed_count; ++i) release_feature(s, removed[i]);
    if (removed_count) gm_points_remove(s->points, removed, removed_count);
    double time = fmax(s->clock->evaluated, s->clock->accepted);
    GmGreatCircle empty = {0};
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = s->input + s->offsets[i];
        uint32_t handle = s->handles[i];
        int initial = handle == NONE;
        if (initial) {
            if (s->free_head != NONE) { handle = s->free_head; s->free_head = s->features[handle].next; }
            else handle = s->high++;
            Feature *f = &s->features[handle];
            memset(f, 0, sizeof(*f));
            f->type = u32(r + GM_ID_TYPE); f->number = f64(r + GM_ID_NUMBER);
            f->id_length = f->type == 2 ? u32(r + GM_ID_LENGTH) : 0;
            f->id = ids[i]; ids[i] = NULL;
            f->generation = ++s->generation; f->moving_next = f->moving_previous = NONE;
            uint32_t hash = hash_id(r); f->next = s->buckets[hash]; s->buckets[hash] = handle;
            ++s->count;
        } else if (!replacement_changed(s, i)) continue;
        s->work_attributes[i].owned = 0;
        if (!commit(s, handle, GM_POSITION | GM_ATTRIBUTES | GM_PLACEMENT, s->work_values + i * 3, 3,
            &empty, s->work_placements + i, s->work_attributes[i].value, time, initial, NULL)) goto cleanup;
        s->features[handle].timestamp = time;
    }
    s->changes = 1;
    success = 1;
cleanup:
    if (ids) for (uint32_t i = 0; i < count; ++i) free(ids[i]);
    free(ids); free(kept); free(removed);
    return success ? 0 : failure;
}

int gm_state_changes(GmState *s) { return s->changes; }

static int history_id_equal(const GmHistoryId *a, const GmHistoryId *b) {
    return a->type == b->type && (a->type == 1 ? a->number == b->number :
        a->length == b->length && (!a->length || !memcmp(a->text, b->text, a->length)));
}

static uint32_t history_lookup(const GmState *s, const GmHistoryId *id, uint32_t hash) {
    for (uint32_t handle = s->buckets[hash]; handle != NONE; handle = s->features[handle].next) {
        const Feature *f = s->features + handle;
        GmHistoryId candidate = {f->type, f->id_length, f->number, f->id};
        if (history_id_equal(id, &candidate)) return handle;
    }
    return NONE;
}

int gm_state_interpret_height(const GmHistoryPoint *point, uint32_t flags, int mode, int unit,
    uint32_t reference, uint32_t correction, double *z, GmPointPlacement *placement) {
    const GmHistoryHeight *h = &point->height;
    if (h->present > 1 || h->value_present > 1 || (!h->present && h->value_present) ||
        (h->present && (h->unit > 1 || h->placement > 2 || !h->reference ||
            (h->value_present && !isfinite(h->value))))) return 0;
    if (!(flags & 1) && !h->present) {
        *z = point->position[2]; *placement = (GmPointPlacement){0, 1, 0, 0}; return 1;
    }
    if (mode < 0) mode = h->present ? (int)h->placement : 0;
    int present = h->present && h->value_present;
    if ((mode == 0 && (flags & 2)) || (mode == 2 && (flags & 4)) ||
        (mode != 1 && !present && ((flags & 8) || !(flags & 1)))) {
        *z = 0; *placement = (GmPointPlacement){0, 1, 0, 0}; return 1;
    }
    if (unit < 0) unit = h->present ? (int)h->unit : 0;
    *z = present ? h->value * (unit ? 0.3048 : 1) : 0;
    *placement = (GmPointPlacement){present || mode == 1 ? (uint32_t)mode : 1,
        present, reference ? reference : h->present ? h->reference : UINT32_MAX,
        mode == 0 && present ? correction : 0};
    return isfinite(*z) && gm_point_placement_valid(placement);
}

int gm_state_target(GmState *s, const GmHistoryId *id, GmStateTarget *result) {
    uint32_t handle = history_lookup(s, id, hash_identity(id->type, id->number, id->text, id->length));
    if (handle == NONE) return 0;
    const Feature *feature = &s->features[handle];
    const Pending *pending = feature->pending;
    for (uint32_t axis = 0; axis < 3; ++axis)
        result->targets[axis] = pending ? pending->values[axis].target : s->values[axis * s->capacity + handle].target;
    result->attributes = pending ? pending->attributes : feature->attributes;
    result->placement = pending ? pending->placement : gm_points_positions(s->points)[handle].placement;
    result->generation = feature->generation;
    return 1;
}

int gm_state_validate(GmState *s, uint32_t bytes, uint32_t operation) {
    int result = validate(s, bytes, operation);
    release_attribute_work(s);
    return result;
}

int gm_state_history(GmState *s, const GmHistoryFrame *selected,
    const GmHistoryFrame *previous, uint32_t flags, int placement, int unit,
    uint32_t reference, uint32_t correction) {
    if (!s || !selected || (flags & ~31u) || placement < -1 || placement > 2 || unit < -1 || unit > 1 ||
        (correction && placement > 0) || (!(flags & 1) && ((flags & 6) || placement != -1 || unit != -1 || reference || correction)) ||
        !isfinite(s->clock->evaluated) || !isfinite(s->clock->accepted)) return -1;
    uint32_t count, old_high = s->high;
    const GmHistoryPoint *points = gm_history_frame_points(selected, &count);
    if (count > INT32_MAX || (count && !points)) return -1;
    if (!reserve_work(s, count, 3)) return 1;
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) {
        if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
        s->work_attributes[i] = (AttributeWork){0};
    }
    s->attribute_work_used = 0;
    memset(s->work_seen, 255, sizeof(s->work_seen));
    // Validate and project every selected point before acquiring references or
    // retiring pending commands. The immutable frame is never modified.
    for (uint32_t i = 0; i < count; ++i) {
        const GmHistoryPoint *p = points + i; const GmHistoryId *id = &p->id;
        if ((id->type != 1 && id->type != 2) || (id->type == 1 && !isfinite(id->number)) ||
            (id->type == 2 && id->length && !id->text)) return -(int)i - 1;
        for (uint32_t axis = 0; axis < 3; ++axis)
            if (!isfinite(p->position[axis]) || (axis == 1 && fabs(p->position[axis]) > 90)) return -(int)i - 1;
        double z;
        if (!gm_state_interpret_height(p, flags, placement, unit, reference, correction, &z, s->work_placements + i)) return -(int)i - 1;
        for (uint32_t axis = 0; axis < 3; ++axis)
            if (!gm_value_apply_numeric(s->work_values + i * 3 + axis, GM_ITEM_HAS_VALUE,
                axis == 2 ? z : p->position[axis], NULL, 0, 1,
                axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX, 0, 0)) return -(int)i - 1;
        uint32_t hash = hash_identity(id->type, id->number, id->text, id->length);
        for (uint32_t j = s->work_seen[hash]; j != NONE; j = s->links[j])
            if (history_id_equal(id, &points[j].id)) return -(int)i - 1;
        s->links[i] = s->work_seen[hash]; s->work_seen[hash] = i;
        uint32_t handle = history_lookup(s, id, hash);
        const GmHistoryPoint *old = gm_history_frame_find(previous, id);
        if (handle != NONE && ((flags & 16) || (old && old->lifetime != p->lifetime))) handle = NONE;
        s->handles[i] = handle;
        s->offsets[i] = snapshot_changed(s, handle, s->work_values + i * 3, s->work_placements + i, p->attributes);
    }
    unsigned char *kept = calloc(old_high ? old_high : 1, 1);
    unsigned char **ids = calloc(count ? count : 1, sizeof(*ids));
    uint32_t *removed = malloc((size_t)(old_high ? old_high : 1) * sizeof(*removed));
    uint32_t added = 0, removed_count = 0;
    int result = 1, changed = s->pending != NULL;
    if (!kept || !ids || !removed) goto cleanup_history;
    for (uint32_t i = 0; i < count; ++i) {
        changed |= s->offsets[i] != 0;
        if (s->handles[i] != NONE) kept[s->handles[i]] = 1;
        else {
            ++added;
            const GmHistoryId *id = &points[i].id;
            if (id->type == 2 && id->length) {
                ids[i] = malloc(id->length);
                if (!ids[i]) goto cleanup_history;
                memcpy(ids[i], id->text, id->length);
            }
        }
        if (s->offsets[i]) {
            if (!gm_attributes_retain(points[i].attributes)) goto cleanup_history;
            s->work_attributes[i] = (AttributeWork){points[i].attributes, 1};
            s->attribute_work_used = i + 1;
        }
    }
    for (uint32_t handle = 0; handle < old_high; ++handle)
        if (s->features[handle].type && !kept[handle]) removed[removed_count++] = handle;
    changed |= removed_count != 0;
    if (!changed) { s->changes = 0; result = 0; goto cleanup_history; }
    if (added > UINT32_MAX - s->generation || !gm_points_generations_available(s->points, added)) {
        result = 2; goto cleanup_history;
    }
    uint32_t available = old_high - s->count + removed_count;
    uint32_t extra = added > available ? added - available : 0;
    if (extra > UINT32_MAX - old_high || !reserve_features(s, old_high + extra) ||
        !gm_points_reserve(s->points, old_high + extra)) goto cleanup_history;

    // Admission is complete. From here only transfers and reserved writes occur;
    // the shared display clock (including another source's queued work) is untouched.
    while (s->pending) {
        Pending *p = s->pending; s->pending = p->next;
        if (s->features[p->handle].pending == p) s->features[p->handle].pending = NULL;
        if (p->flags & GM_ATTRIBUTES) gm_attributes_destroy(p->attributes);
        free(p);
    }
    s->pending_count = 0;
    for (uint32_t i = 0; i < removed_count; ++i) release_feature(s, removed[i]);
    if (removed_count) gm_points_remove(s->points, removed, removed_count);
    double time = fmax(s->clock->evaluated, s->clock->accepted);
    GmGreatCircle empty = {0}; uint32_t positioned = 0;
    for (uint32_t i = 0; i < count; ++i) {
        if (!s->offsets[i]) continue;
        uint32_t handle = s->handles[i]; int initial = handle == NONE;
        if (initial) {
            if (s->free_head != NONE) { handle = s->free_head; s->free_head = s->features[handle].next; }
            else handle = s->high++;
            const GmHistoryId *id = &points[i].id; Feature *f = s->features + handle;
            memset(f, 0, sizeof(*f)); f->type = id->type; f->number = id->number;
            f->id_length = id->type == 2 ? id->length : 0; f->id = ids[i]; ids[i] = NULL;
            f->generation = ++s->generation; f->moving_next = f->moving_previous = NONE;
            uint32_t hash = hash_identity(id->type, id->number, id->text, id->length);
            f->next = s->buckets[hash]; s->buckets[hash] = handle; ++s->count;
        }
        double position[3];
        int committed = commit(s, handle, GM_POSITION | GM_ATTRIBUTES, s->work_values + i * 3, 3,
            &empty, s->work_placements + i, s->work_attributes[i].value, time, initial, position);
        s->work_attributes[i].owned = 0; s->features[handle].timestamp = time;
        s->links[i] = handle;
        if (committed == 2) {
            for (uint32_t axis = 0; axis < 3; ++axis) s->coordinates[axis * count + positioned] = position[axis];
            s->handles[positioned++] = handle;
        }
    }
    if (positioned) {
        gm_points_put_strided(s->points, s->coordinates, s->handles, positioned, count);
    }
    for (uint32_t i = 0; i < count; ++i)
        if (s->offsets[i]) gm_points_set_placement(s->points, s->links[i], s->work_placements + i);
    s->changes = 1; result = 0;
cleanup_history:
    if (ids) for (uint32_t i = 0; i < count; ++i) free(ids[i]);
    free(ids); free(kept); free(removed);
    for (uint32_t i = 0; i < s->attribute_work_used; ++i) {
        if (s->work_attributes[i].owned) gm_attributes_destroy(s->work_attributes[i].value);
        s->work_attributes[i] = (AttributeWork){0};
    }
    s->attribute_work_used = 0;
    return result;
}

int gm_state_apply(GmState *s, uint32_t bytes) {
    if (bytes < GM_HEADER || bytes > s->input_capacity) return -1;
    uint32_t count = u32(s->input + 4);
    if (u32(s->input + GM_BATCH_OP) == GM_REPLACE) {
        int result = replace_snapshot(s, bytes);
        release_attribute_work(s);
        return result;
    }
    if (!count) {
        if (bytes != GM_HEADER || u32(s->input) != bytes) return -1;
        s->changes = 0; return 0;
    }
    if (bytes < GM_HEADER + GM_RECORD) return -1;
    uint32_t op = u32(s->input + GM_HEADER + GM_OP);
    if (op < GM_ADD || op > GM_REMOVE) return -1;
    unsigned char **ids = NULL;
    Pending **pending = NULL;
    int status = validate(s, bytes, op);
    if (status) goto cleanup_apply;
    if (op == GM_ADD && (count > UINT32_MAX - s->generation || !gm_points_generations_available(s->points, count))) {
        status = 2; goto cleanup_apply;
    }
    if (op == GM_ADD && (count > UINT32_MAX - s->high || !reserve_features(s, s->high + count) ||
        !gm_points_reserve(s->points, s->high + count))) goto admission_failed;
    int deferred = op == GM_UPDATE && (s->clock->publishing || s->clock->queued);
    // Each public phase admits all allocations before publishing its first row.
    // These buffers are independent of the reused validation scratch arrays.
    if (op == GM_ADD) {
        ids = calloc(count, sizeof(*ids));
        if (!ids) goto admission_failed;
        for (uint32_t i = 0; i < count; ++i) {
            const unsigned char *r = s->input + s->offsets[i];
            uint32_t length = u32(r + GM_ID_TYPE) == 2 ? u32(r + GM_ID_LENGTH) : 0;
            ids[i] = malloc((size_t)length + 1);
            if (!ids[i]) goto admission_failed;
            if (length) memcpy(ids[i], r + u32(r + GM_ID_OFFSET), length);
        }
    }
    if (deferred) {
        pending = calloc(count, sizeof(*pending));
        if (!pending) goto admission_failed;
        memset(s->work_seen, 255, sizeof(s->work_seen));
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t handle = s->handles[i], hash = handle & (BUCKETS - 1), previous = s->work_seen[hash];
            while (previous != NONE && s->handles[previous] != handle) previous = s->links[previous];
            if (!s->features[handle].pending && previous == NONE) {
                pending[i] = calloc(1, sizeof(**pending));
                if (!pending[i]) goto admission_failed;
            }
            s->links[i] = s->work_seen[hash]; s->work_seen[hash] = i;
        }
    }
    // Deferred rows own their circle inside Pending. Flush reserves the active
    // circle plane before consuming any queued row, and leaves the queue on OOM.
    if (!deferred && !s->circles && s->work_circles) {
        for (uint32_t i = 0; i < count; ++i) if (s->work_circles[i].enabled) {
            s->circles = calloc(s->capacity, sizeof(*s->circles));
            if (!s->circles) goto admission_failed;
            break;
        }
    }
    s->changes = 0;
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = s->input + s->offsets[i];
        uint32_t handle = s->handles[i];
        if (op == GM_ADD) {
            if (s->free_head != NONE) { handle = s->free_head; s->free_head = s->features[handle].next; }
            else handle = s->high++;
            Feature *f = &s->features[handle];
            memset(f, 0, sizeof(*f));
            f->type = u32(r + GM_ID_TYPE); f->number = f64(r + GM_ID_NUMBER);
            f->id_length = f->type == 2 ? u32(r + GM_ID_LENGTH) : 0;
            f->id = ids[i]; ids[i] = NULL;
            f->generation = ++s->generation; f->moving_next = f->moving_previous = NONE;
            uint32_t hash = hash_id(r); f->next = s->buckets[hash]; s->buckets[hash] = handle;
            s->handles[i] = handle; ++s->count;
        }
        Feature *f = &s->features[handle];
        if (op == GM_REMOVE) {
            release_feature(s, handle);
            continue;
        }
        uint32_t flags = u32(r + GM_FLAGS);
        if (deferred) {
            Pending *p = f->pending;
            if (!p) {
                p = pending[i]; pending[i] = NULL;
                p->handle = handle; p->generation = f->generation; p->attributes = f->attributes;
                p->next = s->pending; s->pending = f->pending = p;
                ++s->pending_count;
            }
            if (flags & GM_ATTRIBUTES) {
                if (p->flags & GM_ATTRIBUTES) gm_attributes_destroy(p->attributes);
                p->attributes = s->work_attributes[i].value; s->work_attributes[i].owned = 0;
            }
            p->flags |= flags; p->time = f64(r + GM_TIME);
            memcpy(p->values, s->work_values + i * 3, sizeof(p->values));
            p->placement = s->work_placements[i];
            if (s->work_circles) p->circle = s->work_circles[i];
            s->clock->queued = 1;
        } else {
            if (flags & GM_ATTRIBUTES) s->work_attributes[i].owned = 0;
            if (!commit(s, handle, flags, s->work_values + i * 3, 3, s->work_circles ? &s->work_circles[i] : NULL,
                s->work_placements + i, s->work_attributes[i].value, f64(r + GM_TIME), op == GM_ADD, NULL)) goto admission_failed;
        }
    }
    if (op == GM_UPDATE) s->clock->accepted = f64(s->input + s->offsets[count - 1] + GM_TIME);
    if (op == GM_REMOVE) gm_points_remove(s->points, s->handles, count);
    goto cleanup_apply;
admission_failed:
    status = 1;
cleanup_apply:
    if (ids) for (uint32_t i = 0; i < count; ++i) free(ids[i]);
    if (pending) for (uint32_t i = 0; i < count; ++i) free(pending[i]);
    free(ids); free(pending);
    release_attribute_work(s);
    return status;
}

GmCoordinateBatch *gm_state_batch_create(GmState *s, uint32_t bytes) {
    if (validate(s, bytes, GM_QUERY)) return NULL;
    uint32_t count = u32(s->input + 4), *seen = s->work_seen;
    memset(seen, 255, sizeof(s->work_seen));
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t handle = s->handles[i], hash = handle & (BUCKETS - 1);
        if (handle == NONE) return NULL;
        for (uint32_t previous = seen[hash]; previous != NONE; previous = s->links[previous])
            if (s->handles[previous] == handle) return NULL;
        s->links[i] = seen[hash]; seen[hash] = i;
    }
    if (count && sizeof(uint32_t) > SIZE_MAX / count) return NULL;
    GmCoordinateBatch *batch = calloc(1, sizeof(*batch));
    if (!batch) return NULL;
    batch->handles = malloc((size_t)(count ? count : 1) * sizeof(uint32_t));
    batch->generations = malloc((size_t)(count ? count : 1) * sizeof(uint32_t));
    if (!batch->handles || !batch->generations) {
        free(batch->handles); free(batch->generations); free(batch); return NULL;
    }
    for (uint32_t i = 0; i < count; ++i) {
        batch->handles[i] = s->handles[i];
        batch->generations[i] = s->features[s->handles[i]].generation;
    }
    batch->state = s; batch->count = count;
    batch->next = s->batches;
    if (batch->next) batch->next->previous = batch;
    s->batches = batch;
    return batch;
}

void gm_state_batch_destroy(GmCoordinateBatch *batch) {
    if (!batch) return;
    if (batch->previous) batch->previous->next = batch->next;
    else batch->state->batches = batch->next;
    if (batch->next) batch->next->previous = batch->previous;
    free(batch->handles); free(batch->generations); free(batch->input); free(batch);
}

void *gm_state_batch_reserve(GmCoordinateBatch *batch, uint32_t bytes) {
    if (bytes > INT32_MAX) return NULL;
    if (bytes > batch->input_capacity || !batch->input) {
        uint32_t capacity = bytes < 256 ? 256 : bytes;
        unsigned char *input = realloc(batch->input, capacity);
        if (!input) return NULL;
        batch->input = input; batch->input_capacity = capacity;
    }
    return batch->input;
}

int gm_state_batch_configure(GmCoordinateBatch *batch) {
    if (batch->input_capacity < 3 * GM_ITEM_SIZE) return -1;
    uint32_t flags[3]; GmInterpolation configurations[3] = {{0}};
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const unsigned char *p = batch->input + axis * GM_ITEM_SIZE;
        flags[axis] = u32(p + GM_ITEM_FLAGS);
        if ((flags[axis] & GM_ITEM_HAS_VALUE) || !gm_value_validate(p, 0, -DBL_MAX, DBL_MAX)) return -(int)axis - 1;
        if (flags[axis] & GM_ITEM_SET) configurations[axis] = gm_interpolation_read(p);
    }
    memcpy(batch->configuration_flags, flags, sizeof(flags));
    memcpy(batch->configurations, configurations, sizeof(configurations));
    return 0;
}

static uint32_t numeric_handle(GmState *s, double id) {
    // Dense numeric IDs are common, but slot reuse and insertion order can
    // break that correspondence. Always confirm the identity before using it.
    if (id >= 0 && id < s->high) {
        uint32_t slot = (uint32_t)id;
        if (s->features[slot].type == 1 && s->features[slot].number == id) return slot;
    }
    uint32_t hash = hash_identity(1, id, NULL, 0);
    for (uint32_t slot = s->buckets[hash]; slot != NONE; slot = s->features[slot].next)
        if (s->features[slot].type == 1 && s->features[slot].number == id) return slot;
    return NONE;
}

static int apply_columns(GmState *s, GmCoordinateBatch *batch, uint32_t count, uint32_t axes,
    uint32_t sparse, double time, uint32_t flags) {
    if (!axes || (axes & ~7u) || sparse > 1 || (flags & ~3u) ||
        (batch && !sparse && count != batch->count) || !isfinite(time) || time < 0 ||
        time < s->clock->evaluated || time < s->clock->accepted) return -1;
    uint32_t planes = (axes & 1) + ((axes >> 1) & 1) + ((axes >> 2) & 1);
    uint64_t prefix = sparse ? ((uint64_t)count * 4 + 7) & ~(uint64_t)7 : 0;
    if (!batch) prefix = (uint64_t)count * sizeof(double);
    const unsigned char *input = batch ? batch->input : s->input;
    uint64_t bytes = prefix + (uint64_t)count * planes * sizeof(double);
    if (bytes > INT32_MAX || bytes > (batch ? batch->input_capacity : s->input_capacity)) return -1;
    if (!count) { s->changes = 0; return 0; }
    int deferred = s->clock->publishing || s->clock->queued;
    if (deferred && count > UINT32_MAX - s->pending_count) return 1;
    // The pending upper bound also makes the later flush allocation-free. The
    // input belongs to the binding, so growing source scratch cannot overwrite it.
    uint32_t capacity = deferred ? count + s->pending_count : count;
    // Pending updates and shared great-circle intervals retain all three axes.
    unsigned value_axes = !batch && !deferred && !s->circles ? 1 : 3;
    if (!reserve_work(s, capacity, value_axes)) return 1;
    int use_circles = value_axes == 3 && (s->circles || s->work_circles);
    if (use_circles && !reserve_circle_work(s)) return 1;
    uint32_t *seen = s->work_seen; memset(seen, 255, sizeof(s->work_seen));
    uint32_t applied = 0;
    int needs_circles = 0;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t handle;
        if (batch) {
            uint32_t index = sparse ? u32(input + (size_t)i * 4) : i;
            if (index >= batch->count) return -(int)i - 1;
            handle = batch->handles[index];
            if (handle >= s->high || !s->features[handle].type || s->features[handle].generation != batch->generations[index]) return 2;
        } else {
            double id = f64(input + (size_t)i * sizeof(double));
            if (!isfinite(id) || (handle = numeric_handle(s, id)) == NONE) return -(int)i - 1;
        }
        Feature *f = &s->features[handle]; Pending *pending = f->pending;
        if ((flags & 2) && !gm_attributes_equal(pending ? pending->attributes : f->attributes, NULL, 0)) return 2;
        uint32_t hash = handle & (BUCKETS - 1), previous = seen[hash];
        while (previous != NONE && s->handles[previous] != handle) previous = s->links[previous];
        // Ordinary duplicate records publish individual revisions in input order.
        // Signal the caller to use that path while all state is still private.
        if (!batch && previous != NONE) return 3;
        GmValue *values = s->work_values + (size_t)i * value_axes;
        for (uint32_t axis = 0; axis < value_axes; ++axis)
            values[axis] = previous != NONE ? s->work_values[(size_t)previous * value_axes + axis] :
                pending ? pending->values[axis] : s->values[axis * s->capacity + handle];
        GmGreatCircle *circle = use_circles ? s->work_circles + i : NULL;
        if (circle) {
            if (previous != NONE) *circle = s->work_circles[previous];
            else if (pending) *circle = pending->circle;
            else if (s->circles) *circle = s->circles[handle];
            else memset(circle, 0, sizeof(*circle));
        }
        double targets[3] = {0}; uint32_t changed_axes = 0, plane = 0;
        for (uint32_t axis = 0; axis < 3; ++axis) if (axes & (1u << axis)) {
            double target = f64(input + (size_t)prefix + ((size_t)plane++ * count + i) * sizeof(double));
            if (!isfinite(target) || (axis == 1 && fabs(target) > 90)) return -(int)i - 1;
            targets[axis] = target;
            if (!(flags & 1) || values[axis].target != target) changed_axes |= 1u << axis;
        }
        // Match an ordinary independent longitude/latitude command: evaluate
        // the shared spherical interval once, then release its horizontal model.
        if (circle && circle->enabled && (changed_axes & 3)) {
            gm_great_circle_tick(circle, time);
            gm_great_circle_coordinates(circle, values);
            for (uint32_t axis = 0; axis < 2; ++axis)
                values[axis].target = values[axis].previous = values[axis].resolved = values[axis].current;
            memset(circle, 0, sizeof(*circle));
        }
        for (uint32_t axis = 0; axis < 3; ++axis) if (changed_axes & (1u << axis)) {
            if (!gm_value_apply_numeric(values + axis, GM_ITEM_HAS_VALUE | (batch ? batch->configuration_flags[axis] : 0),
                targets[axis], batch ? batch->configurations + axis : NULL, time, 0,
                axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX, 0, 0)) return -(int)i - 1;
        }
        uint32_t combined = changed_axes;
        if (previous != NONE) { combined |= s->offsets[previous]; s->offsets[previous] = 0; }
        s->handles[i] = handle; s->offsets[i] = combined;
        s->links[i] = seen[hash]; seen[hash] = i;
        applied |= combined;
        if (combined && circle && circle->enabled) needs_circles = 1;
    }
    if (!applied) { s->changes = 0; return 0; }
    Pending *prepared = NULL;
    if (deferred) for (uint32_t i = 0; i < count; ++i) {
        if (!s->offsets[i] || s->features[s->handles[i]].pending) continue;
        Pending *p = calloc(1, sizeof(*p));
        if (!p) {
            while (prepared) { Pending *next = prepared->next; free(prepared); prepared = next; }
            return 1;
        }
        p->handle = s->handles[i]; p->generation = s->features[p->handle].generation;
        p->attributes = s->features[p->handle].attributes;
        p->placement = gm_points_positions(s->points)[p->handle].placement;
        p->next = prepared; prepared = p;
    }
    if (needs_circles && !s->circles) {
        GmGreatCircle *circles = calloc(s->capacity, sizeof(GmGreatCircle));
        if (!circles) {
            while (prepared) { Pending *next = prepared->next; free(prepared); prepared = next; }
            return 1;
        }
        s->circles = circles;
    }
    // No allocation, caller callback or failing validation occurs after this
    // point. Existing pending attributes retain their ownership and flags.
    while (prepared) {
        Pending *p = prepared; prepared = p->next;
        p->next = s->pending; s->pending = s->features[p->handle].pending = p;
        ++s->pending_count;
    }
    uint32_t changed = 0;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t fields = s->offsets[i];
        if (!fields) continue;
        uint32_t handle = s->handles[i];
        if (deferred) {
            Pending *p = s->features[handle].pending;
            p->flags |= fields; p->time = time;
            memcpy(p->values, s->work_values + i * 3, sizeof(p->values));
            if (s->work_circles) p->circle = s->work_circles[i];
        } else {
            double position[3];
            int result = commit(s, handle, fields, s->work_values + (size_t)i * value_axes, value_axes,
                use_circles ? s->work_circles + i : NULL, NULL, NULL, time, 0, position);
            if (result == 2) {
                for (uint32_t axis = 0; axis < 3; ++axis) s->coordinates[axis * count + changed] = position[axis];
                s->handles[changed++] = handle;
            }
        }
    }
    if (changed) {
        gm_points_put_strided(s->points, s->coordinates, s->handles, changed, count);
    }
    if (deferred) s->clock->queued = 1;
    s->clock->accepted = time; s->changes = batch != NULL;
    return 0;
}

int gm_state_batch_apply(GmCoordinateBatch *batch, uint32_t count, uint32_t axes,
    uint32_t sparse, double time, uint32_t flags) {
    return apply_columns(batch->state, batch, count, axes, sparse, time, flags);
}

int gm_state_apply_longitudes(GmState *s, uint32_t count, double time) {
    return apply_columns(s, NULL, count, 1, 0, time, 0);
}

static uint32_t write_state(GmState *s, unsigned char *out, const unsigned char *r, uint32_t token, uint32_t handle, uint32_t fields, double time, int explicit_time, const GmPoints *drawing_points) {
    Feature *f = handle == NONE ? NULL : &s->features[handle];
    uint32_t id_length = u32(r + GM_ID_TYPE) == 2 ? u32(r + GM_ID_LENGTH) : 0;
    uint32_t attrs = f && (fields & GM_FIELD_ATTRIBUTES) ? gm_attributes_write(f->attributes, NULL, time, explicit_time, 0) : 0;
    uint32_t numeric = f && (fields & GM_FIELD_INTERPOLATION) ? gm_attributes_write(f->attributes, NULL, time, explicit_time, 1) : 0;
    uint32_t bytes = GM_OUT_RECORD + aligned(id_length) + attrs + numeric;
    if (!out) return bytes;
    memset(out, 0, bytes);
    set_u32(out, bytes); set_u32(out + GM_OUT_TOKEN, token); set_u32(out + GM_OUT_FIELDS, fields);
    set_u32(out + GM_OUT_EXISTS, f != NULL);
    set_u32(out + GM_OUT_ID_TYPE, u32(r + GM_ID_TYPE)); set_u32(out + GM_OUT_ID_LENGTH, id_length);
    set_f64(out + GM_OUT_ID_NUMBER, f64(r + GM_ID_NUMBER));
    if (id_length) memcpy(out + GM_OUT_RECORD, r + u32(r + GM_ID_OFFSET), id_length);
    if (!f) return bytes;
    set_u32(out + GM_OUT_GENERATION, f->generation); set_u32(out + GM_OUT_ATTR_LENGTH, attrs);
    double position[3];
    if (explicit_time) evaluate(s, handle, time, position);
    else memcpy(position, gm_points_get(s->points, handle), 24);
    set_f64(out + GM_OUT_TIME, explicit_time ? time : f->timestamp);
    if (fields & GM_FIELD_CURRENT) memcpy(out + GM_OUT_CURRENT, position, 24);
    if (fields & GM_FIELD_HEIGHT) {
        const GmPointPosition *point = gm_points_positions(drawing_points ? drawing_points : s->points) + handle;
        set_u32(out + GM_OUT_PLACEMENT, point->placement.mode);
        set_u32(out + GM_OUT_PLACEMENT + 4, point->placement.present);
        set_u32(out + GM_OUT_PLACEMENT + 8, point->placement.reference);
        set_u32(out + GM_OUT_PLACEMENT + 12, point->placement.model);
        set_f64(out + GM_OUT_HEIGHT_INPUT, point->coordinates[2]);
        set_f64(out + GM_OUT_HEIGHT_POSITION, point->coordinates[0]);
        set_f64(out + GM_OUT_HEIGHT_POSITION + 8, point->coordinates[1]);
        set_f64(out + GM_OUT_HEIGHT_POSITION + 16, point->rendered_height);
        set_u32(out + GM_OUT_HEIGHT_STATUS, point->height_status);
        set_u32(out + GM_OUT_HEIGHT_SURFACE, point->surface_status);
    }
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const GmValue *v = &s->values[axis * s->capacity + handle];
        if (fields & GM_FIELD_TARGET) set_f64(out + GM_OUT_TARGET + axis * 8, v->target);
        if (fields & GM_FIELD_INTERPOLATION) gm_value_write(v, out + GM_OUT_ITEMS + axis * GM_VALUE_SIZE, time, explicit_time,
            axis == 1 ? -90 : -DBL_MAX, axis == 1 ? 90 : DBL_MAX);
        if (fields & GM_FIELD_INTERPOLATION) set_f64(out + GM_OUT_ITEMS + axis * GM_VALUE_SIZE + GM_VALUE_CURRENT, position[axis]);
    }
    if ((fields & GM_FIELD_INTERPOLATION) && s->circles && s->circles[handle].enabled) {
        set_u32(out + GM_OUT_HORIZONTAL, 1);
        gm_great_circle_write(&s->circles[handle], out + GM_OUT_HORIZONTAL_ITEMS, time, explicit_time);
    }
    set_u32(out + GM_OUT_NUMERIC_LENGTH, numeric);
    if (attrs) gm_attributes_write(f->attributes, out + GM_OUT_RECORD + aligned(id_length), time, explicit_time, 0);
    if (numeric) gm_attributes_write(f->attributes, out + GM_OUT_RECORD + aligned(id_length) + attrs, time, explicit_time, 1);
    return bytes;
}

static uint32_t query_state(GmState *s, uint32_t bytes, double time, int explicit_time, uint32_t fields, const GmPoints *drawing_points) {
    if (explicit_time && (!isfinite(time) || time < 0)) return 0;
    if (validate(s, bytes, GM_QUERY)) return 0;
    uint32_t count = u32(s->input + 4), required = GM_HEADER;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t size = write_state(s, NULL, s->input + s->offsets[i], i, s->handles[i], fields, time, explicit_time, drawing_points);
        if (size > INT32_MAX - required) return 0;
        required += size;
    }
    if (required > s->output_capacity) return required;
    memset(s->output, 0, GM_HEADER); set_u32(s->output, required); set_u32(s->output + 4, count);
    uint32_t at = GM_HEADER;
    for (uint32_t i = 0; i < count; ++i)
        at += write_state(s, s->output + at, s->input + s->offsets[i], i, s->handles[i], fields, time, explicit_time, drawing_points);
    return required;
}
uint32_t gm_state_query(GmState *s, uint32_t bytes, double time, int explicit_time) {
    return query_state(s, bytes, time, explicit_time, GM_FIELD_RAW, NULL);
}
uint32_t gm_state_query_height(GmState *s, uint32_t bytes) {
    return query_state(s, bytes, 0, 0, GM_FIELD_HEIGHT, NULL);
}
uint32_t gm_state_query_view_height(GmState *s, uint32_t bytes, GmPoints *drawing_points) {
    if (!gm_points_view_sync(drawing_points, s->points)) return 0;
    return query_state(s, bytes, 0, 0, GM_FIELD_HEIGHT, drawing_points);
}
uint32_t gm_state_count(GmState *s) { return s->count; }
GmPoints *gm_state_points(GmState *s) { return s->points; }

void gm_state_attach(GmState *s, GmStateDependent *d, void *owner, void (*remove)(void *, uint32_t)) {
    d->owner = owner; d->remove = remove; d->next = s->dependents; s->dependents = d;
}
void gm_state_detach(GmState *s, GmStateDependent *d) {
    GmStateDependent **link = &s->dependents;
    while (*link && *link != d) link = &(*link)->next;
    if (*link) *link = d->next;
}
const uint32_t *gm_state_resolve(GmState *s, uint32_t bytes, uint32_t count) {
    if (bytes < GM_HEADER || u32(s->input + 4) != count || validate(s, bytes, GM_QUERY)) return NULL;
    return s->handles;
}
uint32_t gm_state_generation(GmState *s, uint32_t handle) {
    return handle < s->high && s->features[handle].type ? s->features[handle].generation : 0;
}

uint32_t gm_state_symbol_epoch(const GmState *s) { return s->generation; }
const double *gm_state_symbol_id(GmState *s, uint32_t handle, uint32_t epoch) {
    if (handle >= s->high) return NULL;
    const Feature *f = s->features + handle;
    if (!f->type || f->generation > epoch) return NULL;
    s->picked_id[0] = f->number;
    s->picked_id[1] = (double)(uintptr_t)f->id;
    s->picked_id[2] = f->type == 1 ? -1.0 : (double)f->id_length;
    return s->picked_id;
}

GmMotion *gm_state_motion(GmState *s, uint32_t bytes, uint32_t period) {
    if (validate(s, bytes, GM_QUERY)) return NULL;
    uint32_t count = u32(s->input + 4);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *r = s->input + s->offsets[i];
        if ((u32(r + GM_FLAGS) & GM_POSITION) != GM_POSITION) return NULL;
        for (uint32_t axis = 0; axis < 3; ++axis) s->coordinates[axis * count + i] = f64(r + GM_ITEMS + axis * GM_ITEM_SIZE + GM_ITEM_VALUE);
    }
    return gm_motion_create(s->points, s->coordinates, s->handles, count, period);
}

uint32_t gm_state_subscribe_view(GmState *s, uint32_t bytes, uint32_t fields, GmPoints *drawing_points) {
    if (!fields || (fields & ~GM_FIELD_ALL) || validate(s, bytes, GM_QUERY) || u32(s->input + 4) != 1) return 0;
    Subscription *sub = calloc(1, sizeof(Subscription));
    if (!sub) return 0;
    unsigned char *record = s->input + GM_HEADER;
    sub->record = malloc(u32(record));
    if (!sub->record) { free(sub); return 0; }
    memcpy(sub->record, record, u32(record));
    sub->drawing = drawing_points; sub->fields = fields; sub->generation = NONE; sub->token = ++s->next_token;
    sub->next = s->subscriptions; s->subscriptions = sub;
    return sub->token;
}

uint32_t gm_state_subscribe(GmState *s, uint32_t bytes, uint32_t fields) {
    return gm_state_subscribe_view(s, bytes, fields, NULL);
}
void gm_state_unsubscribe(GmState *s, uint32_t token) {
    Subscription **at = &s->subscriptions;
    while (*at && (*at)->token != token) at = &(*at)->next;
    if (!*at) return;
    Subscription *sub = *at; *at = sub->next; free(sub->record); free(sub);
}

static int subscription_changed(Subscription *sub, Feature *feature, uint32_t height_revision) {
    if (sub->generation != (feature ? feature->generation : 0)) return 1;
    if (feature) for (uint32_t axis = 0; axis < 4; ++axis)
        if ((sub->fields & (1u << axis)) && sub->revisions[axis] != feature->revisions[axis]) return 1;
    if (feature && (sub->fields & GM_FIELD_HEIGHT) && sub->revisions[4] != height_revision) return 1;
    return 0;
}

uint32_t gm_state_observation_size(GmState *s) {
    uint32_t required = GM_HEADER;
    for (Subscription *sub = s->subscriptions; sub; sub = sub->next) {
        uint32_t size = write_state(s, NULL, sub->record, sub->token, lookup(s, sub->record), sub->fields, s->timestamp, 0, sub->drawing);
        if (size > INT32_MAX - required) return 0;
        required += size;
    }
    return required;
}

uint32_t gm_state_drain(GmState *s) {
    uint32_t required = GM_HEADER, count = 0;
    for (Subscription *sub = s->subscriptions; sub; sub = sub->next) {
        if (sub->drawing && !gm_points_view_sync(sub->drawing, s->points)) return 0;
        uint32_t handle = lookup(s, sub->record);
        Feature *f = handle == NONE ? NULL : &s->features[handle];
        if (!subscription_changed(sub, f, f ? gm_points_positions(sub->drawing ? sub->drawing : s->points)[handle].height_revision : 0)) continue;
        uint32_t size = write_state(s, NULL, sub->record, sub->token, handle, sub->fields, s->timestamp, 0, sub->drawing);
        if (size > INT32_MAX - required) return 0;
        required += size; ++count;
    }
    if (required > s->output_capacity) return required;
    memset(s->output, 0, GM_HEADER); set_u32(s->output, required); set_u32(s->output + 4, count);
    uint32_t at = GM_HEADER;
    for (Subscription *sub = s->subscriptions; sub; sub = sub->next) {
        uint32_t handle = lookup(s, sub->record);
        Feature *f = handle == NONE ? NULL : &s->features[handle];
        if (!subscription_changed(sub, f, f ? gm_points_positions(sub->drawing ? sub->drawing : s->points)[handle].height_revision : 0)) continue;
        at += write_state(s, s->output + at, sub->record, sub->token, handle, sub->fields, s->timestamp, 0, sub->drawing);
        sub->generation = f ? f->generation : 0;
        if (f) {
            memcpy(sub->revisions, f->revisions, sizeof(f->revisions));
            sub->revisions[4] = gm_points_positions(sub->drawing ? sub->drawing : s->points)[handle].height_revision;
        }
    }
    return required;
}
