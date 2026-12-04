// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "interpolation.h"
#include "layout.h"
#include <math.h>
#include <string.h>

static uint32_t u32(const unsigned char *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static double f64(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void put32(unsigned char *p, uint32_t v) { memcpy(p, &v, 4); }
static void put64(unsigned char *p, double v) { memcpy(p, &v, 8); }
static double clamp(double v, double low, double high) { return fmin(high, fmax(low, v)); }

static double logistic(double x) {
    if (x >= 0) return 1 / (1 + exp(-x));
    double e = exp(x);
    return e / (1 + e);
}

static GmInterpolation decode(const unsigned char *p) {
    GmInterpolation c = {0};
    c.mode = u32(p + GM_ITEM_MODE); c.curve = u32(p + GM_ITEM_CURVE);
    c.easing_mode = u32(p + GM_ITEM_EASING_MODE);
    c.duration = f64(p + GM_ITEM_DURATION); c.p0 = f64(p + GM_ITEM_PARAM0); c.p1 = f64(p + GM_ITEM_PARAM1);
    c.path = u32(p + GM_ITEM_PATH); c.height = f64(p + GM_ITEM_HEIGHT);
    return c;
}

int gm_value_validate(const unsigned char *p, int initial, double minimum, double maximum) {
    uint32_t flags = u32(p + GM_ITEM_FLAGS);
    if ((flags & ~7u) || ((flags & GM_ITEM_SET) && (flags & GM_ITEM_CLEAR)) || (initial && !(flags & GM_ITEM_HAS_VALUE))) return 0;
    double value = f64(p + GM_ITEM_VALUE);
    if ((flags & GM_ITEM_HAS_VALUE) && (!isfinite(value) || value < minimum || value > maximum)) return 0;
    if (flags & GM_ITEM_SET) {
        GmInterpolation c = decode(p);
        if ((c.mode != 1 && c.mode != 2) || c.curve > 8 || c.easing_mode > 2 || !isfinite(c.duration) || c.duration < 0 || !isfinite(c.p0) || !isfinite(c.p1)) return 0;
        if ((c.curve == 1 || c.curve == 2 || c.curve >= 5) && c.p0 <= 0) return 0;
        if (c.curve == 6 && c.p1 <= 0) return 0;
        if (c.path > 1 || !isfinite(c.height) || c.height < 0) return 0;
    }
    return 1;
}

static void normalize(GmInterpolation *c) {
    if (c->curve == 2) c->normalization = -expm1(-c->p0);
    if (c->curve == 8) {
        c->origin = logistic(-c->p0 * c->p1);
        c->normalization = logistic(c->p0 * (1 - c->p1)) - c->origin;
    }
}

GmInterpolation gm_interpolation_read(const unsigned char *p) {
    GmInterpolation c = decode(p);
    normalize(&c);
    return c;
}

double gm_interpolation_bound(const GmInterpolation *c) {
    return c->curve == 5 ? fmax(1, c->p0) : c->curve == 7 ? 1 + c->p0 * (4.0 / 27.0) : 1;
}

static double weight_in(const GmInterpolation *c, double t) {
    if (c->curve == 1) return pow(t, c->p0);
    // Scaling numerator and denominator by exp(-exponent) avoids overflow.
    if (c->curve == 2) return exp(c->p0 * (t - 1)) * -expm1(-c->p0 * t) / c->normalization;
    if (c->curve == 3) return t * t;
    if (c->curve == 4) return t * t * t;
    return 1 - cos(1.57079632679489661923 * t);
}

double gm_interpolation_weight(const GmInterpolation *c, double t) {
    const double pi = 3.14159265358979323846;
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    if (c->curve == 0) return t;
    if (c->curve <= 5) {
        double result = c->easing_mode == 1 ? weight_in(c, t) : c->easing_mode == 2 ? 1 - weight_in(c, 1 - t) :
            t < 0.5 ? 0.5 * weight_in(c, 2 * t) : 1 - 0.5 * weight_in(c, 2 - 2 * t);
        return c->curve == 5 ? c->p0 * result : result;
    }
    if (c->curve == 6) {
        double bounces = fmax(1, round(c->p0));
        // Reduce before multiplying by pi to keep very large finite coefficients finite.
        double phase = fmod(bounces * t, 2) + 0.5 * t;
        return 1 - fabs(cos(pi * phase)) * pow(fmin(1, c->p1), t * bounces);
    }
    if (c->curve == 7) {
        double p = t - 1;
        return 1 + p * p * p + c->p0 * (p * p * t);
    }
    // Matches the reference's linear fallback when the normalized logistic span
    // vanishes at floating-point precision (far-outside centers, tiny slopes).
    if (c->normalization == 0) return t;
    return clamp((logistic(c->p0 * (t - c->p1)) - c->origin) / c->normalization, 0, 1);
}

static int observing;
static double evaluations;
double *gm_interpolation_observe(int enabled) { observing = enabled; return &evaluations; }
void gm_interpolation_count(void) { if (observing) ++evaluations; }

double gm_value_evaluate(const GmValue *v, double time, double minimum, double maximum) {
    if (v->duration <= 0) return clamp(v->current, minimum, maximum);
    gm_interpolation_count();
    // Use the same rounded completion timestamp as tick and snapshot output.
    if (time >= v->start + v->duration) return clamp(v->resolved, minimum, maximum);
    double t = (time - v->start) / v->duration;
    if (t <= 0) return clamp(v->from, minimum, maximum);
    double weight = gm_interpolation_weight(&v->configuration, t), lift = 0;
    if (v->configuration.path && v->configuration.height > 0) {
        weight = clamp(weight, 0, 1);
        // Multiply the bounded coefficient first; 4 * height could overflow.
        lift = v->configuration.height * (4 * weight * (1 - weight));
    }
    return clamp(v->from + (v->resolved - v->from) * weight + lift, minimum, maximum);
}

void gm_value_tick(GmValue *v, double time, double minimum, double maximum) {
    v->current = gm_value_evaluate(v, time, minimum, maximum);
    if (time >= v->start + v->duration) v->duration = 0;
}

static double angle_delta(double to, double from) {
    double delta = fmod(fmod(to, 360) - fmod(from, 360), 360);
    return delta <= -180 ? delta + 360 : delta > 180 ? delta - 360 : delta;
}

int gm_value_apply_numeric(GmValue *v, uint32_t flags, double target, const GmInterpolation *configuration,
    double time, int initial, double minimum, double maximum, int shortest, int restart) {
    if (!flags && !restart) return 1;
    if (initial) {
        memset(v, 0, sizeof(*v));
        v->current = v->target = v->previous = v->resolved = target;
    } else gm_value_tick(v, time, minimum, maximum);
    if (flags & GM_ITEM_SET) v->configuration = *configuration;
    if ((flags & GM_ITEM_CLEAR) || v->configuration.duration == 0) memset(&v->configuration, 0, sizeof(v->configuration));
    if (!initial && (flags & GM_ITEM_HAS_VALUE)) { v->previous = v->target; v->target = target; }
    v->from = v->current; v->start = time;
    if (!initial && v->configuration.mode && shortest) {
        v->resolved = v->from + angle_delta(v->target, v->from);
        if (v->configuration.mode == 2) v->resolved += angle_delta(v->target, v->previous);
    } else v->resolved = !initial && v->configuration.mode == 2 ? v->target + (v->target - v->previous) : v->target;
    if (!isfinite(v->resolved)) return 0;
    v->duration = initial ? 0 : v->configuration.duration;
    if (!v->duration) v->current = clamp(v->target, minimum, maximum);
    // Restoring settings at an endpoint never launches a flight. A value command
    // can launch an equal-endpoint arc, including a later value-only update.
    if ((v->from == v->resolved && (!(flags & GM_ITEM_HAS_VALUE) || !v->configuration.path || v->configuration.height == 0)) ||
        (!(flags & GM_ITEM_HAS_VALUE) && v->from == clamp(v->resolved, minimum, maximum))) v->duration = 0;
    double bound = gm_interpolation_bound(&v->configuration);
    double delta = v->resolved - v->from;
    return isfinite(v->start + v->duration) && isfinite(delta) && isfinite(delta * bound) && isfinite(v->from + delta * bound) &&
        isfinite(fmax(fabs(v->from), fabs(v->resolved)) + v->configuration.height);
}

int gm_value_apply_angle(GmValue *v, const unsigned char *p, double time, int initial, double minimum, double maximum, int shortest, int restart) {
    uint32_t flags = u32(p + GM_ITEM_FLAGS);
    GmInterpolation configuration;
    if (flags & GM_ITEM_SET) configuration = gm_interpolation_read(p);
    return gm_value_apply_numeric(v, flags, f64(p + GM_ITEM_VALUE),
        flags & GM_ITEM_SET ? &configuration : NULL, time, initial, minimum, maximum, shortest, restart);
}

int gm_value_apply(GmValue *v, const unsigned char *p, double time, int initial, double minimum, double maximum) {
    return gm_value_apply_angle(v, p, time, initial, minimum, maximum, 0, 0);
}

void gm_value_write(const GmValue *v, unsigned char *out, double time, int explicit_time, double minimum, double maximum) {
    memset(out, 0, GM_VALUE_SIZE);
    put64(out + GM_VALUE_CURRENT, explicit_time ? gm_value_evaluate(v, time, minimum, maximum) : v->current);
    put64(out + GM_VALUE_TARGET, v->target); put64(out + GM_VALUE_RESOLVED, v->resolved);
    put64(out + GM_VALUE_FROM, v->from); put64(out + GM_VALUE_START, v->start);
    put64(out + GM_VALUE_DURATION, explicit_time && time >= v->start + v->duration ? 0 : v->duration);
    put64(out + GM_VALUE_CONFIG_DURATION, v->configuration.duration);
    put32(out + GM_VALUE_MODE, v->configuration.mode); put32(out + GM_VALUE_CURVE, v->configuration.curve);
    put32(out + GM_VALUE_EASING_MODE, v->configuration.easing_mode);
    put64(out + GM_VALUE_PARAM0, v->configuration.p0); put64(out + GM_VALUE_PARAM1, v->configuration.p1);
    put32(out + GM_VALUE_PATH, v->configuration.path); put64(out + GM_VALUE_HEIGHT, v->configuration.height);
}
