// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_GREAT_CIRCLE_H
#define GLOBE_MAP_GREAT_CIRCLE_H
#include "interpolation.h"

/** A horizontal interval whose analytic path is independent of rendering history. */
typedef struct {
    uint32_t enabled; /**< Nonzero while using the spherical position model, including rest. */
    double current[2], target[2], previous[2], resolved[2], from[2]; /**< Longitude/latitude values and input history. */
    double normal[3], axis[3], end[3]; /**< Start normal, directed rotation axis and endpoint normal. */
    double angle; /**< Directed central angle, including predictive arcs longer than pi. */
    double longitude; /**< Analytic unwrapping reference, chosen from the tangent at an initial pole. */
    double start, duration; /**< Active interval; zero duration at rest. */
    GmInterpolation configuration; /**< Persistent common settings. */
} GmGreatCircle;

/** @param circle Retained spherical interval. @param time Pure query time.
 * @param out Receives continuous longitude and constrained latitude. */
void gm_great_circle_evaluate(const GmGreatCircle *circle, double time, double *out);
/** Apply to a transaction copy after validating its packed settings and coordinates.
 * @param circle Owned working copy. @param item Horizontal item followed by latitude.
 * @param time Command time. @param initial Place rather than animate.
 * @return Nonzero if the resulting interval and endpoints are finite. */
int gm_great_circle_apply(GmGreatCircle *circle, const unsigned char *item, double time, int initial);
/** @param circle Owned state. @param time Frame time. Commit the analytic value and retire completed motion. */
void gm_great_circle_tick(GmGreatCircle *circle, double time);
/** @param circle Evaluated spherical state. @param values Two scalar coordinate copies.
 * @remarks Copies have no independent interpolation settings while the horizontal item owns motion. */
void gm_great_circle_coordinates(const GmGreatCircle *circle, GmValue *values);
/** @param circle Owned state. @param out Two generated VALUE_SIZE records.
 * @param time Query time. @param explicit_time Nonzero for a pure time query. */
void gm_great_circle_write(const GmGreatCircle *circle, unsigned char *out, double time, int explicit_time);
#endif
