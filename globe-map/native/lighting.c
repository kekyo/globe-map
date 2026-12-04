// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "lighting.h"
#include <math.h>
#include <stdint.h>

int gm_lighting_fixed(const GmCamera *camera, double x, double y, double z, double *output) {
    if (!isfinite(x) || !isfinite(y) || !isfinite(z)) return 0;
    double scale = fmax(fabs(x), fmax(fabs(y), fabs(z)));
    if (scale == 0) return 0;
    // Scale first so every finite nonzero vector can be normalized, including
    // subnormal components and components near the largest representable double.
    x /= scale; y /= scale; z /= scale;
    double length = sqrt(x * x + y * y + z * z);
    x /= length; y /= length; z /= length;
    for (int i = 0; i < 3; ++i)
        output[i] = camera->right[i] * x + camera->up[i] * y + camera->back[i] * z;
    return 1;
}

static int64_t floor_divide(int64_t value, int64_t divisor) {
    int64_t quotient = value / divisor;
    return quotient - (value % divisor < 0);
}

// Gregorian January 1 relative to 1970, including years before the common era.
static int64_t first_day(int64_t year) {
    return 365 * (year - 1970) + floor_divide(year - 1, 4) -
        floor_divide(year - 1, 100) + floor_divide(year - 1, 400) - 477;
}

int gm_lighting_sunlight(double utc_ms, double *output) {
    if (!isfinite(utc_ms) || fabs(utc_ms) > 8640000000000000.0) return 0;
    int64_t day = (int64_t)floor(utc_ms / 86400000.0);
    // Estimate using the Gregorian mean year, then resolve the nearby calendar
    // boundary exactly. Negative timestamps must use floor, not truncation.
    int64_t year = 1970 + (int64_t)floor(day / 365.2425);
    while (day < first_day(year)) --year;
    while (day >= first_day(year + 1)) ++year;
    int leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    double fraction = (utc_ms - (double)day * 86400000.0) / 86400000.0;
    double gamma = 6.28318530717958647692 *
        ((double)(day - first_day(year)) + fraction - 0.5) / (leap ? 366 : 365);
    // NOAA fractional-year approximation, with UTC hours and east-positive longitude:
    // https://gml.noaa.gov/grad/solcalc/solareqns.PDF
    double equation = 229.18 * (0.000075 + 0.001868 * cos(gamma) -
        0.032077 * sin(gamma) - 0.014615 * cos(2 * gamma) - 0.040849 * sin(2 * gamma));
    double declination = 0.006918 - 0.399912 * cos(gamma) + 0.070257 * sin(gamma) -
        0.006758 * cos(2 * gamma) + 0.000907 * sin(2 * gamma) -
        0.002697 * cos(3 * gamma) + 0.00148 * sin(3 * gamma);
    gm_normal(180 - (fraction * 1440 + equation) / 4, declination / GM_RAD, output);
    return 1;
}
