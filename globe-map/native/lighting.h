// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIGHTING_H
#define GLOBE_MAP_LIGHTING_H
#include "core.h"

/** Convert a camera-space direction toward a parallel light into a world-space unit vector.
 * @param camera Borrowed camera basis. @param x Screen right. @param y Screen up.
 * @param z Toward the viewer. @param output Three doubles owned by the caller.
 * @return 1 on success; 0 for a zero or non-finite direction, leaving output unchanged. */
int gm_lighting_fixed(const GmCamera *camera, double x, double y, double z, double *output);
/** Evaluate the NOAA approximate sun direction for an explicit UTC timestamp.
 * @param utc_ms Unix milliseconds in the inclusive ECMAScript Date range ±8.64e15.
 * @param output Three doubles receiving a world-space unit vector toward the sun.
 * @return 1 on success; 0 for a non-finite or out-of-range timestamp, leaving output unchanged.
 * @remark Uses Gregorian leap years; no wall-clock access, refraction or observational ephemeris. */
int gm_lighting_sunlight(double utc_ms, double *output);
#endif
