// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "height-context.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint32_t key, reference, mode, revision;
    const GmTerrain *grid;
} Correction;

struct GmHeightContext {
    uint32_t reference, revision, count;
    Correction *models;
    uint32_t alias_count, aliases[64];
};

#define GM_HEIGHT_CONTEXT_MAX_BYTES (64u * 1024u * 1024u)

GmHeightContext *gm_height_context_create(uint32_t reference) {
    if (!reference || reference == UINT32_MAX) return NULL;
    GmHeightContext *context = calloc(1, sizeof(*context));
    if (context) context->reference = reference;
    return context;
}

int gm_height_context_reinterpret(GmHeightContext *context, const uint32_t *references, uint32_t count) {
    if (!context || context->revision || count > 64 || (count && !references)) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        if (!references[i] || references[i] == UINT32_MAX) return 0;
        for (uint32_t j = 0; j < i; ++j) if (references[j] == references[i]) return 0;
    }
    if (count) memcpy(context->aliases, references, (size_t)count * sizeof(uint32_t));
    context->alias_count = count;
    return 1;
}

int gm_height_context_replace(GmHeightContext *context, const uint32_t *records, uint32_t count) {
    if (!context || count > 64 || (count && !records)) return 0;
    size_t bytes = 0;
    for (uint32_t i = 0; i < count; ++i) {
        const uint32_t *record = records + i * 4;
        if (!record[0] || !record[1] || (record[2] != 1 && record[2] != 2) ||
            (record[2] == 2 && record[1] == UINT32_MAX) ||
            (record[2] == 1 ? record[3] != 0 : record[3] == 0)) return 0;
        for (uint32_t j = 0; j < i; ++j) if (records[j * 4] == record[0]) return 0;
        if (record[2] == 2) {
            const GmTerrain *grid = (const GmTerrain *)(uintptr_t)record[3];
            double allocated = gm_terrain_info(grid)[5];
            // Every model pays its full logical charge, even for a shared owner.
            if (allocated > GM_HEIGHT_CONTEXT_MAX_BYTES - bytes) return 0;
            bytes += (size_t)allocated;
        }
    }
    Correction *models = count ? malloc((size_t)count * sizeof(*models)) : NULL;
    if (count && !models) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        const uint32_t *record = records + i * 4;
        uint32_t revision = context->revision + 1;
        const GmTerrain *grid = (const GmTerrain *)(uintptr_t)record[3];
        for (uint32_t j = 0; j < context->count; ++j) {
            const Correction *previous = context->models + j;
            if (previous->key == record[0] && previous->reference == record[1] &&
                previous->mode == record[2] && previous->grid == grid) {
                revision = previous->revision;
                break;
            }
        }
        models[i] = (Correction){record[0], record[1], record[2], revision, grid};
    }
    free(context->models);
    context->models = models; context->count = count; ++context->revision;
    return 1;
}

uint32_t gm_height_context_revision(const GmHeightContext *context) { return context ? context->revision : 0; }

uint32_t gm_height_context_model_revision(const GmHeightContext *context, uint32_t model) {
    if (context) for (uint32_t i = 0; i < context->count; ++i)
        if (context->models[i].key == model) return context->models[i].revision;
    return 0;
}

GmHeightResolution gm_height_context_evaluate(const GmHeightContext *context,
    uint32_t model, uint32_t reference, double longitude, double latitude, double height) {
    if (!isfinite(longitude) || !isfinite(latitude) || latitude < -90 || latitude > 90 || !isfinite(height))
        return (GmHeightResolution){NAN, 4};
    if (!model) {
        int matched = !reference || (context && reference == context->reference);
        if (context && reference != UINT32_MAX)
            for (uint32_t i = 0; !matched && i < context->alias_count; ++i)
                matched = reference == context->aliases[i];
        if (!matched)
            return (GmHeightResolution){NAN, 2};
    } else {
        const Correction *correction = NULL;
        if (context) for (uint32_t i = 0; i < context->count; ++i)
            if (context->models[i].key == model) { correction = context->models + i; break; }
        if (!correction) return (GmHeightResolution){NAN, 3};
        uint32_t source_reference = reference ? reference : context->reference;
        if (source_reference != correction->reference) return (GmHeightResolution){NAN, 2};
        if (correction->mode == 2) {
            GmTerrainSample sample = gm_terrain_sample(correction->grid, longitude, latitude);
            if (sample.status != GM_HEIGHT_VALID) return (GmHeightResolution){NAN, 3};
            height += sample.height;
        }
    }
    if (!isfinite(height) || height <= -GM_RADIUS) return (GmHeightResolution){NAN, 4};
    return (GmHeightResolution){height, 1};
}

static int separate_ranges(const void *a, size_t a_bytes, const void *b, size_t b_bytes) {
    uintptr_t start_a = (uintptr_t)a, start_b = (uintptr_t)b;
    if (start_a > UINTPTR_MAX - a_bytes || start_b > UINTPTR_MAX - b_bytes) return 0;
    return start_a + a_bytes <= start_b || start_b + b_bytes <= start_a;
}

int gm_height_context_sample_many(const GmHeightContext *context, uint32_t model, uint32_t reference,
    const double *input, uint32_t count, double *output, uint32_t *statuses) {
    if (!count) return 1;
    if (!input || !output || !statuses || sizeof(double) > SIZE_MAX / count / 3) return 0;
    size_t input_bytes = (size_t)count * 3 * sizeof(double), output_bytes = (size_t)count * sizeof(double);
    size_t status_bytes = (size_t)count * sizeof(uint32_t);
    if (!separate_ranges(input, input_bytes, output, output_bytes) ||
        !separate_ranges(input, input_bytes, statuses, status_bytes) ||
        !separate_ranges(output, output_bytes, statuses, status_bytes)) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        GmHeightResolution result = gm_height_context_evaluate(context, model, reference,
            input[i], input[count + i], input[count * 2 + i]);
        output[i] = result.height; statuses[i] = result.status;
    }
    return 1;
}

void gm_height_context_destroy(GmHeightContext *context) {
    if (!context) return;
    free(context->models); free(context);
}
