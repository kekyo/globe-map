// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_VALUES_H
#define GLOBE_MAP_VALUES_H
#include "clock.h"
#include "core.h"
#include "interpolation.h"
#include <stdint.h>

/** @return Number of bytes for one caller-owned extrusion scale command snapshot. */
uint32_t gm_extrusion_scale_size(void);
/** Build a new immutable feature height command, independently of the map's accepted time.
 * @param next Caller-owned destination. @param previous Previous command or NULL for unit scale.
 * @param command Packed numeric item. @param time Nonnegative monotonic command start.
 * @return Time of completion, or -1 for an invalid command. */
double gm_extrusion_scale_plan(GmValue *next, const GmValue *previous, const unsigned char *command, double time);
/** Evaluate one feature's native interpolation without advancing any clock.
 * @param value Scheduled command, or NULL for unit scale. @param time Frame or query time.
 * @param state Optional caller-owned GM_VALUE_SIZE state record. @return Effective nonnegative multiplier. */
double gm_extrusion_scale_at(const GmValue *value, double time, unsigned char *state);

/** Small independently timed numeric owner, optionally bound to a camera. */
typedef struct GmValues GmValues;
/** @param values Numeric owner. @return Borrowed evaluated items, invalidated on destruction. */
const GmValue *gm_values_items(GmValues *values);
/** @param count Number of items, at most 32. @param clock Shared map timeline.
 * @return Owned state, or NULL on allocation failure. */
GmValues *gm_values_create(uint32_t count, GmClock *clock);
/** @param values Owned state. @return Borrowed count * GROUP_ITEM_SIZE input bytes.
 * @remarks Each item contains bounds, an ITEM_SIZE command, input-kind bits and angular policy. */
void *gm_values_buffer(GmValues *values);
/** @param values Owner. @return Borrowed last scene result flags. */
const int *gm_values_result(GmValues *values);
/** C-only binding validation. @param values Borrowed numeric owner or NULL.
 * @return Nonzero only for five values with a bound camera. No allocation or mutation. */
int gm_values_has_camera(const GmValues *values);
/** @param values Five-item camera owner. @param camera Borrowed projection; must outlive the binding. */
void gm_values_camera(GmValues *values, GmCamera *camera);
/** Configure camera command smoothing. @param values Camera values. @param duration Nonnegative default duration in milliseconds. */
void gm_values_camera_motion(GmValues *values, double duration);
/** Request animation on an API command. Pointer movement uses a direct command. */
#define GM_GESTURE_ANIMATE 8u
/** Immediate combined pinch, twist and translation. */
#define GM_GESTURE_PAIR 7u
/** @param values Owner. @param index Item index. @return Zero ordinary, one shortest, two continuous. */
uint32_t gm_values_path(GmValues *values, uint32_t index);
/** Apply a direct gesture using the camera evaluated at command time.
 * @param values Camera values.
 * @param operation Pan 0, anchored altitude 1, bearing delta 2, anchored altitude factor 3,
 * position-preserving altitude factor 4, pitch delta 5, anchored orientation 6 or touch pair 7. Add GM_GESTURE_ANIMATE for an API command.
 * @param a Delta x, altitude, bearing/pitch delta or positive altitude factor.
 * @param b Delta y for pan, pitch delta for orientation, bearing delta for a touch pair.
 * @param x Screen origin/anchor x. @param y Screen origin/anchor y.
 * @param to_x Orientation or pair destination x; zero for other operations.
 * @param to_y Orientation or pair destination y; zero for other operations. @param time Command time.
 * @return Zero success, minus one invalid command. Only overwritten items lose settings. */
int gm_values_gesture(GmValues *values, uint32_t operation, double a, double b, double x, double y,
                      double to_x, double to_y, double time);
/** Latest acceptable command time for a DOM input handler; the input sample's timestamp is independent.
 * @param values Camera owner. @param now Handler's performance clock. @return Monotonic command time. */
double gm_values_input_time(const GmValues *values, double now);
/** Start a decelerating pointer release on the camera timeline.
 * @param values Camera owner. @param rotate Nonzero for an angular release. @param a Pan dx or heading degrees.
 * @param b Pan dy. @param x Screen x of the pan origin or rotation pivot. @param y Screen y of the same point.
 * @param duration Milliseconds. @param time Command time.
 * @return Zero success or minus one for rejected input. */
int gm_values_fling(GmValues *values, int rotate, double a, double b, double x, double y,
                    double duration, double time);
/** Freeze active release motion at command time. @param values Camera owner. @param time Command time.
 * @return One when interrupted, zero when inactive, minus one for invalid time. */
int gm_values_stop_fling(GmValues *values, double time);
/** @param values Owner with encoded commands. @param time Monotonic command time.
 * @param initial Place initial values immediately and establish bounds.
 * @return Zero on success, -1 for invalid input; rejection leaves all state unchanged. */
int gm_values_apply(GmValues *values, double time, int initial);
/** @param values Owner. @param time Frame time. @return Bit 0 changed, bit 1 still moving. */
int gm_values_tick(GmValues *values, double time);
/** @param values Owner. @return Nonzero while at least one item is moving. */
int gm_values_moving(GmValues *values);
/** @param values Owner. @param time Pure query time. @param explicit_time Evaluate without mutation.
 * @param detailed Emit VALUE_SIZE records instead of packed doubles.
 * @return Borrowed output, or NULL for an invalid query time. */
void *gm_values_read(GmValues *values, double time, int explicit_time, int detailed);
/** @param values Owner; NULL is harmless. */
void gm_values_destroy(GmValues *values);
#endif
