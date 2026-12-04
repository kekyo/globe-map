// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "icon-styles.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#define NONE UINT32_MAX
#define IMAGE 256u
typedef struct { GmValue values[8]; uint32_t mask, image; } Display;
typedef struct {
    Display current, *pending;
    uint32_t generation, next, previous, moving;
} Feature;
struct GmIconStyles {
    GmState *source;
    GmPoints *drawing;
    GmValues *values;
    GmIconImages *images;
    GmClock *clock;
    GmClockMember member;
    GmStateDependent dependent;
    Feature **slots;
    uint32_t *static_images, static_capacity;
    uint32_t capacity, moving_head, default_image, queued, revision, has_overrides;
    unsigned char *input, *output;
    uint32_t input_count, output_count, work_count;
    Display *work;
    uint32_t *previous_work;
    GmIconFade fade;
};
static const uint32_t layer_items[8] = {0, 3, 4, 5, 6, 7, 8, 9};
static double minimum(uint32_t i) { return i == 1 ? -DBL_MAX : 0; }
static double maximum(uint32_t i) { return i == 0 || i >= 4 ? 1 : DBL_MAX; }
static uint32_t u32(const unsigned char *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static void write_u32(unsigned char *p, uint32_t v) { memcpy(p, &v, 4); }
static void reference(GmIconStyles *s, const Display *d, int delta) {
    if (d->mask & IMAGE) gm_icon_images_reference(s->images, d->image, delta);
}
static void moving(GmIconStyles *s, uint32_t handle) {
    Feature *f = s->slots[handle];
    uint32_t mask = 0;
    for (uint32_t i = 0; i < 8; ++i) if ((f->current.mask & (1u << i)) && f->current.values[i].duration > 0) mask |= 1u << i;
    if (!!mask != !!f->moving) {
        if (mask) {
            f->previous = NONE; f->next = s->moving_head;
            if (f->next != NONE) s->slots[f->next]->previous = handle;
            s->moving_head = handle;
        } else {
            if (f->previous == NONE) s->moving_head = f->next; else s->slots[f->previous]->next = f->next;
            if (f->next != NONE) s->slots[f->next]->previous = f->previous;
            f->previous = f->next = NONE;
        }
    }
    f->moving = mask;
}
static void clear_appearance(GmIconStyles *s, uint32_t handle) {
    if (handle < s->static_capacity && s->static_images[handle]) {
        gm_icon_images_reference(s->images, s->static_images[handle], -1);
        s->static_images[handle] = 0;
        ++s->revision;
    }
    if (handle >= s->capacity || !s->slots[handle]) return;
    Feature *f = s->slots[handle];
    reference(s, &f->current, -1); f->current.mask = 0; moving(s, handle);
    ++s->revision;
    if (f->pending) { reference(s, f->pending, -1); free(f->pending); }
    free(f); s->slots[handle] = NULL;
}
static void remove_feature(void *owner, uint32_t handle) {
    GmIconStyles *s = owner;
    if (handle < s->fade.capacity) s->fade.slots[handle].end = 0;
    clear_appearance(s, handle);
}
static void remove_all_features(GmIconStyles *s) {
    uint32_t capacity = s->capacity > s->static_capacity ? s->capacity : s->static_capacity;
    for (uint32_t h = 0; h < capacity; ++h) clear_appearance(s, h);
}
static int flush(void *owner) {
    GmIconStyles *s = owner;
    if (!s->queued) return 1;
    for (uint32_t h = 0; h < s->capacity; ++h) {
        Feature *f = s->slots[h];
        if (!f || !f->pending) continue;
        reference(s, &f->current, -1);
        f->current = *f->pending; free(f->pending); f->pending = NULL;
        moving(s, h);
    }
    s->queued = 0; ++s->revision; return 1;
}
static int tick(void *owner, double time) {
    GmIconStyles *s = owner;
    int changed = 0;
    for (uint32_t h = s->moving_head; h != NONE;) {
        Feature *f = s->slots[h]; uint32_t next = f->next;
        for (uint32_t i = 0; i < 8; ++i) if (f->moving & (1u << i)) {
            GmValue before = f->current.values[i];
            gm_value_tick(&f->current.values[i], time, minimum(i), maximum(i));
            changed |= memcmp(&before, &f->current.values[i], sizeof(before)) != 0;
        }
        moving(s, h); h = next;
    }
    if (changed) ++s->revision;
    return changed | (s->moving_head != NONE ? 2 : 0);
}
GmIconStyles *gm_icon_styles_create(GmState *source, GmValues *values, GmIconImages *images, GmClock *clock) {
    GmIconStyles *s = calloc(1, sizeof(*s));
    if (!s) return NULL;
    s->source = source; s->values = values; s->images = images; s->clock = clock; s->moving_head = NONE;
    gm_clock_register(clock, &s->member, s, flush, tick);
    gm_state_attach(source, &s->dependent, s, remove_feature);
    return s;
}
void gm_icon_styles_bind_view(GmIconStyles *s, GmState *source, GmPoints *drawing_points) {
    if (s->source != source) {
        gm_state_detach(s->source, &s->dependent);
        remove_all_features(s);
        free(s->fade.slots); s->fade.slots = NULL; s->fade.capacity = 0;
        s->fade.maximum_end = s->fade.defaults.end; ++s->fade.revision;
        s->queued = s->has_overrides = 0;
        s->source = source;
        gm_state_attach(source, &s->dependent, s, remove_feature);
        ++s->revision;
    }
    s->drawing = drawing_points;
}
static int valid_range(double start, double end) {
    return isfinite(start) && isfinite(end) && start >= 0 && end > start;
}
static GmFadeRange fade_range(double start, double end) {
    return (GmFadeRange){start, end, start * start, end * end};
}
int gm_icon_styles_set_fade(GmIconStyles *s, double start, double end, uint32_t count, const uint32_t *handles, const double *ranges) {
    if (!valid_range(start, end) && (count || start != 0 || end != 0)) return 0;
    if (!end && !s->fade.defaults.end) return 1;
    GmIconFade next = { .defaults = fade_range(start, end), .revision = s->fade.revision + 1, .maximum_end = end };
    if (count) {
        next.capacity = gm_points_capacity(gm_state_points(s->source));
        if (!handles || !ranges || count > next.capacity) return 0;
        next.slots = calloc(next.capacity, sizeof(*next.slots));
        if (!next.slots) return 0;
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t h = handles[i];
            double near = ranges[(size_t)i * 2], far = ranges[(size_t)i * 2 + 1];
            if (!gm_state_generation(s->source, h) || next.slots[h].end || !valid_range(near, far)) {
                free(next.slots); return 0;
            }
            next.slots[h] = fade_range(near, far);
            next.maximum_end = fmax(next.maximum_end, far);
        }
    }
    free(s->fade.slots); s->fade = next; ++s->revision;
    return 1;
}
const GmIconFade *gm_icon_styles_fade(const GmIconStyles *s) { return s && s->fade.defaults.end ? &s->fade : NULL; }
uint32_t gm_icon_styles_count(const GmIconStyles *s) { return gm_state_count(s->source); }
int gm_icon_styles_default(GmIconStyles *s, uint32_t image) {
    if (s->default_image == image) return 1;
    if (!gm_icon_images_reference(s->images, image, 1)) return 0;
    if (s->default_image) gm_icon_images_reference(s->images, s->default_image, -1);
    s->default_image = image; ++s->revision; return 1;
}
int gm_icon_styles_assign_images(GmIconStyles *s, uint32_t bytes, uint32_t count, const uint32_t *images) {
    if (!count) return 1;
    const uint32_t *handles = gm_state_resolve(s->source, bytes, count);
    if (!handles || !images) return 0;
    for (uint32_t i = 0; i < count; ++i)
        if (handles[i] == NONE || !gm_icon_images_get(s->images, images[i])) return 0;
    uint32_t capacity = gm_points_capacity(gm_state_points(s->source));
    if (capacity > s->static_capacity) {
        uint32_t *next = realloc(s->static_images, (size_t)capacity * sizeof(*next));
        if (!next) return 0;
        memset(next + s->static_capacity, 0, (size_t)(capacity - s->static_capacity) * sizeof(*next));
        s->static_images = next;
        s->static_capacity = capacity;
    }
    // Retain all images before publishing assignments, including duplicate IDs.
    for (uint32_t i = 0; i < count; ++i) {
        if (!gm_icon_images_reference(s->images, images[i], 1)) {
            for (uint32_t j = 0; j < i; ++j) gm_icon_images_reference(s->images, images[j], -1);
            return 0;
        }
    }
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t *slot = &s->static_images[handles[i]];
        if (*slot) gm_icon_images_reference(s->images, *slot, -1);
        *slot = images[i];
    }
    s->has_overrides = 1;
    ++s->revision;
    return 1;
}
void *gm_icon_styles_buffer(GmIconStyles *s, uint32_t count) {
    if (count > UINT32_MAX / GM_ICON_STYLE_RECORD) return NULL;
    if (count > s->input_count) {
        unsigned char *input = realloc(s->input, (size_t)count * GM_ICON_STYLE_RECORD);
        if (!input) return NULL;
        s->input = input; s->input_count = count;
    }
    return s->input;
}
static int reserve(GmIconStyles *s, uint32_t count) {
    uint32_t capacity = gm_points_capacity(gm_state_points(s->source));
    if (capacity > s->capacity) {
        Feature **slots = realloc(s->slots, (size_t)capacity * sizeof(*slots));
        if (!slots) return 0;
        memset(slots + s->capacity, 0, (capacity - s->capacity) * sizeof(*slots)); s->slots = slots;
        uint32_t *previous = realloc(s->previous_work, (size_t)capacity * sizeof(*previous));
        if (!previous) return 0;
        s->previous_work = previous; s->capacity = capacity;
    }
    if (count > s->work_count) {
        Display *work = realloc(s->work, (size_t)count * sizeof(*work));
        if (!work) return 0;
        s->work = work; s->work_count = count;
    }
    return 1;
}
static Display inherited(GmIconStyles *s) {
    Display result = {0};
    const GmValue *items = gm_values_items(s->values);
    for (uint32_t i = 1; i < 8; ++i) result.values[i] = items[layer_items[i]];
    result.values[0].current = result.values[0].target = result.values[0].previous = result.values[0].resolved = 1;
    return result;
}
int gm_icon_styles_apply(GmIconStyles *s, uint32_t bytes, uint32_t count, double time, int clear) {
    if (!count) return 0;
    // JS previously latched this immediately before entering native apply. Keep
    // invalid and allocation-failed attempts independent, including clear batches.
    s->has_overrides = 1;
    if (!clear && (!isfinite(time) || time < 0 || time < s->clock->evaluated || time < s->clock->accepted || count > s->input_count)) return -1;
    const uint32_t *handles = gm_state_resolve(s->source, bytes, count);
    if (!handles) return -1;
    for (uint32_t i = 0; i < count; ++i) if (handles[i] == NONE) return -1;
    if (clear) { for (uint32_t i = 0; i < count; ++i) clear_appearance(s, handles[i]); return 0; }
    if (!reserve(s, count)) return 1;
    memset(s->previous_work, 255, (size_t)s->capacity * sizeof(uint32_t));
    Display base = inherited(s);
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t handle = handles[i], previous = s->previous_work[handle];
        Feature *f = s->slots[handle];
        Display *d = &s->work[i];
        *d = previous != NONE ? s->work[previous] : f ? (f->pending ? *f->pending : f->current) : base;
        const unsigned char *r = s->input + (size_t)i * GM_ICON_STYLE_RECORD;
        uint32_t flags = u32(r), image = u32(r + 4);
        if (flags & ~IMAGE) return -1;
        if (flags & IMAGE) {
            if (!gm_icon_images_get(s->images, image)) return -1;
            d->mask |= IMAGE; d->image = image;
        }
        for (uint32_t j = 0; j < 8; ++j) {
            const unsigned char *item = r + 8 + j * GM_ITEM_SIZE;
            if (!gm_value_validate(item, 0, minimum(j), maximum(j))) return -1;
            if (!u32(item + GM_ITEM_FLAGS)) continue;
            if (!(d->mask & (1u << j))) d->values[j] = base.values[j];
            if (!gm_value_apply_angle(&d->values[j], item, time, 0, minimum(j), maximum(j), j == 1, 0)) return -1;
            d->mask |= 1u << j;
        }
        s->previous_work[handle] = i;
    }
    // Allocate every accepted owner before committing numeric data or references.
    int defer = s->clock->publishing || s->clock->queued;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t h = handles[i];
        if (!s->work[s->previous_work[h]].mask && !s->slots[h]) continue;
        if (!s->slots[h]) {
            s->slots[h] = calloc(1, sizeof(Feature));
            if (!s->slots[h]) return 1;
            s->slots[h]->generation = gm_state_generation(s->source, h);
            s->slots[h]->next = s->slots[h]->previous = NONE;
        }
        Feature *f = s->slots[h];
        if (defer && !f->pending) {
            f->pending = malloc(sizeof(Display));
            if (!f->pending) return 1;
            *f->pending = f->current; reference(s, f->pending, 1);
        }
    }
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t h = handles[i];
        if (s->previous_work[h] != i) continue;
        if (!s->slots[h]) continue;
        Feature *f = s->slots[h]; Display *target = defer ? f->pending : &f->current;
        reference(s, &s->work[i], 1); reference(s, target, -1); *target = s->work[i];
        if (!defer) moving(s, h);
    }
    if (defer) s->queued = s->clock->queued = 1;
    else ++s->revision;
    s->clock->accepted = time; return 0;
}
static const GmValue *effective(GmIconStyles *s, Feature *f, uint32_t index, GmValue *one) {
    if (f && (f->current.mask & (1u << index))) return &f->current.values[index];
    return index ? &gm_values_items(s->values)[layer_items[index]] : one;
}
static Feature *feature(GmIconStyles *s, uint32_t handle) {
    Feature *f = handle < s->capacity ? s->slots[handle] : NULL;
    return f && f->generation == gm_state_generation(s->source, handle) ? f : NULL;
}
static uint32_t selected_image(const GmIconStyles *s, uint32_t h, const Feature *f) {
    if (f && (f->current.mask & IMAGE)) return f->current.image;
    if (h < s->static_capacity && s->static_images[h]) return s->static_images[h];
    return s->default_image;
}
const GmIconImage *gm_icon_styles_current(GmIconStyles *s, uint32_t handle, double *output, uint32_t *mask) {
    Feature *f = feature(s, handle);
    *mask = f ? f->current.mask : 0;
    const GmValue *items = gm_values_items(s->values);
    for (uint32_t i = 0; i < 8; ++i)
        output[i] = f && (f->current.mask & (1u << i)) ? f->current.values[i].current : i ? items[layer_items[i]].current : 1;
    return gm_icon_images_get(s->images, selected_image(s, handle, f));
}
void *gm_icon_styles_query(GmIconStyles *s, uint32_t bytes, uint32_t count, double time, int explicit_time) {
    if ((explicit_time && (!isfinite(time) || time < 0)) || count > UINT32_MAX / GM_ICON_STYLE_OUTPUT) return NULL;
    const uint32_t *handles = gm_state_resolve(s->source, bytes, count);
    if (!handles) return NULL;
    if (count > s->output_count) {
        unsigned char *output = realloc(s->output, (size_t)count * GM_ICON_STYLE_OUTPUT);
        if (!output) return NULL;
        s->output = output; s->output_count = count;
    }
    GmValue one = {0}; one.current = one.target = one.previous = one.resolved = 1;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t h = handles[i]; unsigned char *out = s->output + (size_t)i * GM_ICON_STYLE_OUTPUT;
        memset(out, 0, GM_ICON_STYLE_OUTPUT);
        if (h == NONE) continue;
        Feature *f = feature(s, h);
        write_u32(out, 1); write_u32(out + 4, gm_state_generation(s->source, h));
        write_u32(out + 8, selected_image(s, h, f));
        write_u32(out + 12, (f ? f->current.mask : 0) | (h < s->static_capacity && s->static_images[h] ? IMAGE : 0));
        for (uint32_t j = 0; j < 8; ++j)
            gm_value_write(effective(s, f, j, &one), out + 16 + j * GM_VALUE_SIZE, time, explicit_time, minimum(j), maximum(j));
    }
    return s->output;
}
int gm_icon_styles_moving(GmIconStyles *s) { return s->moving_head != NONE || s->queued; }
uint32_t gm_icon_styles_revision(GmIconStyles *s) { return s->revision; }
GmPoints *gm_icon_styles_points(const GmIconStyles *s) { return s ? (s->drawing ? s->drawing : gm_state_points(s->source)) : NULL; }
GmValues *gm_icon_styles_values(const GmIconStyles *s) { return s ? s->values : NULL; }
uint32_t gm_icon_styles_default_image(const GmIconStyles *s) { return s ? s->default_image : 0; }
int gm_icon_styles_has_overrides(const GmIconStyles *s) { return s && (s->has_overrides || s->fade.defaults.end); }
void gm_icon_styles_destroy(GmIconStyles *s) {
    if (!s) return;
    gm_state_detach(s->source, &s->dependent); gm_clock_unregister(s->clock, &s->member);
    remove_all_features(s);
    free(s->fade.slots);
    if (s->default_image) gm_icon_images_reference(s->images, s->default_image, -1);
    free(s->input); free(s->output); free(s->work); free(s->previous_work); free(s->slots); free(s->static_images); free(s);
}
