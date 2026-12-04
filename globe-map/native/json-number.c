// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "json-number.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#if FLT_RADIX != 2 || DBL_MANT_DIG != 53 || DBL_MAX_EXP != 1024 || DBL_MIN_EXP != -1021
#error JSON number conversion requires IEEE binary64 doubles.
#endif

enum {
    NUMBER_START, NUMBER_SIGN, NUMBER_ZERO, NUMBER_INTEGER, NUMBER_DOT,
    NUMBER_FRACTION, NUMBER_EXPONENT, NUMBER_EXPONENT_SIGN,
    NUMBER_EXPONENT_DIGITS, NUMBER_FAILED
};

/* The mantissa's decimal-point adjustment is bounded by the source length.
   This larger cap cannot lose an exponent that cancels back into binary64. */
#define EXPONENT_LIMIT (GM_JSON_NUMBER_INPUT_LIMIT + 2048u)

void gm_json_number_reset(GmJsonNumber *state) {
    if (state) memset(state, 0, sizeof(*state));
}

static void mantissa_digit(GmJsonNumber *state, uint8_t byte, int integer) {
    if (integer) ++state->integer_digits;
    if (!state->kept && byte == '0') {
        ++state->leading_zeros;
    } else if (state->kept < GM_JSON_NUMBER_DIGITS) {
        state->digits[state->kept++] = (char)byte;
    } else if (byte != '0') {
        state->sticky = 1;
    }
}

static void exponent_digit(GmJsonNumber *state, uint8_t byte) {
    if (state->exponent < EXPONENT_LIMIT) {
        /* Even this intermediate is below UINT32_MAX at the fixed input limit. */
        uint32_t next = state->exponent * 10u + (uint32_t)(byte - '0');
        state->exponent = next < EXPONENT_LIMIT ? next : EXPONENT_LIMIT;
    }
}

int gm_json_number_push(GmJsonNumber *state, uint8_t byte) {
    if (!state || state->phase == NUMBER_FAILED) return 0;
    if (state->length == GM_JSON_NUMBER_INPUT_LIMIT) {
        state->phase = NUMBER_FAILED;
        return 0;
    }
    ++state->length;
    if (byte >= '0' && byte <= '9') {
        switch (state->phase) {
        case NUMBER_START:
        case NUMBER_SIGN:
            state->phase = byte == '0' ? NUMBER_ZERO : NUMBER_INTEGER;
            mantissa_digit(state, byte, 1);
            return 1;
        case NUMBER_INTEGER:
            mantissa_digit(state, byte, 1);
            return 1;
        case NUMBER_DOT:
        case NUMBER_FRACTION:
            state->phase = NUMBER_FRACTION;
            mantissa_digit(state, byte, 0);
            return 1;
        case NUMBER_EXPONENT:
        case NUMBER_EXPONENT_SIGN:
        case NUMBER_EXPONENT_DIGITS:
            state->phase = NUMBER_EXPONENT_DIGITS;
            exponent_digit(state, byte);
            return 1;
        default:
            break;
        }
    } else if (byte == '-' && state->phase == NUMBER_START) {
        state->negative = 1;
        state->phase = NUMBER_SIGN;
        return 1;
    } else if ((byte == '+' || byte == '-') && state->phase == NUMBER_EXPONENT) {
        state->exponent_negative = byte == '-';
        state->phase = NUMBER_EXPONENT_SIGN;
        return 1;
    } else if (byte == '.' && (state->phase == NUMBER_ZERO || state->phase == NUMBER_INTEGER)) {
        state->phase = NUMBER_DOT;
        return 1;
    } else if ((byte == 'e' || byte == 'E') &&
        (state->phase == NUMBER_ZERO || state->phase == NUMBER_INTEGER || state->phase == NUMBER_FRACTION)) {
        state->phase = NUMBER_EXPONENT;
        return 1;
    }
    state->phase = NUMBER_FAILED;
    return 0;
}

int gm_json_number_finish(const GmJsonNumber *state, double *out) {
    if (!state || !out || (state->phase != NUMBER_ZERO && state->phase != NUMBER_INTEGER &&
        state->phase != NUMBER_FRACTION && state->phase != NUMBER_EXPONENT_DIGITS)) return 0;
    double magnitude = 0;
    if (state->kept) {
        int64_t exponent = state->exponent_negative ? -(int64_t)state->exponent : (int64_t)state->exponent;
        exponent += (int64_t)state->integer_digits - (int64_t)state->leading_zeros - 1;
        int64_t scale = exponent - (int64_t)state->kept + 1;
        if (state->kept <= 15 && scale >= -15 && scale <= 15) {
            /* Both operands are exactly representable integers. One binary64
               multiply or divide rounds the original decimal just once. */
            static const double powers[] = {
                1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7,
                1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15
            };
            uint64_t coefficient = 0;
            for (uint32_t i = 0; i < state->kept; ++i)
                coefficient = coefficient * 10u + (unsigned)(state->digits[i] - '0');
            magnitude = scale < 0 ? (double)coefficient / powers[-scale] : (double)coefficient * powers[scale];
        } else if (exponent >= 309) {
            magnitude = INFINITY;
        } else if (exponent >= -324) {
            char token[1120];
            uint32_t length = state->kept;
            memcpy(token, state->digits, length);
            /* Binary64 midpoints have at most 768 significant decimal digits:
               their fractional coefficient is bounded by (2^54-1)*5^1075.
               No midpoint lies inside a 1100-digit prefix interval. A nonzero
               discarded tail may therefore become a final 1 in that interval.
               See https://github.com/google/double-conversion/blob/master/double-conversion/string-to-double.cc
               (significant-digit bound and nonzero_digit_dropped). No code is copied. */
            if (state->sticky) token[length++] = '1';
            exponent -= (int64_t)length - 1;
            token[length++] = 'e';
            if (exponent < 0) {
                token[length++] = '-';
                exponent = -exponent;
            }
            char reversed[5];
            unsigned count = 0;
            do {
                reversed[count++] = (char)('0' + exponent % 10);
                exponent /= 10;
            } while (exponent);
            while (count) token[length++] = reversed[--count];
            token[length] = 0;
            char *end;
            magnitude = strtod(token, &end);
            if (end != token + length) return 0;
        }
    }
    /* Convert only a positive magnitude: this shares the same rounding path for
       both signs, including the negative subnormal midpoints and negative zero.
       Number rounding: https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type */
    *out = state->negative ? -magnitude : magnitude;
    return 1;
}
