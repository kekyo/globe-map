// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-digest.h"
#include "elevation-samples-internal.h"
#include "sha256.h"
#include <float.h>
#include <string.h>

#if FLT_RADIX != 2 || FLT_MANT_DIG != 24 || FLT_MAX_EXP != 128 || FLT_MIN_EXP != -125
#error Elevation digests require IEEE binary32 floats.
#endif
/* C99 compile-time storage check; float bits are copied into uint32_t below. */
typedef char DigestFloatStorage[(sizeof(float) == sizeof(uint32_t)) ? 1 : -1];

struct GmElevationDigest {
    GmElevationSamples *samples;
    uint8_t *metadata;
    uint32_t metadata_length, prefix_bytes, metadata_bytes, value_bytes, mask_bytes;
    int complete;
    uint8_t empty, digest[32];
    GmSha256 hash;
    double info[8];
};

GmElevationDigest *gm_elevation_digest_create(GmElevationSamples *samples,
                                             uint32_t metadata_length) {
#if SIZE_MAX < UINT32_MAX
    if (metadata_length > SIZE_MAX) return NULL;
#endif
    if (!gm_elevation_samples_info(samples) || !gm_elevation_samples_retain(samples)) return NULL;
    GmElevationDigest *job = gm_elevation_allocate(sizeof(*job), GM_ELEVATION_OWNER_BYTES);
    if (!job) { gm_elevation_samples_release(samples); return NULL; }
    memset(job, 0, sizeof(*job));
    job->samples = samples; job->metadata_length = metadata_length;
    job->metadata = metadata_length ?
        gm_elevation_allocate((size_t)metadata_length, GM_ELEVATION_INPUT_BYTES) : &job->empty;
    if (!job->metadata) { gm_elevation_digest_destroy(job); return NULL; }
    gm_sha256_reset(&job->hash);
    job->info[0] = metadata_length; job->info[1] = samples->count;
    /* A maximum uint32 metadata length plus the sample payload exceeds uint32.
       Start in double; the total is still far below its exact integer limit. */
    job->info[2] = (double)metadata_length + 4 + (double)samples->count * 5;
    return job;
}

uint8_t *gm_elevation_digest_input(GmElevationDigest *job) {
    return job && !job->prefix_bytes ? job->metadata : NULL;
}

int gm_elevation_digest_step(GmElevationDigest *job, uint32_t max_bytes) {
    if (!job || !max_bytes) return -4;
    if (job->complete) return 1;
    uint32_t remaining = max_bytes;
    /* SHA state is private and reset at creation. Even the largest supported
       metadata+halo payload is only 4,300,251,219 bytes, below SHA's input limit;
       none of these update/finish calls can reject their arguments or length. */
    if (job->prefix_bytes < 4) {
        uint8_t prefix[4];
        for (unsigned i = 0; i < 4; ++i) prefix[i] = (uint8_t)(job->metadata_length >> (i * 8));
        uint32_t count = 4 - job->prefix_bytes;
        if (count > remaining) count = remaining;
        (void)gm_sha256_update(&job->hash, prefix + job->prefix_bytes, count);
        job->prefix_bytes += count; remaining -= count;
    }
    if (remaining && job->metadata_bytes < job->metadata_length) {
        uint32_t count = job->metadata_length - job->metadata_bytes;
        if (count > remaining) count = remaining;
        (void)gm_sha256_update(&job->hash, job->metadata + job->metadata_bytes, count);
        job->metadata_bytes += count; remaining -= count;
    }
    uint32_t value_length = job->samples->count * 4;
    while (remaining && job->value_bytes < value_length) {
        uint8_t values[256];
        uint32_t count = value_length - job->value_bytes;
        if (count > remaining) count = remaining;
        if (count > sizeof(values)) count = sizeof(values);
        for (uint32_t output = 0; output < count;) {
            uint32_t position = job->value_bytes + output;
            uint32_t bits, first = position % 4;
            memcpy(&bits, job->samples->values + position / 4, sizeof(bits));
            uint32_t copied = 4 - first;
            if (copied > count - output) copied = count - output;
            for (uint32_t i = 0; i < copied; ++i)
                values[output + i] = (uint8_t)(bits >> ((first + i) * 8));
            output += copied;
        }
        (void)gm_sha256_update(&job->hash, values, count);
        job->value_bytes += count; remaining -= count;
    }
    if (remaining && job->mask_bytes < job->samples->count) {
        uint32_t count = job->samples->count - job->mask_bytes;
        if (count > remaining) count = remaining;
        (void)gm_sha256_update(&job->hash, job->samples->mask + job->mask_bytes, count);
        job->mask_bytes += count;
    }
    if (job->mask_bytes == job->samples->count) {
        (void)gm_sha256_finish(&job->hash, job->digest);
        job->complete = 1;
    }
    job->info[3] = (double)job->prefix_bytes + job->metadata_bytes + job->value_bytes + job->mask_bytes;
    job->info[4] = job->metadata_bytes; job->info[5] = job->value_bytes;
    job->info[6] = job->mask_bytes; job->info[7] = job->complete;
    return job->complete;
}

const double *gm_elevation_digest_info(const GmElevationDigest *job) {
    return job ? job->info : NULL;
}
const uint8_t *gm_elevation_digest_result(const GmElevationDigest *job) {
    return job && job->complete ? job->digest : NULL;
}
void gm_elevation_digest_destroy(GmElevationDigest *job) {
    if (!job) return;
    if (job->metadata_length)
        gm_elevation_free(job->metadata, job->metadata_length, GM_ELEVATION_INPUT_BYTES);
    gm_elevation_samples_release(job->samples);
    gm_elevation_free(job, sizeof(*job), GM_ELEVATION_OWNER_BYTES);
}
