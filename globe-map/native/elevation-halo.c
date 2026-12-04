// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-halo.h"
#include "elevation-samples-internal.h"
#include <string.h>

struct GmElevationHalo {
    GmElevationSamples *inputs[9]; /**< One retained reference per occupied direction. */
    GmElevationSamples *result; /**< Unpublished candidate, then transferable output. */
    uint32_t width, height, stride, rows, count, copied;
    uint32_t interior, boundary; /**< Actual output writes, including missing cells. */
    int complete, taken;
    double info[9]; /**< Owner-local fixed progress storage. */
};

static void release_inputs(GmElevationHalo *job) {
    for (unsigned i = 0; i < 9; ++i) {
        gm_elevation_samples_release(job->inputs[i]);
        job->inputs[i] = NULL;
    }
}

GmElevationHalo *gm_elevation_halo_create(GmElevationSamples *const *slots) {
    if (!slots || !gm_elevation_samples_info(slots[4])) return NULL;
    uint32_t width = slots[4]->width, height = slots[4]->height;
    if (width < 2 || height < 2 || width > 1048576u / height ||
        width > UINT32_MAX - 4 || height > UINT32_MAX - 4) return NULL;
    uint32_t stride = width + 4, rows = height + 4;
    if (stride > 1056784u / rows) return NULL;
    for (unsigned i = 0; i < 9; ++i) if (slots[i] &&
        (!gm_elevation_samples_info(slots[i]) || slots[i]->width != width || slots[i]->height != height))
        return NULL;
    GmElevationHalo *job = gm_elevation_allocate(sizeof(*job), GM_ELEVATION_OWNER_BYTES);
    if (!job) return NULL;
    memset(job, 0, sizeof(*job));
    job->width = width; job->height = height;
    job->stride = stride; job->rows = rows; job->count = stride * rows;
    /* Do not collapse repeated pointers: at zoom zero the same interior can
       supply both sides, with different coordinate transforms and references. */
    for (unsigned i = 0; i < 9; ++i) if (slots[i]) {
        if (!gm_elevation_samples_retain(slots[i])) { gm_elevation_halo_destroy(job); return NULL; }
        job->inputs[i] = slots[i];
    }
    job->result = gm_elevation_samples_build_grid(width, height, 2);
    if (!job->result) { gm_elevation_halo_destroy(job); return NULL; }
    return job;
}

int gm_elevation_halo_step(GmElevationHalo *job, uint32_t max_samples) {
    if (!job || !max_samples || job->taken) return -4;
    if (job->complete) return 1;
    while (max_samples && job->copied < job->count) {
        --max_samples;
        int32_t x = (int32_t)(job->copied % job->stride) - 2;
        int32_t y = (int32_t)(job->copied / job->stride) - 2;
        int dx = x < 0 ? -1 : x >= (int32_t)job->width ? 1 : 0;
        int dy = y < 0 ? -1 : y >= (int32_t)job->height ? 1 : 0;
        unsigned selected = (unsigned)((dy + 1) * 3 + dx + 1);
        /* Presence, not validity, selects the neighbor. At a pole the missing
           diagonal falls back to its horizontal neighbor before clamping y. */
        if (!job->inputs[selected]) selected = (unsigned)(3 + dx + 1);
        if (!job->inputs[selected]) selected = (unsigned)((dy + 1) * 3 + 1);
        if (!job->inputs[selected]) selected = 4;
        int source_dx = (int)(selected % 3) - 1, source_dy = (int)(selected / 3) - 1;
        int32_t sx = source_dx < 0 ? (int32_t)job->width + x : source_dx > 0 ? x - (int32_t)job->width :
            x < 0 ? 0 : x >= (int32_t)job->width ? (int32_t)job->width - 1 : x;
        int32_t sy = source_dy < 0 ? (int32_t)job->height + y : source_dy > 0 ? y - (int32_t)job->height :
            y < 0 ? 0 : y >= (int32_t)job->height ? (int32_t)job->height - 1 : y;
        GmElevationSamples *source = job->inputs[selected];
        uint32_t from = (uint32_t)sy * job->width + (uint32_t)sx;
        gm_elevation_samples_put(job->result, job->copied++, source->values[from], source->mask[from]);
        if (!dx && !dy) ++job->interior;
        else ++job->boundary;
    }
    if (job->copied < job->count) return 0;
    gm_elevation_samples_finish(job->result);
    release_inputs(job);
    job->complete = 1;
    return 1;
}

const double *gm_elevation_halo_info(GmElevationHalo *job) {
    if (!job) return NULL;
    job->info[0] = job->width; job->info[1] = job->height;
    job->info[2] = job->stride; job->info[3] = job->rows; job->info[4] = job->count;
    job->info[5] = job->interior; job->info[6] = job->boundary;
    job->info[7] = job->complete; job->info[8] = job->taken;
    return job->info;
}

GmElevationSamples *gm_elevation_halo_take(GmElevationHalo *job) {
    if (!job || !job->complete || job->taken) return NULL;
    GmElevationSamples *result = job->result;
    job->result = NULL; job->taken = 1;
    return result;
}

void gm_elevation_halo_destroy(GmElevationHalo *job) {
    if (!job) return;
    release_inputs(job);
    gm_elevation_samples_release(job->result);
    gm_elevation_free(job, sizeof(*job), GM_ELEVATION_OWNER_BYTES);
}
