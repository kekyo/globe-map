// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "history-position.h"
#include "core.h"
#include <math.h>
#include <string.h>

static int valid(const double *point) {
    return point && isfinite(point[0]) && isfinite(point[1]) && isfinite(point[2]) && fabs(point[1]) <= 90;
}

static void normal(const double *point, double *out) {
    // Match the recorded coordinates' remainder before conversion to radians.
    // Adding 180 as part of longitude wrapping loses precision for huge values.
    double longitude = fmod(point[0], 360) * GM_RAD, latitude = point[1] * GM_RAD;
    double horizontal = cos(latitude);
    out[0] = horizontal * cos(longitude);
    out[1] = horizontal * sin(longitude);
    out[2] = sin(latitude);
}

int gm_history_position(const double from[3], const double to[3], double fraction,
    int mode, double output[3]) {
    if (!output || !valid(from) || !valid(to) || !isfinite(fraction) ||
        fraction < 0 || fraction > 1 || (mode != 0 && mode != 1)) return -1;
    double result[3];
    if (fraction == 0 || fraction == 1) memcpy(result, fraction == 0 ? from : to, sizeof(result));
    else if (mode == 0) {
        // Weighted endpoints avoid overflowing the subtraction of large, opposite values.
        for (int i = 0; i < 3; ++i) result[i] = from[i] * (1 - fraction) + to[i] * fraction;
    } else {
        result[2] = from[2] == to[2] ? from[2] : from[2] * (1 - fraction) + to[2] * fraction;
        // Keep stationary coordinates exact so an unchanged observation does not
        // acquire artificial movement from a trigonometric round trip.
        if (from[0] == to[0] && from[1] == to[1]) {
            result[0] = from[0]; result[1] = from[1];
        } else {
            double a[3], b[3]; normal(from, a); normal(to, b);
            double cross[3] = {
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0]
            };
            double sine = hypot(hypot(cross[0], cross[1]), cross[2]);
            double cosine = fmax(-1, fmin(1, gm_dot(a, b)));
            if (sine <= 1e-12 && cosine < 0) return 0;
            double x, y, z;
            if (sine <= 1e-12) {
                x = a[0] * (1 - fraction) + b[0] * fraction;
                y = a[1] * (1 - fraction) + b[1] * fraction;
                z = a[2] * (1 - fraction) + b[2] * fraction;
            } else {
                double angle = atan2(sine, cosine) * fraction;
                double start = cos(angle), tangent = sin(angle) / sine;
                // cross(a,b) x a points toward b; atan2 retains precision near
                // coincidence and antipodes without choosing a preferred direction.
                x = a[0] * start + (cross[1] * a[2] - cross[2] * a[1]) * tangent;
                y = a[1] * start + (cross[2] * a[0] - cross[0] * a[2]) * tangent;
                z = a[2] * start + (cross[0] * a[1] - cross[1] * a[0]) * tangent;
            }
            // Direction-only conversion normalizes the near-coincident blend
            // without an additional length calculation and component division.
            result[0] = atan2(y, x) / GM_RAD;
            result[1] = atan2(z, hypot(x, y)) / GM_RAD;
        }
    }
    // Delay every write until all input reads and rejection paths are complete.
    memcpy(output, result, sizeof(result));
    return 1;
}
