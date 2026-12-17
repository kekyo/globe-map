// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_CONTROLS_H
#define GLOBE_MAP_CONTROLS_H
#include "values.h"
#include <stdint.h>

/** Fixed-size pointer gesture state. Borrows camera values and their camera/clock. */
typedef struct GmControls GmControls;
/** Create a controller bound to a five-value camera owner.
 * @param values Borrowed values, camera and clock; all must outlive the controller.
 * @return Owned controller, or NULL for an invalid binding/allocation failure.
 * @remarks No subsequent controller operation allocates memory. */
GmControls *gm_controls_create(GmValues *values);
/** @param owner Controller. @return Borrowed 112-byte input, or NULL for NULL owner.
 * @remarks Fourteen doubles: client x/y, bounding rectangle left/top/width/height,
 * outer CSS width/height, content inset left/top, content width/height, second client x/y for pairs.
 * Valid until destruction. Write fresh DOM measurements before each command. */
double *gm_controls_input(GmControls *owner);
/** Convert the first input position to a canvas-local tap location.
 * @param owner Controller with current DOM measurements.
 * @return Borrowed CSS x/y until the next call, or NULL for invalid input. */
const double *gm_controls_point(GmControls *owner);
/** Begin/restart a drag at the input position.
 * @param owner Controller. @param mode Pan 0, pitch 1, rotation 2.
 * @return Zero success, -1 invalid input without changing gesture state.
 * @remarks Pitch starts from published current values, not an explicit-time query. */
int gm_controls_begin(GmControls *owner, uint32_t mode);
/** Starts a two-contact gesture and clears previous release samples.
 * @param owner Controller with both positions written.
 * @param zoom Enable pinch zoom. @param rotate Enable twisting. @param pitch Enable vertical tilt.
 * @param threshold Nonnegative twist angle in degrees consumed before rotation.
 * @return Zero on success, -1 on invalid input without changing state. */
int gm_controls_begin_pair(GmControls *owner, int zoom, int rotate, int pitch, double threshold);
/** Consume the next input position using the fixed drag baseline.
 * @param owner Controller. @param time Nonnegative finite command time.
 * @return One when a gesture call succeeds (including zero-delta pan), zero
 * when inactive or intentionally skipped, -1 invalid input/gesture.
 * @remarks Rejection preserves gesture state and camera values. Success commits
 * gesture state before returning, so subsequent user notification may reenter. */
int gm_controls_move(GmControls *owner, double time);
/** Apply wheel zoom or position-preserving altitude scaling.
 * @param owner Controller. @param delta Finite vertical wheel delta.
 * @param delta_mode One means lines, two pages, other values pixels.
 * @param altitude_only Nonzero preserves position and does not read pointer coordinates.
 * @param time Nonnegative finite command time.
 * @return One successful gesture, -1 invalid input/gesture. Drag state is unchanged.
 * @remarks Page mode reads content height; altitude-only pixel/line mode needs
 * no input measurements. Overflowing finite delta products saturate as in JS. */
int gm_controls_wheel(GmControls *owner, double delta, uint32_t delta_mode,
                      int altitude_only, double time);
/** Record one accepted device position at its own timestamp, in milliseconds.
 * @param owner Active input. @param stamp DOM event timestamp. */
void gm_controls_sample(GmControls *owner, double stamp);
/** Release a drag after measuring recent device positions.
 * @param owner Controller. @param stamp Pointer-up timestamp. @param time Monotonic command time.
 * @return One if inertia started, zero for insufficient motion, negative on invalid command. */
int gm_controls_end(GmControls *owner, double stamp, double time);
/** @param owner Controller or NULL. Cancel without changing camera values. */
void gm_controls_cancel(GmControls *owner);
/** @param owner Owned controller or NULL. Does not release borrowed owners. */
void gm_controls_destroy(GmControls *owner);
/** Optional cumulative work, initially disabled.
 * @param enabled Negative leaves observation unchanged, zero disables, positive enables.
 * @return Borrowed double[6]: begins, moves, wheels, position conversions,
 * gesture calls, successful owner allocations. Calls/conversions include attempted
 * work on rejected commands. Observation queries never count themselves. */
const double *gm_controls_observe(int enabled);
/** @return Borrowed double[2]: current owners, exclusive allocated bytes including
 * input scratch. Always counted, unaffected by observation; excludes allocator
 * metadata and borrowed values/camera/clock. */
const double *gm_controls_memory(void);
#endif
