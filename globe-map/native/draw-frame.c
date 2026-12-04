// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "draw-frame.h"
#include "lighting.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>

struct GmDrawFrame {
    float data[GM_DRAW_FLOATS];
    int prepared;
};
static int draw_observing;
static double draw_work[1], draw_memory[2];
static int draw_float(double value) { return isfinite(value) && fabs(value) <= FLT_MAX; }
static int draw_positive(double value) { return isfinite(value) && value > 0; }
static int draw_camera_valid(const GmCamera *camera) {
    if (!camera) return 0;
    for (uint32_t i = 0; i < 5; ++i) if (!isfinite(camera->view[i])) return 0;
    for (uint32_t i = 0; i < 4; ++i) if (!draw_positive(camera->viewport[i])) return 0;
    const double *vectors[] = {camera->right, camera->up, camera->back, camera->eye};
    for (uint32_t i = 0; i < 4; ++i)
        for (uint32_t j = 0; j < 3; ++j) if (!isfinite(vectors[i][j])) return 0;
    return draw_positive(camera->fov) && draw_positive(camera->clip[0])
        && draw_positive(camera->clip[1]) && camera->clip[1] > camera->clip[0];
}
GmDrawFrame *gm_draw_frame_create(void) {
    GmDrawFrame *owner = calloc(1, sizeof(*owner));
    if (owner) { draw_memory[0] += 1; draw_memory[1] += sizeof(*owner); }
    return owner;
}
int gm_draw_frame_prepare(GmDrawFrame *owner, const GmCamera *camera, uint32_t mode,
    double x, double y, double z, double utc_ms, double ambient, double softness) {
    if (!owner) return GM_DRAW_INVALID;
    if (draw_observing) draw_work[0] += 1;
    if (!draw_camera_valid(camera) || mode > 2) return GM_DRAW_INVALID;
    double values[GM_DRAW_FLOATS] = {0};
    double *direction = values + GM_DRAW_LIGHT_DIRECTION;
    if (mode) {
        if (!isfinite(ambient) || ambient < 0 || ambient > 1
            || !isfinite(softness) || softness < 0 || softness > 1) return GM_DRAW_INVALID;
        int valid = mode == 1 ? gm_lighting_fixed(camera, x, y, z, direction)
            : gm_lighting_sunlight(utc_ms, direction);
        if (!valid) return GM_DRAW_INVALID;
    } else { direction[2] = 1; ambient = 1; softness = 0; }
    // These matrices are transposes: surface/stars map world to camera, while
    // the background reconstructs a world ray from a camera-space direction.
    for (uint32_t i = 0; i < 3; ++i) {
        // Every surface patch uses this same split eye and canonical world
        // vertices, so shared edges do not depend on separate patch origins.
        if (!draw_float(camera->eye[i])) return GM_DRAW_INVALID;
        values[GM_DRAW_EYE_HIGH + i] = (float)camera->eye[i];
        values[GM_DRAW_EYE_LOW + i] = camera->eye[i] - values[GM_DRAW_EYE_HIGH + i];
        values[GM_DRAW_ROTATION + i * 3] = camera->right[i];
        values[GM_DRAW_ROTATION + i * 3 + 1] = camera->up[i];
        values[GM_DRAW_ROTATION + i * 3 + 2] = camera->back[i];
        values[GM_DRAW_BASIS + i] = camera->right[i];
        values[GM_DRAW_BASIS + 3 + i] = camera->up[i];
        values[GM_DRAW_BASIS + 6 + i] = camera->back[i];
    }
    double near = camera->clip[0], far = camera->clip[1];
    values[GM_DRAW_TANGENT] = camera->viewport[2] * camera->viewport[0] / camera->viewport[1];
    values[GM_DRAW_TANGENT + 1] = camera->viewport[2];
    values[GM_DRAW_DEPTH] = -(far + near) / (far - near);
    values[GM_DRAW_DEPTH + 1] = (-2 * far * near) / (far - near);
    values[GM_DRAW_NEAR] = near;
    values[GM_DRAW_ALTITUDE] = camera->view[2];
    // Preserve the renderer's formula and operation order, rather than deriving
    // this centre through basis dot products and introducing cancellation noise.
    double pitch = camera->view[4] * 3.141592653589793 / 180;
    double distance = GM_RADIUS + camera->view[2];
    values[GM_DRAW_SPHERE_CENTER + 1] = -distance * sin(pitch);
    values[GM_DRAW_SPHERE_CENTER + 2] = -distance * cos(pitch);
    values[GM_DRAW_VIEWPORT] = camera->viewport[0];
    values[GM_DRAW_VIEWPORT + 1] = camera->viewport[1];
    values[GM_DRAW_AMBIENT] = ambient; values[GM_DRAW_SOFTNESS] = softness;
    values[GM_DRAW_LIGHT_ENABLED] = mode != 0;
    for (uint32_t i = 0; i < GM_DRAW_FLOATS; ++i)
        if (!draw_float(values[i])) return GM_DRAW_INVALID;
    // Everything that can fail precedes publication, including float range checks.
    for (uint32_t i = 0; i < GM_DRAW_FLOATS; ++i) owner->data[i] = (float)values[i];
    owner->prepared = 1;
    return GM_DRAW_OK;
}
const float *gm_draw_frame_data(const GmDrawFrame *owner) {
    return owner && owner->prepared ? owner->data : NULL;
}
void gm_draw_frame_destroy(GmDrawFrame *owner) {
    if (!owner) return;
    draw_memory[0] -= 1; draw_memory[1] -= sizeof(*owner); free(owner);
}
const double *gm_draw_observe(int enabled) { draw_observing = enabled != 0; return draw_work; }
const double *gm_draw_memory(void) { return draw_memory; }
