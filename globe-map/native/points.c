// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "points.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    double minimum, maximum, count;
    uint32_t dirty;
} PointBounds;

static int observing;
static double work[8];
const double *gm_points_observe(int enabled) { observing = enabled != 0; return work; }

struct GmPoints {
    GmPoints *source;
    uint64_t source_revision;
    uint32_t source_inputs;
    int borrowing;
    GmPointPosition *positions;
    uint32_t *indices, *dirty, *dependencies, *dirty_blocks;
    uint32_t dirty_count, dependency_count, dirty_block_count;
    PointBounds *bounds;
    uint64_t *block_revisions;
    uint64_t revision, bounds_revision;
    uint32_t generation, capacity;
    uint32_t input_revision, evaluated_input_revision, context_revision;
    const GmHeightContext *context;
    uint64_t terrain_id, surface_id;
    double surface_revision, terrain_revision;
    double result[3];
    double height_bounds[3];
    double statistics[2];
};

GmPoints *gm_points_create(void) { return calloc(1, sizeof(GmPoints)); }
GmPoints *gm_points_view_create(GmPoints *source) {
    GmPoints *view = source ? gm_points_create() : NULL;
    if (view) { view->source = source; view->borrowing = 1; }
    return view;
}
static const GmPoints *drawing(const GmPoints *points) { return points->borrowing ? points->source : points; }
uint32_t gm_points_capacity(const GmPoints *points) { return drawing(points)->capacity; }
uint64_t gm_points_revision(const GmPoints *points) { return drawing(points)->revision; }
const uint64_t *gm_points_block_revisions(const GmPoints *points) { return drawing(points)->block_revisions; }
const GmPointPosition *gm_points_positions(const GmPoints *points) { return drawing(points)->positions; }

static void changed_bounds(GmPoints *points, uint32_t handle) {
    uint32_t block = handle / GM_POINT_BLOCK_SIZE;
    points->block_revisions[block] = points->revision;
    PointBounds *leaf = points->bounds + points->capacity / GM_POINT_BLOCK_SIZE + block;
    if (!leaf->dirty) { leaf->dirty = 1; points->dirty_blocks[points->dirty_block_count++] = block; }
}

const double *gm_points_height_bounds(GmPoints *points) {
    if (points->borrowing) return gm_points_height_bounds(points->source);
    if (points->bounds_revision == points->revision) return points->height_bounds;
    uint32_t blocks = points->capacity / GM_POINT_BLOCK_SIZE;
    for (uint32_t i = 0; i < points->dirty_block_count; ++i) {
        uint32_t block = points->dirty_blocks[i], index = blocks + block;
        PointBounds *leaf = points->bounds + index;
        *leaf = (PointBounds){0};
        for (uint32_t offset = 0; offset < GM_POINT_BLOCK_SIZE; ++offset) {
            const GmPointPosition *point = points->positions + block * GM_POINT_BLOCK_SIZE + offset;
            if (observing) ++work[4];
            if (!point->active || point->height_status != 1) continue;
            leaf->minimum = leaf->count ? fmin(leaf->minimum, point->rendered_height) : point->rendered_height;
            leaf->maximum = leaf->count ? fmax(leaf->maximum, point->rendered_height) : point->rendered_height;
            ++leaf->count;
        }
        while (index > 1) {
            index /= 2;
            PointBounds *node = points->bounds + index, *a = points->bounds + index * 2, *b = a + 1;
            node->minimum = a->count ? (b->count ? fmin(a->minimum, b->minimum) : a->minimum) : b->minimum;
            node->maximum = a->count ? (b->count ? fmax(a->maximum, b->maximum) : a->maximum) : b->maximum;
            node->count = a->count + b->count;
            if (observing) ++work[5];
        }
    }
    points->dirty_block_count = 0;
    if (blocks) {
        points->height_bounds[0] = points->bounds[1].minimum;
        points->height_bounds[1] = points->bounds[1].maximum;
        points->height_bounds[2] = points->bounds[1].count;
    }
    points->bounds_revision = points->revision;
    return points->height_bounds;
}

static int direct_height(const GmPointPlacement *placement) {
    return placement->mode == 0 && placement->present && !placement->reference && !placement->model;
}

static void remove_dirty(GmPoints *points, GmPointPosition *point) {
    if (!point->dirty_index) return;
    uint32_t index = point->dirty_index - 1, last = points->dirty[--points->dirty_count];
    points->dirty[index] = last; points->positions[last].dirty_index = index + 1;
    point->dirty_index = 0;
}

static void remove_dependency(GmPoints *points, GmPointPosition *point) {
    if (!point->dependency_index) return;
    uint32_t index = point->dependency_index - 1, last = points->dependencies[--points->dependency_count];
    points->dependencies[index] = last; points->positions[last].dependency_index = index + 1;
    point->dependency_index = 0;
}

static void changed_input(GmPoints *points, uint32_t handle) {
    GmPointPosition *point = points->positions + handle;
    if (direct_height(&point->placement)) {
        remove_dirty(points, point); remove_dependency(points, point);
    } else {
        if (!point->dependency_index) {
            points->dependencies[points->dependency_count++] = handle;
            point->dependency_index = points->dependency_count;
        }
        if (!point->dirty_index) {
            points->dirty[points->dirty_count++] = handle;
            point->dirty_index = points->dirty_count;
            if (observing) ++work[6];
        }
    }
    changed_bounds(points, handle);
}

static void drawing_position(GmPointPosition *point) {
    for (uint32_t axis = 0; axis < 3; ++axis)
        point->world[axis] = point->normal[axis] * (GM_RADIUS + point->rendered_height);
}

int gm_point_placement_valid(const GmPointPlacement *placement) {
    return placement && placement->mode <= 2 && placement->present <= 1 &&
        (!placement->model || placement->mode == 0);
}

int gm_points_set_placement(GmPoints *points, uint32_t handle, const GmPointPlacement *placement) {
    if (!points || handle >= points->capacity || !points->positions[handle].active ||
        !gm_point_placement_valid(placement)) return 0;
    GmPointPosition *point = points->positions + handle;
    if (!memcmp(&point->placement, placement, sizeof(*placement))) return 1;
    point->placement = *placement;
    point->status_valid = 0;
    ++point->input_revision; ++point->height_revision; ++point->revision;
    ++points->input_revision; ++points->revision;
    point->height_status = 0;
    if (direct_height(placement)) {
        point->rendered_height = point->coordinates[2];
        point->height_status = point->rendered_height > -GM_RADIUS ? 1 : 4;
        drawing_position(point);
    }
    changed_input(points, handle);
    return 1;
}

uint32_t gm_points_resolve_heights(GmPoints *points, GmSurface *surface,
    const GmTerrain *terrain, const GmHeightContext *context) {
    if (points->borrowing) return 0;
    double surface_revision = surface ? gm_surface_info(surface)[0] : 0;
    uint64_t surface_id = gm_surface_identity(surface);
    double terrain_revision = terrain ? gm_terrain_info(terrain)[0] : 0;
    uint64_t terrain_id = gm_terrain_identity(terrain);
    uint32_t context_revision = gm_height_context_revision(context);
    int surface_changed = points->surface_id != surface_id || points->surface_revision != surface_revision;
    int terrain_changed = points->terrain_id != terrain_id || points->terrain_revision != terrain_revision;
    int context_changed = points->context != context;
    if (!surface_changed && !terrain_changed && !context_changed &&
        points->context_revision == context_revision && points->input_revision == points->evaluated_input_revision) return 0;
    uint32_t changed = 0;
    int dependencies_changed = surface_changed || terrain_changed || context_changed || points->context_revision != context_revision;
    uint32_t count = dependencies_changed ? points->dependency_count : points->dirty_count;
    const uint32_t *handles = dependencies_changed ? points->dependencies : points->dirty;
    for (uint32_t index = 0; index < count; ++index) {
        uint32_t handle = handles[index];
        GmPointPosition *point = points->positions + handle;
        if (observing) ++work[0];
        const GmPointPlacement *placement = &point->placement;
        uint32_t model_revision = gm_height_context_model_revision(context, placement->model);
        int status_reusable = point->status_valid && point->terrain_id == terrain_id;
        if (status_reusable && terrain && point->terrain_revision != terrain_revision) {
            double longitude = gm_wrap(point->coordinates[0]);
            double region[] = {longitude, point->coordinates[1], longitude, point->coordinates[1]};
            status_reusable = !gm_terrain_status_region_changed(terrain, point->terrain_revision, region);
        }
        if (point->input_revision == point->evaluated_input_revision) {
            int reusable = !context_changed && point->model_revision == model_revision;
            if (placement->mode) {
                int surface_reusable = !surface_changed ||
                    (surface && !gm_surface_location_refresh(surface, &point->location));
                reusable = surface_reusable && (!terrain_changed || status_reusable);
            }
            if (reusable) {
                if (status_reusable) point->terrain_revision = terrain_revision;
                if (observing) ++work[2];
                continue;
            }
        }
        if (observing) ++work[1];
        GmHeightResolution result = {NAN, 5};
        uint32_t surface_status = GM_HEIGHT_BASE;
        int status_retained = 0;
        if (placement->mode == 1 || placement->present) {
            if (!placement->mode)
                result = gm_height_context_evaluate(context, placement->model, placement->reference,
                    point->coordinates[0], point->coordinates[1], point->coordinates[2]);
            else {
                const double *hit = gm_surface_sample_cached(surface, point->coordinates[0], point->coordinates[1], &point->location);
                // No selected DEM deliberately means the reference sphere. An
                // active DEM still needs the completed rendered triangles;
                // missing preparation must not masquerade as measured zero.
                int base = !surface && (!terrain || !gm_terrain_info(terrain)[1]);
                if (!hit && !base) result.status = 6;
                else {
                    result.height = (hit ? hit[4] : 0) + (placement->mode == 2 ? point->coordinates[2] : 0);
                    result.status = isfinite(result.height) && result.height > -GM_RADIUS ? 1 : 4;
                    if (status_reusable) {
                        surface_status = point->surface_status;
                        if (observing) ++work[7];
                    } else surface_status = gm_terrain_status(terrain, point->coordinates[0], point->coordinates[1]);
                    point->status_valid = 1;
                    status_retained = 1;
                    point->terrain_id = terrain_id; point->terrain_revision = terrain_revision;
                }
            }
        }
        if (!status_retained) point->status_valid = 0;
        int same_height = point->rendered_height == result.height ||
            (isnan(point->rendered_height) && isnan(result.height));
        if (!same_height || point->height_status != result.status || point->surface_status != surface_status) {
            point->rendered_height = result.height; point->height_status = result.status; point->surface_status = surface_status;
            if (result.status == 1) {
                drawing_position(point);
            }
            if (!changed) ++points->revision;
            ++point->height_revision; ++point->revision; ++changed;
            changed_bounds(points, handle);
        }
        point->evaluated_input_revision = point->input_revision; point->model_revision = model_revision;
    }
    for (uint32_t index = 0; index < points->dirty_count; ++index)
        points->positions[points->dirty[index]].dirty_index = 0;
    points->dirty_count = 0;
    points->context = context;
    points->terrain_id = terrain_id;
    points->surface_id = surface_id;
    points->surface_revision = surface_revision; points->terrain_revision = terrain_revision;
    points->context_revision = context_revision; points->evaluated_input_revision = points->input_revision;
    return changed;
}

int gm_points_reserve(GmPoints *points, uint32_t required) {
    if (required > points->capacity) {
        uint32_t capacity = points->capacity ? points->capacity : GM_POINT_BLOCK_SIZE;
        while (capacity < required) {
            if (capacity > UINT32_MAX / 2) return 0;
            capacity *= 2;
        }
        // The slot count can fit uint32 while its enlarged position/cache array
        // cannot fit wasm32 size_t. Check after rounding to the grown capacity.
        if (sizeof(GmPointPosition) > SIZE_MAX / capacity) return 0;
        uint32_t blocks = capacity / GM_POINT_BLOCK_SIZE;
        size_t index_count = (size_t)capacity * 2 + (size_t)blocks * 3;
        if (sizeof(uint32_t) > SIZE_MAX / index_count || sizeof(PointBounds) > SIZE_MAX / blocks / 2) return 0;
        GmPointPosition *positions = calloc(capacity, sizeof(GmPointPosition));
        uint32_t *indices = malloc(index_count * sizeof(uint32_t));
        PointBounds *bounds = calloc((size_t)blocks * 2, sizeof(PointBounds));
        if (!positions || !indices || !bounds) { free(positions); free(indices); free(bounds); return 0; }
        if (points->capacity) memcpy(positions, points->positions, (size_t)points->capacity * sizeof(GmPointPosition));
        if (points->dirty_count) memcpy(indices, points->dirty, (size_t)points->dirty_count * sizeof(uint32_t));
        if (points->dependency_count) memcpy(indices + capacity, points->dependencies, (size_t)points->dependency_count * sizeof(uint32_t));
        // Both handle planes contain an even number of words, so the block
        // revisions that follow are aligned for uint64_t.
        uint64_t *revisions = (uint64_t *)(indices + (size_t)capacity * 2);
        uint32_t old_blocks = points->capacity / GM_POINT_BLOCK_SIZE;
        if (old_blocks) memcpy(revisions, points->block_revisions, (size_t)old_blocks * sizeof(*revisions));
        memset(revisions + old_blocks, 0, (size_t)(blocks - old_blocks) * sizeof(*revisions));
        // Publish the three allocations together. The next bounds read rebuilds
        // leaves; no stale pointer or half-reserved set survives a failed growth.
        free(points->positions); free(points->indices); free(points->bounds);
        points->positions = positions; points->indices = indices; points->bounds = bounds;
        points->capacity = capacity; points->dirty = indices; points->dependencies = indices + capacity;
        points->block_revisions = revisions;
        points->dirty_blocks = (uint32_t *)(revisions + blocks); points->dirty_block_count = blocks;
        for (uint32_t block = 0; block < blocks; ++block) {
            points->dirty_blocks[block] = block; bounds[blocks + block].dirty = 1;
        }
    }
    return 1;
}

int gm_points_view_sync(GmPoints *view, GmPoints *source) {
    if (!view || !view->source || !source || source->source) return 0;
    int reset = view->source != source || view->borrowing;
    /* A common absolute-height source has no view-dependent positions at all. */
    if (view->borrowing && view->source == source && !source->dependency_count) return 1;
    if (!reset && view->source_inputs == source->input_revision) return 1;
    if (!gm_points_reserve(view, source->capacity)) return 0;
    if (view->borrowing) view->revision = view->source->revision;
    view->borrowing = 0;
    view->source = source;
    ++view->revision; ++view->input_revision;
    for (uint32_t first = 0; first < view->capacity; first += GM_POINT_BLOCK_SIZE) {
        if (!reset && (first >= source->capacity || source->block_revisions[first / GM_POINT_BLOCK_SIZE] <= view->source_revision)) continue;
        for (uint32_t h = first; h < first + GM_POINT_BLOCK_SIZE; ++h) {
            GmPointPosition *out = view->positions + h;
            const GmPointPosition *in = h < source->capacity ? source->positions + h : NULL;
            if (!in || !in->active) {
                if (out->active) {
                    remove_dirty(view, out); remove_dependency(view, out);
                    out->active = 0; changed_bounds(view, h);
                }
                continue;
            }
            int same_point = !reset && out->active && in->generation == out->generation;
            if (same_point && in->input_revision == out->input_revision) continue;
            uint64_t revision = (out->revision > in->revision ? out->revision : in->revision) + 1;
            uint32_t height_revision = out->height_revision + 1;
            if (!same_point) {
                remove_dirty(view, out); remove_dependency(view, out);
                *out = (GmPointPosition){0};
                out->active = 1;
                out->generation = in->generation;
            }
            // The triangle and terrain provenance belong to this view. A change of
            // height alone keeps both, even if the source has never sampled a surface.
            if (!same_point || out->coordinates[0] != in->coordinates[0] || out->coordinates[1] != in->coordinates[1]) {
                memcpy(out->normal, in->normal, sizeof(out->normal));
                memcpy(out->east, in->east, sizeof(out->east));
                memcpy(out->north, in->north, sizeof(out->north));
                out->status_valid = 0;
            }
            if (memcmp(&out->placement, &in->placement, sizeof(out->placement))) out->status_valid = 0;
            if (!out->status_valid) out->surface_status = GM_HEIGHT_BASE;
            memcpy(out->coordinates, in->coordinates, sizeof(out->coordinates));
            out->placement = in->placement;
            out->rendered_height = in->coordinates[2];
            out->height_status = direct_height(&in->placement) ? in->height_status : 0;
            drawing_position(out);
            out->revision = revision; out->height_revision = height_revision;
            out->input_revision = in->input_revision;
            out->evaluated_input_revision = in->input_revision - 1;
            changed_input(view, h);
        }
    }
    view->source_revision = source->revision;
    view->source_inputs = source->input_revision;
    return 1;
}

int gm_points_generations_available(const GmPoints *points, uint32_t count) {
    return count <= UINT32_MAX - points->generation;
}

int gm_points_put_strided(GmPoints *points, const double *input, const uint32_t *handles,
    uint32_t count, uint32_t stride) {
    if (stride < count) return 0;
    uint32_t required = points->capacity;
    for (uint32_t i = 0; i < count; ++i) {
        if (handles[i] == UINT32_MAX) return 0;
        if (handles[i] >= required) required = handles[i] + 1;
    }
    // Normal batches need no extra pass. Only near generation exhaustion must
    // we distinguish existing slots and repeated insertions before any mutation.
    if (!gm_points_generations_available(points, count)) {
        uint32_t added = 0;
        for (uint32_t i = 0; i < count; ++i) {
            if (handles[i] < points->capacity && points->positions[handles[i]].active) continue;
            uint32_t previous = 0;
            while (previous < i && handles[previous] != handles[i]) ++previous;
            if (previous == i && !gm_points_generations_available(points, ++added)) return 0;
        }
    }
    if (!gm_points_reserve(points, required)) return 0;
    ++points->statistics[1];
    if (count) ++points->revision;
    if (count) ++points->input_revision;
    for (uint32_t i = 0; i < count; ++i) {
        GmPointPosition *position = points->positions + handles[i];
        int horizontal_changed = !position->active || position->coordinates[0] != input[i] || position->coordinates[1] != input[stride + i];
        if (!position->active) {
            memset(position, 0, sizeof(*position));
            position->generation = ++points->generation;
            position->active = 1;
            position->placement.present = 1;
        }
        ++position->revision;
        ++position->input_revision; ++position->height_revision;
        position->rendered_height = input[stride * 2 + i];
        position->height_status = direct_height(&position->placement)
            ? (position->rendered_height > -GM_RADIUS ? 1 : 4) : 0;
        if (horizontal_changed) {
            gm_normal(input[i], input[stride + i], position->normal);
            double longitude = gm_wrap(input[i]) * GM_RAD, latitude = input[stride + i] * GM_RAD;
            double sl = sin(longitude), cl = cos(longitude), sp = sin(latitude), cp = cos(latitude);
            position->east[0] = -sl; position->east[1] = cl; position->east[2] = 0;
            position->north[0] = -sp * cl; position->north[1] = -sp * sl; position->north[2] = cp;
            position->status_valid = 0;
            if (observing) ++work[3];
        }
        for (uint32_t axis = 0; axis < 3; ++axis) {
            position->coordinates[axis] = input[axis * stride + i];
        }
        drawing_position(position);
        changed_input(points, handles[i]);
        ++points->statistics[0];
    }
    return 1;
}

int gm_points_put(GmPoints *points, const double *input, const uint32_t *handles, uint32_t count) {
    return gm_points_put_strided(points, input, handles, count, count);
}

void gm_points_remove(GmPoints *points, const uint32_t *handles, uint32_t count) {
    ++points->statistics[1];
    if (count) ++points->revision;
    if (count) ++points->input_revision;
    for (uint32_t i = 0; i < count; ++i)
        if (handles[i] < points->capacity) {
            GmPointPosition *point = points->positions + handles[i];
            remove_dirty(points, point); remove_dependency(points, point);
            point->active = 0;
            ++point->revision;
            changed_bounds(points, handles[i]);
        }
}

double *gm_points_get(GmPoints *points, uint32_t handle) {
    if (handle >= points->capacity || !points->positions[handle].active) return NULL;
    memcpy(points->result, points->positions[handle].coordinates, sizeof(points->result));
    return points->result;
}

double *gm_points_statistics(GmPoints *points) { return points->statistics; }
void gm_points_destroy(GmPoints *points) {
    if (!points) return;
    free(points->positions); free(points->indices); free(points->bounds); free(points);
}
