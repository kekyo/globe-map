// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_PNG_H
#define GLOBE_MAP_ELEVATION_PNG_H
#include "elevation-samples.h"

/** Numeric interpretation of unchanged PNG RGB channels. */
typedef enum {
    GM_ELEVATION_PNG_GSI = 0, /**< Signed 24-bit centimetres; 0x800000 is missing. */
    GM_ELEVATION_PNG_TERRAIN_RGB = 1, /**< Unsigned code / 10 - 10000 metres. */
    GM_ELEVATION_PNG_TERRARIUM = 2 /**< Unsigned code / 256 - 32768 metres. */
} GmElevationPngEncoding;

/** Terminal validation reason; deferred numeric failures remain private until EOF. */
typedef enum {
    GM_ELEVATION_PNG_OK = 0, /**< No terminal validation error. */
    GM_ELEVATION_PNG_SIGNATURE, /**< Missing or incorrect PNG signature. */
    GM_ELEVATION_PNG_CHUNK_BOUNDS, /**< Excess chunk count or invalid length. */
    GM_ELEVATION_PNG_CHUNK_TYPE, /**< Invalid chunk type letters/reserved bit. */
    GM_ELEVATION_PNG_CRC, /**< Chunk CRC mismatch. */
    GM_ELEVATION_PNG_IHDR, /**< Missing, repeated or malformed IHDR. */
    GM_ELEVATION_PNG_DIMENSIONS, /**< IHDR differs from expected dimensions. */
    GM_ELEVATION_PNG_FORMAT, /**< Unsupported bit depth/color/interlace method. */
    GM_ELEVATION_PNG_IDAT, /**< Non-consecutive IDAT chunks. */
    GM_ELEVATION_PNG_IEND, /**< Missing, malformed or non-terminal IEND. */
    GM_ELEVATION_PNG_PLTE, /**< Invalid palette length, position or repetition. */
    GM_ELEVATION_PNG_UNSUPPORTED, /**< tRNS, APNG or unknown critical chunk. */
    GM_ELEVATION_PNG_LENGTH, /**< Expanded scanline bytes are too short/long. */
    GM_ELEVATION_PNG_FILTER, /**< Unknown scanline filter. */
    GM_ELEVATION_PNG_ALPHA, /**< Alpha is neither zero nor 255. */
    GM_ELEVATION_PNG_PRECISION, /**< Height violates range or Float32 precision. */
    GM_ELEVATION_PNG_ALLOCATION /**< Native allocation failed. */
} GmElevationPngError;

/** Incremental PNG container/filter decoder with unpublished immutable Samples.
 * @remarks Deflate is supplied by the host. Every caller must report successful
 * decompression EOF with finish; compressed-stream failures must destroy the job
 * instead. No encoded or expanded input may be changed during a synchronous call. */
typedef struct GmElevationPng GmElevationPng;

/** Allocate encoded input and bounded IDAT metadata, without parsing.
 * @param width Positive columns. @param height Positive rows.
 * @param length Complete PNG length, at most 16 MiB.
 * @param encoding One of GmElevationPngEncoding.
 * @return Owned job, or NULL for invalid dimensions/encoding/size or allocation.
 * @remarks width*height is at most 1,048,576. A zero-length buffer reserves one
 * byte but is rejected by parse_step. At most min(length/12,4096) IDAT slots are
 * reserved without initialization, avoiding growing/copying metadata in a step. */
GmElevationPng *gm_elevation_png_create(uint32_t width, uint32_t height, uint32_t length, int encoding);
/** @param decoder Live job, or NULL.
 * @return Writable borrowed input until the first valid parse_step, else NULL.
 * @remarks Write the declared length before parsing and then never mutate it. */
uint8_t *gm_elevation_png_input(GmElevationPng *decoder);
/** Validate bounded container bytes, including CRC, before accepting expanded data.
 * @param decoder Live job with all encoded bytes written.
 * @param max_bytes Positive maximum encoded bytes visited in this call.
 * @return 0 pending, 1 ready for expanded input, -1 malformed, -3 allocation,
 * or -4 invalid call/state. Zero budget and taken jobs return -4 unchanged.
 * @remarks Each encoded byte is visited once. CRC work is a subset of visits.
 * Repeated calls when ready return 1; terminal failures return their status.
 * Successful parsing allocates the Samples candidate, one uninitialized row,
 * and a reusable 65,536-byte expanded-input scratch buffer. */
int gm_elevation_png_parse_step(GmElevationPng *decoder, uint32_t max_bytes);
/** Borrow a validated IDAT span without allocating or copying.
 * @param decoder Ready, complete or taken live job. @param index Zero-based IDAT.
 * @return Borrowed uint32[2] {inputOffset,length}, or NULL for invalid phase/index.
 * @remarks Zero-length spans are retained. Storage lives until job destruction;
 * reacquire views after Wasm heap growth. Copy the encoded bytes into host-owned
 * storage before queueing them for asynchronous decompression. */
const uint32_t *gm_elevation_png_idat(const GmElevationPng *decoder, uint32_t index);
/** Borrow locked encoded bytes for host copies after full container validation.
 * @param decoder Ready, complete or taken live job.
 * @return Immutable encoded storage, or NULL for invalid phase. */
const uint8_t *gm_elevation_png_encoded(const GmElevationPng *decoder);
/** Borrow reusable expanded-input storage without allocating.
 * @param decoder Ready live job.
 * @return Writable borrowed 65,536-byte buffer, or NULL outside the feed phase.
 * @remarks Used synchronously by the Wasm host before filter_step. No contents
 * survive the next copy. Reacquire after heap growth; never enqueue this view. */
uint8_t *gm_elevation_png_scratch(GmElevationPng *decoder);
/** Admit one whole host decompression chunk before splitting its input.
 * @param decoder Ready live job. @param length Full original expanded chunk size.
 * @return 0 admitted, -1 total overflow, persistent failure, or -4 wrong phase/
 * unfinished prior chunk. Invalid calls do not change state.
 * @remarks Overflow is checked before inspecting any filter in this chunk.
 * Empty chunks are allowed. Each admitted byte must be consumed before the next
 * begin_chunk or finish call. No byte pointer is retained. */
int gm_elevation_png_begin_chunk(GmElevationPng *decoder, uint32_t length);
/** Consume part of an admitted chunk, with bounded byte and completed-cell work.
 * @param decoder Ready job with a matching admitted chunk.
 * @param bytes Borrowed expanded bytes; may be NULL only when length is zero.
 * @param length Available bytes, at most the pending admitted length.
 * @param max_bytes Positive byte budget. @param max_samples Positive cell budget.
 * @return 0 pending EOF, persistent -1/-3 failure, or -4 invalid call unchanged.
 * @remarks info[18] is bytes consumed by this valid call; pass the unconsumed
 * suffix on the next call. Row marker bytes consume byte budget only. Numeric
 * failure is deferred while filtering continues, so later filter/decompression
 * failures retain priority. No completed Samples escape before successful EOF. */
int gm_elevation_png_filter_step(GmElevationPng *decoder, const uint8_t *bytes,
    uint32_t length, uint32_t max_bytes, uint32_t max_samples);
/** Confirm normal decompression EOF after all admitted bytes were consumed.
 * @param decoder Ready job. @return 1 complete, -1 length/numeric failure,
 * persistent terminal status, or -4 invalid phase/pending admitted bytes.
 * @remarks Check exact expanded length before any deferred numeric error.
 * Host decompression failure must not call this function. */
int gm_elevation_png_finish(GmElevationPng *decoder);
/** Read fixed progress and scratch sizes without allocation or work increments.
 * @param decoder Live job, or NULL.
 * @return Borrowed double[20]: width,height,inputLength,containerBytes,crcBytes,
 * idatCount,compressedBytes,channels,admittedBytes,filteredBytes,completedCells,
 * status,phase,taken,chunkRemaining,error,rowBytes,idatCapacityBytes,lastConsumed,
 * scratchBytes.
 * NULL for NULL. Phase is 0 container, 1 expanded input, 2 completed.
 * @remarks status is 0 pending,1 completed,-1 validation,-3 allocation. Invalid
 * calls do not replace it. CompletedCells counts reconstructed pixels, including
 * those after a deferred numeric failure. filteredBytes includes row markers.
 * lastConsumed changes only on valid filter calls. Scratch and metadata are
 * included in gm_elevation_memory ownerBytes; shared payload is never recounted. */
const double *gm_elevation_png_info(GmElevationPng *decoder);
/** Transfer one completed immutable Samples reference without a copy/allocation.
 * @param decoder Live job. @return Owned Samples once, otherwise NULL.
 * @remarks After take, mutating calls return -4; job destruction frees only its
 * remaining input, row and metadata. The transferred Samples remain valid. */
GmElevationSamples *gm_elevation_png_take(GmElevationPng *decoder);
/** Release input, metadata, scratch and any unfinished/untaken Samples.
 * @param decoder Owned job, or NULL (harmless). */
void gm_elevation_png_destroy(GmElevationPng *decoder);
#endif
