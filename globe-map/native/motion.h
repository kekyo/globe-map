// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_MOTION_H
#define GLOBE_MAP_MOTION_H
#include "points.h"

/** Owned benchmark trajectory. Its point store must outlive it. */
typedef struct GmMotion GmMotion;
/** Snapshot initial coordinates and copy target SoA and handles once.
 * @param points Store containing all handles; do not remove these points during replay.
 * @param targets Three double planes, each count elements.
 * @param handles Existing stable handles. @param count Positive point count.
 * @param period Positive cycle length in frames.
 * @return Owned trajectory, or NULL on allocation failure or unknown handles. */
GmMotion *gm_motion_create(GmPoints *points, const double *targets, const uint32_t *handles, uint32_t count, uint32_t period);
/** Interpolate inside the heap and use the ordinary batch update path.
 * @param motion Owned trajectory. @param frame Absolute frame number.
 * @return Nonzero on success; allocation failure invalidates the point store. */
int gm_motion_step(GmMotion *motion, uint32_t frame);
/** @param motion Owned trajectory or NULL. Does not destroy the point store. */
void gm_motion_destroy(GmMotion *motion);
#endif
