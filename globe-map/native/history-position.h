// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_HISTORY_POSITION_H
#define GLOBE_MAP_HISTORY_POSITION_H

/** Evaluate one finite-history coordinate interval without retaining state.
 * @param from Earlier longitude, latitude and height; all values must be finite.
 * @param to Later longitude, latitude and height; latitudes must be within [-90,90].
 * @param fraction Interval fraction in [0,1]; extrapolation is invalid.
 * @param mode Zero for coordinate-axis linear movement, one for the shorter great-circle arc.
 * @param output Three caller-owned doubles, which may overlap either input.
 * @return One on success, zero for ambiguous antipodes, or -1 for invalid input.
 * @remarks Zero and -1 leave output unchanged. Exact endpoints preserve their
 * longitude representation. Great-circle antipodes within a unit-vector cross
 * magnitude of 1e-12 request last-value holding rather than inventing an arc.
 * Height interpretation compatibility is the caller's responsibility. */
int gm_history_position(const double from[3], const double to[3], double fraction,
    int mode, double output[3]);

#endif
