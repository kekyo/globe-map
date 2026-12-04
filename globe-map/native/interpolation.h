// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_INTERPOLATION_H
#define GLOBE_MAP_INTERPOLATION_H
#include <stdint.h>

/** Persistent numeric interpolation settings. */
typedef struct {
    uint32_t mode; /**< Zero disables interpolation, one feedback, two feedforward. */
    uint32_t curve; /**< Linear, ease, exponential, quadratic, cubic, sine, bounce, back, sigmoid. */
    uint32_t easing_mode; /**< Zero in-out, one in, two out. */
    uint32_t path; /**< Zero straight, one parabolic scalar lift. */
    double height; /**< Nonnegative lift at the path midpoint. */
    double duration; /**< Saved interval length in milliseconds. */
    double p0, p1; /**< Curve coefficients in transport order. */
    double normalization; /**< Cached exponential denominator or logistic normalization. */
    double origin; /**< Cached logistic origin. */
} GmInterpolation;

/** One independently timed value, owned by a source, layer or camera. */
typedef struct {
    double current; /**< Constrained last evaluated value. */
    double target, previous; /**< Last two input targets, independent of endpoints. */
    double resolved; /**< Last computed endpoint, retained after completion. */
    double from, start, duration; /**< Active interval, duration zero when inactive. */
    GmInterpolation configuration; /**< Retained after completion. */
} GmValue;

/** @param enabled Enable optional evaluation counting for this Wasm instance.
 * @return Borrowed cumulative active-interval evaluation counter. */
double *gm_interpolation_observe(int enabled);
/** Count one active scalar or spherical interval evaluation when instrumentation is enabled. */
void gm_interpolation_count(void);

/** Decode and cache normalization for already validated settings.
 * @param item Complete input item. @return Persistent normalized settings. */
GmInterpolation gm_interpolation_read(const unsigned char *item);
/** @param configuration Saved curve and normalization. @param progress Time fraction.
 * @return Eased weight with exact 0/1 endpoints; overshoot is preserved. */
double gm_interpolation_weight(const GmInterpolation *configuration, double progress);
/** @param configuration Saved settings. @return Conservative finite maximum weight. */
double gm_interpolation_bound(const GmInterpolation *configuration);

/** Decode and validate an item update without changing its owner.
 * @param item Complete generated ITEM_SIZE record. @param initial Require an initial value.
 * @param minimum Input lower bound. @param maximum Input upper bound.
 * @return Nonzero for a valid record. */
int gm_value_validate(const unsigned char *item, int initial, double minimum, double maximum);
/** Apply a validated command to a working copy, including old-curve evaluation.
 * @param value Owned value or transaction copy. @param item Packed command. @param time Command time.
 * @param initial Whether to place the initial value immediately. @param minimum Effective lower bound.
 * @param maximum Effective upper bound. @return Nonzero if all derived values are finite.
 * @remarks Failed calls may mutate the supplied working copy; commit only on success. */
int gm_value_apply(GmValue *value, const unsigned char *item, double time, int initial, double minimum, double maximum);
/** Apply one already validated numeric command without constructing a packed item.
 * @param value Transaction copy; failure may change this copy.
 * @param flags Generated item flags: value, set configuration, clear configuration.
 * @param target Input value when the value flag is present.
 * @param configuration Normalized settings when the set flag is present; NULL otherwise.
 * @param time Command time. @param initial Initial immediate placement.
 * @param minimum Lower bound. @param maximum Upper bound.
 * @param shortest Use shortest degree differences. @param restart Rebuild an omitted item.
 * @return Nonzero when every derived interval and endpoint is finite. */
int gm_value_apply_numeric(GmValue *value, uint32_t flags, double target,
    const GmInterpolation *configuration, double time, int initial,
    double minimum, double maximum, int shortest, int restart);
/** Apply an angular or ordinary item with optional path-only reconstruction.
 * @param value Working state. @param item Command. @param time Command time. @param initial Initial placement.
 * @param minimum Effective lower bound. @param maximum Effective upper bound.
 * @param shortest Use shortest degree differences, choosing positive 180-degree ties.
 * @param restart Reconstruct even when no value or interpolation setting was supplied.
 * @return Nonzero for finite derived state. Raw input targets remain unchanged. */
int gm_value_apply_angle(GmValue *value, const unsigned char *item, double time, int initial, double minimum, double maximum, int shortest, int restart);
/** Pure evaluation without changing settings, completion or history.
 * @param value Retained interval. @param time Query time. @param minimum Effective lower bound.
 * @param maximum Effective upper bound. @return Finite constrained value. */
double gm_value_evaluate(const GmValue *value, double time, double minimum, double maximum);
/** Commit one evaluation and retire a completed interval.
 * @param value Owned item. @param time Monotonic time. @param minimum Effective lower bound.
 * @param maximum Effective upper bound. */
void gm_value_tick(GmValue *value, double time, double minimum, double maximum);
/** Write an independent generated VALUE_SIZE snapshot.
 * @param value Owned item. @param out Output storage. @param time Query time.
 * @param explicit_time Pure query when nonzero. @param minimum Effective lower bound.
 * @param maximum Effective upper bound. */
void gm_value_write(const GmValue *value, unsigned char *out, double time, int explicit_time, double minimum, double maximum);
#endif
