// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_STARS_H
#define GLOBE_MAP_STARS_H
#include <stdint.h>
/** Generate deterministic uniformly distributed directions and display values.
 * @param seed Unsigned random state, including zero.
 * @param count Number of stars; caller validates the allocation limit.
 * @param output Caller-owned count*5 floats: world direction XYZ, intensity, diameter fraction in [3/7,1].
 * @remark Uses no process-global random state or clock. */
void gm_stars_generate(uint32_t seed, int count, float *output);
#endif
