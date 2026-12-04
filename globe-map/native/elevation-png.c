// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-png.h"
#include "elevation-samples-internal.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

struct GmElevationPng {
    uint8_t *input, *row, *scratch;
    uint32_t *idat;
    GmElevationSamples *samples;
    uint32_t width, height, length, idat_capacity, idat_count, compressed;
    uint32_t position, chunks, chunk_start, chunk_length, chunk_position, crc, stored_crc;
    uint32_t crc_bytes, channels, stride, expected, admitted, filtered, completed;
    uint32_t remaining, column, row_index, last_consumed;
    uint8_t type[4], pixel[4], upper_left[4];
    int encoding, started, taken, status, phase, idat_phase, palette, ended;
    int in_chunk, filter_marker, filter, numeric_error, error;
    double info[20];
};

/* Reflected CRC-32, two four-bit reductions per input byte. These constants
   follow the PNG polynomial; no table initialization or per-job scan is needed.
   https://www.w3.org/TR/png-3/#5CRC-algorithm */
static const uint32_t crc_nibbles[16] = {
    0x00000000u, 0x1db71064u, 0x3b6e20c8u, 0x26d930acu,
    0x76dc4190u, 0x6b6b51f4u, 0x4db26158u, 0x5005713cu,
    0xedb88320u, 0xf00f9344u, 0xd6d6a3e8u, 0xcb61b38cu,
    0x9b64c2b0u, 0x86d3d2d4u, 0xa00ae278u, 0xbdbdf21cu
};

static uint32_t update_crc(uint32_t crc, uint8_t byte) {
    crc ^= byte;
    crc = (crc >> 4) ^ crc_nibbles[crc & 15u];
    return (crc >> 4) ^ crc_nibbles[crc & 15u];
}

static uint32_t read_u32(const uint8_t *bytes) {
    return (uint32_t)bytes[0] << 24 | (uint32_t)bytes[1] << 16 |
        (uint32_t)bytes[2] << 8 | bytes[3];
}

static int fail(GmElevationPng *d, int error) {
    d->error = error;
    return d->status = error == GM_ELEVATION_PNG_ALLOCATION ? -3 : -1;
}

GmElevationPng *gm_elevation_png_create(uint32_t width, uint32_t height, uint32_t length, int encoding) {
    if (!width || !height || width > 1048576u / height || length > 16u * 1024 * 1024 ||
        encoding < GM_ELEVATION_PNG_GSI || encoding > GM_ELEVATION_PNG_TERRARIUM) return NULL;
    GmElevationPng *d = gm_elevation_allocate(sizeof(*d), GM_ELEVATION_OWNER_BYTES);
    if (!d) return NULL;
    memset(d, 0, sizeof(*d));
    gm_elevation_decoder_count(1);
    d->width = width; d->height = height; d->length = length; d->encoding = encoding;
    d->idat_capacity = length / 12;
    if (d->idat_capacity > 4096) d->idat_capacity = 4096;
    d->input = gm_elevation_allocate(length ? length : 1, GM_ELEVATION_INPUT_BYTES);
    if (!d->input) { gm_elevation_png_destroy(d); return NULL; }
    if (d->idat_capacity) {
        /* Reserve once, without initializing unused entries. Even byte-budget
           one never triggers an unbounded reallocation/copy of earlier spans. */
        d->idat = gm_elevation_allocate((size_t)d->idat_capacity * 2 * sizeof(uint32_t), GM_ELEVATION_OWNER_BYTES);
        if (!d->idat) { gm_elevation_png_destroy(d); return NULL; }
    }
    return d;
}

uint8_t *gm_elevation_png_input(GmElevationPng *d) { return d && !d->started ? d->input : NULL; }

static int complete_chunk(GmElevationPng *d) {
    const uint8_t *data = d->input + d->chunk_start + 8;
    uint32_t length = d->chunk_length;
    if ((d->crc ^ 0xffffffffu) != d->stored_crc) return fail(d, GM_ELEVATION_PNG_CRC);
    if (d->chunk_start == 8 && memcmp(d->type, "IHDR", 4)) return fail(d, GM_ELEVATION_PNG_IHDR);
    if (!memcmp(d->type, "IHDR", 4)) {
        if (d->chunk_start != 8 || length != 13) return fail(d, GM_ELEVATION_PNG_IHDR);
        if (read_u32(data) != d->width || read_u32(data + 4) != d->height)
            return fail(d, GM_ELEVATION_PNG_DIMENSIONS);
        if (data[8] != 8 || (data[9] != 2 && data[9] != 6) || data[10] || data[11] || data[12])
            return fail(d, GM_ELEVATION_PNG_FORMAT);
        d->channels = data[9] == 2 ? 3 : 4;
    } else if (!memcmp(d->type, "IDAT", 4)) {
        if (d->idat_phase == 2) return fail(d, GM_ELEVATION_PNG_IDAT);
        d->idat_phase = 1;
        /* Every span corresponds to a counted chunk; the initial reservation
           bounds the maximum number possible within the declared PNG length. */
        d->idat[d->idat_count * 2] = d->chunk_start + 8;
        d->idat[d->idat_count * 2 + 1] = length;
        ++d->idat_count;
        d->compressed += length;
    } else {
        if (d->idat_phase == 1) d->idat_phase = 2;
        if (!memcmp(d->type, "IEND", 4)) {
            if (length || !d->compressed || d->position != d->length)
                return fail(d, GM_ELEVATION_PNG_IEND);
            d->ended = 1;
        } else if (!memcmp(d->type, "PLTE", 4)) {
            if (d->palette || d->idat_phase || !length || length > 768 || length % 3)
                return fail(d, GM_ELEVATION_PNG_PLTE);
            d->palette = 1;
        } else if (!memcmp(d->type, "tRNS", 4) || !memcmp(d->type, "acTL", 4) ||
            !memcmp(d->type, "fcTL", 4) || !memcmp(d->type, "fdAT", 4) || !(d->type[0] & 32))
            return fail(d, GM_ELEVATION_PNG_UNSUPPORTED);
        /* Ancillary metadata is CRC-checked, never used for a color transform. */
    }
    d->in_chunk = 0;
    return 0;
}

static int ready(GmElevationPng *d) {
    if (!d->ended) return fail(d, GM_ELEVATION_PNG_IEND);
    d->stride = d->width * d->channels;
    d->expected = (d->stride + 1) * d->height;
    d->samples = gm_elevation_samples_build(d->width, d->height);
    if (!d->samples) return fail(d, GM_ELEVATION_PNG_ALLOCATION);
    d->row = gm_elevation_allocate(d->stride, GM_ELEVATION_OWNER_BYTES);
    if (!d->row) return fail(d, GM_ELEVATION_PNG_ALLOCATION);
    d->scratch = gm_elevation_allocate(65536, GM_ELEVATION_OWNER_BYTES);
    if (!d->scratch) return fail(d, GM_ELEVATION_PNG_ALLOCATION);
    d->filter_marker = 1;
    d->phase = 1;
    return 1;
}

static int parse_step(GmElevationPng *d, uint32_t max_bytes) {
    static const uint8_t signature[8] = {137, 80, 78, 71, 13, 10, 26, 10};
    if (!d || !max_bytes || d->taken) return -4;
    if (d->status < 0) return d->status;
    if (d->phase) return 1;
    if (!d->started) {
        d->started = 1;
        gm_elevation_count(GM_ELEVATION_INPUT_WORK, d->length);
        if (d->length < 33) return fail(d, GM_ELEVATION_PNG_SIGNATURE);
    }
    while (d->position < d->length && max_bytes) {
        if (d->position < 8) {
            uint8_t byte = d->input[d->position++]; --max_bytes;
            if (byte != signature[d->position - 1]) return fail(d, GM_ELEVATION_PNG_SIGNATURE);
            continue;
        }
        if (!d->in_chunk) {
            if (++d->chunks > 4096 || d->length - d->position < 12)
                return fail(d, GM_ELEVATION_PNG_CHUNK_BOUNDS);
            d->chunk_start = d->position; d->chunk_length = d->chunk_position = 0;
            d->crc = 0xffffffffu; d->stored_crc = 0; d->in_chunk = 1;
        }
        uint32_t index = d->chunk_position++;
        uint8_t byte = d->input[d->position++]; --max_bytes;
        if (index < 4) {
            d->chunk_length = (d->chunk_length << 8) | byte;
            if (index == 3 && (d->chunk_length > 0x7fffffffu ||
                d->chunk_length > d->length - d->chunk_start - 12))
                return fail(d, GM_ELEVATION_PNG_CHUNK_BOUNDS);
        } else if (index < 8) {
            d->type[index - 4] = byte;
            d->crc = update_crc(d->crc, byte); ++d->crc_bytes;
            if (index == 7) {
                for (unsigned i = 0; i < 4; ++i) {
                    uint8_t value = d->type[i];
                    if (!((value >= 'A' && value <= 'Z') || (i != 2 && value >= 'a' && value <= 'z')))
                        return fail(d, GM_ELEVATION_PNG_CHUNK_TYPE);
                }
            }
        } else if (index < 8 + d->chunk_length) {
            d->crc = update_crc(d->crc, byte); ++d->crc_bytes;
        } else {
            d->stored_crc = (d->stored_crc << 8) | byte;
            if (d->chunk_position == d->chunk_length + 12 && complete_chunk(d)) return d->status;
        }
    }
    return d->position == d->length ? ready(d) : 0;
}

int gm_elevation_png_parse_step(GmElevationPng *d, uint32_t max_bytes) {
    uint32_t position = d ? d->position : 0, crc = d ? d->crc_bytes : 0;
    int status = parse_step(d, max_bytes);
    if (d) {
        gm_elevation_count(GM_ELEVATION_PNG_CONTAINER_WORK, d->position - position);
        gm_elevation_count(GM_ELEVATION_PNG_CRC_WORK, d->crc_bytes - crc);
    }
    return status;
}

static int validated(const GmElevationPng *d) { return d && d->phase && d->status >= 0; }

const uint32_t *gm_elevation_png_idat(const GmElevationPng *d, uint32_t index) {
    return validated(d) && index < d->idat_count ? d->idat + index * 2 : NULL;
}
const uint8_t *gm_elevation_png_encoded(const GmElevationPng *d) { return validated(d) ? d->input : NULL; }

uint8_t *gm_elevation_png_scratch(GmElevationPng *d) {
    return validated(d) && d->phase == 1 && !d->taken ? d->scratch : NULL;
}

int gm_elevation_png_begin_chunk(GmElevationPng *d, uint32_t length) {
    if (!d || d->taken) return -4;
    if (d->status < 0) return d->status;
    if (d->phase != 1 || d->remaining) return -4;
    if (length > d->expected - d->admitted) return fail(d, GM_ELEVATION_PNG_LENGTH);
    d->admitted += length;
    d->remaining = length;
    return 0;
}

/* PNG Paeth resolves equal distances in left, above, upper-left order.
   https://www.w3.org/TR/png-3/#9Filter-types */
static int paeth(int left, int up, int corner) {
    int p = left + up - corner;
    int a = abs(p - left), b = abs(p - up), c = abs(p - corner);
    return a <= b && a <= c ? left : b <= c ? up : corner;
}

static void complete_pixel(GmElevationPng *d) {
    if (!d->numeric_error) {
        int valid = 1;
        double value = 0, tolerance = 0;
        if (d->channels == 4 && d->pixel[3] == 0) valid = 0;
        else if (d->channels == 4 && d->pixel[3] != 255) d->numeric_error = GM_ELEVATION_PNG_ALPHA;
        else {
            uint32_t code = (uint32_t)d->pixel[0] * 65536 + (uint32_t)d->pixel[1] * 256 + d->pixel[2];
            if (d->encoding == GM_ELEVATION_PNG_GSI) {
                if (code == 0x800000u) valid = 0;
                else value = (code < 0x800000u ? (double)code : (double)code - 16777216.0) / 100.0;
                tolerance = 0.005;
            } else if (d->encoding == GM_ELEVATION_PNG_TERRAIN_RGB) {
                value = code / 10.0 - 10000.0; tolerance = 0.05;
            } else {
                value = code / 256.0 - 32768.0; tolerance = 1.0 / 512.0;
            }
        }
        float rounded = (float)value;
        if (valid && !d->numeric_error && (!isfinite(rounded) || rounded <= -6378137.0 ||
            rounded > FLT_MAX / 2 || fabs((double)rounded - value) > tolerance + fabs(value) * DBL_EPSILON * 4))
            d->numeric_error = GM_ELEVATION_PNG_PRECISION;
        if (!d->numeric_error) {
            gm_elevation_samples_put(d->samples, d->completed, rounded, valid);
            gm_elevation_count(GM_ELEVATION_SAMPLE_WORK, 1);
        }
    }
    ++d->completed;
}

static int filter_step(GmElevationPng *d, const uint8_t *bytes,
    uint32_t length, uint32_t max_bytes, uint32_t max_samples) {
    if (!d || d->taken || !max_bytes || !max_samples || (!bytes && length)) return -4;
    if (d->status < 0) return d->status;
    if (d->phase != 1 || length > d->remaining) return -4;
    d->last_consumed = 0;
    while (d->last_consumed < length && max_bytes && max_samples) {
        uint8_t byte = bytes[d->last_consumed++];
        ++d->filtered; --d->remaining; --max_bytes;
        if (d->filter_marker) {
            if (byte > 4) return fail(d, GM_ELEVATION_PNG_FILTER);
            d->filter = byte; d->filter_marker = 0;
            continue;
        }
        uint32_t column = d->column, channel = column % d->channels;
        int left = column >= d->channels ? d->row[column - d->channels] : 0;
        int up = d->row_index ? d->row[column] : 0;
        int corner = d->row_index && column >= d->channels ? d->upper_left[channel] : 0;
        int predictor = d->filter == 1 ? left : d->filter == 2 ? up :
            d->filter == 3 ? (left + up) / 2 : d->filter == 4 ? paeth(left, up, corner) : 0;
        d->upper_left[channel] = (uint8_t)up;
        d->row[column] = d->pixel[channel] = (uint8_t)(byte + predictor);
        ++d->column;
        if (channel + 1 == d->channels) { complete_pixel(d); --max_samples; }
        if (d->column == d->stride) {
            d->column = 0; ++d->row_index; d->filter_marker = 1;
        }
    }
    return 0;
}

int gm_elevation_png_filter_step(GmElevationPng *d, const uint8_t *bytes,
    uint32_t length, uint32_t max_bytes, uint32_t max_samples) {
    uint32_t before = d ? d->filtered : 0;
    int status = filter_step(d, bytes, length, max_bytes, max_samples);
    if (d) gm_elevation_count(GM_ELEVATION_PNG_FILTER_WORK, d->filtered - before);
    return status;
}

int gm_elevation_png_finish(GmElevationPng *d) {
    if (!d || d->taken) return -4;
    if (d->status) return d->status;
    if (d->phase != 1 || d->remaining) return -4;
    if (d->filtered != d->expected) return fail(d, GM_ELEVATION_PNG_LENGTH);
    if (d->numeric_error) return fail(d, d->numeric_error);
    gm_elevation_samples_finish(d->samples);
    d->phase = 2;
    return d->status = 1;
}

const double *gm_elevation_png_info(GmElevationPng *d) {
    if (!d) return NULL;
    d->info[0] = d->width; d->info[1] = d->height; d->info[2] = d->length;
    d->info[3] = d->position; d->info[4] = d->crc_bytes; d->info[5] = d->idat_count;
    d->info[6] = d->compressed; d->info[7] = d->channels; d->info[8] = d->admitted;
    d->info[9] = d->filtered; d->info[10] = d->completed; d->info[11] = d->status;
    d->info[12] = d->phase; d->info[13] = d->taken; d->info[14] = d->remaining;
    d->info[15] = d->error; d->info[16] = d->row ? d->stride : 0;
    d->info[17] = (double)d->idat_capacity * 2 * sizeof(uint32_t); d->info[18] = d->last_consumed;
    d->info[19] = d->scratch ? 65536 : 0;
    return d->info;
}

GmElevationSamples *gm_elevation_png_take(GmElevationPng *d) {
    if (!d || d->status != 1 || d->taken) return NULL;
    GmElevationSamples *samples = d->samples;
    d->samples = NULL; d->taken = 1;
    return samples;
}

void gm_elevation_png_destroy(GmElevationPng *d) {
    if (!d) return;
    gm_elevation_samples_release(d->samples);
    gm_elevation_free(d->row, d->stride, GM_ELEVATION_OWNER_BYTES);
    gm_elevation_free(d->scratch, 65536, GM_ELEVATION_OWNER_BYTES);
    gm_elevation_free(d->idat, (size_t)d->idat_capacity * 2 * sizeof(uint32_t), GM_ELEVATION_OWNER_BYTES);
    gm_elevation_free(d->input, d->length ? d->length : 1, GM_ELEVATION_INPUT_BYTES);
    gm_elevation_decoder_count(-1);
    gm_elevation_free(d, sizeof(*d), GM_ELEVATION_OWNER_BYTES);
}
