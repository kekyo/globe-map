// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "time-playback.h"
#include <math.h>
#include <stddef.h>

static int valid_utc(double value) {
    return isfinite(value) && fabs(value) <= 8.64e15 && floor(value) == value;
}

int gm_time_playback_start(double start, double end, int present,
    double current, double output[2]) {
    if (!output || !valid_utc(start) || !valid_utc(end) || end < start ||
        (present != 0 && present != 1) || (present && !valid_utc(current))) return -1;
    double time = present && current >= start && current < end ? current : start;
    output[0] = time;
    output[1] = time < end ? 1.0 : 0.0;
    return 0;
}

int gm_time_playback_advance(double anchor_utc, double anchor_clock, double now,
    double speed, double end, double output[2]) {
    if (!output || !valid_utc(anchor_utc) || !valid_utc(end) ||
        !isfinite(speed) || speed <= 0 || speed > 1e6) return -1;
    double elapsed = now - anchor_clock;
    if (isnan(elapsed)) return -1;
    // Math.max prefers positive zero, including for negative zero elapsed time.
    if (!(elapsed > 0)) elapsed = 0.0;
    double time = floor(anchor_utc + elapsed * speed);
    // Math.min prefers negative zero independently of argument order.
    if (end < time || (end == 0 && time == 0 && signbit(end))) time = end;
    output[0] = time;
    output[1] = time < end ? 1.0 : 0.0;
    return 0;
}
