// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TIME_RANGE_H
#define GLOBE_MAP_TIME_RANGE_H

/** Inclusive coverage extent, expressed in UTC milliseconds. */
typedef struct {
    double start; /**< Inclusive beginning; preserve a present signed zero. */
    double end; /**< Inclusive ending; at least start for a valid extent. */
} GmTimeRange;

#endif
