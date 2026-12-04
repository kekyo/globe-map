// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-txt.h"
#include "elevation-samples-internal.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

struct GmElevationTxt {
    uint8_t *input;
    GmElevationSamples *samples;
    uint32_t width, height, length, utf8_position, position, completed;
    uint32_t row, column, token_length, integer_digits, significant_digits, fraction_digits;
    unsigned utf8_remaining, utf8_minimum, utf8_maximum, bom;
    int started, taken, status, carriage_return, decimal, missing;
    /* Leading integer zeros are discarded while scanning. At most a sign,
       39 significant integer digits, a dot and two fractional digits survive. */
    char token[48];
    unsigned token_size;
    double info[8];
};

GmElevationTxt *gm_elevation_txt_create(uint32_t width, uint32_t height, uint32_t length) {
    if (!width || !height || width > 1048576u / height || length > 16u * 1024 * 1024)
        return NULL;
    GmElevationTxt *d = gm_elevation_allocate(sizeof(*d), GM_ELEVATION_OWNER_BYTES);
    if (!d) return NULL;
    memset(d, 0, sizeof(*d));
    d->width = width; d->height = height; d->length = length;
    gm_elevation_decoder_count(1);
    d->input = gm_elevation_allocate((size_t)length + 1, GM_ELEVATION_INPUT_BYTES);
    if (!d->input) { gm_elevation_txt_destroy(d); return NULL; }
    d->input[length] = 0;
    return d;
}

uint8_t *gm_elevation_txt_input(GmElevationTxt *d) {
    return d && !d->started ? d->input : NULL;
}

/* The first pass accepts only Unicode scalar UTF-8. Numeric parsing cannot
   hide a later encoding error, matching fatal TextDecoder before TXT grammar. */
static int validate_byte(GmElevationTxt *d, uint8_t byte) {
    if (d->utf8_remaining) {
        if (byte < d->utf8_minimum || byte > d->utf8_maximum) return 0;
        --d->utf8_remaining; d->utf8_minimum = 0x80; d->utf8_maximum = 0xbf;
        return 1;
    }
    d->utf8_minimum = 0x80; d->utf8_maximum = 0xbf;
    if (byte < 0x80) return 1;
    if (byte >= 0xc2 && byte <= 0xdf) d->utf8_remaining = 1;
    else if (byte >= 0xe0 && byte <= 0xef) {
        d->utf8_remaining = 2;
        if (byte == 0xe0) d->utf8_minimum = 0xa0;
        if (byte == 0xed) d->utf8_maximum = 0x9f;
    } else if (byte >= 0xf0 && byte <= 0xf4) {
        d->utf8_remaining = 3;
        if (byte == 0xf0) d->utf8_minimum = 0x90;
        if (byte == 0xf4) d->utf8_maximum = 0x8f;
    } else return 0;
    return 1;
}

static void reset_token(GmElevationTxt *d) {
    d->token_length = d->integer_digits = d->significant_digits = d->fraction_digits = 0;
    d->token_size = 0; d->decimal = d->missing = 0;
}

static int token_byte(GmElevationTxt *d, uint8_t byte) {
    if (!d->token_length && byte == 'e') {
        d->missing = 1; ++d->token_length; return 1;
    }
    if (d->missing) return 0;
    if (!d->token_length && (byte == '+' || byte == '-')) {
        d->token[d->token_size++] = (char)byte; ++d->token_length; return 1;
    }
    if (byte >= '0' && byte <= '9') {
        if (d->decimal) {
            if (d->fraction_digits == 2) return 0;
            d->token[d->token_size++] = (char)byte; ++d->fraction_digits;
        } else {
            d->integer_digits = 1;
            if (d->significant_digits || byte != '0') {
                if (d->significant_digits == 39) return 0;
                d->token[d->token_size++] = (char)byte; ++d->significant_digits;
            }
        }
        ++d->token_length; return 1;
    }
    if (byte == '.' && !d->decimal) {
        if (!d->significant_digits) d->token[d->token_size++] = '0';
        d->token[d->token_size++] = '.'; d->decimal = 1; ++d->token_length;
        return 1;
    }
    return 0;
}

static int complete_token(GmElevationTxt *d) {
    if (!d->token_length || d->completed >= d->width * d->height) return 0;
    float value = 0;
    if (!d->missing) {
        if ((!d->integer_digits && !d->fraction_digits) || (d->decimal && !d->fraction_digits))
            return 0;
        if (!d->decimal && !d->significant_digits) d->token[d->token_size++] = '0';
        d->token[d->token_size] = 0;
        char *end;
        /* strtod sees a bounded canonical decimal, never the potentially
           sixteen-megabyte source token. Convert via double just like Number. */
        double original = strtod(d->token, &end);
        value = (float)original;
        if (*end || !isfinite(original) || !isfinite(value) || value <= -6378137.0 ||
            value > FLT_MAX / 2 || fabs((double)value - original) >
            0.005 + fabs(original) * DBL_EPSILON * 4) return 0;
    }
    gm_elevation_samples_put(d->samples, d->completed, value, !d->missing);
    ++d->completed;
    gm_elevation_count(GM_ELEVATION_SAMPLE_WORK, 1);
    reset_token(d);
    return 1;
}

static int finish_grid(GmElevationTxt *d) {
    gm_elevation_samples_finish(d->samples);
    return d->status = 1;
}

int gm_elevation_txt_step(GmElevationTxt *d, uint32_t max_bytes, uint32_t max_samples) {
    if (!d || !max_bytes || !max_samples || d->taken) return -4;
    if (d->status) return d->status;
    if (!d->started) {
        d->started = 1;
        gm_elevation_count(GM_ELEVATION_INPUT_WORK, d->length);
    }
    uint32_t bytes = max_bytes, samples = max_samples;
    while (d->utf8_position < d->length && bytes) {
        uint8_t byte = d->input[d->utf8_position++]; --bytes;
        gm_elevation_count(GM_ELEVATION_UTF8_WORK, 1);
        if (!validate_byte(d, byte)) return d->status = -2;
    }
    if (d->utf8_position < d->length) return 0;
    if (d->utf8_remaining) return d->status = -2;
    if (!d->samples) {
        if (!d->length) return d->status = -1;
        d->samples = gm_elevation_samples_build(d->width, d->height);
        if (!d->samples) return d->status = -3;
        d->bom = d->length >= 3 && !memcmp(d->input, "\xef\xbb\xbf", 3) ? 3 : 0;
    }
    while (d->position < d->length && bytes && samples) {
        uint8_t byte = d->input[d->position++]; --bytes;
        gm_elevation_count(GM_ELEVATION_TXT_WORK, 1);
        if (d->position <= d->bom) continue;
        if (d->row >= d->height) return d->status = -1;
        if (d->carriage_return && byte != '\n') return d->status = -1;
        if (byte == '\r') { d->carriage_return = 1; continue; }
        if (byte == ',' || byte == '\n') {
            if (!complete_token(d)) return d->status = -1;
            --samples;
            if (byte == ',') {
                if (++d->column >= d->width) return d->status = -1;
            } else {
                if (d->column + 1 != d->width) return d->status = -1;
                ++d->row; d->column = 0; d->carriage_return = 0;
            }
        } else if (!token_byte(d, byte)) return d->status = -1;
    }
    if (d->position < d->length) return 0;
    if (d->carriage_return) return d->status = -1;
    if (d->row == d->height) return finish_grid(d);
    /* EOF completes a final cell without consuming another input byte, but
       still spends one sample budget; a split before EOF remains resumable. */
    if (!samples) return 0;
    if (!complete_token(d) || d->column + 1 != d->width || d->row + 1 != d->height)
        return d->status = -1;
    return finish_grid(d);
}

const double *gm_elevation_txt_info(GmElevationTxt *d) {
    if (!d) return NULL;
    d->info[0] = d->width; d->info[1] = d->height; d->info[2] = d->length;
    d->info[3] = d->utf8_position; d->info[4] = d->position; d->info[5] = d->completed;
    d->info[6] = d->status; d->info[7] = d->taken;
    return d->info;
}
GmElevationSamples *gm_elevation_txt_take(GmElevationTxt *d) {
    if (!d || d->status != 1 || d->taken) return NULL;
    GmElevationSamples *samples = d->samples;
    d->samples = NULL; d->taken = 1;
    return samples;
}
void gm_elevation_txt_destroy(GmElevationTxt *d) {
    if (!d) return;
    gm_elevation_samples_release(d->samples);
    gm_elevation_free(d->input, (size_t)d->length + 1, GM_ELEVATION_INPUT_BYTES);
    gm_elevation_decoder_count(-1);
    gm_elevation_free(d, sizeof(*d), GM_ELEVATION_OWNER_BYTES);
}
