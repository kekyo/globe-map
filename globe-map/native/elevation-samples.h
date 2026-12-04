// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_SAMPLES_H
#define GLOBE_MAP_ELEVATION_SAMPLES_H
#include <stdint.h>

/** Completed immutable metre samples and validity bytes, without a scene datum
 * or geographic interpretation. Every owner holds one explicit reference.
 * @remarks Completed builders guarantee finite valid Float32 values, validity
 * bytes of zero or one, and positive zero for missing cells. A normalization
 * job may share a payload; it must not modify the decoder's original samples.
 * Reference names and geographic metadata are validated by their own owners. */
typedef struct GmElevationSamples GmElevationSamples;

/** Borrow fixed metadata without allocating or changing work counters.
 * @param samples Live completed samples, or NULL.
 * @return Borrowed double[8]: width,height,count,validCount,minimum,maximum,
 * payloadBytes(count*5),references; NULL for NULL input.
 * @remarks Min/max are zero when all samples are missing. Reference metadata
 * may change after retain/release; reacquire JS views after heap growth. */
const double *gm_elevation_samples_info(const GmElevationSamples *samples);
/** @param samples Live completed samples, or NULL.
 * @return Borrowed north-to-south row-major Float32 metres, or NULL.
 * @remarks Missing values are positive zero; valid negative zero is preserved.
 * The immutable array lives until the final release; heap growth invalidates JS views. */
const float *gm_elevation_samples_values(const GmElevationSamples *samples);
/** @param samples Live completed samples, or NULL.
 * @return Borrowed validity bytes, exactly zero or one, or NULL.
 * @remarks The immutable array lives until the final release. No getter allocates. */
const uint8_t *gm_elevation_samples_mask(const GmElevationSamples *samples);
/** Retain completed samples without allocation.
 * @param samples Live completed samples, or NULL.
 * @return One on success, zero for NULL or uint32 reference exhaustion; failure
 * leaves both reference ownership and work counters unchanged. */
int gm_elevation_samples_retain(GmElevationSamples *samples);
/** Release one owned reference; the final release frees all storage.
 * @param samples Owned reference, or NULL (harmless). */
void gm_elevation_samples_release(GmElevationSamples *samples);

/** Control optional cumulative work for elevation samples and decoders.
 * @param enabled Negative reads only, zero disables, positive enables.
 * @return Borrowed double[11]: acceptedInputBytes,utf8Bytes,txtBytes,decodedSamples,
 * completedGrids,successfulAllocations,retains,releases,pngContainerBytes,
 * pngCrcBytes,pngFilterBytes. PNG filter bytes include row markers.
 * @remarks Disabled initially. Input bytes are counted once at the first valid
 * step, excluding the sentinel. Byte/sample counters include failed work.
 * Retains/releases count successful explicit reference operations, including
 * decoder/normalization/halo/digest cleanup. Normalization and halo copying do not
 * increment decodedSamples; completedGrids also includes newly built
 * normalization and halo results, but not shared
 * results that merely transfer an existing reference. Digest jobs only count
 * allocation/retain/release work, not input decoding or completed grids.
 * false-to-true starts peak
 * at current ownership; repeated
 * true preserves peak. Reading/toggling observation does not count as work. */
const double *gm_elevation_observe(int enabled);
/** Read always-current ownership without allocation.
 * @return Borrowed double[8]: decoders,sampleBlocks,sampleReferences,inputBytes,
 * samplePayloadBytes,ownerBytes,totalBytes,peakBytes.
 * @remarks Input includes allocated sentinels and digest metadata; owner bytes
 * include decoder and sample, normalization-job, halo-job and digest-job
 * descriptors, plus PNG IDAT tables and row and expanded-input scratch.
 * The decoder count excludes normalization, halo and digest jobs.
 * Categories include incomplete/temporary allocations,
 * exclude allocator internals and Wasm capacity, and never double-count shared
 * payloads. Peak is the simultaneous total maximum while observation is on. */
const double *gm_elevation_memory(void);
/** Reset peak to current ownership, independently of work and observation mode. */
void gm_elevation_reset_peaks(void);
#endif
