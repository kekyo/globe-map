// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-model.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

struct GmElevationModel {
    /* Writable arrays belong only to the legacy input builder. Shared models
       keep the completed Samples owner instead of casting away immutability. */
    float *values;
    uint8_t *mask;
    GmElevationSamples *samples;
    uint32_t width, height, stride, rows, count, scheme, location, halo;
    uint32_t validated, valid_count, references;
    int started, status;
    double bounds[4], minimum, maximum;
    double info[19];
};
struct GmElevationModelCompare {
    GmElevationModel *a, *b;
    uint32_t count, compared;
    int status;
    double info[3];
};

static int model_observing;
static double model_work[6], model_memory[7];
static double model_count, model_references, comparison_count;
static size_t model_payload_bytes, model_owner_bytes, model_peak_bytes;

static void count_work(unsigned field, double amount) {
    if (model_observing) model_work[field] += amount;
}
static size_t current_bytes(void) { return model_payload_bytes + model_owner_bytes; }
static void *model_allocate(size_t bytes, int payload) {
    if (bytes > SIZE_MAX - current_bytes()) return NULL;
    void *pointer = malloc(bytes);
    if (!pointer) return NULL;
    if (payload) model_payload_bytes += bytes;
    else model_owner_bytes += bytes;
    if (model_observing && current_bytes() > model_peak_bytes) model_peak_bytes = current_bytes();
    count_work(3, 1);
    return pointer;
}
static void model_free(void *pointer, size_t bytes, int payload) {
    if (!pointer) return;
    if (payload) model_payload_bytes -= bytes;
    else model_owner_bytes -= bytes;
    free(pointer);
}

static GmElevationModel *create_model(uint32_t width, uint32_t height,
    GmTilingScheme scheme, GmHeightLocation location, uint32_t halo, const double *bounds) {
    if (!bounds || halo > 2 || (scheme != GM_WEB_MERCATOR && scheme != GM_EQUIRECTANGULAR) ||
        (location != GM_HEIGHT_NODES && location != GM_HEIGHT_CELL_CENTERS)) return NULL;
    uint32_t minimum = location == GM_HEIGHT_NODES ? 2 : 1;
    if (width < minimum || height < minimum || width > 1048576u / height ||
        width > UINT32_MAX - 2 * halo || height > UINT32_MAX - 2 * halo) return NULL;
    uint32_t stride = width + 2 * halo, rows = height + 2 * halo;
    if (stride > 1056784u / rows) return NULL;
    uint32_t count = stride * rows;
    if (sizeof(float) > SIZE_MAX / count) return NULL;
    for (unsigned i = 0; i < 4; ++i) if (!isfinite(bounds[i])) return NULL;
    double limit = scheme == GM_WEB_MERCATOR ? 85.0511287798066 : 90;
    if (bounds[0] < -180 || bounds[0] >= 180 || bounds[2] <= bounds[0] ||
        bounds[2] > bounds[0] + 360 || bounds[1] <= bounds[3] ||
        bounds[1] > limit || bounds[3] < -limit) return NULL;
    /* Offsets are not terrain radii. Even a very thin geographic interval or
       an offset below the drawing sphere is meaningful to the later sampler. */
    GmElevationModel *model = model_allocate(sizeof(*model), 0);
    if (!model) return NULL;
    memset(model, 0, sizeof(*model));
    model->width = width; model->height = height; model->stride = stride; model->rows = rows;
    model->count = count; model->scheme = scheme; model->location = location; model->halo = halo;
    model->references = 1; ++model_count; ++model_references;
    memcpy(model->bounds, bounds, sizeof(model->bounds));
    return model;
}

GmElevationModel *gm_elevation_model_create(uint32_t width, uint32_t height,
    GmTilingScheme scheme, GmHeightLocation location, uint32_t halo, const double *bounds) {
    GmElevationModel *model = create_model(width, height, scheme, location, halo, bounds);
    if (!model) return NULL;
    model->values = model_allocate((size_t)model->count * sizeof(float), 1);
    if (!model->values) { gm_elevation_model_release(model); return NULL; }
    model->mask = model_allocate(model->count, 1);
    if (!model->mask) { gm_elevation_model_release(model); return NULL; }
    return model;
}

GmElevationModel *gm_elevation_model_from_samples(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds) {
    const double *info = gm_elevation_samples_info(samples);
    /* Compare in double before the common geometry checks: even invalid uint32
       dimensions plus a halo cannot overflow this fixed-size calculation. */
    if (!info || info[0] != (double)width + 2.0 * halo ||
        info[1] != (double)height + 2.0 * halo) return NULL;
    GmElevationModel *model = create_model(width, height, scheme, location, halo, bounds);
    if (!model) return NULL;
    if (info[2] != model->count || !gm_elevation_samples_retain(samples)) {
        gm_elevation_model_release(model); return NULL;
    }
    model->samples = samples;
    /* Completed Samples already guarantee finite valid offsets and zero/one
       masks. Inherited validation is metadata, not another inspected-cell count. */
    model->validated = model->count;
    model->valid_count = (uint32_t)info[3];
    model->minimum = info[4]; model->maximum = info[5];
    model->started = 1; model->status = 1;
    count_work(2, 1);
    return model;
}

float *gm_elevation_model_input_values(GmElevationModel *model) {
    return model && !model->started ? model->values : NULL;
}
uint8_t *gm_elevation_model_input_mask(GmElevationModel *model) {
    return model && !model->started ? model->mask : NULL;
}
int gm_elevation_model_step(GmElevationModel *model, uint32_t max_samples) {
    if (!model || !max_samples) return -4;
    if (model->status) return model->status;
    model->started = 1;
    while (model->validated < model->count && max_samples) {
        uint32_t index = model->validated++;
        --max_samples; count_work(0, 1);
        uint8_t valid = model->mask[index];
        if (valid > 1) return model->status = -1;
        if (!valid) continue;
        double value = model->values[index];
        if (!isfinite(value)) return model->status = -1;
        if (!model->valid_count) model->minimum = model->maximum = value;
        else {
            /* Math.min/max distinguish equal zeros. Do not rely on compiler
               fmin/fmax tie behavior or modify the original Float32 payload. */
            if (value < model->minimum || (value == 0 && model->minimum == 0 && signbit(value)))
                model->minimum = value;
            if (value > model->maximum || (value == 0 && model->maximum == 0 && !signbit(value)))
                model->maximum = value;
        }
        ++model->valid_count;
    }
    if (model->validated < model->count) return 0;
    count_work(2, 1);
    return model->status = 1;
}
const float *gm_elevation_model_values(const GmElevationModel *model) {
    if (!model || model->status != 1) return NULL;
    return model->samples ? gm_elevation_samples_values(model->samples) : model->values;
}
const uint8_t *gm_elevation_model_mask(const GmElevationModel *model) {
    if (!model || model->status != 1) return NULL;
    return model->samples ? gm_elevation_samples_mask(model->samples) : model->mask;
}
const double *gm_elevation_model_info(GmElevationModel *model) {
    if (!model) return NULL;
    model->info[0] = model->width; model->info[1] = model->height;
    model->info[2] = model->stride; model->info[3] = model->rows; model->info[4] = model->count;
    model->info[5] = model->scheme; model->info[6] = model->location; model->info[7] = model->halo;
    memcpy(model->info + 8, model->bounds, sizeof(model->bounds));
    model->info[12] = model->validated; model->info[13] = model->valid_count;
    model->info[14] = model->minimum; model->info[15] = model->maximum;
    model->info[16] = model->status; model->info[17] = model->references;
    model->info[18] = (double)model->count * 5;
    return model->info;
}
int gm_elevation_model_retain(GmElevationModel *model) {
    if (!model || model->status != 1 || model->references == UINT32_MAX) return 0;
    ++model->references; ++model_references; count_work(4, 1);
    return 1;
}
void gm_elevation_model_release(GmElevationModel *model) {
    if (!model) return;
    --model_references; count_work(5, 1);
    if (--model->references) return;
    --model_count;
    gm_elevation_samples_release(model->samples);
    model_free(model->values, (size_t)model->count * sizeof(float), 1);
    model_free(model->mask, model->count, 1);
    model_free(model, sizeof(*model), 0);
}

static int same_metadata(const GmElevationModel *a, const GmElevationModel *b) {
    if (a->width != b->width || a->height != b->height || a->scheme != b->scheme ||
        a->location != b->location || a->halo != b->halo) return 0;
    for (unsigned i = 0; i < 4; ++i) if (a->bounds[i] != b->bounds[i]) return 0;
    return 1;
}
GmElevationModelCompare *gm_elevation_model_compare_create(GmElevationModel *a, GmElevationModel *b) {
    if (!a || !b || a->status != 1 || b->status != 1) return NULL;
    if (!gm_elevation_model_retain(a)) return NULL;
    if (!gm_elevation_model_retain(b)) { gm_elevation_model_release(a); return NULL; }
    GmElevationModelCompare *comparison = model_allocate(sizeof(*comparison), 0);
    if (!comparison) { gm_elevation_model_release(a); gm_elevation_model_release(b); return NULL; }
    memset(comparison, 0, sizeof(*comparison));
    comparison->a = a; comparison->b = b; comparison->count = a->count;
    comparison->status = a == b ? 1 : same_metadata(a, b) ? 0 : 2;
    /* Distinct model descriptors can retain the same immutable payload. */
    if (!comparison->status && a->samples && a->samples == b->samples)
        comparison->status = 1;
    ++comparison_count;
    return comparison;
}
static int same_value(const float *a, const float *b) {
    /* Float32 Object.is without loading a signaling NaN into arithmetic.
       Different NaN payloads are equal; +0/-0 remain different bit patterns. */
    uint32_t x, y;
    memcpy(&x, a, sizeof(x)); memcpy(&y, b, sizeof(y));
    if (x == y) return 1;
    return (x & 0x7f800000u) == 0x7f800000u && (x & 0x007fffffu) &&
           (y & 0x7f800000u) == 0x7f800000u && (y & 0x007fffffu);
}
int gm_elevation_model_compare_step(GmElevationModelCompare *comparison, uint32_t max_samples) {
    if (!comparison || !max_samples) return -4;
    if (comparison->status) return comparison->status;
    const float *a_values = gm_elevation_model_values(comparison->a),
        *b_values = gm_elevation_model_values(comparison->b);
    const uint8_t *a_mask = gm_elevation_model_mask(comparison->a),
        *b_mask = gm_elevation_model_mask(comparison->b);
    while (comparison->compared < comparison->count && max_samples) {
        uint32_t index = comparison->compared++;
        --max_samples; count_work(1, 1);
        if (a_mask[index] != b_mask[index] ||
            !same_value(a_values + index, b_values + index))
            return comparison->status = 2;
    }
    if (comparison->compared < comparison->count) return 0;
    return comparison->status = 1;
}
const double *gm_elevation_model_compare_info(GmElevationModelCompare *comparison) {
    if (!comparison) return NULL;
    comparison->info[0] = comparison->count; comparison->info[1] = comparison->compared;
    comparison->info[2] = comparison->status;
    return comparison->info;
}
void gm_elevation_model_compare_destroy(GmElevationModelCompare *comparison) {
    if (!comparison) return;
    gm_elevation_model_release(comparison->a); gm_elevation_model_release(comparison->b);
    --comparison_count;
    model_free(comparison, sizeof(*comparison), 0);
}
const double *gm_elevation_model_observe(int enabled) {
    if (enabled >= 0) {
        if (enabled && !model_observing) model_peak_bytes = current_bytes();
        model_observing = enabled != 0;
    }
    return model_work;
}
const double *gm_elevation_model_memory(void) {
    model_memory[0] = model_count; model_memory[1] = model_references; model_memory[2] = comparison_count;
    model_memory[3] = (double)model_payload_bytes; model_memory[4] = (double)model_owner_bytes;
    model_memory[5] = (double)current_bytes(); model_memory[6] = (double)model_peak_bytes;
    return model_memory;
}
void gm_elevation_model_reset_peaks(void) { model_peak_bytes = current_bytes(); }
