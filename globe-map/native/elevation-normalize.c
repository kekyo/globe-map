// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-normalize.h"
#include "elevation-samples-internal.h"
#include <float.h>
#include <math.h>
#include <string.h>

typedef struct {
    uint32_t width, height, stride, rows, scheme, location, halo;
    double bounds[4], north, south;
} NormalizeGeometry;

struct GmElevationNormalize {
    GmElevationSamples *raw, *result;
    GmElevationModel *model;
    const float *model_values;
    const uint8_t *model_mask;
    NormalizeGeometry source, correction;
    uint32_t width, height, count, validated, written;
    int status, taken, copy, shared, pending, pending_valid;
    float pending_value;
    double minimum, maximum, minimum_bound, maximum_bound;
    double info[10];
};

static int normalized_bounds(double lower, double upper, double *minimum, double *maximum) {
    if (!isfinite(lower) || !isfinite(upper) || lower <= -6378137.0) return 0;
    double rounded_upper;
    if (upper > FLT_MAX) {
        /* Float32's last half-ULP still rounds to FLT_MAX. Handle this finite
           interval explicitly rather than casting a double outside float's
           range; the midpoint and larger values round to infinity. */
        if (upper >= (double)FLT_MAX + 0x1p103) return 0;
        rounded_upper = FLT_MAX;
    } else rounded_upper = (float)upper;
    /* lower <= upper; a large positive lower can lie in that same half-ULP. */
    double rounded_lower = lower > FLT_MAX ? (double)FLT_MAX : (float)lower;
    *minimum = lower < rounded_lower ? lower : rounded_lower;
    *maximum = upper > rounded_upper ? upper : rounded_upper;
    return *minimum > -6378137.0;
}

static int prepare_bounds(double minimum, double maximum, GmElevationModel *model,
                          double *lower, double *upper) {
    if (!isfinite(minimum) || !isfinite(maximum) || minimum > maximum) return 0;
    double minimum_offset = 0, maximum_offset = 0;
    if (model) {
        const double *description = gm_elevation_model_info(model);
        if (!description || description[16] != 1 || description[13] == 0) return 0;
        minimum_offset = description[14]; maximum_offset = description[15];
    }
    /* Direct normalization adds positive zero too; this intentionally turns
       negative-zero declarations into positive zero, as the JS path does. */
    return normalized_bounds(minimum + minimum_offset, maximum + maximum_offset, lower, upper);
}

const double *gm_elevation_normalize_bounds(double minimum, double maximum,
                                           GmElevationModel *model) {
    static double result[2];
    double lower, upper;
    if (!prepare_bounds(minimum, maximum, model, &lower, &upper)) return NULL;
    result[0] = lower; result[1] = upper;
    return result;
}

GmElevationNormalize *gm_elevation_normalize_create(GmElevationSamples *samples,
                                                   double minimum, double maximum) {
    /* Synthesized halo storage can exceed raw-input capacity. Reject it before
       sharing/copy selection, so +0 and -0 take the same admission path. */
    if (!gm_elevation_samples_info(samples) || samples->count > 1048576u) return NULL;
    /* The JS normalization adds positive zero even to the declared bounds.
       Keep its signed-zero result before choosing conservative rounded limits. */
    double minimum_bound, maximum_bound;
    if (!prepare_bounds(minimum, maximum, NULL, &minimum_bound, &maximum_bound)) return NULL;
    if (!gm_elevation_samples_retain(samples)) return NULL;
    GmElevationNormalize *job = gm_elevation_allocate(sizeof(*job), GM_ELEVATION_OWNER_BYTES);
    if (!job) { gm_elevation_samples_release(samples); return NULL; }
    memset(job, 0, sizeof(*job));
    job->raw = samples;
    job->width = samples->width; job->height = samples->height; job->count = samples->count;
    job->minimum = minimum; job->maximum = maximum;
    job->minimum_bound = minimum_bound; job->maximum_bound = maximum_bound;
    return job;
}

static double projected_axis(double latitude, uint32_t scheme) {
    /* Match the application expression, including division after multiplying
       degrees by pi. Using a precomputed radians factor changes rounding. */
    return scheme == GM_WEB_MERCATOR ? asinh(tan(latitude * 3.141592653589793 / 180)) : latitude;
}
static void geometry_axes(NormalizeGeometry *geometry) {
    geometry->north = projected_axis(geometry->bounds[1], geometry->scheme);
    geometry->south = projected_axis(geometry->bounds[3], geometry->scheme);
}

GmElevationNormalize *gm_elevation_normalize_grid_create(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme, GmHeightLocation location,
    uint32_t halo, const double *bounds, double minimum, double maximum,
    GmElevationModel *model) {
    if (!gm_elevation_samples_info(samples) || !bounds || halo > 1 ||
        (scheme != GM_WEB_MERCATOR && scheme != GM_EQUIRECTANGULAR) ||
        (location != GM_HEIGHT_NODES && location != GM_HEIGHT_CELL_CENTERS) ||
        !isfinite(minimum) || !isfinite(maximum) || minimum > maximum) return NULL;
    uint32_t smallest = location == GM_HEIGHT_NODES ? 2 : 1;
    if (width < smallest || height < smallest || width > 1048576u / height ||
        width > UINT32_MAX - 2 * halo || height > UINT32_MAX - 2 * halo) return NULL;
    uint32_t stride = width + 2 * halo, rows = height + 2 * halo;
    if (stride > 1048576u / rows || samples->width != stride || samples->height != rows) return NULL;
    for (unsigned i = 0; i < 4; ++i) if (!isfinite(bounds[i])) return NULL;
    double limit = scheme == GM_WEB_MERCATOR ? 85.0511287798066 : 90;
    if (bounds[0] < -180 || bounds[0] >= 180 || bounds[2] <= bounds[0] ||
        bounds[2] > bounds[0] + 360 || bounds[1] <= bounds[3] ||
        bounds[1] > limit || bounds[3] < -limit) return NULL;
    const double *description = gm_elevation_model_info(model);
    if (!description || description[16] != 1 || description[13] == 0) return NULL;
    double minimum_bound, maximum_bound;
    if (!prepare_bounds(minimum, maximum, model, &minimum_bound, &maximum_bound)) return NULL;
    if (!gm_elevation_samples_retain(samples)) return NULL;
    if (!gm_elevation_model_retain(model)) { gm_elevation_samples_release(samples); return NULL; }
    GmElevationNormalize *job = gm_elevation_allocate(sizeof(*job), GM_ELEVATION_OWNER_BYTES);
    if (!job) { gm_elevation_samples_release(samples); gm_elevation_model_release(model); return NULL; }
    memset(job, 0, sizeof(*job));
    job->raw = samples; job->model = model;
    job->width = stride; job->height = rows; job->count = samples->count;
    job->minimum = minimum; job->maximum = maximum;
    job->minimum_bound = minimum_bound; job->maximum_bound = maximum_bound;
    job->source = (NormalizeGeometry){.width = width, .height = height, .stride = stride,
        .rows = rows, .scheme = scheme, .location = location, .halo = halo};
    memcpy(job->source.bounds, bounds, sizeof(job->source.bounds));
    job->correction = (NormalizeGeometry){.width = (uint32_t)description[0],
        .height = (uint32_t)description[1], .stride = (uint32_t)description[2],
        .rows = (uint32_t)description[3], .scheme = (uint32_t)description[5],
        .location = (uint32_t)description[6], .halo = (uint32_t)description[7]};
    memcpy(job->correction.bounds, description + 8, sizeof(job->correction.bounds));
    geometry_axes(&job->source); geometry_axes(&job->correction);
    job->model_values = gm_elevation_model_values(model);
    job->model_mask = gm_elevation_model_mask(model);
    return job;
}

static int correction_at(const GmElevationNormalize *job, uint32_t index, double *offset) {
    const NormalizeGeometry *source = &job->source, *grid = &job->correction;
    int nodes = source->location == GM_HEIGHT_NODES;
    double x = ((double)(index % source->stride) - source->halo + (nodes ? 0 : 0.5)) /
               (source->width - nodes);
    double y = ((double)(index / source->stride) - source->halo + (nodes ? 0 : 0.5)) /
               (source->height - nodes);
    double longitude = source->bounds[0] + x * (source->bounds[2] - source->bounds[0]);
    double axis = source->north + y * (source->south - source->north);
    double latitude = source->scheme == GM_WEB_MERCATOR ? atan(sinh(axis)) * 180 / 3.141592653589793 : axis;
    const double *bounds = grid->bounds;
    double center = (bounds[0] + bounds[2]) / 2;
    if (longitude < bounds[0] || longitude > bounds[2])
        longitude = center + fmod(fmod(longitude - center + 180, 360) + 360, 360) - 180;
    if (longitude < bounds[0] || longitude > bounds[2] || latitude < bounds[3] || latitude > bounds[1]) return -5;
    nodes = grid->location == GM_HEIGHT_NODES;
    uint32_t columns = grid->width - nodes, rows = grid->height - nodes;
    double shift = (double)grid->halo - (nodes ? 0 : 0.5);
    /* Divide before scaling, and keep exact geographic endpoint branches.
       Mercator inverse endpoints are deliberately not snapped to the source. */
    double raw_x = (longitude == bounds[0] ? 0 : longitude == bounds[2] ? columns :
        ((longitude - bounds[0]) / (bounds[2] - bounds[0])) * columns) + shift;
    double raw_y = (latitude == bounds[1] ? 0 : latitude == bounds[3] ? rows :
        ((grid->north - projected_axis(latitude, grid->scheme)) /
         (grid->north - grid->south)) * rows) + shift;
    *offset = 0;
    /* Thin projected intervals can collapse to zero. JS then skips all four
       NaN weights. Detect this before any floor, integer cast or array index;
       fmin/fmax would instead erase a NaN and incorrectly choose a cell. */
    if (isnan(raw_x) || isnan(raw_y)) return 0;
    x = raw_x < 0 ? 0 : raw_x > grid->stride - 1 ? grid->stride - 1 : raw_x;
    y = raw_y < 0 ? 0 : raw_y > grid->rows - 1 ? grid->rows - 1 : raw_y;
    uint32_t x0 = (uint32_t)floor(x), y0 = (uint32_t)floor(y);
    uint32_t x1 = x0 < grid->stride - 1 ? x0 + 1 : x0;
    uint32_t y1 = y0 < grid->rows - 1 ? y0 + 1 : y0;
    double tx = x - x0, ty = y - y0;
    uint32_t indices[4] = {y0 * grid->stride + x0, y0 * grid->stride + x1,
                          y1 * grid->stride + x0, y1 * grid->stride + x1};
    double weights[4] = {(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty};
    for (unsigned i = 0; i < 4; ++i) if (weights[i]) {
        if (!job->model_mask[indices[i]]) return -6;
        *offset += job->model_values[indices[i]] * weights[i];
    }
    return 0;
}

static int grid_step(GmElevationNormalize *job, uint32_t remaining) {
    if (!job->result) {
        job->result = gm_elevation_samples_build(job->width, job->height);
        if (!job->result) return job->status = -3;
    }
    while (remaining && job->written < job->count) {
        --remaining;
        if (job->pending) {
            gm_elevation_samples_put(job->result, job->written++, job->pending_value, job->pending_valid);
            job->pending = 0;
            continue;
        }
        uint32_t index = job->validated++;
        job->pending_valid = job->raw->mask[index]; job->pending_value = 0;
        if (job->pending_valid > 1) return job->status = -1;
        if (job->pending_valid) {
            double value = job->raw->values[index], offset;
            /* Source bounds precede correction, but source values themselves
               need not be drawable: a large opposite offset may cancel them. */
            if (value < job->minimum || value > job->maximum) return job->status = -7;
            if (!isfinite(value)) return job->status = -1;
            int error = correction_at(job, index, &offset);
            if (error) return job->status = error;
            double original = value + offset;
            if (!isfinite(original) || original <= -6378137.0 || original > FLT_MAX) return job->status = -1;
            float converted = (float)original;
            /* Check the rounded result, not the double, at the upper drawing
               limit: the half-ULP below the next float is still admissible. */
            if (converted <= -6378137.0 || converted > FLT_MAX / 2 ||
                fabs((double)converted - original) > 0.01 + fabs(original) * DBL_EPSILON * 4)
                return job->status = -1;
            job->pending_value = converted;
        }
        job->pending = 1;
    }
    if (job->written < job->count) return 0;
    gm_elevation_samples_finish(job->result);
    gm_elevation_samples_release(job->raw); job->raw = NULL;
    gm_elevation_model_release(job->model); job->model = NULL;
    job->model_values = NULL; job->model_mask = NULL;
    return job->status = 1;
}

int gm_elevation_normalize_step(GmElevationNormalize *job, uint32_t max_samples) {
    if (!job || !max_samples || job->taken) return -4;
    if (job->status) return job->status;
    if (job->model) return grid_step(job, max_samples);
    uint32_t remaining = max_samples;
    while (job->validated < job->count && remaining) {
        uint32_t index = job->validated++;
        --remaining;
        if (!job->raw->mask[index]) continue;
        double value = job->raw->values[index];
        /* Guard before conversion, including malformed internal fixtures.
           Public immutable builders already guarantee finite valid values. */
        if (!isfinite(value) || value < job->minimum || value > job->maximum ||
            value <= -6378137.0 || value > FLT_MAX / 2) return job->status = -1;
        double original = value + 0.0;
        float converted = (float)original;
        if (fabs((double)converted - original) > 0.01 + fabs(original) * DBL_EPSILON * 4)
            return job->status = -1;
        if (value == 0 && signbit(value)) job->copy = 1;
    }
    if (job->validated < job->count) return 0;
    if (!job->copy) {
        /* Transfer our existing raw lease. Validation still visits every cell,
           but unchanged data needs neither another reference nor a payload. */
        job->result = job->raw; job->raw = NULL; job->shared = 1;
        return job->status = 1;
    }
    if (!job->result) {
        job->result = gm_elevation_samples_build(job->width, job->height);
        if (!job->result) return job->status = -3;
    }
    /* Copy only after all input has passed. The two passes share one budget,
       and an unpublished builder never zero-fills the whole payload eagerly. */
    while (job->written < job->count && remaining) {
        uint32_t index = job->written++;
        --remaining;
        gm_elevation_samples_put(job->result, index,
            (float)((double)job->raw->values[index] + 0.0), job->raw->mask[index]);
    }
    if (job->written < job->count) return 0;
    gm_elevation_samples_finish(job->result);
    gm_elevation_samples_release(job->raw); job->raw = NULL;
    return job->status = 1;
}

const double *gm_elevation_normalize_info(GmElevationNormalize *job) {
    if (!job) return NULL;
    job->info[0] = job->width; job->info[1] = job->height; job->info[2] = job->count;
    job->info[3] = job->validated; job->info[4] = job->written; job->info[5] = job->status;
    job->info[6] = job->taken; job->info[7] = job->shared;
    job->info[8] = job->minimum_bound; job->info[9] = job->maximum_bound;
    return job->info;
}
GmElevationSamples *gm_elevation_normalize_take(GmElevationNormalize *job) {
    if (!job || job->status != 1 || job->taken) return NULL;
    GmElevationSamples *result = job->result;
    job->result = NULL; job->taken = 1;
    return result;
}
void gm_elevation_normalize_destroy(GmElevationNormalize *job) {
    if (!job) return;
    gm_elevation_samples_release(job->raw);
    gm_elevation_samples_release(job->result);
    gm_elevation_model_release(job->model);
    gm_elevation_free(job, sizeof(*job), GM_ELEVATION_OWNER_BYTES);
}
