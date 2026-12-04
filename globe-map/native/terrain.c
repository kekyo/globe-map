// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "terrain.h"
#include "terrain-prepared.h"
#include "elevation-samples-internal.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

typedef struct {
    double minimum, maximum, longitude_difference, latitude_difference;
    double incoming_left, incoming_top;
    uint32_t missing, reserved;
} GmTerrainSummaryBlock;

/* Raw double differences keep the original grid-step and projection rounding.
 * Separate incoming edges let a query omit neighbors beyond its own bounds. */
typedef struct {
    uint32_t references, columns, rows, count;
    GmTerrainSummaryBlock blocks[];
} GmTerrainSummary;

struct GmHeightGrid {
    uint32_t width, height, stride, rows, count, halo;
    GmTilingScheme scheme;
    GmHeightLocation location;
    double bounds[4], north_axis, south_axis;
    double minimum, maximum;
    double longitude_slope, latitude_slope;
    uint32_t missing;
    uint32_t valid_count;
    uint32_t longitude_seam;
    /* Raw admission preserves JS signed-zero ties without changing the native
     * fmin/fmax extrema used by sampling, summaries and public terrain state. */
    uint32_t admission_zero_signs;
    size_t allocated_bytes;
    const float *values;
    const uint8_t *mask;
    GmElevationSamples *samples;
    struct GmHeightGrid *backing; /* Immutable raw payload owner of a registered grid clone. */
    GmTerrainSummary *summary;
    GmTerrain *owner;
    uint32_t references;
};

typedef struct {
    uint32_t key, parent, level;
    uint32_t id[4];
    double bounds[4];
    GmHeightGrid *current, *previous;
} TerrainEntry;

#define GM_TERRAIN_CHANGE_LIMIT 512u
typedef struct {
    double revision;
    double bounds[4];
} TerrainChange;

typedef struct {
    TerrainChange changes[GM_TERRAIN_CHANGE_LIMIT];
    uint32_t start, count;
    double floor;
} TerrainJournal;

struct GmTerrain {
    TerrainEntry *entries;
    uint32_t count;
    double info[10];
    uint64_t identity;
    TerrainJournal geometry, status;
};

static uint64_t next_terrain_identity = 1;
static int observing = 0;
static double statistics[5];
static size_t grid_descriptors, grid_descriptor_bytes, grid_owned_payload_bytes, grid_shared_payload_bytes;
static double grid_memory[4];
static int summary_observing;
static double summary_work[7], summary_memory[5];
static size_t summary_count, summary_references, summary_bytes;
/* A shared physical allocation can carry more than 4 GiB of logical leases. */
static uint64_t summary_reference_bytes;

typedef struct {
    GmHeightGrid *grid;
    uint32_t id[4];
    int32_t parent;
    double bounds[4];
} PreparedEntry;

struct GmTerrainPrepared {
    uint32_t count, consumed;
    size_t bytes;
    double info[6];
    PreparedEntry entries[];
};

static int valid_entry_id(const uint32_t *id) {
    if (id[0] == GM_TERRAIN_ID_NONE || id[0] == GM_TERRAIN_ID_COVERAGE)
        return !id[1] && !id[2] && !id[3];
    return id[0] == GM_TERRAIN_ID_XYZ && id[1] <= 22 &&
        id[2] < (1u << (id[1] + 1)) && id[3] < (1u << id[1]);
}

uint32_t gm_terrain_entry_key(const GmTerrain *terrain, uint32_t kind,
    uint32_t z, uint32_t x, uint32_t y) {
    const uint32_t id[4] = {kind, z, x, y};
    if (!terrain || !kind || !valid_entry_id(id)) return 0;
    for (uint32_t i = 0; i < terrain->count; ++i)
        if (!memcmp(id, terrain->entries[i].id, sizeof(id))) return terrain->entries[i].key;
    return 0;
}

const double *gm_height_grid_memory(void) {
    grid_memory[0] = (double)grid_descriptors;
    grid_memory[1] = (double)grid_descriptor_bytes;
    grid_memory[2] = (double)grid_owned_payload_bytes;
    grid_memory[3] = (double)grid_shared_payload_bytes;
    return grid_memory;
}

const double *gm_terrain_observe(int enabled) {
    observing = enabled;
    return statistics;
}

const double *gm_terrain_summary_observe(int enabled) {
    if (enabled >= 0) {
        if (enabled && !summary_observing) summary_memory[4] = summary_memory[3];
        summary_observing = enabled != 0;
    }
    return summary_work;
}

const double *gm_terrain_summary_memory(void) { return summary_memory; }
void gm_terrain_summary_reset_peaks(void) { summary_memory[4] = summary_memory[3]; }

#define GM_TERRAIN_MAX_ENTRIES 256u
#define GM_TERRAIN_MAX_BYTES (64u * 1024u * 1024u)
#define GM_GRID_MAX_INTERIOR (1024u * 1024u)
#define GM_GRID_MAX_STORED (1028u * 1028u)

static size_t summary_size(const GmTerrainSummary *summary) {
    return sizeof(*summary) + (size_t)summary->count * sizeof(GmTerrainSummaryBlock);
}

static void update_summary_memory(void) {
    summary_memory[0] = (double)summary_count;
    summary_memory[1] = (double)summary_references;
    summary_memory[2] = (double)summary_reference_bytes;
    summary_memory[3] = (double)summary_bytes;
    if (summary_observing && summary_memory[4] < summary_memory[3])
        summary_memory[4] = summary_memory[3];
}

static void retain_summary(GmTerrainSummary *summary) {
    if (!summary) return;
    ++summary->references;
    ++summary_references;
    summary_reference_bytes += summary_size(summary);
    if (summary_observing) ++summary_work[5];
    update_summary_memory();
}

static void release_summary(GmTerrainSummary *summary) {
    if (!summary) return;
    size_t bytes = summary_size(summary);
    --summary_references;
    summary_reference_bytes -= bytes;
    if (summary_observing) ++summary_work[6];
    if (!--summary->references) {
        --summary_count;
        summary_bytes -= bytes;
        free(summary);
    }
    update_summary_memory();
}

static inline void scan_height_cell(const GmHeightGrid *grid, uint32_t i, double *left,
    double *top, GmTerrainSummaryBlock *block) {
    if (!grid->mask[i]) { block->missing = 1; return; }
    double value = grid->values[i];
    block->minimum = fmin(block->minimum, value);
    block->maximum = fmax(block->maximum, value);
    if (left && grid->mask[i - 1]) *left = fmax(*left, fabs(value - grid->values[i - 1]));
    if (top && grid->mask[i - grid->stride])
        *top = fmax(*top, fabs(value - grid->values[i - grid->stride]));
}

#ifdef __wasm_simd128__
// Promote the original stored heights before subtracting neighboring cells.
static inline v128_t height_pair(const float *values) {
    return wasm_f64x2_promote_low_f32x4(wasm_v128_load64_zero(values));
}

static inline double height_pair_max(v128_t values) {
    return fmax(wasm_f64x2_extract_lane(values, 0), wasm_f64x2_extract_lane(values, 1));
}
#endif

// The first westward edge and all northward edges may belong to separate
// incoming-edge summaries, or fall outside the query entirely (NULL).
static inline void scan_height_row(const GmHeightGrid *grid, uint32_t first, uint32_t count,
    double *incoming_left, double *top, GmTerrainSummaryBlock *block) {
    scan_height_cell(grid, first, incoming_left, top, block);
    uint32_t i = first + 1, end = first + count;
#ifdef __wasm_simd128__
    if (top && i + 1 < end) {
        v128_t low = wasm_f64x2_splat(DBL_MAX), high = wasm_f64x2_splat(-DBL_MAX);
        v128_t horizontal = wasm_f64x2_splat(0), vertical = wasm_f64x2_splat(0);
        for (; i + 1 < end; i += 2) {
            uint32_t above = i - grid->stride;
            // Each neighbor used by either lane must be valid (masks are 0 or 1).
            if (grid->mask[i - 1] & grid->mask[i] & grid->mask[i + 1] &
                grid->mask[above] & grid->mask[above + 1]) {
                v128_t value = height_pair(grid->values + i);
                v128_t dx = wasm_f64x2_abs(wasm_f64x2_sub(value, height_pair(grid->values + i - 1)));
                v128_t dy = wasm_f64x2_abs(wasm_f64x2_sub(value, height_pair(grid->values + above)));
                low = wasm_f64x2_min(low, value); high = wasm_f64x2_max(high, value);
                horizontal = wasm_f64x2_pmax(horizontal, dx);
                vertical = wasm_f64x2_pmax(vertical, dy);
            } else {
                scan_height_cell(grid, i, &block->longitude_difference, top, block);
                scan_height_cell(grid, i + 1, &block->longitude_difference, top, block);
            }
        }
        block->minimum = fmin(block->minimum,
            fmin(wasm_f64x2_extract_lane(low, 0), wasm_f64x2_extract_lane(low, 1)));
        block->maximum = fmax(block->maximum, height_pair_max(high));
        block->longitude_difference = fmax(block->longitude_difference, height_pair_max(horizontal));
        *top = fmax(*top, height_pair_max(vertical));
    }
#endif
    for (; i + 1 < end; i += 2) {
        scan_height_cell(grid, i, &block->longitude_difference, top, block);
        scan_height_cell(grid, i + 1, &block->longitude_difference, top, block);
    }
    if (i < end) scan_height_cell(grid, i, &block->longitude_difference, top, block);
}

static int build_summary(GmHeightGrid *grid) {
    if (grid->count <= 4096 || (!grid->missing && grid->minimum == grid->maximum)) return 1;
    uint32_t columns = (grid->stride + 31) / 32, rows = (grid->rows + 31) / 32;
    if (columns > UINT32_MAX / rows) return 0;
    uint32_t count = columns * rows;
    if (sizeof(GmTerrainSummaryBlock) > (SIZE_MAX - sizeof(GmTerrainSummary)) / count) return 0;
    size_t bytes = sizeof(GmTerrainSummary) + (size_t)count * sizeof(GmTerrainSummaryBlock);
    if (bytes > SIZE_MAX - grid->allocated_bytes) return 0;
    if (summary_observing) ++summary_work[4];
    GmTerrainSummary *summary = calloc(1, bytes);
    if (!summary) return 0;
    summary->columns = columns; summary->rows = rows; summary->count = count;
    ++summary_count; summary_bytes += bytes;
    retain_summary(summary);
    for (uint32_t i = 0; i < count; ++i) {
        summary->blocks[i].minimum = DBL_MAX;
        summary->blocks[i].maximum = -DBL_MAX;
    }
    for (uint32_t y = 0; y < grid->rows; ++y) {
        for (uint32_t x = 0; x < grid->stride; x += 32) {
            GmTerrainSummaryBlock *block = summary->blocks + (y / 32) * columns + x / 32;
            uint32_t count_x = grid->stride - x < 32 ? grid->stride - x : 32;
            double *top = y % 32 ? &block->latitude_difference : y ? &block->incoming_top : NULL;
            scan_height_row(grid, y * grid->stride + x, count_x,
                x ? &block->incoming_left : NULL, top, block);
        }
    }
    if (summary_observing) summary_work[0] += grid->count;
    grid->summary = summary;
    grid->allocated_bytes += bytes;
    if (summary_observing) ++summary_work[1];
    return 1;
}

static double latitude_axis(GmTilingScheme scheme, double latitude) {
    return scheme == GM_WEB_MERCATOR ? asinh(tan(latitude * GM_RAD)) : latitude;
}

static int full_longitude(const double *bounds) {
    // The accepted upper endpoint is west + 360. Subtracting west again can
    // round to either side of 360 for fractional longitudes.
    return bounds[2] - bounds[0] == 360 || bounds[2] == bounds[0] + 360;
}

static int has_longitude_seam(const GmHeightGrid *grid,
    const float *values, const uint8_t *mask) {
    if (!full_longitude(grid->bounds)) return 0;
    double center = (grid->bounds[0] + grid->bounds[2]) / 2;
    // Equal endpoint heights alone do not prove continuous coverage: rounding
    // the wrapped interval back around a fractional center can leave the grid.
    if (center - 180 < grid->bounds[0] || center + 180 > grid->bounds[2]) return 1;
    uint32_t west = grid->halo, east = grid->halo + grid->width - 1, columns = 1;
    if (grid->location == GM_HEIGHT_CELL_CENTERS && grid->halo) {
        --west; columns = 2;
    }
    // Nodes use one endpoint column; cell centers with halo interpolate two.
    // Equal participating samples prove continuity without relying on rounded
    // averages. Missing endpoints remain subject to source guarantees.
    for (uint32_t y = 0; y < grid->rows; ++y) {
        for (uint32_t x = 0; x < columns; ++x) {
            uint32_t left = y * grid->stride + west + x;
            uint32_t right = y * grid->stride + east + x;
            if (!mask[left] || !mask[right] || values[left] != values[right]) return 1;
        }
    }
    return 0;
}

static int grid_description(GmHeightGrid *grid, uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds,
    const float *values, const uint8_t *mask, uint32_t count, uint32_t *status) {
    if (!bounds || !values || !mask || halo > 2 ||
        (scheme != GM_WEB_MERCATOR && scheme != GM_EQUIRECTANGULAR) ||
        (location != GM_HEIGHT_NODES && location != GM_HEIGHT_CELL_CENTERS)) return 0;
    uint32_t minimum_size = location == GM_HEIGHT_NODES ? 2 : 1;
    if (width < minimum_size || height < minimum_size ||
        width > GM_GRID_MAX_INTERIOR / height ||
        width > UINT32_MAX - 2 * halo || height > UINT32_MAX - 2 * halo) return 0;
    uint32_t stride = width + 2 * halo, rows = height + 2 * halo;
    if (stride > UINT32_MAX / rows || count != stride * rows || count > GM_GRID_MAX_STORED ||
        (count && sizeof(float) + sizeof(uint8_t) > (SIZE_MAX - sizeof(GmHeightGrid)) / count)) return 0;
    for (int i = 0; i < 4; ++i) if (!isfinite(bounds[i])) return 0;
    double limit = scheme == GM_WEB_MERCATOR ? 85.0511287798066 : 90;
    if (bounds[0] < -180 || bounds[0] >= 180 || bounds[2] <= bounds[0] ||
        bounds[2] > bounds[0] + 360 || bounds[1] <= bounds[3] ||
        bounds[1] > limit || bounds[3] < -limit) return 0;
    double north_axis = latitude_axis(scheme, bounds[1]), south_axis = latitude_axis(scheme, bounds[3]);
    double columns = width - (location == GM_HEIGHT_NODES), sample_rows = height - (location == GM_HEIGHT_NODES);
    double longitude_scale = columns / (bounds[2] - bounds[0]) / GM_RAD;
    double latitude_scale = sample_rows / (north_axis - south_axis) /
        (scheme == GM_WEB_MERCATOR ? cos(fmax(fabs(bounds[1]), fabs(bounds[3])) * GM_RAD) : GM_RAD);
    int invalid_axes = !(north_axis > south_axis) || !isfinite(longitude_scale) || !isfinite(latitude_scale);
    // The former JS admission rejected bad samples before native projection
    // rejection. Preserve that diagnostic priority only when status is requested;
    // direct/shared callers without status retain the existing early rejection.
    if (invalid_axes && !status) return 0;
    double minimum = DBL_MAX, maximum = -DBL_MAX;
    uint32_t valid_count = 0;
    for (uint32_t i = 0; i < count; ++i) {
        if (mask[i] > 1) {
            if (status) *status = GM_HEIGHT_GRID_SAMPLE_INVALID;
            return 0;
        }
        if (!mask[i]) continue;
        double value = values[i], radius = GM_RADIUS + value;
        if (!isfinite(value) || radius <= 0 || radius > FLT_MAX / 2) {
            if (status) *status = GM_HEIGHT_GRID_SAMPLE_INVALID;
            return 0;
        }
        minimum = fmin(minimum, value); maximum = fmax(maximum, value);
        ++valid_count;
        if (value == 0) grid->admission_zero_signs |= signbit(value) ? 1u : 2u;
    }
    if (invalid_axes) return 0;
    // Even finite bounds can collapse in projected space or make a finite
    // sample difference overflow its derivative. Reject before publishing data.
    if (valid_count && (!isfinite((maximum - minimum) * longitude_scale) ||
                        !isfinite((maximum - minimum) * latitude_scale))) return 0;
    grid->width = width; grid->height = height; grid->stride = stride; grid->rows = rows;
    grid->count = count; grid->halo = halo; grid->scheme = scheme; grid->location = location;
    grid->valid_count = valid_count;
    grid->minimum = valid_count ? minimum : 0; grid->maximum = valid_count ? maximum : 0;
    // Terrain admission charges every descriptor its logical payload even when
    // physical samples are shared. build_summary adds its entire allocation to
    // the same charge before publication under the unchanged 64 MiB limit.
    grid->allocated_bytes = sizeof(GmHeightGrid) + (size_t)count * (sizeof(float) + sizeof(uint8_t));
    memcpy(grid->bounds, bounds, sizeof(grid->bounds));
    grid->longitude_seam = has_longitude_seam(grid, values, mask);
    grid->north_axis = north_axis;
    grid->south_axis = south_axis;
    // Keep conservative per-axis slopes for approximation error. The Mercator
    // latitude factor is applied at the queried latitude, not frozen at a tile center.
    double longitude_step = (bounds[2] - bounds[0]) * GM_RAD / columns;
    double latitude_step = (north_axis - south_axis) / sample_rows * (scheme == GM_WEB_MERCATOR ? 1 : GM_RAD);
    for (uint32_t i = 0; i < count; ++i) {
        if (!mask[i]) { grid->missing = 1; continue; }
        if (i % stride && mask[i - 1]) grid->longitude_slope = fmax(grid->longitude_slope,
            fabs((double)values[i] - values[i - 1]) / longitude_step);
        if (i >= stride && mask[i - stride]) grid->latitude_slope = fmax(grid->latitude_slope,
            fabs((double)values[i] - values[i - stride]) / latitude_step);
    }
    return 1;
}

static GmHeightGrid *allocate_grid(const GmHeightGrid *description) {
    GmHeightGrid *grid = calloc(1, sizeof(*grid));
    if (!grid) return NULL;
    *grid = *description;
    grid->references = 1;
    grid->owner = NULL;
    ++grid_descriptors;
    grid_descriptor_bytes += sizeof(*grid);
    return grid;
}

GmHeightGrid *gm_height_grid_create(uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds,
    const float *values, const uint8_t *mask, uint32_t count, uint32_t *status) {
    if (status) *status = GM_HEIGHT_GRID_REJECTED;
    GmHeightGrid description = {0};
    if (!grid_description(&description, width, height, scheme, location, halo, bounds, values, mask, count, status)) return NULL;
    GmHeightGrid *grid = allocate_grid(&description);
    if (!grid) return NULL;
    float *owned_values = malloc((size_t)count * sizeof(float));
    grid->values = owned_values;
    if (owned_values) grid_owned_payload_bytes += (size_t)count * sizeof(float);
    uint8_t *owned_mask = malloc(count);
    grid->mask = owned_mask;
    if (owned_mask) grid_owned_payload_bytes += count;
    if (!owned_values || !owned_mask) { gm_height_grid_destroy(grid); return NULL; }
    // Legacy input remains a bit-preserving independent copy, including unused
    // masked NaNs and signed zeros. Only samples builders canonicalize missing cells.
    memcpy(owned_values, values, (size_t)count * sizeof(float));
    memcpy(owned_mask, mask, count);
    if (!build_summary(grid)) { gm_height_grid_destroy(grid); return NULL; }
    if (status) *status = GM_HEIGHT_GRID_CREATED;
    return grid;
}

int gm_height_grid_info(const GmHeightGrid *grid, double *output) {
    if (!grid || !output) return 0;
    output[0] = grid->valid_count;
    output[1] = grid->minimum;
    output[2] = grid->maximum;
    output[3] = grid->valid_count && grid->minimum == 0
        ? (grid->admission_zero_signs & 1u ? -0.0 : 0.0) : grid->minimum;
    output[4] = grid->valid_count && grid->maximum == 0
        ? (grid->admission_zero_signs & 2u ? 0.0 : -0.0) : grid->maximum;
    output[5] = (double)grid->allocated_bytes;
    return 1;
}

GmHeightGrid *gm_height_grid_from_samples(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds) {
    const double *info = gm_elevation_samples_info(samples);
    if (!info || halo > 2 || width > UINT32_MAX - 2 * halo || height > UINT32_MAX - 2 * halo ||
        info[0] != width + 2 * halo || info[1] != height + 2 * halo) return NULL;
    GmHeightGrid description = {0};
    const float *values = gm_elevation_samples_values(samples);
    const uint8_t *mask = gm_elevation_samples_mask(samples);
    if (!grid_description(&description, width, height, scheme, location, halo, bounds, values, mask,
            (uint32_t)info[2], NULL)) return NULL;
    GmHeightGrid *grid = allocate_grid(&description);
    if (!grid) return NULL;
    if (!gm_elevation_samples_retain(samples)) { gm_height_grid_destroy(grid); return NULL; }
    grid->samples = samples;
    grid->values = values;
    grid->mask = mask;
    grid_shared_payload_bytes += (size_t)grid->count * (sizeof(float) + sizeof(uint8_t));
    if (!build_summary(grid)) { gm_height_grid_destroy(grid); return NULL; }
    return grid;
}

GmHeightGrid *gm_height_grid_clone_shared(const GmHeightGrid *original) {
    if (!original || !original->samples) return NULL;
    // Keep the retained payload independent of the input descriptor/terrain.
    // Existing derived values are immutable; cloning needs no sample scan.
    if (original->summary && original->summary->references == UINT32_MAX) return NULL;
    if (!gm_elevation_samples_retain(original->samples)) return NULL;
    GmHeightGrid *grid = allocate_grid(original);
    if (!grid) { gm_elevation_samples_release(original->samples); return NULL; }
    retain_summary(grid->summary);
    grid_shared_payload_bytes += (size_t)grid->count * (sizeof(float) + sizeof(uint8_t));
    return grid;
}

GmHeightGrid *gm_height_grid_clone_registered(GmHeightGrid *original) {
    if (!original) return NULL;
    if (original->samples) return gm_height_grid_clone_shared(original);
    GmHeightGrid *backing = original->backing ? original->backing : original;
    if (backing->references == UINT32_MAX ||
        (original->summary && original->summary->references == UINT32_MAX)) return NULL;
    GmHeightGrid *grid = allocate_grid(original);
    if (grid) {
        ++backing->references;
        grid->backing = backing;
        retain_summary(grid->summary);
    }
    return grid;
}

static void release_grid(GmHeightGrid *grid) {
    if (!grid || --grid->references) return;
    release_summary(grid->summary);
    if (grid->backing) {
        release_grid(grid->backing);
    } else if (grid->samples) {
        // Previous-grid bookkeeping retains the descriptor, not another sample
        // reference. Release its single payload lease only on final destruction.
        grid_shared_payload_bytes -= (size_t)grid->count * (sizeof(float) + sizeof(uint8_t));
        gm_elevation_samples_release(grid->samples);
    } else {
        if (grid->values) grid_owned_payload_bytes -= (size_t)grid->count * sizeof(float);
        if (grid->mask) grid_owned_payload_bytes -= grid->count;
        free((void *)grid->values); free((void *)grid->mask);
    }
    --grid_descriptors;
    grid_descriptor_bytes -= sizeof(*grid);
    free(grid);
}

void gm_height_grid_destroy(GmHeightGrid *grid) {
    if (grid && !grid->owner) release_grid(grid);
}

GmTerrain *gm_terrain_create(void) {
    if (!next_terrain_identity) return NULL;
    GmTerrain *terrain = calloc(1, sizeof(GmTerrain));
    if (terrain) terrain->identity = next_terrain_identity++;
    return terrain;
}

uint64_t gm_terrain_identity(const GmTerrain *terrain) { return terrain ? terrain->identity : 0; }

static void release_entries(GmTerrain *terrain) {
    for (uint32_t i = 0; i < terrain->count; ++i) {
        release_grid(terrain->entries[i].current);
        release_grid(terrain->entries[i].previous);
    }
    free(terrain->entries);
    terrain->entries = NULL; terrain->count = 0;
}

static int entry_index(const TerrainEntry *entries, uint32_t count, uint32_t key) {
    for (uint32_t i = 0; i < count; ++i) if (entries[i].key == key) return (int)i;
    return -1;
}

static int contains_bounds(const double *outer, const double *inner) {
    if (inner[1] > outer[1] || inner[3] < outer[3]) return 0;
    /* Geometric full-longitude coverage has no gap at its numeric endpoints.
     * Rounded sampling and height discontinuities are handled by the region envelope. */
    if (outer[2] - outer[0] == 360) return 1;
    double shift = 360 * floor(((outer[0] + outer[2]) - (inner[0] + inner[2])) / 720 + 0.5);
    return inner[0] + shift >= outer[0] && inner[2] + shift <= outer[2];
}

static int ancestor(const TerrainEntry *entries, uint32_t count, uint32_t key, uint32_t parent) {
    int index = entry_index(entries, count, key);
    for (uint32_t i = 0; i < count && index >= 0; ++i) {
        if (entries[index].parent == parent) return 1;
        index = entry_index(entries, count, entries[index].parent);
    }
    return 0;
}

static int same_grid(const GmHeightGrid *a, const GmHeightGrid *b) {
    if (a == b) return 1;
    if (!a || !b || a->width != b->width || a->height != b->height ||
        a->halo != b->halo || a->scheme != b->scheme || a->location != b->location ||
        memcmp(a->bounds, b->bounds, sizeof(a->bounds))) return 0;
    // Separate descriptors may retain the same immutable values and mask.
    if (a->samples && a->samples == b->samples) return 1;
    if (memcmp(a->mask, b->mask, a->count)) return 0;
    if (!memcmp(a->values, b->values, (size_t)a->count * sizeof(float))) return 1;
    // Unused masked values and signed zero cannot alter rendered heights or normals.
    for (uint32_t i = 0; i < a->count; ++i)
        if (a->mask[i] && a->values[i] != b->values[i]) return 0;
    return 1;
}

static int same_correction_value(const float *a, const float *b) {
    uint32_t left, right;
    memcpy(&left, a, sizeof(left)); memcpy(&right, b, sizeof(right));
    if (left == right) return 1;
    /* Object.is distinguishes signed zero but equates every NaN encoding,
       including masked signalling NaNs without evaluating them as floats. */
    return (left & 0x7f800000u) == 0x7f800000u && (left & 0x007fffffu) &&
        (right & 0x7f800000u) == 0x7f800000u && (right & 0x007fffffu);
}

int gm_terrain_correction_equal(const GmTerrain *a, const GmTerrain *b) {
    if (!a || !b || a->count != 1 || b->count != 1 ||
        !a->entries[0].current || !b->entries[0].current ||
        a->entries[0].previous || b->entries[0].previous) return -1;
    const GmHeightGrid *left = a->entries[0].current, *right = b->entries[0].current;
    if (left == right) return 1;
    if (left->width != right->width || left->height != right->height ||
        left->stride != right->stride || left->rows != right->rows || left->count != right->count ||
        left->halo != right->halo || left->scheme != right->scheme ||
        left->location != right->location) return 0;
    /* Definition bounds use numeric equality, so their signed zeros are equal.
       Rendered-surface equality above intentionally has different semantics. */
    for (uint32_t i = 0; i < 4; ++i) if (left->bounds[i] != right->bounds[i]) return 0;
    if (left->samples && left->samples == right->samples) return 1;
    for (uint32_t i = 0; i < left->count; ++i) {
        if (observing) ++statistics[4];
        if (left->mask[i] != right->mask[i] ||
            !same_correction_value(left->values + i, right->values + i)) return 0;
    }
    return 1;
}

static int same_geometry(const TerrainEntry *a, const TerrainEntry *b) {
    if (!a || !b || a->parent != b->parent || a->level != b->level ||
        memcmp(a->bounds, b->bounds, sizeof(a->bounds))) return 0;
    const GmHeightGrid *ac = a->current && a->current->valid_count ? a->current : NULL;
    const GmHeightGrid *bc = b->current && b->current->valid_count ? b->current : NULL;
    const GmHeightGrid *ap = a->previous && a->previous->valid_count ? a->previous : NULL;
    const GmHeightGrid *bp = b->previous && b->previous->valid_count ? b->previous : NULL;
    // Current -> retained previous changes provenance, not the rendered surface.
    if (!ac) { ac = ap; ap = NULL; }
    if (!bc) { bc = bp; bp = NULL; }
    if (ac && ac->valid_count == ac->count) ap = NULL;
    if (bc && bc->valid_count == bc->count) bp = NULL;
    return same_grid(ac, bc) && same_grid(ap, bp);
}

static int same_grid_status(const GmHeightGrid *a, const GmHeightGrid *b) {
    if (a == b) return 1;
    if (!a || !b || memcmp(a->bounds, b->bounds, sizeof(a->bounds))) return 0;
    if (a->valid_count == a->count && b->valid_count == b->count) return 1;
    if (a->width != b->width || a->height != b->height || a->halo != b->halo ||
        a->scheme != b->scheme || a->location != b->location) return 0;
    if (a->samples && a->samples == b->samples) return 1;
    return !memcmp(a->mask, b->mask, a->count);
}

static int same_status(const TerrainEntry *a, const TerrainEntry *b) {
    if (!a || !b || a->parent != b->parent || a->level != b->level ||
        memcmp(a->bounds, b->bounds, sizeof(a->bounds))) return 0;
    const GmHeightGrid *ac = a->current && a->current->valid_count ? a->current : NULL;
    const GmHeightGrid *bc = b->current && b->current->valid_count ? b->current : NULL;
    const GmHeightGrid *ap = a->previous && a->previous->valid_count ? a->previous : NULL;
    const GmHeightGrid *bp = b->previous && b->previous->valid_count ? b->previous : NULL;
    // Provenance distinguishes current from previous even when their heights
    // agree. A completely valid current grid makes retained masks irrelevant.
    if (ac && ac->valid_count == ac->count) ap = NULL;
    if (bc && bc->valid_count == bc->count) bp = NULL;
    return same_grid_status(ac, bc) && same_grid_status(ap, bp);
}

static void changed_region(TerrainJournal *journal, const double *bounds, double revision) {
    if (journal->count == GM_TERRAIN_CHANGE_LIMIT) {
        journal->floor = journal->changes[journal->start].revision;
        journal->start = (journal->start + 1) % GM_TERRAIN_CHANGE_LIMIT;
        --journal->count;
    }
    uint32_t index = (journal->start + journal->count++) % GM_TERRAIN_CHANGE_LIMIT;
    journal->changes[index].revision = revision;
    memcpy(journal->changes[index].bounds, bounds, sizeof(journal->changes[index].bounds));
}

// Bilinear height uses one cell on either side of an edited sample. A node's
// gradient also reads one neighbor along its own axis, giving two intersecting
// strips of influence. Diagonal cells outside both strips keep their normals.
static void changed_cells(TerrainJournal *journal, const GmHeightGrid *grid, double revision,
    double west, double north, double east, double south) {
    double offset = grid->halo - (grid->location == GM_HEIGHT_CELL_CENTERS ? 0.5 : 0);
    double dx = (grid->bounds[2] - grid->bounds[0]) / (grid->width - (grid->location == GM_HEIGHT_NODES));
    double dy = (grid->north_axis - grid->south_axis) / (grid->height - (grid->location == GM_HEIGHT_NODES));
    double top = grid->north_axis - (north - offset) * dy;
    double bottom = grid->north_axis - (south - offset) * dy;
    if (grid->scheme == GM_WEB_MERCATOR) { top = atan(sinh(top)) / GM_RAD; bottom = atan(sinh(bottom)) / GM_RAD; }
    // Cover rounding in the geographic/projected round trip, also at wrapped edges.
    double pad = 64 * DBL_EPSILON * 720;
    double bounds[4] = {
        fmax(grid->bounds[0], grid->bounds[0] + (west - offset) * dx - pad),
        fmin(grid->bounds[1], top + pad),
        fmin(grid->bounds[2], grid->bounds[0] + (east - offset) * dx + pad),
        fmax(grid->bounds[3], bottom - pad)
    };
    if (bounds[0] <= bounds[2] && bounds[3] <= bounds[1]) changed_region(journal, bounds, revision);
}

#ifdef __wasm_simd128__
static inline v128_t load_validity_lanes(const uint8_t *mask) {
    return wasm_u32x4_extend_low_u16x8(wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(mask)));
}

static inline uint32_t four_changed_cells(const GmHeightGrid *a, const GmHeightGrid *b, uint32_t i) {
    // Load exactly four validity bytes, including in the final stored row.
    v128_t left = load_validity_lanes(a->mask + i), right = load_validity_lanes(b->mask + i);
    v128_t different = wasm_f32x4_ne(wasm_v128_load(a->values + i), wasm_v128_load(b->values + i));
    // Validity bytes are 0 or 1 at admission. Negation expands them to lane masks.
    return wasm_i32x4_bitmask(wasm_v128_or(wasm_i32x4_ne(left, right),
        wasm_v128_and(wasm_i32x4_neg(left), different)));
}
#endif

static int journal_grid_edits(TerrainJournal *journal, const TerrainEntry *old, const TerrainEntry *next,
    double revision) {
    const GmHeightGrid *a = old->current, *b = next->current;
    if (!a || !b || old->parent != next->parent || old->level != next->level ||
        memcmp(a->bounds, b->bounds, sizeof(a->bounds)) || a->width != b->width || a->height != b->height ||
        a->halo != b->halo || a->location != b->location || a->scheme != b->scheme) return 0;
    if ((a->valid_count != a->count || b->valid_count != b->count) &&
        !same_grid(old->previous, next->previous)) return 0;
    uint32_t xmin = a->stride, xmax = 0, ymin = a->rows, ymax = 0;
    for (uint32_t y = 0; y < a->rows; ++y) {
        uint32_t x = 0;
#ifdef __wasm_simd128__
        for (; x + 4 <= a->stride; x += 4) {
            uint32_t edits = four_changed_cells(a, b, y * a->stride + x);
            if (!edits) continue;
            uint32_t first = x + (uint32_t)__builtin_ctz(edits);
            uint32_t last = x + (31u - (uint32_t)__builtin_clz(edits));
            if (first < xmin) xmin = first;
            if (last > xmax) xmax = last;
            if (y < ymin) ymin = y;
            if (y > ymax) ymax = y;
        }
#endif
        for (; x < a->stride; ++x) {
            uint32_t i = y * a->stride + x;
            if (a->mask[i] == b->mask[i] && (!a->mask[i] || a->values[i] == b->values[i])) continue;
            if (x < xmin) xmin = x;
            if (x > xmax) xmax = x;
            if (y < ymin) ymin = y;
            if (y > ymax) ymax = y;
        }
    }
    if (xmin <= xmax) {
        changed_cells(journal, b, revision, (double)xmin - 2, (double)ymin - 1, xmax + 2, ymax + 1);
        changed_cells(journal, b, revision, (double)xmin - 1, (double)ymin - 2, xmax + 1, ymax + 2);
    }
    return 1;
}

static void changed_world(GmTerrain *terrain, double revision) {
    const double bounds[4] = {-180, 90, 180, -90};
    changed_region(&terrain->geometry, bounds, revision);
    changed_region(&terrain->status, bounds, revision);
}

static int region_changed(const GmTerrain *terrain, const TerrainJournal *journal, double since, const double *bounds) {
    if (!terrain || !bounds || !isfinite(since) || since < 0 || floor(since) != since ||
        since > terrain->info[0] || since < journal->floor) return 1;
    for (uint32_t i = 0; i < 4; ++i) if (!isfinite(bounds[i])) return 1;
    if (bounds[0] < -180 || bounds[0] > 180 || bounds[2] < bounds[0] || bounds[2] > bounds[0] + 360 ||
        bounds[1] < bounds[3] || bounds[1] > 90 || bounds[3] < -90) return 1;
    for (uint32_t i = 0; i < journal->count; ++i) {
        const TerrainChange *change = journal->changes + (journal->start + i) % GM_TERRAIN_CHANGE_LIMIT;
        const double *b = change->bounds;
        if (change->revision <= since || bounds[1] < b[3] || bounds[3] > b[1]) continue;
        if (bounds[2] - bounds[0] == 360 || b[2] - b[0] == 360) return 1;
        double shift = 360 * floor(((bounds[0] + bounds[2]) - (b[0] + b[2])) / 720 + 0.5);
        // Include touching boundaries: neighboring mesh normals/heights share edge vertices.
        if (bounds[0] <= b[2] + shift && bounds[2] >= b[0] + shift) return 1;
    }
    return 0;
}

int gm_terrain_region_changed(const GmTerrain *terrain, double since, const double *bounds) {
    return region_changed(terrain, terrain ? &terrain->geometry : NULL, since, bounds);
}

int gm_terrain_status_region_changed(const GmTerrain *terrain, double since, const double *bounds) {
    return region_changed(terrain, terrain ? &terrain->status : NULL, since, bounds);
}

/* Both transports populate the same private entries before validation. Native
 * composition keeps full-width pointers; the public Wasm32 wire stays compact. */
static int replace_set(GmTerrain *terrain, const uint32_t *records, const double *bounds,
    const GmTerrainInput *inputs, const uint32_t *identities, uint32_t count,
    uint32_t retain_previous, double minimum, double maximum) {
    if (!terrain || count > GM_TERRAIN_MAX_ENTRIES || retain_previous > 1 ||
        (count && !inputs && (!records || !bounds)) || !isfinite(minimum) || !isfinite(maximum) ||
        minimum > maximum || GM_RADIUS + minimum <= 0 || GM_RADIUS + maximum > FLT_MAX / 2) return 0;
    TerrainEntry *next = count ? calloc(count, sizeof(TerrainEntry)) : NULL;
    if (count && !next) return 0;
    double actual_min = DBL_MAX, actual_max = -DBL_MAX, valid_count = 0;
    size_t bytes = count * sizeof(TerrainEntry);
    uint32_t previous_count = 0;
    for (uint32_t i = 0; i < count; ++i) {
        TerrainEntry *entry = next + i;
        if (inputs) {
            entry->key = inputs[i].key; entry->parent = inputs[i].parent; entry->level = inputs[i].level;
            entry->current = inputs[i].grid;
            memcpy(entry->bounds, inputs[i].bounds, sizeof(entry->bounds));
        } else {
            entry->key = records[i * 4]; entry->parent = records[i * 4 + 1]; entry->level = records[i * 4 + 2];
            entry->current = (GmHeightGrid *)(uintptr_t)records[i * 4 + 3];
            memcpy(entry->bounds, bounds + i * 4, sizeof(entry->bounds));
        }
        if (identities) memcpy(entry->id, identities + i * 4, sizeof(entry->id));
        if (!valid_entry_id(entry->id)) goto invalid;
        const double *b = entry->bounds;
        if (!entry->key || entry->key == entry->parent || entry->level > 27 ||
            !isfinite(b[0]) || !isfinite(b[1]) || !isfinite(b[2]) || !isfinite(b[3]) ||
            b[0] < -180 || b[0] >= 180 || b[2] <= b[0] || b[2] > b[0] + 360 ||
            b[1] <= b[3] || b[1] > 90 || b[3] < -90) goto invalid;
        if (entry->current && (entry->current->owner || memcmp(b, entry->current->bounds, sizeof(entry->bounds)))) goto invalid;
        for (uint32_t j = 0; j < i; ++j)
            if (next[j].key == entry->key || (entry->current && next[j].current == entry->current) ||
                (entry->id[0] && !memcmp(entry->id, next[j].id, sizeof(entry->id)))) goto invalid;
        int old_index = entry_index(terrain->entries, terrain->count, entry->key);
        if (old_index >= 0 && retain_previous) {
            const TerrainEntry *old = terrain->entries + old_index;
            /* A stable tile can acquire a nearer fallback parent as demand changes.
             * Retained samples depend on its own coverage and level, while the new
             * parent relationships are validated as a complete hierarchy below. */
            if (old->level != entry->level ||
                memcmp(old->bounds, b, sizeof(entry->bounds))) goto invalid;
            entry->previous = old->current && old->current->valid_count ? old->current : old->previous;
        }
        GmHeightGrid *grids[2] = {entry->current, entry->previous};
        for (int j = 0; j < 2; ++j) if (grids[j]) {
            GmHeightGrid *grid = grids[j];
            if (grid->valid_count && (grid->minimum < minimum || grid->maximum > maximum)) goto invalid;
            if (grid->allocated_bytes > GM_TERRAIN_MAX_BYTES - bytes) goto invalid;
            bytes += grid->allocated_bytes;
            if (grid->valid_count) {
                actual_min = fmin(actual_min, grid->minimum); actual_max = fmax(actual_max, grid->maximum);
                valid_count += grid->valid_count;
            }
        }
        previous_count += !!entry->previous;
    }
    for (uint32_t i = 0; i < count; ++i) {
        if (next[i].parent) {
            int parent = entry_index(next, count, next[i].parent);
            if (parent < 0 || next[parent].level >= next[i].level || !contains_bounds(next[parent].bounds, next[i].bounds)) goto invalid;
        }
        for (uint32_t j = 0; j < i; ++j) {
            const double *a = next[i].bounds, *b = next[j].bounds;
            double shift = 360 * floor(((a[0] + a[2]) - (b[0] + b[2])) / 720 + 0.5);
            int overlap = fmax(a[0], b[0] + shift) < fmin(a[2], b[2] + shift) &&
                          fmax(a[3], b[3]) < fmin(a[1], b[1]);
            if (overlap && !ancestor(next, count, next[i].key, next[j].key) &&
                !ancestor(next, count, next[j].key, next[i].key)) goto invalid;
        }
    }
    // Compare immutable contents, not fresh allocation addresses or source labels.
    // Journal publication cannot allocate and follows all validation/allocation.
    double revision = terrain->info[0] + 1;
    if (!terrain->info[1]) changed_world(terrain, revision);
    else {
        for (uint32_t i = 0; i < count; ++i) {
            int old = entry_index(terrain->entries, terrain->count, next[i].key);
            if (old < 0 || (!same_geometry(next + i, terrain->entries + old) &&
                !journal_grid_edits(&terrain->geometry, terrain->entries + old, next + i, revision)))
                changed_region(&terrain->geometry, next[i].bounds, revision);
            if (old < 0 || !same_status(next + i, terrain->entries + old))
                changed_region(&terrain->status, next[i].bounds, revision);
        }
        for (uint32_t i = 0; i < terrain->count; ++i) {
            int entry = entry_index(next, count, terrain->entries[i].key);
            // Edits to the same footprint were already journaled above.
            if (entry < 0 || memcmp(next[entry].bounds, terrain->entries[i].bounds, sizeof(next[entry].bounds)))
                changed_region(&terrain->geometry, terrain->entries[i].bounds, revision);
            if (entry < 0 || !same_status(next + entry, terrain->entries + i))
                changed_region(&terrain->status, terrain->entries[i].bounds, revision);
        }
    }
    // Retain old candidates only after all validation/allocation succeeds.
    for (uint32_t i = 0; i < count; ++i) {
        if (next[i].previous) ++next[i].previous->references;
        if (next[i].current) next[i].current->owner = terrain;
    }
    release_entries(terrain);
    terrain->entries = next; terrain->count = count;
    terrain->info[0] += 1; terrain->info[1] = 1;
    terrain->info[2] = valid_count ? actual_min : 0; terrain->info[3] = valid_count ? actual_max : 0;
    terrain->info[4] = valid_count; terrain->info[5] = bytes;
    terrain->info[6] = count; terrain->info[7] = previous_count;
    terrain->info[8] = fmin(0, minimum); terrain->info[9] = fmax(0, maximum);
    return 1;
invalid:
    free(next);
    return 0;
}

int gm_terrain_replace_set(GmTerrain *terrain, const uint32_t *records, const double *bounds,
    uint32_t count, uint32_t retain_previous, double minimum, double maximum) {
    return replace_set(terrain, records, bounds, NULL, NULL, count, retain_previous, minimum, maximum);
}

int gm_terrain_replace_entries(GmTerrain *terrain, const GmTerrainInput *inputs,
    uint32_t count, uint32_t retain_previous, double minimum, double maximum) {
    return replace_set(terrain, NULL, NULL, inputs, NULL, count, retain_previous, minimum, maximum);
}

int gm_terrain_replace_identified_entries(GmTerrain *terrain, const GmTerrainInput *inputs,
    const uint32_t *identities, uint32_t count, uint32_t retain_previous,
    double minimum, double maximum) {
    if (count && !identities) return 0;
    return replace_set(terrain, NULL, NULL, inputs, identities, count, retain_previous, minimum, maximum);
}

int gm_terrain_replace_identified_set(GmTerrain *terrain, const uint32_t *records,
    const double *bounds, const uint32_t *identities, uint32_t count,
    uint32_t retain_previous, double minimum, double maximum) {
    if (count && !identities) return 0;
    return replace_set(terrain, records, bounds, NULL, identities, count, retain_previous, minimum, maximum);
}

GmTerrainPrepared *gm_terrain_prepared_create(GmElevationTiles *tiles, const double *empty_bounds) {
    const double *tile_state = gm_elevation_tiles_info(tiles);
    if (!tile_state || tile_state[6] != 1) return NULL;
    uint32_t tile_count = (uint32_t)tile_state[4], count = tile_count ? tile_count : 1;
    if (!tile_count) {
        if (!empty_bounds) return NULL;
        for (unsigned i = 0; i < 4; ++i) if (!isfinite(empty_bounds[i])) return NULL;
        if (empty_bounds[0] < -180 || empty_bounds[0] >= 180 || empty_bounds[2] <= empty_bounds[0] ||
            empty_bounds[2] > empty_bounds[0] + 360 || empty_bounds[1] <= empty_bounds[3] ||
            empty_bounds[1] > 90 || empty_bounds[3] < -90) return NULL;
    }
    size_t bytes = sizeof(GmTerrainPrepared) + count * sizeof(PreparedEntry);
    GmTerrainPrepared *prepared = gm_elevation_allocate(bytes, GM_ELEVATION_OWNER_BYTES);
    if (!prepared) return NULL;
    memset(prepared, 0, bytes);
    prepared->count = count; prepared->bytes = bytes;
    prepared->info[0] = count; prepared->info[4] = (double)bytes;
    if (!tile_count) {
        PreparedEntry *entry = prepared->entries;
        entry->id[0] = GM_TERRAIN_ID_COVERAGE; entry->parent = -1;
        memcpy(entry->bounds, empty_bounds, sizeof(entry->bounds));
    }
    for (uint32_t i = 0; i < tile_count; ++i) {
        const double *row = gm_elevation_tiles_tile_info(tiles, i);
        PreparedEntry *entry = prepared->entries + i;
        entry->id[0] = GM_TERRAIN_ID_XYZ;
        entry->id[1] = (uint32_t)row[0]; entry->id[2] = (uint32_t)row[1]; entry->id[3] = (uint32_t)row[2];
        entry->parent = (int32_t)row[3];
        memcpy(entry->bounds, row + 4, sizeof(entry->bounds));
        if (row[11]) {
            entry->grid = gm_elevation_tiles_clone_grid(tiles, i);
            if (!entry->grid) { gm_terrain_prepared_destroy(prepared); return NULL; }
            prepared->info[1] += 1; prepared->info[2] += row[12]; prepared->info[3] += row[17] * 5;
        }
    }
    return prepared;
}

GmTerrainPrepared *gm_terrain_prepared_clone(const GmTerrainPrepared *original) {
    if (!original || original->consumed) return NULL;
    GmTerrainPrepared *copy = gm_elevation_allocate(original->bytes, GM_ELEVATION_OWNER_BYTES);
    if (!copy) return NULL;
    memcpy(copy, original, original->bytes);
    for (uint32_t i = 0; i < copy->count; ++i) copy->entries[i].grid = NULL;
    for (uint32_t i = 0; i < copy->count; ++i) {
        if (original->entries[i].grid) {
            copy->entries[i].grid = gm_height_grid_clone_registered(original->entries[i].grid);
            if (!copy->entries[i].grid) { gm_terrain_prepared_destroy(copy); return NULL; }
        }
    }
    return copy;
}

int gm_terrain_prepared_apply(GmTerrain *terrain, GmTerrainPrepared *prepared,
    uint32_t same_source, uint32_t retain_previous, double next_key,
    double minimum, double maximum, double *next_key_out) {
    if (!terrain || !prepared || prepared->consumed || same_source > 1 || retain_previous > 1 ||
        !next_key_out || !isfinite(next_key) || next_key < 1 || next_key > 4294967296.0 ||
        floor(next_key) != next_key) return 0;
    /* The caller owns the historical high-water value. Current keys provide a
     * lower bound even when the previous scene used unnamed explicit inputs. */
    for (uint32_t i = 0; i < terrain->count; ++i)
        if (next_key <= terrain->entries[i].key) return 0;
    GmTerrainInput inputs[64];
    uint32_t identities[64 * 4], keys[64];
    double proposed = next_key;
    for (uint32_t i = 0; i < prepared->count; ++i) {
        const PreparedEntry *entry = prepared->entries + i;
        uint32_t key = same_source ? gm_terrain_entry_key(terrain,
            entry->id[0], entry->id[1], entry->id[2], entry->id[3]) : 0;
        if (!key) {
            if (proposed > UINT32_MAX) return 0;
            key = (uint32_t)proposed++;
        }
        keys[i] = key;
    }
    for (uint32_t i = 0; i < prepared->count; ++i) {
        const PreparedEntry *entry = prepared->entries + i;
        inputs[i].key = keys[i]; inputs[i].parent = entry->parent < 0 ? 0 : keys[entry->parent];
        inputs[i].level = entry->id[1]; inputs[i].grid = entry->grid;
        memcpy(inputs[i].bounds, entry->bounds, sizeof(entry->bounds));
        memcpy(identities + i * 4, entry->id, sizeof(entry->id));
    }
    if (!gm_terrain_replace_identified_entries(terrain, inputs, identities, prepared->count,
            same_source && retain_previous, minimum, maximum)) return 0;
    /* Nothing after native publication allocates or invokes a callback. Mark
     * every transfer before the wrapper can inspect metadata or notify users. */
    for (uint32_t i = 0; i < prepared->count; ++i) prepared->entries[i].grid = NULL;
    prepared->consumed = 1;
    prepared->info[1] = 0; prepared->info[2] = 0; prepared->info[3] = 0; prepared->info[5] = 1;
    *next_key_out = proposed;
    return 1;
}

const double *gm_terrain_prepared_info(const GmTerrainPrepared *prepared) {
    return prepared ? prepared->info : NULL;
}

void gm_terrain_prepared_destroy(GmTerrainPrepared *prepared) {
    if (!prepared) return;
    for (uint32_t i = 0; i < prepared->count; ++i) gm_height_grid_destroy(prepared->entries[i].grid);
    gm_elevation_free(prepared, prepared->bytes, GM_ELEVATION_OWNER_BYTES);
}

int gm_terrain_replace(GmTerrain *terrain, GmHeightGrid *grid) {
    if (!terrain || !grid || grid->owner) return 0;
    GmTerrainInput input = {1, 0, 0, grid, {0}};
    memcpy(input.bounds, grid->bounds, sizeof(input.bounds));
    return gm_terrain_replace_entries(terrain, &input, 1, 0, grid->minimum, grid->maximum);
}

void gm_terrain_clear(GmTerrain *terrain) {
    if (!terrain || !terrain->info[1]) return;
    changed_world(terrain, terrain->info[0] + 1);
    release_entries(terrain);
    terrain->info[0] += 1;
    memset(terrain->info + 1, 0, sizeof(double) * 9);
}

void gm_terrain_destroy(GmTerrain *terrain) {
    if (!terrain) return;
    release_entries(terrain); free(terrain);
}

const double *gm_terrain_info(const GmTerrain *terrain) { return terrain ? terrain->info : NULL; }

typedef struct { double low, high; } LongitudeInterval;
typedef struct { LongitudeInterval values[8]; uint32_t count; } LongitudeIntervals;
typedef struct { uint32_t first, last; } GridSpan;

static int append_longitude(LongitudeIntervals *ranges, double low, double high) {
    if (low > high) return 1;
    for (uint32_t i = 0; i < ranges->count;) {
        LongitudeInterval previous = ranges->values[i];
        if (low <= previous.high && high >= previous.low) {
            low = fmin(low, previous.low); high = fmax(high, previous.high);
            ranges->values[i] = ranges->values[--ranges->count];
            i = 0;
        } else ++i;
    }
    if (ranges->count == 8) return 0;
    ranges->values[ranges->count++] = (LongitudeInterval){low, high};
    return 1;
}

static int wrapped_longitudes(const double *grid_bounds, double low, double high,
    LongitudeIntervals *result, int *outside) {
    double center = (grid_bounds[0] + grid_bounds[2]) / 2;
    LongitudeIntervals current = {{{(low - center) + 180, (high - center) + 180}}, 1};
    // Evaluate both remainders in gm_wrap as interval images. Splitting a reset
    // retains both sides of the seam; rounded additions remain monotone.
    for (int stage = 0; stage < 2; ++stage) {
        LongitudeIntervals next = {0};
        for (uint32_t i = 0; i < current.count; ++i) {
            LongitudeInterval interval = current.values[i];
            if (!isfinite(interval.low) || !isfinite(interval.high) || interval.high - interval.low >= 360) {
                if (center - 180 < grid_bounds[0] || center + 180 > grid_bounds[2]) *outside = 1;
                return append_longitude(result, grid_bounds[0], grid_bounds[2]);
            }
            double first = fmod(interval.low, 360), last = fmod(interval.high, 360);
            if (first <= last) {
                if (!append_longitude(&next, first, last)) return 0;
            } else if (interval.low >= 0) {
                if (!append_longitude(&next, first, 360) || !append_longitude(&next, 0, last)) return 0;
            } else {
                if (!append_longitude(&next, first, 0) || !append_longitude(&next, -360, last)) return 0;
            }
        }
        current = next;
        if (!stage) for (uint32_t i = 0; i < current.count; ++i) {
            current.values[i].low += 360; current.values[i].high += 360;
        }
    }
    for (uint32_t i = 0; i < current.count; ++i) {
        double west = center + (current.values[i].low - 180);
        double east = center + (current.values[i].high - 180);
        // Preserve possible OUTSIDE/parent transitions before clipping support.
        // Geometric containment alone does not prove rounded sampler coverage.
        if (west < grid_bounds[0] || east > grid_bounds[2]) *outside = 1;
        if (!append_longitude(result, fmax(grid_bounds[0], west), fmin(grid_bounds[2], east))) return 0;
    }
    return 1;
}

static LongitudeIntervals region_longitudes(const double *grid_bounds, const double *bounds, int *outside) {
    LongitudeIntervals result = {0};
    *outside = 0;
    if (!isfinite(bounds[0]) || !isfinite(bounds[2]) || bounds[2] - bounds[0] >= 360) {
        double center = (grid_bounds[0] + grid_bounds[2]) / 2;
        *outside = !isfinite(bounds[0]) || !isfinite(bounds[2]) ||
            center - 180 < grid_bounds[0] || center + 180 > grid_bounds[2];
        append_longitude(&result, grid_bounds[0], grid_bounds[2]); return result;
    }
    append_longitude(&result, fmax(grid_bounds[0], bounds[0]), fmin(grid_bounds[2], bounds[2]));
    if ((bounds[0] < grid_bounds[0] && !wrapped_longitudes(grid_bounds, bounds[0], fmin(bounds[2], grid_bounds[0]), &result, outside)) ||
        (bounds[2] > grid_bounds[2] && !wrapped_longitudes(grid_bounds, fmax(bounds[0], grid_bounds[2]), bounds[2], &result, outside))) {
        // A bounded stack representation must never discard a periodic piece.
        result.count = 0; *outside = 1; append_longitude(&result, grid_bounds[0], grid_bounds[2]);
    }
    return result;
}

static GridSpan grid_span(double low, double high, uint32_t length, uint32_t support) {
    GridSpan result = {(uint32_t)floor(fmax(0, fmin(length - 1, low))),
        (uint32_t)ceil(fmax(0, fmin(length - 1, high)))};
    // Expand integer contributors: adding one to a coordinate just above an
    // integer can round back and omit the next finite-difference neighbor.
    if (support) {
        if (result.first) --result.first;
        if (result.last < length - 1) ++result.last;
    }
    return result;
}

static void scan_region(const GmHeightGrid *grid, GridSpan xs, GridSpan ys,
    uint32_t query_left, uint32_t query_top, GmTerrainRegion *result, int *missing) {
    GmTerrainSummaryBlock block = { .minimum = result->minimum, .maximum = result->maximum,
        .longitude_difference = result->longitude_slope, .latitude_difference = result->latitude_slope };
    uint32_t count = xs.last - xs.first + 1;
    for (uint32_t y = ys.first; y <= ys.last; ++y) {
        // A partial block still owns edges crossing to another queried block.
        scan_height_row(grid, y * grid->stride + xs.first, count,
            xs.first > query_left ? &block.longitude_difference : NULL,
            y > query_top ? &block.latitude_difference : NULL, &block);
    }
    result->minimum = block.minimum; result->maximum = block.maximum;
    result->longitude_slope = block.longitude_difference;
    result->latitude_slope = block.latitude_difference;
    *missing |= (int)block.missing;
    if (summary_observing) summary_work[2] += (double)count * (ys.last - ys.first + 1);
}

static GridSpan block_span(uint32_t block, uint32_t length) {
    uint32_t last = block * 32 + 31;
    return (GridSpan){block * 32, last < length ? last : length - 1};
}

static GridSpan intersect_span(GridSpan a, GridSpan b) {
    return (GridSpan){a.first > b.first ? a.first : b.first, a.last < b.last ? a.last : b.last};
}

static int covers_span(GridSpan query, GridSpan block) {
    return query.first <= block.first && query.last >= block.last;
}

static uint32_t complete_nodes(GridSpan span, uint32_t length) {
    uint32_t first = ((span.first + 31) / 32) * 32;
    // The final stored block can contain fewer than 32 nodes and still be fully
    // covered. Count its actual length rather than rounding past the payload.
    uint32_t end = span.last + 1 == length ? length : ((span.last + 1) / 32) * 32;
    return end > first ? end - first : 0;
}

static uint64_t partial_nodes(const GmHeightGrid *grid, const GridSpan *xs, uint32_t count, GridSpan ys) {
    uint64_t nodes = 0, full_rows = complete_nodes(ys, grid->rows);
    for (uint32_t s = 0; s < count; ++s)
        nodes += (uint64_t)(xs[s].last - xs[s].first + 1) * (ys.last - ys.first + 1)
            - (uint64_t)complete_nodes(xs[s], grid->stride) * full_rows;
    return nodes;
}

static void summarized_region(const GmHeightGrid *grid, const GridSpan *xs, uint32_t count,
    GridSpan ys, GmTerrainRegion *result, int *missing) {
    int coarse_boundary = partial_nodes(grid, xs, count, ys) > 4096;
    for (uint32_t s = 0; s < count; ++s)
    for (uint32_t by = ys.first / 32; by <= ys.last / 32; ++by)
    for (uint32_t bx = xs[s].first / 32; bx <= xs[s].last / 32; ++bx) {
        GridSpan x = block_span(bx, grid->stride), y = block_span(by, grid->rows);
        int complete = covers_span(xs[s], x) && covers_span(ys, y);
        const GmTerrainSummaryBlock *block = grid->summary->blocks + by * grid->summary->columns + bx;
        // Every subset of a valid constant block has the same range and no
        // internal differences. Zero incoming differences also make queried
        // cross-block edges exact without inspecting their individual nodes.
        int constant = !block->missing && block->minimum == block->maximum &&
            block->incoming_left == 0 && block->incoming_top == 0;
        if (!complete && !coarse_boundary && !constant) {
            scan_region(grid, intersect_span(xs[s], x), intersect_span(ys, y),
                xs[s].first, ys.first, result, missing);
            continue;
        }
        if (summary_observing) ++summary_work[3];
        result->minimum = fmin(result->minimum, block->minimum);
        result->maximum = fmax(result->maximum, block->maximum);
        result->longitude_slope = fmax(result->longitude_slope, block->longitude_difference);
        result->latitude_slope = fmax(result->latitude_slope, block->latitude_difference);
        // Coarse fragments may include outside neighbors conservatively. Full
        // blocks omit incoming edges when they start at the query boundary.
        if (!complete || x.first > xs[s].first)
            result->longitude_slope = fmax(result->longitude_slope, block->incoming_left);
        if (!complete || y.first > ys.first)
            result->latitude_slope = fmax(result->latitude_slope, block->incoming_top);
        *missing |= block->missing;
    }
}

static GmTerrainRegion grid_region(const GmHeightGrid *grid, const LongitudeIntervals *longitudes,
    double north, double south, uint32_t support, int *missing) {
    GmTerrainRegion result = {grid->minimum, grid->maximum, grid->longitude_slope, grid->latitude_slope, 0};
    *missing = grid->missing;
    if (!grid->missing && grid->minimum == grid->maximum) return result;
    double columns = grid->width - (grid->location == GM_HEIGHT_NODES);
    double rows = grid->height - (grid->location == GM_HEIGHT_NODES);
    double offset = grid->halo - (grid->location == GM_HEIGHT_CELL_CENTERS ? 0.5 : 0);
    double sx = columns / (grid->bounds[2] - grid->bounds[0]);
    double sy = rows / (grid->north_axis - grid->south_axis);
    double y0 = (north == grid->bounds[1] ? 0 : north == grid->bounds[3] ? rows :
        (grid->north_axis - latitude_axis(grid->scheme, north)) * sy) + offset;
    double y1 = (south == grid->bounds[1] ? 0 : south == grid->bounds[3] ? rows :
        (grid->north_axis - latitude_axis(grid->scheme, south)) * sy) + offset;
    // Exact endpoints use the sampler's exact node/edge. A nonempty interval
    // also encloses the rounded limit approaching its final endpoint.
    if (north > south && south == grid->bounds[3]) y1 = fmax(y1,
        (grid->north_axis - latitude_axis(grid->scheme, south)) * sy + offset);
    if (!isfinite(y0) || !isfinite(y1) || y0 > y1) return result;
    // Node-centered lighting differences also read each contributor's adjacent
    // stored nodes. Expand only their support, not geographic source coverage.
    GridSpan ys = grid_span(y0, y1, grid->rows, support), xs[8];
    uint32_t count = 0;
    for (uint32_t i = 0; i < longitudes->count; ++i) {
        LongitudeInterval interval = longitudes->values[i];
        double x0 = (interval.low == grid->bounds[0] ? 0 : interval.low == grid->bounds[2] ? columns :
            (interval.low - grid->bounds[0]) * sx) + offset;
        double x1 = (interval.high == grid->bounds[0] ? 0 : interval.high == grid->bounds[2] ? columns :
            (interval.high - grid->bounds[0]) * sx) + offset;
        if (interval.low < interval.high && interval.high == grid->bounds[2]) x1 = fmax(x1,
            (interval.high - grid->bounds[0]) * sx + offset);
        if (!isfinite(x0) || !isfinite(x1) || x0 > x1) return result;
        GridSpan span = grid_span(x0, x1, grid->stride, support);
        // Coalesce shared support columns so the scan limit counts each stored
        // node once, including clamped single-cell and overlapping seam pieces.
        for (uint32_t j = 0; j < count;) {
            if (span.first <= xs[j].last + 1 && span.last + 1 >= xs[j].first) {
                if (xs[j].first < span.first) span.first = xs[j].first;
                if (xs[j].last > span.last) span.last = xs[j].last;
                xs[j] = xs[--count]; j = 0;
            } else ++j;
        }
        xs[count++] = span;
    }
    uint64_t samples = 0;
    for (uint32_t i = 0; i < count; ++i) samples += (uint64_t)(xs[i].last - xs[i].first + 1) * (ys.last - ys.first + 1);
    // Summaries localize even large support; grids without them retain the
    // bounded direct path (small grids and the constant-height fast path).
    if (!grid->summary && samples > 4096) return result;
    result = (GmTerrainRegion){0}; *missing = 0;
    double longitude_step = (grid->bounds[2] - grid->bounds[0]) * GM_RAD / columns;
    double latitude_step = (grid->north_axis - grid->south_axis) / rows * (grid->scheme == GM_WEB_MERCATOR ? 1 : GM_RAD);
    if (grid->summary) summarized_region(grid, xs, count, ys, &result, missing);
    else for (uint32_t s = 0; s < count; ++s)
        scan_region(grid, xs[s], ys, xs[s].first, ys.first, &result, missing);
    result.longitude_slope /= longitude_step;
    result.latitude_slope /= latitude_step;
    return result;
}

static int crosses_longitude_seam(const GmHeightGrid *grid, const double *bounds) {
    if (!grid->longitude_seam || bounds[2] <= bounds[0]) return 0;
    // Include touching endpoints: a closed query starting at the east endpoint
    // can sample that endpoint and the opposite side immediately after wrapping.
    double cycle = ceil((bounds[0] - grid->bounds[0]) / 360);
    double seam = grid->bounds[0] + 360 * cycle;
    // A shifted endpoint can round just above an integer cycle. Compare the
    // preceding candidate in longitude coordinates before discarding it.
    double previous = grid->bounds[0] + 360 * (cycle - 1);
    if (seam <= bounds[2] || (previous >= bounds[0] && previous <= bounds[2])) return 1;
    if (bounds[0] >= grid->bounds[0] && bounds[2] <= grid->bounds[2]) return 0;
    // Follow the exact gm_wrap operation order as an interval. A remainder
    // reset or OUTSIDE transition can be a few ULP away from the numeric seam.
    // Constant additions are monotone; remainders are monotone only until a
    // reset. Reject that proof conservatively, without a longitude tolerance.
    double center = (grid->bounds[0] + grid->bounds[2]) / 2;
    double low = (bounds[0] - center) + 180, high = (bounds[2] - center) + 180;
    for (int i = 0; i < 2; ++i) {
        if (!isfinite(low) || !isfinite(high) || high - low >= 360) return 1;
        low = fmod(low, 360); high = fmod(high, 360);
        if (low > high) return 1;
        if (!i) { low += 360; high += 360; }
    }
    return center + (low - 180) < grid->bounds[0] || center + (high - 180) > grid->bounds[2];
}

static GmTerrainRegion terrain_region(const GmTerrain *terrain, const double *bounds, uint32_t support, int include_unknown) {
    GmTerrainRegion result = {0, 0, 0, 0, 0};
    if (!terrain || !terrain->info[1]) return result;
    int discontinuous = 0;
    for (uint32_t i = 0; i < terrain->count; ++i) {
        const TerrainEntry *entry = terrain->entries + i;
        if (bounds[1] < entry->bounds[3] || bounds[3] > entry->bounds[1]) continue;
        int outside;
        LongitudeIntervals longitudes = region_longitudes(entry->bounds, bounds, &outside);
        if (!longitudes.count) continue;
        int full = full_longitude(entry->bounds);
        GmHeightGrid *grids[2] = {entry->current, entry->previous};
        int covered = contains_bounds(entry->bounds, bounds) ||
            (full && bounds[1] <= entry->bounds[1] && bounds[3] >= entry->bounds[3]);
        int uncertain = !entry->current;
        for (int j = 0; j < 2; ++j) if (grids[j]) {
            const GmHeightGrid *grid = grids[j];
            int missing;
            GmTerrainRegion local = grid_region(grid, &longitudes,
                fmin(bounds[1], entry->bounds[1]), fmax(bounds[3], entry->bounds[3]), support, &missing);
            if (!j && missing) uncertain = 1;
            result.minimum = fmin(result.minimum, local.minimum);
            result.maximum = fmax(result.maximum, local.maximum);
            result.longitude_slope = fmax(result.longitude_slope, local.longitude_slope);
            double latitude_slope = local.latitude_slope;
            if (grid->scheme == GM_WEB_MERCATOR) {
                double latitude = fmax(fabs(fmin(bounds[1], entry->bounds[1])), fabs(fmax(bounds[3], entry->bounds[3])));
                latitude_slope /= cos(latitude * GM_RAD);
            }
            result.latitude_slope = fmax(result.latitude_slope, latitude_slope);
            if (!covered || outside || crosses_longitude_seam(grid, bounds))
                discontinuous = 1;
        }
        if (include_unknown && uncertain) {
            result.minimum = fmin(result.minimum, terrain->info[8]); result.maximum = fmax(result.maximum, terrain->info[9]);
            discontinuous = 1;
        }
    }
    // The switch can be between opposite-signed current, previous or parent
    // heights, not just between one grid and zero. Aggregate every contributor
    // before bounding a jump; per-grid absolute maxima can underestimate it.
    if (discontinuous) result.discontinuity = result.maximum - result.minimum;
    return result;
}

GmTerrainRegion gm_terrain_region(const GmTerrain *terrain, const double *bounds) {
    return terrain_region(terrain, bounds, 0, 1);
}

GmTerrainRegion gm_terrain_resident_region(const GmTerrain *terrain, const double *bounds) {
    return terrain_region(terrain, bounds, 0, 0);
}

GmTerrainRegion gm_terrain_lighting_region(const GmTerrain *terrain, const double *bounds) {
    return terrain_region(terrain, bounds, 1, 1);
}

typedef struct { uint32_t first, last; double weight, scale; } SampleAxis;

static SampleAxis sample_axis(double coordinate, double scale, uint32_t length) {
    if (length == 1) return (SampleAxis){0, 0, 0, 0};
    // Clamping is only needed for cell centers without halo. Retain an interior
    // one-sided derivative exactly at an outer node instead of flattening it.
    if (coordinate < 0) { coordinate = 0; scale = 0; }
    if (coordinate > length - 1) { coordinate = length - 1; scale = 0; }
    uint32_t first = (uint32_t)fmin(floor(coordinate), length - 2);
    return (SampleAxis){first, first + 1, coordinate - first, scale};
}

static double node_gradient(const GmHeightGrid *grid, uint32_t index, uint32_t step,
                            uint32_t coordinate, uint32_t length) {
    if (observing) statistics[3] += 1;
    int before = coordinate > 0 && grid->mask[index - step];
    int after = coordinate + 1 < length && grid->mask[index + step];
    if (before && after) return ((double)grid->values[index + step] - grid->values[index - step]) / 2;
    if (after) return (double)grid->values[index + step] - grid->values[index];
    if (before) return (double)grid->values[index] - grid->values[index - step];
    return 0;
}

static GmTerrainSample sample_grid(const GmHeightGrid *grid, double longitude, double latitude, int status_only,
                                   GmTerrainSampleCache *cache) {
    GmTerrainSample result = {0, 0, 0, GM_HEIGHT_BASE};
    if (!grid) return result;
    const double *bounds = grid->bounds;
    result.status = GM_HEIGHT_OUTSIDE;
    if (!isfinite(longitude) || !isfinite(latitude) || latitude < bounds[3] || latitude > bounds[1]) return result;
    if (longitude < bounds[0] || longitude > bounds[2]) {
        double center = (bounds[0] + bounds[2]) / 2;
        longitude = center + gm_wrap(longitude - center);
    }
    if (longitude < bounds[0] || longitude > bounds[2]) return result;
    double columns = grid->width - (grid->location == GM_HEIGHT_NODES);
    double rows = grid->height - (grid->location == GM_HEIGHT_NODES);
    double offset = grid->halo - (grid->location == GM_HEIGHT_CELL_CENTERS ? 0.5 : 0);
    double sx = columns / (bounds[2] - bounds[0]);
    double sy = rows / (grid->north_axis - grid->south_axis);
    // Exact geographic boundaries are exact nodes/edges, even when reciprocal
    // multiplication would leave a tiny weight on a masked interior neighbor.
    double x = (longitude == bounds[0] ? 0 : longitude == bounds[2] ? columns :
                (longitude - bounds[0]) * sx) + offset;
    double y, scale;
    if (cache && cache->row_grid == grid && cache->latitude == latitude) {
        y = cache->y; scale = cache->scale;
    } else {
        y = (latitude == bounds[1] ? 0 : latitude == bounds[3] ? rows :
            (grid->north_axis - latitude_axis(grid->scheme, latitude)) * sy) + offset;
        scale = status_only ? 0 : grid->scheme == GM_WEB_MERCATOR ? -sy / cos(latitude * GM_RAD) : -sy / GM_RAD;
        if (cache) { cache->row_grid = grid; cache->latitude = latitude; cache->y = y; cache->scale = scale; }
    }
    SampleAxis ax = sample_axis(x, status_only ? 0 : sx / GM_RAD, grid->stride);
    SampleAxis ay = sample_axis(y, scale, grid->rows);
    uint32_t indices[4] = {ay.first * grid->stride + ax.first, ay.first * grid->stride + ax.last,
                          ay.last * grid->stride + ax.first, ay.last * grid->stride + ax.last};
    double weights[4] = {(1 - ax.weight) * (1 - ay.weight), ax.weight * (1 - ay.weight),
                         (1 - ax.weight) * ay.weight, ax.weight * ay.weight};
    for (int i = 0; i < 4; ++i) {
        if (!weights[i]) continue;
        if (!grid->mask[indices[i]]) { result.status = GM_HEIGHT_NO_DATA; return result; }
    }
    result.status = GM_HEIGHT_VALID;
    if (status_only) return result;
    for (int i = 0; i < 4; ++i) if (weights[i]) result.height += weights[i] * grid->values[indices[i]];
    // The analytical derivative of bilinear heights jumps at every cell edge.
    // Interpolating those discontinuous derivatives on a nonaligned triangle fan
    // creates lighting stripes. Interpolate node-centered finite differences
    // instead, preserving the original height and validity calculation above.
    // Compute at most four nodes on demand; no additional grid-sized allocations
    // are needed. Halo neighbors contribute here without extending coverage.
    double dx = 0, dy = 0;
    for (int i = 0; i < 4; ++i) {
        if (!weights[i]) continue;
        uint32_t col = i % 2 ? ax.last : ax.first, row = i / 2 ? ay.last : ay.first;
        if (cache) {
            // Neighbours in two consecutive rows occupy distinct slots regardless of grid stride.
            uint32_t slot = (col + 3 * row) % 16;
            if (cache->nodes[slot].grid != grid || cache->nodes[slot].index != indices[i]) {
                cache->nodes[slot].grid = grid; cache->nodes[slot].index = indices[i];
                cache->nodes[slot].dx = node_gradient(grid, indices[i], 1, col, grid->stride);
                cache->nodes[slot].dy = node_gradient(grid, indices[i], grid->stride, row, grid->rows);
            }
            if (ax.scale) dx += weights[i] * cache->nodes[slot].dx;
            if (ay.scale) dy += weights[i] * cache->nodes[slot].dy;
        } else {
            if (ax.scale) dx += weights[i] * node_gradient(grid, indices[i], 1, col, grid->stride);
            if (ay.scale) dy += weights[i] * node_gradient(grid, indices[i], grid->stride, row, grid->rows);
        }
    }
    result.longitude_gradient = dx * ax.scale;
    result.latitude_gradient = dy * ay.scale;
    return result;
}

static int covers(const double *bounds, double longitude, double latitude) {
    if (latitude < bounds[3] || latitude > bounds[1]) return 0;
    if (longitude < bounds[0] || longitude > bounds[2]) {
        double center = (bounds[0] + bounds[2]) / 2;
        longitude = center + gm_wrap(longitude - center);
    }
    return longitude >= bounds[0] && longitude <= bounds[2];
}

static GmTerrainSample sample(const GmTerrain *terrain, double longitude, double latitude, int status_only,
                              GmTerrainSampleCache *cache) {
    GmTerrainSample fallback = {0, 0, 0, GM_HEIGHT_BASE};
    if (!terrain || !terrain->info[1]) return fallback;
    int selected = -1;
    for (uint32_t i = 0; i < terrain->count; ++i) {
        if (observing) statistics[2] += 1;
        const TerrainEntry *entry = terrain->entries + i;
        if (covers(entry->bounds, longitude, latitude) && (selected < 0 ||
            entry->level > terrain->entries[selected].level ||
            (entry->level == terrain->entries[selected].level && entry->key < terrain->entries[selected].key))) selected = (int)i;
    }
    fallback.status = selected < 0 ? GM_HEIGHT_OUTSIDE : GM_HEIGHT_NO_DATA;
    int original = selected;
    while (selected >= 0) {
        const TerrainEntry *entry = terrain->entries + selected;
        GmTerrainSample result = sample_grid(entry->current, longitude, latitude, status_only, cache);
        if (result.status == GM_HEIGHT_VALID) {
            if (selected != original) result.status = GM_HEIGHT_PARENT;
            return result;
        }
        result = sample_grid(entry->previous, longitude, latitude, status_only, cache);
        if (result.status == GM_HEIGHT_VALID) {
            result.status = selected == original ? GM_HEIGHT_PREVIOUS : GM_HEIGHT_PARENT_PREVIOUS;
            return result;
        }
        selected = entry_index(terrain->entries, terrain->count, entry->parent);
    }
    return fallback;
}

GmTerrainSample gm_terrain_sample_cached(const GmTerrain *terrain, double longitude, double latitude,
                                        GmTerrainSampleCache *cache) {
    if (observing) statistics[0] += 1;
    return sample(terrain, longitude, latitude, 0, cache);
}

GmTerrainSample gm_terrain_sample(const GmTerrain *terrain, double longitude, double latitude) {
    return gm_terrain_sample_cached(terrain, longitude, latitude, NULL);
}

GmHeightStatus gm_terrain_status(const GmTerrain *terrain, double longitude, double latitude) {
    if (observing) statistics[1] += 1;
    return sample(terrain, longitude, latitude, 1, NULL).status;
}

int gm_terrain_sample_many(const GmTerrain *terrain, const double *coordinates, uint32_t count,
    double *heights, uint8_t *statuses) {
    if (!count) return 1;
    if (!coordinates || !heights || !statuses || 2 * sizeof(double) > SIZE_MAX / count) return 0;
    for (uint32_t i = 0; i < count; ++i)
        if (!isfinite(coordinates[i]) || !isfinite(coordinates[count + i]) ||
            fabs(coordinates[count + i]) > 90) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        GmTerrainSample sample = gm_terrain_sample(terrain, coordinates[i], coordinates[count + i]);
        heights[i] = sample.height; statuses[i] = (uint8_t)sample.status;
    }
    return 1;
}
