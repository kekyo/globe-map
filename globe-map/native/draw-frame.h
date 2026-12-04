// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_DRAW_FRAME_H
#define GLOBE_MAP_DRAW_FRAME_H
#include "core.h"
#include <stdint.h>

/** Independent snapshot of one camera and its GPU uniforms; no borrowed owner is retained. */
typedef struct GmDrawFrame GmDrawFrame;
/** Negative results preserve the previously published frame. */
enum {
    GM_DRAW_OK = 0, /**< Successfully replaced the output. */
    GM_DRAW_INVALID = -1 /**< Invalid input or a result outside the finite float range. */
};
/** GPU float layout indices; both matrices use WebGL column-major order. */
enum {
    GM_DRAW_ROTATION = 0, /**< Nine floats: world-to-camera rotation for surfaces/stars. */
    GM_DRAW_BASIS = 9, /**< Nine floats: camera-to-world basis for the background. */
    GM_DRAW_TANGENT = 18, /**< Two floats: horizontal and vertical tangent. */
    GM_DRAW_DEPTH = 20, /**< Two floats: existing reversed-depth coefficients. */
    GM_DRAW_NEAR = 22, /**< Near clipping distance. */
    GM_DRAW_ALTITUDE = 23, /**< Camera altitude in metres. */
    GM_DRAW_SPHERE_CENTER = 24, /**< Three camera-space sphere-centre coordinates. */
    GM_DRAW_VIEWPORT = 27, /**< Two CSS pixel dimensions, not drawing-buffer dimensions. */
    GM_DRAW_LIGHT_DIRECTION = 29, /**< Three world-space unit light components. */
    GM_DRAW_AMBIENT = 32, /**< Minimum linear-light brightness. */
    GM_DRAW_SOFTNESS = 33, /**< Terminator smoothing. */
    GM_DRAW_LIGHT_ENABLED = 34, /**< Exactly zero or one. */
    GM_DRAW_EYE_HIGH = 35, /**< Three floats: common world-space camera position, high part. */
    GM_DRAW_EYE_LOW = 38, /**< Three floats: residual camera position after high-part rounding. */
    GM_DRAW_FLOATS = 41 /**< Fixed output length, 164 bytes on WASM32 and host. */
};
/** @return Empty owned frame, or NULL on allocation failure. */
GmDrawFrame *gm_draw_frame_create(void);
/** Snapshot the final camera/clip state and prepare all common GPU values without allocation.
 * @param owner Frame. @param camera Call-borrowed finite camera with positive viewport,
 * tangent/focal length/FOV and positive ordered clip distances.
 * @param mode Zero for unlit, one for fixed camera-space light, two for explicit UTC sunlight.
 * @param x Fixed light's screen-right component. @param y Screen-up component.
 * @param z Component toward the viewer. Fixed directions must be finite and nonzero.
 * @param utc_ms Sunlight UTC in the ECMAScript Date range; no wall clock is consulted.
 * @param ambient Finite value in [0,1] for lit modes. @param softness Finite value in [0,1].
 * @return OK or INVALID. Unused mode-specific inputs are ignored; unlit forces direction
 * (0,0,1), ambient 1 and softness 0. All calculated float values must remain finite.
 * @remarks The owner retains only the prepared float output, independently of the camera.
 * Preparing does not mutate camera scratch, retain the camera, or change scene clipping. */
int gm_draw_frame_prepare(GmDrawFrame *owner, const GmCamera *camera, uint32_t mode,
    double x, double y, double z, double utc_ms, double ambient, double softness);
/** @param owner Frame. @return Borrowed float[41], or NULL before success/for NULL.
 * @remarks Stable until the next successful prepare or destruction. Recreate Wasm views
 * after other allocating calls; the native address itself does not change. */
const float *gm_draw_frame_data(const GmDrawFrame *owner);
/** Release the owned frame. @param owner Frame or NULL. */
void gm_draw_frame_destroy(GmDrawFrame *owner);
/** Toggle cumulative actual work, initially disabled; reading/toggling allocates nothing.
 * @param enabled Nonzero enables increments. @return Borrowed double[1]: owner-backed frame
 * prepare attempts, including rejected input. Getters do not count work. */
const double *gm_draw_observe(int enabled);
/** Always-current ownership independent of observation.
 * @return Borrowed double[2]: frame owners and frame exclusive bytes. No input/mesh
 * reference bytes, allocator-private overhead or temporary peak are included.
 * No allocation occurs. */
const double *gm_draw_memory(void);
#endif
