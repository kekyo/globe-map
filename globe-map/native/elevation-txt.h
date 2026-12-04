// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_TXT_H
#define GLOBE_MAP_ELEVATION_TXT_H
#include "elevation-samples.h"

/** Incremental GSI TXT decoder; owns encoded bytes and an unpublished candidate. */
typedef struct GmElevationTxt GmElevationTxt;

/** Allocate one decoder and its writable encoded-input buffer.
 * @param width Positive columns. @param height Positive rows.
 * @param length Complete UTF-8 input length, at most 16 MiB; zero is permitted
 * here and rejected as malformed text by step.
 * @return Owned decoder or NULL for invalid dimensions/size/allocation failure.
 * @remarks width*height must not exceed 1,048,576. No input or samples are
 * published. Input storage has one additional owned sentinel byte. */
GmElevationTxt *gm_elevation_txt_create(uint32_t width, uint32_t height, uint32_t length);
/** @param decoder Live decoder, or NULL.
 * @return Borrowed writable input, or NULL after the first valid step/for NULL.
 * @remarks Write exactly the declared length before stepping, and never modify
 * a previously borrowed pointer after stepping begins. No call allocates. */
uint8_t *gm_elevation_txt_input(GmElevationTxt *decoder);
/** Advance bounded UTF-8 validation followed by bounded numeric parsing.
 * @param decoder Live decoder with its complete input written.
 * @param max_bytes Positive combined UTF-8-plus-TXT byte budget for this call.
 * @param max_samples Positive maximum newly completed cells for this call.
 * @return 0 pending, 1 complete, -1 malformed/range/dimension failure,
 * -2 invalid UTF-8, -3 allocation failure, -4 invalid call/state.
 * @remarks All UTF-8 is validated before numeric grammar, preserving UTF-8
 * error priority. A trailing token consumes a sample budget even when no
 * encoded byte remains. Zero budgets and calls after take return -4 without
 * changing the candidate; repeated calls after completion/failure return the
 * existing terminal status. A valid step locks the writable input.
 * Grammar matches GSI TXT: optional initial BOM, LF/CRLF, one optional trailing
 * newline, exact rows/columns, e for missing, signed integers or decimals with
 * one/two fractional digits (including .1), and no whitespace/exponents.
 * Values use decimal-to-double then Float32 conversion with 0.005 metre error
 * plus abs(value)*DBL_EPSILON*4, a positive drawing radius, and FLT_MAX/2 bound. */
int gm_elevation_txt_step(GmElevationTxt *decoder, uint32_t max_bytes, uint32_t max_samples);
/** Read progress without allocation or work increments.
 * @param decoder Live decoder, or NULL.
 * @return Borrowed double[8]: width,height,inputLength,utf8Bytes,txtBytes,
 * completedSamples,status,taken; NULL for NULL. Status is the persistent 0/1 or
 * -1/-2/-3 result; invalid calls do not replace it. Reacquire after mutation. */
const double *gm_elevation_txt_info(GmElevationTxt *decoder);
/** Transfer the completed sample reference exactly once, without allocation.
 * @param decoder Live decoder, or NULL.
 * @return Owned immutable samples, or NULL unless complete and not yet taken.
 * @remarks Taking does not retain/copy samples. Afterwards step returns -4;
 * decoder destruction still releases its encoded input and descriptor. */
GmElevationSamples *gm_elevation_txt_take(GmElevationTxt *decoder);
/** Release input and any unfinished/untaken samples.
 * @param decoder Owned decoder, or NULL (harmless). */
void gm_elevation_txt_destroy(GmElevationTxt *decoder);
#endif
