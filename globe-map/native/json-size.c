// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "json-size.h"
#include "ryu/ryu.h"

#include <math.h>

uint64_t gm_json_number_size(double value) {
    if (!isfinite(value)) return 4;
    if (value == 0) return 1;

    /* The public Ryu API writes at most 24 bytes in normalized scientific
     * notation. Count its shortest significant digits, then apply ECMAScript's
     * Number::toString decimal placement instead of using Ryu's printed size. */
    char buffer[32];
    int length = d2s_buffered_n(value, buffer);
    int sign = value < 0;
    int at = sign;
    int digits = 0;
    while (at < length && buffer[at] != 'E') {
        if (buffer[at] != '.') ++digits;
        ++at;
    }
    if (at >= length - 1) return GM_JSON_SIZE_INVALID;
    ++at;
    int negative = buffer[at] == '-';
    if (negative) ++at;
    int exponent = 0;
    while (at < length) exponent = exponent * 10 + buffer[at++] - '0';
    if (negative) exponent = -exponent;

    if (exponent >= 0 && exponent < 21) {
        return (uint64_t)(sign + (digits <= exponent + 1 ? exponent + 1 : digits + 1));
    }
    if (exponent < 0 && exponent >= -6) return (uint64_t)(sign + digits + 1 - exponent);
    int magnitude = exponent < 0 ? -exponent : exponent;
    int exponent_digits = magnitude < 10 ? 1 : magnitude < 100 ? 2 : 3;
    /* Scientific output always has an exponent sign, including positive e+. */
    return (uint64_t)(sign + digits + (digits > 1) + 2 + exponent_digits);
}

static uint64_t ascii_size(uint32_t code) {
    if (code == '"' || code == '\\' || code == '\b' || code == '\t' ||
        code == '\n' || code == '\f' || code == '\r') return 2;
    return code < 0x20 ? 6 : 1;
}

uint64_t gm_json_utf8_size(const unsigned char *text, uint32_t length) {
    if (!text && length) return GM_JSON_SIZE_INVALID;
    uint64_t size = 2;
    uint32_t at = 0;
    while (at < length) {
        unsigned char first = text[at++];
        if (first < 0x80) {
            size += ascii_size(first);
            continue;
        }
        uint32_t remaining;
        if (first >= 0xc2 && first <= 0xdf) remaining = 1;
        else if (first >= 0xe0 && first <= 0xef) remaining = 2;
        else if (first >= 0xf0 && first <= 0xf4) remaining = 3;
        else return GM_JSON_SIZE_INVALID;
        if (length - at < remaining) return GM_JSON_SIZE_INVALID;
        unsigned char second = text[at];
        if ((first == 0xe0 && second < 0xa0) || (first == 0xed && second >= 0xa0) ||
            (first == 0xf0 && second < 0x90) || (first == 0xf4 && second >= 0x90)) {
            return GM_JSON_SIZE_INVALID;
        }
        for (uint32_t offset = 0; offset < remaining; ++offset) {
            if ((text[at + offset] & 0xc0) != 0x80) return GM_JSON_SIZE_INVALID;
        }
        at += remaining;
        size += remaining + 1;
    }
    return size;
}

uint64_t gm_json_utf16_size(const uint16_t *text, uint32_t length) {
    if (!text && length) return GM_JSON_SIZE_INVALID;
    uint64_t size = 2;
    uint32_t at = 0;
    while (at < length) {
        uint16_t code = text[at++];
        if (code < 0x80) size += ascii_size(code);
        else if (code < 0x800) size += 2;
        else if (code >= 0xd800 && code <= 0xdfff) {
            if (code < 0xdc00 && at < length && text[at] >= 0xdc00 && text[at] <= 0xdfff) {
                ++at;
                size += 4;
            } else {
                /* Well-formed JSON escapes isolated UTF-16 surrogates, keeping
                 * their original code units instead of replacing them. */
                size += 6;
            }
        } else size += 3;
    }
    return size;
}
