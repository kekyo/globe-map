// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GM_JSON_SIZE_H
#define GM_JSON_SIZE_H

#include <stdint.h>

/** Rejected input; no valid result from these bounded helpers equals this value. */
#define GM_JSON_SIZE_INVALID UINT64_MAX

/** Count the UTF-8 bytes of JSON.stringify applied to a JavaScript Number.
 * @param value IEEE 754 binary64 value, including nonfinite values.
 * @return Decimal representation length; both zeros count as 1, and NaN or
 * either infinity count as the JSON literal null (4). No trailing NUL is counted.
 * GM_JSON_SIZE_INVALID indicates an unexpected decimal-converter output format.
 * @remarks This does not validate a caller's finite-number input policy. Uses
 * the public allocation-free Ryu d2s_buffered_n API with fixed stack storage.
 * Ryu is pinned at https://github.com/ulfjack/ryu/tree/4c0618b0e44f7ef027ebae05d2cc7812048f7c8f.
 * Neither allocates nor retains input or output storage. */
uint64_t gm_json_number_size(double value);

/** Count quoted JSON string bytes for valid Unicode scalar values in UTF-8.
 * @param text Borrowed readable bytes; NULL is allowed only when length is zero.
 * Embedded NUL bytes are ordinary string content, not terminators.
 * @param length Number of input bytes, not Unicode code points.
 * @return Size including both quotes and JSON escapes, excluding a trailing NUL;
 * GM_JSON_SIZE_INVALID for NULL nonempty input or malformed UTF-8 (including
 * overlong sequences, encoded surrogates and values above U+10FFFF).
 * @remarks Never allocates, writes input or retains its pointer. A uint32_t
 * input length bounds the result by 6 * UINT32_MAX + 2, safely within uint64_t. */
uint64_t gm_json_utf8_size(const unsigned char *text, uint32_t length);

/** Count quoted well-formed JSON string bytes from JavaScript UTF-16 code units.
 * @param text Borrowed readable uint16_t code units in host byte order;
 * NULL is allowed only when length is zero. No terminator is required.
 * @param length Number of UTF-16 code units, not Unicode code points or bytes.
 * @return Size including both quotes and escapes, excluding a trailing NUL;
 * GM_JSON_SIZE_INVALID only for NULL nonempty input. Every code-unit sequence is
 * accepted: valid surrogate pairs count as four UTF-8 bytes and isolated high or
 * low surrogates count as a six-byte backslash-u escape, without replacement.
 * @remarks Never allocates, writes input or retains its pointer. A uint32_t
 * input length bounds the result by 6 * UINT32_MAX + 2, safely within uint64_t. */
uint64_t gm_json_utf16_size(const uint16_t *text, uint32_t length);

#endif
