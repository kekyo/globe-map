// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_DIGEST_H
#define GLOBE_MAP_ELEVATION_DIGEST_H
#include "elevation-samples.h"

/** Owned incremental content digest, retaining immutable Samples until destroy. */
typedef struct GmElevationDigest GmElevationDigest;

/** Retain Samples and allocate only a job and its metadata input.
 * @param samples Live completed immutable Samples, including synthesized halos.
 * @param metadata_length Complete metadata byte length; zero is allowed.
 * @return Owned job, or NULL for invalid Samples, reference exhaustion, an
 * unrepresentable allocation size, or allocation failure. Failure keeps the
 * caller's Samples reference intact and releases every candidate allocation.
 * @remarks Metadata is opaque; the caller supplies the canonical UTF-8 encoding
 * and writes every byte before the first step. No JSON input limit is imposed.
 * Metadata belongs to input-byte accounting; the fixed job belongs to owner-byte
 * accounting. The retained sample payload is never cloned or counted twice. */
GmElevationDigest *gm_elevation_digest_create(GmElevationSamples *samples,
                                             uint32_t metadata_length);
/** @param job Live job, or NULL.
 * @return Borrowed writable metadata until the first valid step, otherwise NULL.
 * @remarks Empty metadata has a non-NULL pointer but no writable bytes. Earlier
 * borrowed input must not be modified after stepping. Ownership remains with
 * the job; heap growth invalidates JS views. No getter allocates. */
uint8_t *gm_elevation_digest_input(GmElevationDigest *job);
/** Hash the next bounded portion of the canonical content.
 * @param job Live job with all metadata bytes initialized.
 * @param max_bytes Positive combined byte budget across all four segments.
 * @return 0 pending, 1 complete, or -4 for NULL/zero budget without mutation.
 * Valid calls after completion repeat 1 without work or mutation.
 * @remarks Order is LE32 metadata length, all metadata bytes, all stored Float32
 * values serialized LE, then all validity bytes. Signed zero in values is kept;
 * the completed Samples contract supplies positive zero for missing cells.
 * Partial four-byte values resume exactly at the next byte. No allocation or
 * input-sized temporary storage is used. Final SHA-256 padding adds at most two
 * fixed blocks beyond the input budget: total work is O(max_bytes + 1).
 * Requires IEEE binary32 float storage on the supported host/WASM targets.
 * Progress is per job; hashing does not count as input decoding or new Samples. */
int gm_elevation_digest_step(GmElevationDigest *job, uint32_t max_bytes);
/** Read fixed metadata/progress without allocation or work increments.
 * @param job Live job, or NULL.
 * @return Borrowed double[8], or NULL: metadataLength,sampleCount,totalBytes,
 * processedBytes,metadataBytes,valueBytes,maskBytes,status. Status is 0/1.
 * @remarks Counts include stored halo cells. Prefix bytes are the difference
 * between processedBytes and the three segment counts. Total and progress can
 * exceed uint32, but are exactly representable doubles. Reacquire after mutation
 * or heap growth. The decoder count excludes this job. */
const double *gm_elevation_digest_info(const GmElevationDigest *job);
/** @param job Live job, or NULL.
 * @return Borrowed standard-order SHA-256 bytes[32] only after completion,
 * otherwise NULL. The result remains valid until destroy and may be read again.
 * @remarks Samples are still retained after completion; no reference transfers.
 * Copy the result before destroy and reacquire JS views after heap growth. */
const uint8_t *gm_elevation_digest_result(const GmElevationDigest *job);
/** Release metadata, the retained Samples reference, and the fixed job.
 * @param job Owned partial/completed job, or NULL (harmless). */
void gm_elevation_digest_destroy(GmElevationDigest *job);
#endif
