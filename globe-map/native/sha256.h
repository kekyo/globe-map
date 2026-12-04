// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GM_SHA256_H
#define GM_SHA256_H

#include <stdint.h>

/** Caller-owned, allocation-free SHA-256 state for byte-aligned input.
 * @remarks Reset before use. Members are implementation state and must not be
 * modified by callers. Independent states may be used concurrently. Input and
 * output buffers must not overlap this state. This internal helper supports
 * content digests; it does not expose a general cryptographic service. */
typedef struct {
    uint32_t state[8]; /**< Chaining words for all complete input blocks. */
    uint8_t block[64]; /**< Pending input bytes, followed by unused storage. */
    uint32_t used; /**< Pending byte count, equal to total_bytes modulo 64. */
    uint64_t total_bytes; /**< Accepted input bytes, at most UINT64_MAX / 8. */
} GmSha256;

/** Initialize or reuse a state for an empty message.
 * @param context Caller-owned storage; NULL is a no-op.
 * @remarks Performs no allocation and retains no previous input. */
void gm_sha256_reset(GmSha256 *context);

/** Append bytes without retaining the input buffer.
 * @param context Initialized state, not overlapping bytes.
 * @param bytes Readable input; NULL is allowed only when length is zero.
 * @param length Number of bytes to append.
 * @return 1 on success; 0 for NULL arguments, inconsistent length bookkeeping,
 * or a total exceeding UINT64_MAX / 8 bytes. Failure leaves the state unchanged.
 * @remarks Processes O(length + 1) work with fixed storage and no allocation.
 * The byte limit keeps the bit length strictly below 2^64, as SHA-256 requires.
 * A successful zero-length update leaves the state unchanged. */
int gm_sha256_update(GmSha256 *context, const uint8_t *bytes, uint32_t length);

/** Obtain the digest of the accepted prefix without consuming the state.
 * @param context Initialized state, not overlapping digest.
 * @param digest Writable storage for the 32 digest bytes in standard byte order.
 * @return 1 on success; 0 for NULL arguments or inconsistent length bookkeeping.
 * Failure leaves digest unchanged. The state is unchanged in either case.
 * @remarks May be repeated, followed by more input, or followed by reset.
 * Uses a fixed state copy and at most two padding blocks, with no allocation. */
int gm_sha256_finish(const GmSha256 *context, uint8_t digest[32]);

#endif
