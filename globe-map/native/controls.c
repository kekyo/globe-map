// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "controls.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef enum { PAIR_PENDING, PAIR_TRANSFORM, PAIR_PITCH } PairMode;

typedef struct {
    uint32_t mode;
    PairMode pair;
    int active, angle_valid, rotating;
    double twist, threshold;
    int zoom, rotate;
    double x, y, pitch_x, pitch_y, pitch;
    double center_x, center_y, radius, angle, arc;
} ControlState;

typedef struct { double time, x, y; } InputSample;
#define SAMPLE_CAPACITY 96u

struct GmControls {
    GmValues *values;
    double input[14], point[2];
    ControlState state;
    InputSample samples[SAMPLE_CAPACITY];
    uint32_t first, count;
};

static int observing;
static double work[6], memory[2];
static const double pi = 3.14159265358979323846;
static void count(uint32_t field) { if (observing) ++work[field]; }

GmControls *gm_controls_create(GmValues *values) {
    if (!gm_values_has_camera(values)) return NULL;
    GmControls *owner = calloc(1, sizeof(*owner));
    if (!owner) return NULL;
    owner->values = values;
    ++memory[0]; memory[1] += sizeof(*owner); count(5);
    return owner;
}

double *gm_controls_input(GmControls *owner) { return owner ? owner->input : NULL; }

static int position(GmControls *owner, double *x, double *y) {
    const double *p = owner->input;
    for (uint32_t i = 0; i < 12; ++i) if (!isfinite(p[i])) return 0;
    if (p[4] <= 0 || p[5] <= 0 || p[6] < 0 || p[7] < 0 || p[10] < 0 || p[11] < 0) return 0;
    count(3);
    // Preserve the CSS outer-box scaling before subtracting content insets.
    *x = ((p[0] - p[2]) * p[6]) / p[4] - p[8];
    *y = ((p[1] - p[3]) * p[7]) / p[5] - p[9];
    return isfinite(*x) && isfinite(*y);
}

const double *gm_controls_point(GmControls *owner) {
    if (!owner || !position(owner, &owner->point[0], &owner->point[1])) return NULL;
    return owner->point;
}

static int pitch_origin(GmControls *owner, ControlState *s) {
    // Pure published current matches pointerdown; queued values stay hidden.
    const unsigned char *values = gm_values_read(owner->values, 0, 0, 0);
    if (!values) return 0;
    memcpy(&s->pitch, values + 4 * sizeof(double), sizeof(double));
    s->pitch_x = s->x;
    s->pitch_y = s->y;
    return isfinite(s->pitch);
}

int gm_controls_begin(GmControls *owner, uint32_t mode) {
    if (!owner) return -1;
    count(0);
    if (!gm_values_has_camera(owner->values) || mode > 2) return -1;
    ControlState next = {0}; next.mode = mode; next.active = 1;
    if (!position(owner, &next.x, &next.y)) return -1;
    if (mode == 1) {
        if (!pitch_origin(owner, &next)) return -1;
    } else if (mode == 2) {
        next.center_x = owner->input[10] / 2; next.center_y = owner->input[11] / 2;
        next.radius = hypot(next.x - next.center_x, next.y - next.center_y);
        next.angle = atan2(next.y - next.center_y, next.x - next.center_x);
        if (!isfinite(next.radius) || !isfinite(next.angle)) return -1;
        next.angle_valid = 1;
    }
    owner->state = next;
    owner->count = 0;
    return 0;
}

// Both contacts share one measurement of the transformed canvas.
static int pair_position(GmControls *owner, ControlState *s) {
    const double *p = owner->input;
    double x, y;
    if (!position(owner, &x, &y)) return 0;
    double dx = ((p[12] - p[0]) * p[6]) / p[4];
    double dy = ((p[13] - p[1]) * p[7]) / p[5];
    s->x = x + dx / 2;
    s->y = y + dy / 2;
    s->radius = hypot(dx, dy);
    s->angle_valid = s->radius >= 48;
    s->angle = atan2(dy, dx);
    return isfinite(s->x) && isfinite(s->y) && isfinite(s->radius);
}

int gm_controls_begin_pair(GmControls *owner, int zoom, int rotate, int pitch, double threshold) {
    if (!owner || !gm_values_has_camera(owner->values) || !isfinite(threshold) || threshold < 0) return -1;
    count(0);
    ControlState next = {0};
    next.mode = 3;
    next.active = 1;
    next.zoom = zoom;
    next.rotate = rotate;
    next.threshold = threshold;
    next.pair = pitch ? PAIR_PENDING : PAIR_TRANSFORM;
    if (!pair_position(owner, &next) || (pitch && !pitch_origin(owner, &next))) return -1;
    owner->state = next;
    owner->count = 0;
    return 0;
}

static int gesture(GmControls *owner, uint32_t operation, double a, double b,
                   double x, double y, double to_x, double to_y, double time) {
    count(4);
    return gm_values_gesture(owner->values, operation, a, b, x, y, to_x, to_y, time) ? -1 : 1;
}

static double pair_rotation(const ControlState *previous, ControlState *next) {
    if (!previous->angle_valid || !next->angle_valid) {
        next->twist = 0;
        return 0;
    }
    double change = next->angle - previous->angle;
    double delta = atan2(sin(change), cos(change)) / GM_RAD;
    if (fabs(delta) < 1e-10) return 0;
    if (next->rotating) return -delta;
    // Net twist cancels small reversals. Consume the guard once without a jump.
    next->twist += delta;
    double threshold = next->threshold;
    // Rounded DOM coordinates can turn a 15 degree twist into 15.00005.
    // At the shortest tracked span, 0.001 degrees is under 0.001 CSS pixels.
    // Keep this tolerance out of both the excess and subsequent corrections.
    if (threshold > 0 && fabs(next->twist) <= threshold + .001) return 0;
    next->rotating = 1;
    return copysign(threshold, next->twist) - next->twist;
}

// Compare with the original contacts until the gesture is clear. A thumb
// can start well ahead of the other without opening or closing the pinch.
static PairMode classify_pair(const ControlState *start, const ControlState *next) {
    double x = next->x - start->x, y = next->y - start->y;
    double dx = next->radius * cos(next->angle) - start->radius * cos(start->angle);
    double dy = next->radius * sin(next->angle) - start->radius * sin(start->angle);
    double spread = fmin(8, start->radius * .08);
    if (fabs(next->radius - start->radius) > spread || fabs(dx) > spread ||
        fabs(dy) > fmin(32, start->radius * .15))
        return PAIR_TRANSFORM;
    // A fixed midpoint indicates a pinch or twist even for small steps.
    if (hypot(x, y) < 1e-10 && hypot(dx, dy) > 1e-10) return PAIR_TRANSFORM;
    // The trailing finger's travel is negative when the fingers move apart.
    double trailing = fabs(y) - fabs(dy) / 2;
    if (trailing < -2 || (fabs(x) >= 4 && fabs(y) < 2 * fabs(x))) return PAIR_TRANSFORM;
    if (fabs(y) < 6 || trailing < 4) return PAIR_PENDING;
    // Judge alignment by the shared motion. Each contact must still travel
    // farther vertically than horizontally, even if their paths differ.
    if (fabs(y) < 2 * fabs(x) ||
        fabs(y - dy / 2) <= fabs(x - dx / 2) ||
        fabs(y + dy / 2) <= fabs(x + dx / 2)) return PAIR_TRANSFORM;
    return PAIR_PITCH;
}

int gm_controls_move(GmControls *owner, double time) {
    if (!owner) return -1;
    count(1);
    if (!gm_values_has_camera(owner->values) || !isfinite(time) || time < 0) return -1;
    if (!owner->state.active) return 0;
    ControlState next = owner->state;
    double from_x = next.x, from_y = next.y;
    int status = 0, rebase = 0;
    if (next.mode == 3) {
        double span = next.radius;
        if (!pair_position(owner, &next)) return -1;
        // Honour an explicitly low twist threshold even during tilt detection.
        double bearing = next.rotate && next.pair != PAIR_PITCH ? pair_rotation(&owner->state, &next) : 0;
        if (next.pair == PAIR_PENDING)
            next.pair = bearing != 0 ? PAIR_TRANSFORM : classify_pair(&owner->state, &next);
        if (next.pair == PAIR_PENDING) return 0;
        if (next.pair == PAIR_TRANSFORM) {
            double factor = next.zoom && span > 0 && next.radius > 0 ? span / next.radius : 1;
            if (fabs(factor - 1) < 1e-12) factor = 1;
            if (factor != 1 || bearing != 0 || next.x != from_x || next.y != from_y)
                status = gesture(owner, GM_GESTURE_PAIR, factor, bearing, from_x, from_y, next.x, next.y, time);
        }
    } else if (!position(owner, &next.x, &next.y)) return -1;
    if (next.mode == 0) {
        // Even a zero-delta pan invokes the map command/publication boundary.
        status = gesture(owner, 0, next.x - from_x, next.y - from_y, from_x, from_y, 0, 0, time);
    } else if (next.mode == 1 || next.pair == PAIR_PITCH) {
        if (next.y != from_y) {
            // Use the fixed drag baseline, not the previously clamped angle.
            // Tilt and anchor translation share one command on the initial X line.
            double target = next.pitch + (next.pitch_y - next.y) * .25, current;
            // Timed read uses published items and their effective pitch constraint,
            // whereas gesture itself correctly merges any pending numeric command.
            const unsigned char *values = gm_values_read(owner->values, time, 1, 0);
            if (!values) return -1;
            memcpy(&current, values + 4 * sizeof(double), sizeof(double));
            status = gesture(owner, 6, 0, target - current, next.pitch_x, from_y, next.pitch_x, next.y, time);
        }
    } else if (next.mode == 2 && next.radius >= 8) {
        double x = next.x - next.center_x, y = next.y - next.center_y;
        if (!isfinite(x) || !isfinite(y)) return -1;
        if (hypot(x, y) < 8) { next.angle_valid = 0; rebase = 1; }
        else {
            double angle = atan2(y, x), previous = next.angle;
            int valid = next.angle_valid;
            next.angle = angle; next.angle_valid = 1;
            if (valid) {
                // Sparse pointer events can straddle the center without landing in it.
                double fx = from_x - next.center_x, fy = from_y - next.center_y;
                double dx = x - fx, dy = y - fy, length = dx * dx + dy * dy;
                double numerator = -(fx * dx + fy * dy);
                if (!isfinite(length) || !isfinite(numerator)) return -1;
                double t = length == 0 ? 0 : fmax(0, fmin(1, numerator / length));
                if (hypot(fx + t * dx, fy + t * dy) >= 8) {
                    double delta = atan2(sin(angle - previous), cos(angle - previous));
                    if (fabs(delta) >= 1e-12) {
                        // The pointer supplies the heading change. Keep the ground
                        // beneath the viewport center fixed, including when tilted.
                        status = gesture(owner, 6, -delta / GM_RAD, 0, next.center_x, next.center_y, next.center_x, next.center_y, time);
                        next.arc += next.radius * delta;
                    }
                } else rebase = 1;
            } else rebase = 1;
        }
    }
    if (status < 0) return status;
    if (rebase) owner->count = 0;
    // Publish all controller state before JS notification can cancel/reenter.
    owner->state = next;
    return status;
}

int gm_controls_wheel(GmControls *owner, double delta, uint32_t delta_mode,
                      int altitude_only, double time) {
    if (!owner) return -1;
    count(2);
    if (!gm_values_has_camera(owner->values) || !isfinite(delta) || !isfinite(time) || time < 0) return -1;
    double height = owner->input[11];
    if (delta_mode == 2 && (!isfinite(height) || height < 0)) return -1;
    double pixels = delta * (delta_mode == 1 ? 16 : delta_mode == 2 ? height : 1);
    double factor = exp(fmax(-20, fmin(20, pixels * .0015))), x = 0, y = 0;
    // Ctrl-wheel does not depend on pointer coordinates, even for synthetic input.
    if (!altitude_only && !position(owner, &x, &y)) return -1;
    return gesture(owner, GM_GESTURE_ANIMATE | (altitude_only ? 4u : 3u), factor, 0, x, y, 0, 0, time);
}

static InputSample *sample_at(GmControls *owner, uint32_t index) {
    return &owner->samples[(owner->first + index) % SAMPLE_CAPACITY];
}

void gm_controls_sample(GmControls *owner, double stamp) {
    if (!owner || !owner->state.active || owner->state.mode == 1 || owner->state.mode == 3 || !isfinite(stamp)) return;
    const ControlState *s = &owner->state;
    if (s->mode == 2 && (s->radius < 8 || !s->angle_valid)) return;
    InputSample next = {stamp, s->mode == 2 ? s->arc : s->x, s->mode == 2 ? 0 : s->y};
    if (owner->count) {
        InputSample last = *sample_at(owner, owner->count - 1);
        if (stamp < last.time || stamp - last.time > 45) owner->count = 0;
        else if (stamp == last.time) {
            // Quantized device clocks can report several coordinates at one instant.
            *sample_at(owner, owner->count - 1) = next;
            return;
        } else if (next.x == last.x && next.y == last.y) return;
        else if (owner->count >= 2) {
            InputSample prior = *sample_at(owner, owner->count - 2);
            if ((next.x-last.x)*(last.x-prior.x) + (next.y-last.y)*(last.y-prior.y) < 0) {
                *sample_at(owner, 0) = last; owner->count = 1;
            }
        }
    }
    while (owner->count && (owner->count == SAMPLE_CAPACITY || stamp - sample_at(owner, 0)->time > 100)) {
        owner->first = (owner->first + 1) % SAMPLE_CAPACITY;
        --owner->count;
    }
    *sample_at(owner, owner->count++) = next;
}

int gm_controls_end(GmControls *owner, double stamp, double time) {
    if (!owner) return -1;
    const ControlState s = owner->state;
    uint32_t n = owner->count;
    owner->state.active = 0; owner->count = 0;
    if (!s.active || s.mode == 1 || n < 3 || !isfinite(stamp)) return 0;
    // A release away from the last observed move leaves its direction and speed unknown.
    double x, y;
    if (!position(owner, &x, &y) || hypot(x - s.x, y - s.y) > 2) return 0;
    const InputSample first = *sample_at(owner, 0), last = *sample_at(owner, n - 1);
    double span = last.time - first.time;
    if (stamp < last.time || stamp - last.time > 40 || span < 20) return 0;

    // Least-squares velocity uses device time even if every sample was delivered in one handler.
    double mean = 0;
    for (uint32_t i = 0; i < n; ++i) mean += sample_at(owner, i)->time - first.time;
    mean /= n;
    double xx = 0, xy = 0, tt = 0;
    for (uint32_t i = 0; i < n; ++i) {
        const InputSample p = *sample_at(owner, i);
        double dt = p.time - first.time - mean;
        tt += dt * dt; xx += dt * (p.x - first.x); xy += dt * (p.y - first.y);
    }
    if (tt <= 0) return 0;
    double vx = xx / tt, vy = xy / tt, speed = hypot(vx, vy);
    double distance = hypot(last.x - first.x, last.y - first.y);
    if (distance < 4 || !isfinite(speed) || speed < 0.12) return 0;
    double cap = fmin(1.25 * distance, s.mode == 2 ? s.radius * pi / 4 : 240);
    double duration = fmin(400, fmin(speed / 0.005, 2 * cap / speed));
    double dx = vx * duration / 2, dy = vy * duration / 2;
    int result = s.mode == 2
        ? gm_values_fling(owner->values, 1, -dx / s.radius / GM_RAD, 0, s.center_x, s.center_y, duration, time)
        : gm_values_fling(owner->values, 0, dx, dy, s.x, s.y, duration, time);
    return result ? -1 : 1;
}

void gm_controls_cancel(GmControls *owner) { if (owner) memset(&owner->state, 0, sizeof(owner->state)); }
void gm_controls_destroy(GmControls *owner) {
    if (!owner) return;
    --memory[0]; memory[1] -= sizeof(*owner); free(owner);
}
const double *gm_controls_observe(int enabled) { if (enabled >= 0) observing = enabled != 0; return work; }
const double *gm_controls_memory(void) { return memory; }
