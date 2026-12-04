// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_JSON_NUMBER_H
#define GLOBE_MAP_JSON_NUMBER_H
#include <stdint.h>

/** Maximum bytes in one complete JSON number token, including sign/exponent. */
#define GM_JSON_NUMBER_INPUT_LIMIT (16u * 1024u * 1024u)
/** Digits retained from the first nonzero mantissa digit, including later zeros. */
#define GM_JSON_NUMBER_DIGITS 1100u

/** Caller-owned incremental JSON number state with no dynamic storage.
 * @remarks Call reset before the first push. Members are implementation state;
 * callers must not modify them directly. Input bytes are consumed immediately,
 * and no source pointer is retained. A failed push remains failed until reset.
 * Finishing does not consume or lock the state: it may be repeated, and further
 * bytes may extend an otherwise complete prefix before its final delimiter. */
typedef struct GmJsonNumber {
    char digits[GM_JSON_NUMBER_DIGITS]; /**< Retained mantissa prefix, not NUL-terminated. */
    uint32_t length; /**< Inspected token bytes, bounded by the input limit. */
    uint32_t kept; /**< Initialized digits in the retained prefix. */
    uint32_t integer_digits; /**< Mantissa digits preceding the decimal point. */
    uint32_t leading_zeros; /**< Mantissa zeros before the first nonzero digit. */
    uint32_t exponent; /**< Explicit exponent magnitude, saturated beyond input-length cancellation. */
    uint8_t phase; /**< Internal JSON grammar state, including persistent failure. */
    uint8_t negative; /**< Whether the token began with a minus sign. */
    uint8_t exponent_negative; /**< Whether the explicit exponent has a minus sign. */
    uint8_t sticky; /**< Whether any discarded mantissa digit was nonzero. */
} GmJsonNumber;

/** Initialize or reuse fixed storage for an empty number token.
 * @param state Caller-owned storage, or NULL (harmless).
 * @remarks Does not allocate or retain any previously supplied input. */
void gm_json_number_reset(GmJsonNumber *state);

/** Consume exactly one byte of a JSON number, excluding surrounding delimiters.
 * @param state Initialized state, or NULL.
 * @param byte Next token byte. Only strict JSON number grammar is accepted.
 * @return One when the byte forms a valid prefix; zero for NULL, persistent
 * failure, invalid syntax, or input beyond 16 MiB. Failure is latched.
 * @remarks Valid prefixes may still require more bytes before finish succeeds.
 * Whitespace, a leading plus, leading integer zeros, nondecimal syntax,
 * Infinity and NaN are rejected. Each call performs constant work and allocates
 * nothing, including after the retained mantissa/exponent capacities are full. */
int gm_json_number_push(GmJsonNumber *state, uint8_t byte);

/** Convert a complete token without modifying its state or scanning its input.
 * @param state Initialized state, or NULL.
 * @param out Receives the binary64 value on success; NULL is rejected.
 * @return One for complete JSON number grammar; zero otherwise, leaving out
 * unchanged. Repeated calls have the same result, including signed zero.
 * @remarks At most one strtod call receives fewer than 1120 bytes. All storage
 * is fixed-size and no dynamic allocation is performed directly. Conversion
 * assumes IEEE binary64 and round-to-nearest, ties-to-even. Short decimals
 * with an exactly representable coefficient and scale need no libc call. The fallback text
 * contains only an unsigned integer mantissa and exponent, without a decimal
 * point; sign is applied after conversion. Overflow produces signed infinity,
 * and underflow preserves sign. The caller applies any semantic range limits. */
int gm_json_number_finish(const GmJsonNumber *state, double *out);
#endif
