// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "stars.h"
#include <math.h>

static double sample(uint32_t *state) {
    *state = *state * UINT32_C(1664525) + UINT32_C(1013904223);
    return (double)*state / 4294967296.0;
}

void gm_stars_generate(uint32_t seed, int count, float *output) {
    for (int i = 0; i < count; ++i) {
        // Uniform height and longitude give equal solid-angle density on a sphere.
        double z = 2.0 * sample(&seed) - 1.0;
        double longitude = 6.28318530717958647692 * sample(&seed);
        double radius = sqrt(1.0 - z * z);
        output[i * 5] = (float)(radius * cos(longitude));
        output[i * 5 + 1] = (float)(radius * sin(longitude));
        output[i * 5 + 2] = (float)z;
        output[i * 5 + 3] = (float)(0.35 + 0.65 * sample(&seed));
        output[i * 5 + 4] = (float)((1.5 + 2.0 * sample(&seed)) / 3.5);
    }
}
