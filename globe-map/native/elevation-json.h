// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_JSON_H
#define GLOBE_MAP_ELEVATION_JSON_H
#include "elevation-samples.h"

/** Owned incremental decoder for version-one local elevation JSON. */
typedef struct GmElevationJson GmElevationJson;

/** Allocate a decoder and writable input storage.
 * @param length Complete UTF-8 input bytes, at most 16 MiB; zero is permitted.
 * @return Owned decoder, or NULL for an excessive length/allocation failure.
 * @remarks Storage includes one private sentinel byte. Write all declared bytes
 * before stepping. No candidate or uninitialized sample storage is published. */
GmElevationJson *gm_elevation_json_create(uint32_t length);
/** @param decoder Live decoder, or NULL.
 * @return Borrowed writable input until the first valid step, otherwise NULL.
 * @remarks Previously borrowed input must not be modified after stepping. */
uint8_t *gm_elevation_json_input(GmElevationJson *decoder);
/** Advance UTF-8, JSON syntax, metadata and sample validation in order.
 * @param decoder Live decoder containing the complete input.
 * @param max_bytes Positive combined byte budget across all scan phases.
 * @param max_samples Positive budget for newly written samples.
 * @return 0 pending, 1 complete, -1 semantic error, -2 UTF-8 error,
 * -3 allocation failure, -4 invalid call/state, or -5 JSON syntax error.
 * @remarks Zero budgets, NULL and calls after take return -4 without mutation.
 * Terminal calls repeat their status. All UTF-8 precedes all JSON syntax, which
 * precedes semantic validation; duplicate keys use their last value. One initial
 * UTF-8 BOM is ignored. No recursion or input-dependent synchronous rescan is
 * used. String code units, including unpaired escaped surrogates, are preserved.
 * The final values array contains only numbers or null. Numeric heights use
 * binary64 then Float32 with 0.01m plus abs(value)*DBL_EPSILON*4 tolerance,
 * a positive drawing radius and FLT_MAX/2 ceiling. Null writes positive zero.
 * All cells, including a zero/one-cell halo, fit the 1,048,576-cell limit. */
int gm_elevation_json_step(GmElevationJson *decoder, uint32_t max_bytes, uint32_t max_samples);
/** Read fixed progress/metadata without allocation or work increments.
 * @param decoder Live decoder, or NULL.
 * @return Borrowed double[23], or NULL: width,height,stride,rows,count,
 * inputLength,utf8Bytes,syntaxBytes,metadataBytes,valueBytes,completedSamples,
 * tilingScheme,sampleLocation,halo,west,north,east,south,referenceUnits,status,
 * phase,taken,error. Geometry/reference are only public when status is 1.
 * @remarks Tiling is 0 equirectangular/1 web-mercator; location is 0 nodes/1
 * cell-centers. Halo/bounds retain signed zero. Phase is 0 UTF-8,1 syntax,
 * 2 metadata,3 bounds,4 values,5 complete. Semantic error is 1 root fields,
 * 2 metadata,3 dimensions,4 nodes,5 value count,6 bounds fields,7 bounds,
 * or 8 height. Other errors use zero. Reacquire after mutation/heap growth. */
const double *gm_elevation_json_info(const GmElevationJson *decoder);
/** @param decoder Live decoder, or NULL.
 * @return Borrowed uint16_t[referenceUnits] only after completion, else NULL.
 * @remarks UTF-16 code units are not NUL-terminated. Ownership remains with the
 * decoder even after take; copy required metadata before destroying the decoder. */
const uint16_t *gm_elevation_json_reference(const GmElevationJson *decoder);
/** Transfer the completed immutable Samples reference exactly once.
 * @param decoder Live decoder, or NULL.
 * @return Owned Samples without copy/retain/allocation, otherwise NULL.
 * @remarks Metadata/reference remain borrowed from the decoder until destroy. */
GmElevationSamples *gm_elevation_json_take(GmElevationJson *decoder);
/** Release encoded input, parse stack, reference and any untaken Samples.
 * @param decoder Owned decoder, or NULL (harmless). */
void gm_elevation_json_destroy(GmElevationJson *decoder);
#endif
