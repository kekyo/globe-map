// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "values.h"
#include "interpolation.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static const GmValue unit_scale = {.current=1, .target=1, .previous=1, .resolved=1, .from=1};

uint32_t gm_extrusion_scale_size(void) { return sizeof(GmValue); }

double gm_extrusion_scale_plan(GmValue *next, const GmValue *previous, const unsigned char *command, double time) {
    if (!next || !command || !isfinite(time) || time < 0 || !gm_value_validate(command, 0, 0, DBL_MAX)) return -1;
    *next = previous ? *previous : unit_scale;
    if (!gm_value_apply(next, command, time, 0, 0, DBL_MAX)) return -1;
    return next->start + next->duration;
}

double gm_extrusion_scale_at(const GmValue *value, double time, unsigned char *state) {
    if (!value) value = &unit_scale;
    if (state) {
        gm_value_write(value, state, time, 1, 0, DBL_MAX);
        double current;
        memcpy(&current, state + GM_VALUE_CURRENT, sizeof(current));
        return current;
    }
    return gm_value_evaluate(value, time, 0, DBL_MAX);
}

// The same ground solve is used at every sampled time, including pure queries.
typedef struct {
    uint32_t mask, operation;
    int fling;
    double start, duration, from[5], a, b, x, y, to_x, to_y;
} CameraPath;

struct GmValues {
    GmClockMember member;
    GmClock *clock;
    GmCamera *camera;
    int smooth_commands;
    double camera_duration;
    CameraPath motion, pending_motion, work_motion;
    uint32_t *kinds, *paths, *work_paths, *pending_paths;
    uint32_t count, moving;
    GmValue *items, *working, *pending;
    int queued, dirty;
    double *minimum, *maximum;
    unsigned char *input, *output;
};

static uint32_t u32(const unsigned char *p) { uint32_t n; memcpy(&n, p, 4); return n; }
static void constrain_pitch(GmValue *items) {
    items[4].current = fmin(items[4].current, gm_camera_pitch_limit(items[2].current));
}
static void refresh_camera(GmValues *v) {
    if (v->camera) constrain_pitch(v->items);
    if (v->camera) gm_camera_update(v->camera, v->items[0].current, v->items[1].current, v->items[2].current, v->items[3].current, v->items[4].current,
        v->camera->viewport[0], v->camera->viewport[1], v->camera->fov);
}

static double camera_progress(const CameraPath *p, double time) {
    const GmInterpolation ease = {.curve = 3, .easing_mode = 2};
    return gm_interpolation_weight(&ease, (time - p->start) / p->duration);
}

static void camera_path_at(const GmValues *v, const CameraPath *p, double weight, double current[5]) {
    GmCamera camera = *v->camera;
    for (uint32_t i = 0; i < 5; ++i) if (p->mask & (1u << i)) current[i] = p->from[i];
    if (weight <= 0) return;
    gm_camera_update(&camera, current[0], current[1], current[2], current[3], current[4],
        camera.viewport[0], camera.viewport[1], camera.fov);
    if (p->operation == 0) gm_camera_pan(&camera, p->a * weight, p->b * weight, p->x, p->y);
    else if (p->operation == 1) {
        double altitude = weight >= 1 ? p->a : exp(log(p->from[2]) + (log(p->a) - log(p->from[2])) * weight);
        gm_camera_zoom(&camera, altitude, p->x, p->y, v->maximum[1]);
    } else {
        double x = p->x + (p->to_x - p->x) * weight, y = p->y + (p->to_y - p->y) * weight;
        gm_camera_orient(&camera, current[3] + p->a * weight, current[4] + p->b * weight, p->x, p->y, x, y);
    }
    for (uint32_t i = 0; i < 5; ++i) if (p->mask & (1u << i))
        current[i] = fmax(v->minimum[i], fmin(v->maximum[i], camera.result[i]));
}

static void advance_path(GmValues *v, CameraPath *p, GmValue *items, double time) {
    if (!p->mask) return;
    double current[5];
    for (uint32_t i = 0; i < 5; ++i) current[i] = items[i].current;
    int finished = time >= p->start + p->duration;
    camera_path_at(v, p, finished ? 1 : camera_progress(p, time), current);
    for (uint32_t i = 0; i < 5; ++i) if (p->mask & (1u << i)) {
        items[i].current = current[i];
        if (finished) { items[i].resolved = current[i]; items[i].duration = 0; }
    }
    if (finished) p->mask = 0;
}

static void prepare_command(GmValues *v, double time) {
    memcpy(v->working, v->queued ? v->pending : v->items, v->count * sizeof(GmValue));
    memcpy(v->work_paths, v->queued ? v->pending_paths : v->paths, v->count * sizeof(uint32_t));
    v->work_motion = v->queued ? v->pending_motion : v->motion;
    if (!v->camera) return;
    for (uint32_t i = 0; i < 5; ++i) if (!(v->work_motion.mask & (1u << i)))
        gm_value_tick(&v->working[i], time, v->minimum[i], v->maximum[i]);
    advance_path(v, &v->work_motion, v->working, time);
    constrain_pitch(v->working);
}

// A coupled gesture owns its affected coordinates as a group. Detach that group
// at the evaluated location before a replacement writes any member.
static void interrupt_path(GmValues *v, uint32_t mask) {
    if (!(v->work_motion.mask & mask)) return;
    for (uint32_t i = 0; i < 5; ++i) if (v->work_motion.mask & (1u << i)) {
        GmValue *item = &v->working[i];
        item->duration = 0;
        item->from = item->resolved = item->target = item->current;
    }
    v->work_motion.mask = 0;
}

static int flush(void *owner) {
    GmValues *v = owner;
    if (!v->queued) return 1;
    v->motion = v->pending_motion;
    memcpy(v->items, v->pending, v->count * sizeof(GmValue));
    memcpy(v->paths, v->pending_paths, v->count * sizeof(uint32_t));
    v->moving = 0;
    for (uint32_t i = 0; i < v->count; ++i) if (v->items[i].duration > 0) v->moving |= 1u << i;
    v->queued = 0;
    v->dirty = 1;
    return 1;
}

static int tick(void *owner, double time) { return gm_values_tick(owner, time); }

GmValues *gm_values_create(uint32_t count, GmClock *clock) {
    if (!clock || !count || count > 32) return NULL;
    GmValues *v = calloc(1, sizeof(*v));
    if (!v) return NULL;
    v->count = count; v->clock = clock;
    v->items = calloc(count, sizeof(GmValue)); v->working = calloc(count, sizeof(GmValue));
    v->pending = calloc(count, sizeof(GmValue));
    v->kinds = calloc(count, sizeof(uint32_t)); v->paths = calloc(count, sizeof(uint32_t));
    v->work_paths = calloc(count, sizeof(uint32_t)); v->pending_paths = calloc(count, sizeof(uint32_t));
    v->minimum = calloc(count, sizeof(double)); v->maximum = calloc(count, sizeof(double));
    v->input = calloc(count, GM_GROUP_ITEM_SIZE); v->output = calloc(count, GM_VALUE_SIZE);
    if (!v->kinds || !v->paths || !v->work_paths || !v->pending_paths || !v->items || !v->working || !v->pending || !v->minimum || !v->maximum || !v->input || !v->output) {
        gm_values_destroy(v); return NULL;
    }
    gm_clock_register(clock, &v->member, v, flush, tick);
    return v;
}

void *gm_values_buffer(GmValues *v) { return v->input; }
const GmValue *gm_values_items(GmValues *v) { return v->items; }
const int *gm_values_result(GmValues *v) { return &v->member.result; }

int gm_values_has_camera(const GmValues *v) { return v && v->count == 5 && v->camera; }
void gm_values_camera(GmValues *v, GmCamera *camera) { if (v->count == 5) { v->camera = camera; refresh_camera(v); } }
void gm_values_camera_motion(GmValues *v, double duration) {
    if (gm_values_has_camera(v) && isfinite(duration) && duration >= 0) { v->smooth_commands = 1; v->camera_duration = duration; }
}
uint32_t gm_values_path(GmValues *v, uint32_t index) { return index < v->count ? v->paths[index] : 0; }

static void accept(GmValues *v, double time, int initial) {
    if (!initial && (v->clock->publishing || v->clock->queued)) {
        v->pending_motion = v->work_motion;
        memcpy(v->pending, v->working, v->count * sizeof(GmValue));
        memcpy(v->pending_paths, v->work_paths, v->count * sizeof(uint32_t));
        v->queued = v->clock->queued = 1;
    } else {
        v->motion = v->work_motion;
        memcpy(v->items, v->working, v->count * sizeof(GmValue));
        memcpy(v->paths, v->work_paths, v->count * sizeof(uint32_t));
        v->moving = 0;
        for (uint32_t i = 0; i < v->count; ++i) if (v->items[i].duration > 0) v->moving |= 1u << i;
        refresh_camera(v);
    }
    if (!initial) v->clock->accepted = time;
}

int gm_values_apply(GmValues *v, double time, int initial) {
    if (!isfinite(time) || time < 0 || (!initial && (time < v->clock->evaluated || time < v->clock->accepted))) return -1;
    prepare_command(v, time);
    if (v->work_motion.mask) for (uint32_t i = 0; i < v->count; ++i) {
        const unsigned char *input = v->input + i * GM_GROUP_ITEM_SIZE;
        if (u32(input + GM_GROUP_ITEM + GM_ITEM_FLAGS) || u32(input + GM_GROUP_PATH)) interrupt_path(v, 1u << i);
    }
    for (uint32_t i = 0; i < v->count; ++i) {
        const unsigned char *input = v->input + i * GM_GROUP_ITEM_SIZE;
        double minimum = v->minimum[i], maximum = v->maximum[i];
        if (initial) { memcpy(&minimum, input, 8); memcpy(&maximum, input + 8, 8); }
        uint32_t kind = initial ? u32(input + GM_GROUP_KIND) : v->kinds[i], path = u32(input + GM_GROUP_PATH);
        if (kind > 3 || path > 2 || (path && !(kind & 2))) return -1;
        uint32_t old_path = v->work_paths[i];
        if (path) v->work_paths[i] = path;
        else if (initial && (kind & 2)) v->work_paths[i] = 1;
        unsigned char command[GM_ITEM_SIZE]; memcpy(command, input + GM_GROUP_ITEM, GM_ITEM_SIZE);
        if ((kind & 1) && (u32(command + GM_ITEM_FLAGS) & GM_ITEM_HAS_VALUE)) {
            double value; memcpy(&value, command + GM_ITEM_VALUE, 8);
            if (isfinite(value)) { value = fmax(minimum, fmin(maximum, value)); memcpy(command + GM_ITEM_VALUE, &value, 8); }
        }
        if (!isfinite(minimum) || !isfinite(maximum) || minimum > maximum ||
            !gm_value_validate(command, initial, minimum, maximum) ||
            !gm_value_apply_angle(&v->working[i], command, time, initial, minimum,
                v->camera && i == 4 ? fmin(maximum, gm_camera_pitch_limit(v->working[2].current)) : maximum,
                v->work_paths[i] == 1, path && path != old_path)) return -1;
    }
    if (initial) for (uint32_t i = 0; i < v->count; ++i) {
        memcpy(&v->minimum[i], v->input + i * GM_GROUP_ITEM_SIZE, 8);
        memcpy(&v->maximum[i], v->input + i * GM_GROUP_ITEM_SIZE + 8, 8);
        v->kinds[i] = u32(v->input + i * GM_GROUP_ITEM_SIZE + GM_GROUP_KIND);
    }
    accept(v, time, initial);
    return 0;
}

static int apply_gesture(GmValues *v, uint32_t operation, double a, double b, double x, double y,
                      double to_x, double to_y, double time, double release_duration) {
    int animate = v->smooth_commands && (operation & GM_GESTURE_ANIMATE);
    operation &= ~GM_GESTURE_ANIMATE;
    if (!v->camera || v->count != 5 || operation > GM_GESTURE_PAIR ||
        (operation == GM_GESTURE_PAIR && (animate || a <= 0)) ||
        ((operation == 3 || operation == 4) && a <= 0) || !isfinite(a) || !isfinite(b) || !isfinite(x) || !isfinite(y) || !isfinite(to_x) || !isfinite(to_y) ||
        !isfinite(time) || time < 0 || time < v->clock->evaluated || time < v->clock->accepted) return -1;
    prepare_command(v, time);
    if (v->work_motion.fling) interrupt_path(v, UINT32_MAX);
    GmCamera camera = *v->camera;
    gm_camera_update(&camera, v->working[0].current, v->working[1].current, v->working[2].current, v->working[3].current, v->working[4].current,
        camera.viewport[0], camera.viewport[1], camera.fov);
    if (animate && (operation == 2 || operation == 4 || operation == 5)) {
        uint32_t axis = operation == 2 ? 3u : operation == 4 ? 2u : 4u;
        GmValue *item = &v->working[axis];
        double base = item->duration ? item->target : camera.view[axis];
        if (axis == 3 && item->duration && item->configuration.mode == 1) base = item->resolved;
        double target = operation == 4 ? base * a : base + a;
        if (!isfinite(target)) return -1;
        target = fmax(v->minimum[axis], fmin(v->maximum[axis], target));
        interrupt_path(v, 1u << axis);
        if (!gm_value_apply_numeric(item, GM_ITEM_HAS_VALUE, target, NULL, time, 0,
                v->minimum[axis], v->maximum[axis], 0, 0)) return -1;
        accept(v, time, 0);
        return 0;
    }
    if (animate && operation == 3) {
        a *= v->working[2].duration ? v->working[2].target : camera.view[2];
        if (!isfinite(a)) return -1;
        operation = 1;
    }
    if (animate && operation == 0 && v->work_motion.mask && v->work_motion.operation == 0) {
        double remaining = 1 - camera_progress(&v->work_motion, time);
        a += remaining * v->work_motion.a; b += remaining * v->work_motion.b;
        if (a == 0 && b == 0) { interrupt_path(v, 3); accept(v, time, 0); return 0; }
    }
    if (animate && operation == 6 && v->work_motion.mask && v->work_motion.operation == 6) {
        if (v->work_motion.mask & 8u) a += v->working[3].resolved - camera.view[3];
        if (v->work_motion.mask & 16u) b += v->working[4].resolved - camera.view[4];
        if (a == 0 && b == 0 && x == to_x && y == to_y) {
            interrupt_path(v, UINT32_MAX); accept(v, time, 0); return 0;
        }
    }
    uint32_t mask;
    if (operation == 0) { if (a == 0 && b == 0) return 0; gm_camera_pan(&camera, a, b, x, y); mask = 3; }
    else if (operation == 1 || operation == 3 || operation == 4) {
        double altitude = operation >= 3 ? camera.view[2] * a : a;
        if (!isfinite(altitude)) return -1;
        altitude = fmax(v->minimum[2], fmin(v->maximum[2], altitude));
        mask = 4;
        if (operation == 4) camera.result[2] = altitude;
        else {
            if (altitude == camera.view[2]) {
                if (animate && v->work_motion.mask) { interrupt_path(v, 4); accept(v, time, 0); }
                return 0;
            }
            gm_camera_zoom(&camera, altitude, x, y, v->maximum[1]);
            for (uint32_t i = 0; i < 2; ++i) if (camera.result[i] != camera.view[i]) mask |= 1u << i;
        }
    }
    else if (operation == GM_GESTURE_PAIR) {
        double altitude = camera.view[2] * a, bearing = camera.view[3] + b;
        if (!isfinite(altitude) || !isfinite(bearing)) return -1;
        altitude = fmax(v->minimum[2], fmin(v->maximum[2], altitude));
        if (x == to_x && y == to_y && b == 0)
            gm_camera_zoom(&camera, altitude, x, y, v->maximum[1]);
        else gm_camera_transform(&camera, altitude, bearing, camera.view[4], x, y, to_x, to_y);
        // An in-flight API command must not keep moving the anchor under the fingers.
        mask = 31u;
    }
    else if (operation == 2) { camera.result[3] = camera.view[3] + a; mask = 8; }
    else if (operation == 5) { camera.result[4] = camera.view[4] + a; mask = 16; }
    else {
        if (a == 0 && b == 0 && x == to_x && y == to_y) return 0;
        double bearing = camera.view[3] + a, pitch = camera.view[4] + b;
        if (!isfinite(bearing) || !isfinite(pitch)) return -1;
        gm_camera_orient(&camera, bearing, pitch, x, y, to_x, to_y);
        mask = (a != 0 ? 8u : 0u) | (b != 0 ? 16u : 0u);
        for (uint32_t i = 0; i < 2; ++i) if (camera.result[i] != camera.view[i]) mask |= 1u << i;
    }
    // Terrain drag solves its anchor at the effective eye height. Commit that
    // height as part of the gesture, even if the original requested value was
    // below the ground; replaying it at lower terrain would move the anchor.
    if (camera.terrain && (operation == 0 || operation == 6) && camera.result[2] != v->working[2].current)
        mask |= 4;
    double duration = release_duration > 0 ? release_duration : animate ? v->camera_duration : 0;
    if (duration > 0 && operation == 1) duration = v->working[2].configuration.duration;
    interrupt_path(v, duration > 0 ? UINT32_MAX : mask);
    if (duration > 0) {
        CameraPath path = {.mask=mask,.operation=operation,.fling=release_duration > 0,.start=time,.duration=duration,.a=a,.b=b,.x=x,.y=y,.to_x=to_x,.to_y=to_y};
        if (!isfinite(time + duration)) return -1;
        memcpy(path.from, camera.view, sizeof(path.from));
        if (operation == 1) path.a = fmax(v->minimum[2], fmin(v->maximum[2], a));
        for (uint32_t i = 0; i < 5; ++i) if (mask & (1u << i)) {
            GmValue *item = &v->working[i];
            if (!isfinite(camera.result[i])) return -1;
            item->previous = item->target;
            item->target = item->resolved = fmax(v->minimum[i], fmin(v->maximum[i], camera.result[i]));
            item->from = item->current;
            item->start = time;
            item->duration = duration;
        }
        v->work_motion = path;
        accept(v, time, 0);
        return 0;
    }
    for (uint32_t i = 0; i < 5; ++i) if (mask & (1u << i)) {
        unsigned char command[GM_ITEM_SIZE] = {0};
        uint32_t flags = GM_ITEM_HAS_VALUE | GM_ITEM_CLEAR; memcpy(command + GM_ITEM_FLAGS, &flags, 4);
        double value = camera.result[i];
        if (!isfinite(value)) return -1;
        value = fmax(v->minimum[i], fmin(v->maximum[i], value)); memcpy(command + GM_ITEM_VALUE, &value, 8);
        GmInterpolation saved = v->working[i].configuration;
        if (!gm_value_apply(&v->working[i], command, time, 0, v->minimum[i], v->maximum[i])) return -1;
        if (v->smooth_commands) v->working[i].configuration = saved;
    }
    accept(v, time, 0);
    return 0;
}

int gm_values_gesture(GmValues *v, uint32_t operation, double a, double b, double x, double y, double to_x, double to_y, double time) {
    return apply_gesture(v, operation, a, b, x, y, to_x, to_y, time, 0);
}

double gm_values_input_time(const GmValues *v, double now) {
    return fmax(now, fmax(v->clock->accepted, v->clock->evaluated));
}

int gm_values_fling(GmValues *v, int rotate, double a, double b, double x, double y,
                    double duration, double time) {
    return apply_gesture(v, rotate ? 6u : 0u, a, b, x, y, x, y, time, duration);
}

int gm_values_stop_fling(GmValues *v, double time) {
    const CameraPath *p = v->queued ? &v->pending_motion : &v->motion;
    if (!p->mask || !p->fling) return 0;
    if (!isfinite(time) || time < v->clock->accepted || time < v->clock->evaluated) return -1;
    prepare_command(v, time);
    interrupt_path(v, UINT32_MAX);
    accept(v, time, 0);
    return 1;
}

int gm_values_tick(GmValues *v, double time) {
    uint32_t active = v->moving & ~v->motion.mask;
    int changed = v->dirty;
    v->dirty = 0;
    for (uint32_t i = 0; active; ++i, active >>= 1) {
        if (!(active & 1)) continue;
        GmValue before = v->items[i];
        gm_value_tick(&v->items[i], time, v->minimum[i], v->maximum[i]);
        changed |= memcmp(&before, &v->items[i], sizeof(GmValue)) != 0;
        if (!v->items[i].duration) v->moving &= ~(1u << i);
    }
    if (v->motion.mask) {
        uint32_t mask = v->motion.mask;
        advance_path(v, &v->motion, v->items, time);
        if (!v->motion.mask) v->moving &= ~mask;
        changed = 1;
    }
    if (changed) refresh_camera(v);
    return changed | (v->moving ? 2 : 0);
}

int gm_values_moving(GmValues *v) { return v->moving != 0; }

void *gm_values_read(GmValues *v, double time, int explicit_time, int detailed) {
    if (explicit_time && (!isfinite(time) || time < 0)) return NULL;
    double view[5] = {0};
    if (v->camera) {
        for (uint32_t i = 0; i < 5; ++i)
            view[i] = explicit_time && !(v->motion.mask & (1u << i)) ? gm_value_evaluate(&v->items[i], time, v->minimum[i], v->maximum[i]) : v->items[i].current;
        if (explicit_time && v->motion.mask) camera_path_at(v, &v->motion, camera_progress(&v->motion, time), view);
        view[2] = gm_camera_constrain_altitude(v->camera, view[0], view[1], view[2]);
    }
    for (uint32_t i = 0; i < v->count; ++i) {
        double maximum = v->maximum[i];
        if (v->camera && i == 4) {
            maximum = fmin(maximum, gm_camera_pitch_limit(view[2]));
        }
        double current = v->camera ? view[i] : explicit_time ? gm_value_evaluate(&v->items[i], time, v->minimum[i], maximum) : v->items[i].current;
        if (v->camera && i == 4) current = fmin(current, maximum);
        // Collision changes the effective camera, not its requested target or
        // interpolation interval. Pure timed queries use the same constraint.
        if (detailed) {
            gm_value_write(&v->items[i], v->output + i * GM_VALUE_SIZE, time, explicit_time, v->minimum[i], maximum);
            memcpy(v->output + i * GM_VALUE_SIZE + GM_VALUE_CURRENT, &current, 8);
        } else {
            memcpy(v->output + i * 8, &current, 8);
        }
    }
    return v->output;
}

void gm_values_destroy(GmValues *v) {
    if (!v) return;
    gm_clock_unregister(v->clock, &v->member);
    free(v->kinds); free(v->paths); free(v->work_paths); free(v->pending_paths);
    free(v->items); free(v->working); free(v->pending); free(v->minimum); free(v->maximum);
    free(v->input); free(v->output); free(v);
}
