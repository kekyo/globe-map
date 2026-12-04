// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "great-circle.h"
#include "core.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <string.h>

#define PI 3.14159265358979323846
#define DEGENERATE (8 * DBL_EPSILON)

static uint32_t u32(const unsigned char *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static double f64(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void cross(const double *a, const double *b, double *out) {
    out[0] = a[1] * b[2] - a[2] * b[1];
    out[1] = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
}
static double length(const double *v) { return hypot(hypot(v[0], v[1]), v[2]); }
static void unit(double *v) { double size = length(v); for (int i = 0; i < 3; ++i) v[i] /= size; }

// Only degenerate endpoints use a preferred direction. Near antipodes retain
// their cross product so the arc still reaches both supplied endpoints.
static double arc(const double *a, const double *b, const double *preferred, double *axis) {
    cross(a, b, axis);
    double size = length(axis), dot = gm_dot(a, b);
    if (size > DEGENERATE) { unit(axis); return atan2(size, dot); }
    double projection = gm_dot(preferred, a);
    for (int i = 0; i < 3; ++i) axis[i] = preferred[i] - a[i] * projection;
    if (length(axis) <= DEGENERATE) {
        // Ties within the degeneracy tolerance prefer X, then Y, then Z.
        // Ignore sin(pi) roundoff at poles; (1,0,0) selects Y and travels east.
        int least = 0;
        if (fabs(a[1]) < fabs(a[least]) - DEGENERATE) least = 1;
        if (fabs(a[2]) < fabs(a[least]) - DEGENERATE) least = 2;
        double basis[3] = {0}; basis[least] = 1;
        cross(a, basis, axis);
    }
    unit(axis);
    return dot < 0 ? PI : 0;
}

static void rotate(const double *a, const double *axis, double angle, double *out) {
    double tangent[3]; cross(axis, a, tangent);
    double phase = fmod(angle, 2 * PI), cosine = cos(phase), sine = sin(phase), along = gm_dot(axis, a) * (1 - cosine);
    for (int i = 0; i < 3; ++i) out[i] = a[i] * cosine + tangent[i] * sine + axis[i] * along;
    unit(out);
}

static void position(const GmGreatCircle *g, double phase, const double *n, double *out) {
    out[1] = atan2(n[2], hypot(n[0], n[1])) / GM_RAD;
    if (fabs(g->axis[2]) <= DEGENERATE) {
        // On a meridian, longitude changes at poles. At the pole itself inherit
        // the incoming longitude. Count crossings from the stored start only.
        double tangent[3]; cross(g->axis, g->normal, tangent);
        double lng = gm_wrap(g->longitude) * GM_RAD;
        double a = g->normal[0] * cos(lng) + g->normal[1] * sin(lng);
        double b = tangent[0] * cos(lng) + tangent[1] * sin(lng);
        double first = atan2(b, a) + PI / 2;
        double crossings = (phase - first) / PI;
        double nearest = round(crossings);
        if (fabs(crossings - nearest) <= DEGENERATE * 4) crossings = nearest;
        out[0] = g->longitude + 180 * ceil(crossings);
    } else {
        // A half-turn always winds longitude by ±180 degrees. Decomposing the
        // rotation avoids using a prior rendered longitude to unwrap atan2.
        double turns = floor(phase / PI), remainder = phase - turns * PI;
        double partial[3]; rotate(g->normal, g->axis, remainder, partial);
        double delta = gm_wrap(atan2(partial[1], partial[0]) / GM_RAD - gm_wrap(g->longitude));
        double direction = g->axis[2] > 0 ? 1 : -1;
        if (delta * direction < -1e-10) delta += direction * 360;
        out[0] = g->longitude + direction * turns * 180 + delta;
    }
}

void gm_great_circle_evaluate(const GmGreatCircle *g, double time, double *out) {
    if (g->duration <= 0) { memcpy(out, g->current, 16); return; }
    gm_interpolation_count();
    // Keep endpoint selection consistent with interval completion in tick.
    if (time >= g->start + g->duration) { memcpy(out, g->resolved, 16); return; }
    double progress = (time - g->start) / g->duration;
    if (progress <= 0) { memcpy(out, g->from, 16); return; }
    double w = gm_interpolation_weight(&g->configuration, progress), phase = g->angle * w, n[3];
    if (g->angle < 1e-8 && w >= 0 && w <= 1) {
        for (int i = 0; i < 3; ++i) n[i] = g->normal[i] * (1 - w) + g->end[i] * w;
        unit(n);
    } else rotate(g->normal, g->axis, phase, n);
    position(g, phase, n, out);
}

void gm_great_circle_tick(GmGreatCircle *g, double time) {
    gm_great_circle_evaluate(g, time, g->current);
    if (time >= g->start + g->duration) g->duration = 0;
}

static void direction(const GmGreatCircle *g, double time, double *axis) {
    memcpy(axis, g->axis, 24);
    if (g->duration > 0) {
        double t = fmax(0, fmin(1, (time - g->start) / g->duration));
        // Evaluate the retained curve around the command time, never the last
        // rendered sample. At a stationary extremum the stored orientation wins.
        double change = gm_interpolation_weight(&g->configuration, fmin(1, t + 1e-7)) -
            gm_interpolation_weight(&g->configuration, fmax(0, t - 1e-7));
        if (change < 0) for (int i = 0; i < 3; ++i) axis[i] = -axis[i];
    }
}

int gm_great_circle_apply(GmGreatCircle *g, const unsigned char *p, double time, int initial) {
    uint32_t flags = u32(p + GM_ITEM_FLAGS);
    if (!flags) return 1;
    double preferred[3]; direction(g, time, preferred);
    if (!initial) gm_great_circle_tick(g, time);
    if (flags & GM_ITEM_SET) g->configuration = gm_interpolation_read(p);
    if ((flags & GM_ITEM_CLEAR) || g->configuration.duration == 0) memset(&g->configuration, 0, sizeof(g->configuration));
    if (flags & GM_ITEM_HAS_VALUE) {
        memcpy(g->previous, g->target, 16);
        g->target[0] = f64(p + GM_ITEM_VALUE); g->target[1] = f64(p + GM_ITEM_SIZE);
        if (initial) memcpy(g->previous, g->target, 16);
    }
    g->enabled = 1; g->start = time; g->duration = initial ? 0 : g->configuration.duration;
    if (!g->duration) {
        memcpy(g->current, g->target, 16); memcpy(g->resolved, g->target, 16); memcpy(g->from, g->target, 16);
        g->angle = 0; memset(g->axis, 0, sizeof(g->axis));
        return 1;
    }
    memcpy(g->from, g->current, 16);
    gm_normal(g->from[0], g->from[1], g->normal);
    gm_normal(g->target[0], g->target[1], g->end);
    if (g->configuration.mode == 2) {
        double previous[3], prediction_axis[3], target[3];
        gm_normal(g->previous[0], g->previous[1], previous);
        memcpy(target, g->end, 24);
        double prediction = arc(previous, target, preferred, prediction_axis);
        rotate(target, prediction_axis, prediction, g->end);
        g->angle = arc(g->normal, g->end, prediction_axis, g->axis);
        if (prediction > 0 && gm_dot(g->axis, prediction_axis) < 0) {
            for (int i = 0; i < 3; ++i) g->axis[i] = -g->axis[i];
            g->angle = 2 * PI - g->angle;
        } else if (prediction > 0 && g->angle == 0 && gm_dot(g->normal, target) < 1 - DEGENERATE) g->angle = 2 * PI;
    } else g->angle = arc(g->normal, g->end, preferred, g->axis);
    g->longitude = g->from[0];
    if (hypot(g->normal[0], g->normal[1]) <= DEGENERATE) {
        double tangent[3]; cross(g->axis, g->normal, tangent);
        g->longitude += gm_wrap(atan2(tangent[1], tangent[0]) / GM_RAD - gm_wrap(g->longitude));
    }
    position(g, g->angle, g->end, g->resolved);
    // Latitude comes from the input exactly for arrival; longitude retains the
    // revolution selected by the arc rather than jumping at the dateline.
    if (g->configuration.mode == 1) g->resolved[1] = g->target[1];
    if (g->angle == 0) { g->duration = 0; memcpy(g->current, g->resolved, 16); }
    double bound = gm_interpolation_bound(&g->configuration);
    return isfinite(g->start + g->duration) && isfinite(g->angle * bound / GM_RAD) &&
        isfinite(g->from[0] + g->angle * bound / GM_RAD) && isfinite(g->resolved[0]) && isfinite(g->resolved[1]);
}

void gm_great_circle_coordinates(const GmGreatCircle *g, GmValue *values) {
    for (int i = 0; i < 2; ++i) {
        memset(&values[i], 0, sizeof(GmValue));
        values[i].current = g->current[i]; values[i].target = g->target[i];
        values[i].previous = g->previous[i]; values[i].resolved = g->resolved[i];
    }
}

void gm_great_circle_write(const GmGreatCircle *g, unsigned char *out, double time, int explicit_time) {
    double position_value[2];
    if (explicit_time) gm_great_circle_evaluate(g, time, position_value);
    else memcpy(position_value, g->current, 16);
    for (uint32_t i = 0; i < 2; ++i) {
        GmValue v = {0};
        v.current = position_value[i]; v.target = g->target[i]; v.resolved = g->resolved[i]; v.from = g->from[i];
        v.configuration = g->configuration; v.start = g->start;
        v.duration = explicit_time && time >= g->start + g->duration ? 0 : g->duration;
        gm_value_write(&v, out + i * GM_VALUE_SIZE, time, 0, -DBL_MAX, DBL_MAX);
    }
}
