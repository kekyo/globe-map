// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-samples-internal.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

static int observing;
static double work[11], memory[8], decoders, blocks, references;
static size_t owned[3], peak;

static size_t total_bytes(void) { return owned[0] + owned[1] + owned[2]; }

void gm_elevation_count(unsigned field, double amount) {
    if (observing) work[field] += amount;
}

void gm_elevation_decoder_count(int delta) { decoders += delta; }

void *gm_elevation_allocate(size_t bytes, unsigned category) {
    if (bytes > SIZE_MAX - total_bytes()) return NULL;
    void *pointer = malloc(bytes);
    if (!pointer) return NULL;
    owned[category] += bytes;
    if (observing && total_bytes() > peak) peak = total_bytes();
    gm_elevation_count(GM_ELEVATION_ALLOCATION_WORK, 1);
    return pointer;
}

void gm_elevation_free(void *pointer, size_t bytes, unsigned category) {
    if (!pointer) return;
    owned[category] -= bytes;
    free(pointer);
}

static GmElevationSamples *allocate_samples(uint32_t width, uint32_t height) {
    uint32_t count = width * height;
    if (sizeof(float) > SIZE_MAX / count) return NULL;
    GmElevationSamples *s = gm_elevation_allocate(sizeof(*s), GM_ELEVATION_OWNER_BYTES);
    if (!s) return NULL;
    memset(s, 0, sizeof(*s));
    s->width = width; s->height = height; s->count = count; s->references = 1;
    ++blocks; ++references;
    s->values = gm_elevation_allocate((size_t)count * sizeof(float), GM_ELEVATION_PAYLOAD_BYTES);
    if (!s->values) { gm_elevation_samples_release(s); return NULL; }
    s->mask = gm_elevation_allocate(count, GM_ELEVATION_PAYLOAD_BYTES);
    if (!s->mask) { gm_elevation_samples_release(s); return NULL; }
    s->info[0] = width; s->info[1] = height; s->info[2] = count;
    s->info[6] = (double)count * 5; s->info[7] = 1;
    return s;
}

GmElevationSamples *gm_elevation_samples_build(uint32_t width, uint32_t height) {
    if (!width || !height || width > 1048576u / height) return NULL;
    return allocate_samples(width, height);
}

GmElevationSamples *gm_elevation_samples_build_grid(uint32_t width, uint32_t height, uint32_t halo) {
    /* Keep the decoder limit separate: only synthesized grid storage may use
       the extra border cells. Validate both products before allocating. */
    if (!width || !height || halo > 2 || width > 1048576u / height ||
        width > UINT32_MAX - 2 * halo || height > UINT32_MAX - 2 * halo) return NULL;
    uint32_t stride = width + 2 * halo, rows = height + 2 * halo;
    if (stride > 1056784u / rows) return NULL;
    return allocate_samples(stride, rows);
}

void gm_elevation_samples_put(GmElevationSamples *s, uint32_t index, float value, int valid) {
    /* Each cell is initialized exactly when the decoder spends its sample
       budget. Unpublished arrays need no unbounded eager zero-fill. */
    if (!valid) { s->values[index] = 0.0f; s->mask[index] = 0; return; }
    s->values[index] = value; s->mask[index] = 1;
    if (!s->valid_count) s->info[4] = s->info[5] = value;
    else {
        /* Keep the usual signed-zero min/max meaning without relying on the
           compiler's treatment of equal operands in fmin/fmax. */
        if (value < s->info[4] || (value == 0 && s->info[4] == 0 && signbit(value)))
            s->info[4] = value;
        if (value > s->info[5] || (value == 0 && s->info[5] == 0 && !signbit(value)))
            s->info[5] = value;
    }
    s->info[3] = ++s->valid_count;
}

void gm_elevation_samples_finish(GmElevationSamples *s) {
    s->complete = 1;
    gm_elevation_count(GM_ELEVATION_COMPLETED_WORK, 1);
}

const double *gm_elevation_samples_info(const GmElevationSamples *s) {
    return s && s->complete ? s->info : NULL;
}
const float *gm_elevation_samples_values(const GmElevationSamples *s) {
    return s && s->complete ? s->values : NULL;
}
const uint8_t *gm_elevation_samples_mask(const GmElevationSamples *s) {
    return s && s->complete ? s->mask : NULL;
}
int gm_elevation_samples_retain(GmElevationSamples *s) {
    if (!s || !s->complete || s->references == UINT32_MAX) return 0;
    s->info[7] = ++s->references; ++references;
    gm_elevation_count(GM_ELEVATION_RETAIN_WORK, 1);
    return 1;
}
void gm_elevation_samples_release(GmElevationSamples *s) {
    if (!s) return;
    --references;
    gm_elevation_count(GM_ELEVATION_RELEASE_WORK, 1);
    s->info[7] = --s->references;
    if (s->references) return;
    --blocks;
    gm_elevation_free(s->values, (size_t)s->count * sizeof(float), GM_ELEVATION_PAYLOAD_BYTES);
    gm_elevation_free(s->mask, s->count, GM_ELEVATION_PAYLOAD_BYTES);
    gm_elevation_free(s, sizeof(*s), GM_ELEVATION_OWNER_BYTES);
}
const double *gm_elevation_observe(int enabled) {
    if (enabled >= 0) {
        if (enabled && !observing) peak = total_bytes();
        observing = enabled != 0;
    }
    return work;
}
const double *gm_elevation_memory(void) {
    memory[0] = decoders; memory[1] = blocks; memory[2] = references;
    memory[3] = (double)owned[0]; memory[4] = (double)owned[1]; memory[5] = (double)owned[2];
    memory[6] = (double)total_bytes(); memory[7] = (double)peak;
    return memory;
}
void gm_elevation_reset_peaks(void) { peak = total_bytes(); }
