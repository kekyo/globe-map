// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "motion.h"
#include <stdlib.h>
#include <string.h>

struct GmMotion {
    GmPoints *points;
    uint32_t count, period;
    uint32_t *handles;
    double *start, *end, *input;
};

void gm_motion_destroy(GmMotion *motion) {
    if (!motion) return;
    free(motion->handles); free(motion->start); free(motion->end); free(motion->input);
    free(motion);
}

GmMotion *gm_motion_create(GmPoints *points, const double *targets, const uint32_t *handles, uint32_t count, uint32_t period) {
    if (!count || !period) return NULL;
    GmMotion *motion = calloc(1, sizeof(GmMotion));
    if (!motion) return NULL;
    motion->points = points; motion->count = count; motion->period = period;
    motion->handles = malloc(count * sizeof(uint32_t));
    motion->start = malloc(count * 3 * sizeof(double));
    motion->end = malloc(count * 3 * sizeof(double));
    motion->input = malloc(count * 3 * sizeof(double));
    if (!motion->handles || !motion->start || !motion->end || !motion->input) {
        gm_motion_destroy(motion); return NULL;
    }
    memcpy(motion->handles, handles, count * sizeof(uint32_t));
    memcpy(motion->end, targets, count * 3 * sizeof(double));
    for (uint32_t i = 0; i < count; ++i) {
        const double *position = gm_points_get(points, handles[i]);
        if (!position) { gm_motion_destroy(motion); return NULL; }
        for (uint32_t axis = 0; axis < 3; ++axis)
            motion->start[axis * count + i] = position[axis];
    }
    return motion;
}

int gm_motion_step(GmMotion *motion, uint32_t frame) {
    double phase = 2.0 * (frame % motion->period) / motion->period;
    double weight = phase <= 1.0 ? phase : 2.0 - phase;
    for (uint32_t i = 0; i < motion->count * 3; ++i)
        motion->input[i] = motion->start[i] * (1.0 - weight) + motion->end[i] * weight;
    return gm_points_put(motion->points, motion->input, motion->handles, motion->count);
}
