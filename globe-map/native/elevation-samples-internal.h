// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_SAMPLES_INTERNAL_H
#define GLOBE_MAP_ELEVATION_SAMPLES_INTERNAL_H
#include "elevation-samples.h"
#include <stddef.h>

/* Shared accounting and unpublished builders for elevation codecs. Write every
   index exactly once, sequentially from zero, with an already validated float.
   Arrays are uninitialized until put: do not read them or expose their reference
   before every index has been written and finish called exactly once. Completed
   arrays must never be modified. Failed builders may be released at any point. */
enum {
    GM_ELEVATION_INPUT_WORK, GM_ELEVATION_UTF8_WORK, GM_ELEVATION_TXT_WORK,
    GM_ELEVATION_SAMPLE_WORK, GM_ELEVATION_COMPLETED_WORK,
    GM_ELEVATION_ALLOCATION_WORK, GM_ELEVATION_RETAIN_WORK, GM_ELEVATION_RELEASE_WORK,
    GM_ELEVATION_PNG_CONTAINER_WORK, GM_ELEVATION_PNG_CRC_WORK, GM_ELEVATION_PNG_FILTER_WORK
};
enum { GM_ELEVATION_INPUT_BYTES, GM_ELEVATION_PAYLOAD_BYTES, GM_ELEVATION_OWNER_BYTES };
struct GmElevationSamples {
    uint32_t width, height; /**< Stored columns and rows, without geographic meaning. */
    uint32_t count, valid_count; /**< Total cells and accumulated valid cells. */
    uint32_t references; /**< Owned references, initially one, including a builder. */
    uint32_t complete; /**< Public getters/retain become valid only after finish. */
    float *values; /**< Owned metre payload, initialized one cell at a time. */
    uint8_t *mask; /**< Owned validity payload, initialized alongside values. */
    double info[8]; /**< Stable public metadata storage, including live references. */
};
void gm_elevation_count(unsigned field, double amount);
void gm_elevation_decoder_count(int delta);
void *gm_elevation_allocate(size_t bytes, unsigned category);
void gm_elevation_free(void *pointer, size_t bytes, unsigned category);
GmElevationSamples *gm_elevation_samples_build(uint32_t width, uint32_t height);
/** Reserve unpublished stored cells from interior geometry, without initializing.
 * @param width Positive interior columns. @param height Positive interior rows.
 * @param halo Zero through two stored cells outside each edge.
 * @return Builder or NULL for invalid/overflowing dimensions or allocation failure.
 * @remarks Interior count is at most 1,048,576 and stored count at most 1,056,784.
 * This is only for synthesized grid storage; decoders keep using build's smaller
 * stored-cell limit. Returned Samples width/height include the halo. */
GmElevationSamples *gm_elevation_samples_build_grid(uint32_t width, uint32_t height, uint32_t halo);
void gm_elevation_samples_put(GmElevationSamples *samples, uint32_t index, float value, int valid);
void gm_elevation_samples_finish(GmElevationSamples *samples);
#endif
