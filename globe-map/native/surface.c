// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "surface.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
typedef double DoublePair __attribute__((vector_size(16)));
#endif

#define GM_SURFACE_TRIANGLES 1048576u
#define GM_SURFACE_BYTES (64u * 1024u * 1024u)
#define GM_LEAF_TRIANGLES 8u
#define GM_CHANGE_GROUPS 32u
#define GM_CHANGE_LEAF 4u

typedef struct {
    float minimum[3], maximum[3];
} LocalBox;

typedef struct {
    // The root holds one box. In each child pair the first slot holds both
    // minima and the second both maxima, with adjacent values for each axis.
    union { LocalBox root; float lanes[3][2]; } bounds;
    // Leaves address triangles; branches address two consecutive children.
    uint32_t first, count;
} SurfaceNode;

// One new patch owns this temporary array only while constructing its tree.
typedef struct {
    float minimum[3], maximum[3];
    double centroid[3];
} BuildRecord;

typedef struct {
    GmMesh *mesh;
    uint64_t identity;
    SurfaceNode *nodes;
    uint32_t *triangles;
    float *leaf_vertices;
    uint32_t node_count, triangle_count;
    size_t bytes;
    double maximum_radius, tolerance;
    double *margins;
} SurfacePatch;

typedef struct {
    double minimum[3], maximum[3];
} SurfaceBox;

typedef struct {
    union { SurfaceBox root; double lanes[3][2]; } bounds;
    uint32_t left, patch_index;
} SurfaceUpper;

struct GmSurface {
    SurfacePatch **patches;
    SurfacePatch *recent[256];
    uint32_t recent_count;
    SurfaceUpper *upper;
    uint32_t count, previous_count;
    // One-generation index hints belong to the owner, not each point cache.
    uint32_t retained_indices[256];
    uint64_t identity, generation;
    uint32_t changed_count;
    SurfaceBox changed[512];
    // A shallow spatial tree bounds group storage even on a full replacement.
    SurfaceBox changed_groups[GM_CHANGE_GROUPS];
    uint32_t changed_splits[GM_CHANGE_GROUPS];
    double info[5], result[7];
};

// Native identities never depend on an allocator reusing an old address.
static uint64_t next_surface_identity = 1, next_patch_identity = 1;

// One module-wide recorder keeps instrumentation independent of surface lifetime.
// Disabling observation stops only this recorder; caller-owned cache counters
// continue normally, and geometry is independent of the observation setting.
static int observing = 0;
static double statistics[29];

const double *gm_surface_observe(int enabled) {
    observing = enabled;
    return statistics;
}

static double centroid(const SurfacePatch *patch, uint32_t triangle, uint32_t axis) {
    if (observing) { statistics[17] += 1; statistics[18] += 3; }
    const GmMesh *mesh = patch->mesh;
    const float *values = mesh->vertices + axis * mesh->count;
    const uint32_t *vertices = mesh->indices + triangle * 3;
    return (double)values[vertices[0]] + values[vertices[1]] + values[vertices[2]];
}

// Median partition keeps construction and traversal depth bounded even when a
// pole or a flat patch has many identical triangle centroids.
static void partition(SurfacePatch *patch, uint32_t first, uint32_t count, uint32_t axis) {
    int low = (int)first, high = (int)(first + count - 1), target = (int)(first + count / 2);
    while (low < high) {
        double a = centroid(patch, patch->triangles[low], axis);
        double b = centroid(patch, patch->triangles[(low + high) / 2], axis);
        double c = centroid(patch, patch->triangles[high], axis);
        double pivot = fmax(fmin(a, b), fmin(fmax(a, b), c));
        int left = low, right = high;
        while (left <= right) {
            while (left <= high && centroid(patch, patch->triangles[left], axis) < pivot) ++left;
            while (right >= low && centroid(patch, patch->triangles[right], axis) > pivot) --right;
            if (left <= right) {
                uint32_t swap = patch->triangles[left];
                patch->triangles[left++] = patch->triangles[right];
                patch->triangles[right--] = swap;
            }
        }
        if (target <= right) high = right;
        else if (target >= left) low = left;
        else return;
    }
}

static uint32_t reserve_children(SurfacePatch *patch, SurfaceNode *node) {
    node->first = patch->node_count;
    node->count = 0;
    patch->node_count += 2;
    return node->first;
}

static void store_local_box(SurfaceNode *nodes, uint32_t index, const LocalBox *box) {
    if (!index) { nodes[0].bounds.root = *box; return; }
    uint32_t first = (index - 1) | 1u, lane = index - first;
    for (int axis = 0; axis < 3; ++axis) {
        nodes[first].bounds.lanes[axis][lane] = box->minimum[axis];
        nodes[first + 1].bounds.lanes[axis][lane] = box->maximum[axis];
    }
}

static void build_node(SurfacePatch *patch, uint32_t index, uint32_t first, uint32_t count) {
    if (observing) statistics[9] += 1;
    LocalBox box;
    SurfaceNode *node = patch->nodes + index;
    for (int axis = 0; axis < 3; ++axis) {
        box.minimum[axis] = FLT_MAX; box.maximum[axis] = -FLT_MAX;
    }
    const GmMesh *mesh = patch->mesh;
    for (uint32_t i = first; i < first + count; ++i) {
        if (observing) { statistics[16] += 1; statistics[18] += 9; }
        const uint32_t *vertices = mesh->indices + patch->triangles[i] * 3;
        for (uint32_t axis = 0; axis < 3; ++axis)
            for (uint32_t corner = 0; corner < 3; ++corner) {
                float value = mesh->vertices[axis * mesh->count + vertices[corner]];
                box.minimum[axis] = fminf(box.minimum[axis], value);
                box.maximum[axis] = fmaxf(box.maximum[axis], value);
            }
    }
    store_local_box(patch->nodes, index, &box);
    node->first = first; node->count = count;
    if (count <= GM_LEAF_TRIANGLES) return;
    uint32_t axis = 0;
    for (uint32_t next = 1; next < 3; ++next)
        if ((double)box.maximum[next] - box.minimum[next] >
            (double)box.maximum[axis] - box.minimum[axis]) axis = next;
    partition(patch, first, count, axis);
    uint32_t left = reserve_children(patch, node);
    build_node(patch, left, first, count / 2);
    build_node(patch, left + 1, first + count / 2, count - count / 2);
}

// Keep the original builder as the exact uncached fallback and test reference.
// Metadata remains indexed by original triangle ID while partitioning changes order.
static int initialize_records(const SurfacePatch *patch, BuildRecord *records) {
    const GmMesh *mesh = patch->mesh;
    uint32_t positive_zero_axes = 0, negative_zero_axes = 0;
    for (uint32_t triangle = 0; triangle < patch->triangle_count; ++triangle) {
        if (observing) { statistics[16] += 1; statistics[17] += 3; statistics[18] += 9; }
        const uint32_t *vertices = mesh->indices + triangle * 3;
        for (uint32_t axis = 0; axis < 3; ++axis) {
            const float *values = mesh->vertices + axis * mesh->count;
            float a = values[vertices[0]], b = values[vertices[1]], c = values[vertices[2]];
            // fminf/fmaxf need not resolve opposite zero signs identically after
            // regrouping. Keep the original builder for a mixed-sign axis.
            if ((a == 0 && signbit(a)) || (b == 0 && signbit(b)) || (c == 0 && signbit(c)))
                negative_zero_axes |= 1u << axis;
            if ((a == 0 && !signbit(a)) || (b == 0 && !signbit(b)) || (c == 0 && !signbit(c)))
                positive_zero_axes |= 1u << axis;
            records[triangle].minimum[axis] = fminf(fminf(fminf(FLT_MAX, a), b), c);
            records[triangle].maximum[axis] = fmaxf(fmaxf(fmaxf(-FLT_MAX, a), b), c);
            // Preserve the existing double promotion and left-associated sum.
            records[triangle].centroid[axis] = (double)a + b + c;
        }
    }
    return !(positive_zero_axes & negative_zero_axes);
}

static void partition_cached(SurfacePatch *patch, const BuildRecord *records,
                             uint32_t first, uint32_t count, uint32_t axis) {
    int low = (int)first, high = (int)(first + count - 1), target = (int)(first + count / 2);
    while (low < high) {
        double a = records[patch->triangles[low]].centroid[axis];
        double b = records[patch->triangles[(low + high) / 2]].centroid[axis];
        double c = records[patch->triangles[high]].centroid[axis];
        double pivot = fmax(fmin(a, b), fmin(fmax(a, b), c));
        int left = low, right = high;
        while (left <= right) {
            while (left <= high && records[patch->triangles[left]].centroid[axis] < pivot) ++left;
            while (right >= low && records[patch->triangles[right]].centroid[axis] > pivot) --right;
            if (left <= right) {
                uint32_t swap = patch->triangles[left];
                patch->triangles[left++] = patch->triangles[right];
                patch->triangles[right--] = swap;
            }
        }
        if (target <= right) high = right;
        else if (target >= left) low = left;
        else return;
    }
}

static void build_node_cached(SurfacePatch *patch, const BuildRecord *records,
                              uint32_t index, uint32_t first, uint32_t count) {
    if (observing) statistics[9] += 1;
    LocalBox box;
    SurfaceNode *node = patch->nodes + index;
    for (int axis = 0; axis < 3; ++axis) {
        box.minimum[axis] = FLT_MAX; box.maximum[axis] = -FLT_MAX;
    }
    for (uint32_t i = first; i < first + count; ++i) {
        const BuildRecord *record = records + patch->triangles[i];
        for (uint32_t axis = 0; axis < 3; ++axis) {
            box.minimum[axis] = fminf(box.minimum[axis], record->minimum[axis]);
            box.maximum[axis] = fmaxf(box.maximum[axis], record->maximum[axis]);
        }
    }
    store_local_box(patch->nodes, index, &box);
    node->first = first; node->count = count;
    if (count <= GM_LEAF_TRIANGLES) return;
    uint32_t axis = 0;
    for (uint32_t next = 1; next < 3; ++next)
        if ((double)box.maximum[next] - box.minimum[next] >
            (double)box.maximum[axis] - box.minimum[axis]) axis = next;
    partition_cached(patch, records, first, count, axis);
    uint32_t left = reserve_children(patch, node);
    build_node_cached(patch, records, left, first, count / 2);
    build_node_cached(patch, records, left + 1, first + count / 2, count - count / 2);
}

static int allocation_size(size_t count, size_t width, size_t *bytes) {
    if (count && width > SIZE_MAX / count) return 0;
    *bytes = count * width; return 1;
}

// Reserve a proportionate share for each patch so every mesh set within the
// triangle limit can still fit the permanent 64 MiB acceleration budget.
static size_t leaf_vertex_bytes(uint32_t triangles, uint32_t capacity) {
    const size_t fixed = 256 * (sizeof(SurfacePatch) + sizeof(SurfacePatch *) + 2 * sizeof(SurfaceUpper));
    const size_t per_triangle = (GM_SURFACE_BYTES - fixed) / GM_SURFACE_TRIANGLES;
    size_t coordinates = (size_t)triangles * 9 * sizeof(float);
    size_t permanent = coordinates + (size_t)capacity * sizeof(SurfaceNode)
        + (size_t)triangles * (sizeof(uint32_t) + sizeof(double));
    return triangles > 1 && permanent <= triangles * per_triangle ? coordinates : 0;
}

// One checked formula serves full-candidate reservation and actual allocations.
static int patch_layout(uint32_t triangles, uint32_t *capacity, size_t *bytes) {
    if (!triangles || triangles > GM_SURFACE_TRIANGLES) return 0;
    uint32_t needed = triangles / GM_LEAF_TRIANGLES + (triangles % GM_LEAF_TRIANGLES != 0);
    uint32_t leaves = 1;
    while (leaves < needed) {
        if (leaves > UINT32_MAX / 2) return 0;
        leaves *= 2;
    }
    if (leaves > UINT32_MAX / 2) return 0;
    *capacity = leaves * 2 - 1;
    size_t nodes, order, margins;
    if (!allocation_size(*capacity, sizeof(SurfaceNode), &nodes) ||
        !allocation_size(triangles, sizeof(uint32_t), &order) ||
        !allocation_size(triangles, sizeof(double), &margins)) return 0;
    if (nodes > SIZE_MAX - sizeof(SurfacePatch)) return 0;
    size_t total = sizeof(SurfacePatch) + nodes;
    if (order > SIZE_MAX - total) return 0;
    total += order;
    if (margins > SIZE_MAX - total) return 0;
    *bytes = total + margins + leaf_vertex_bytes(triangles, *capacity);
    return 1;
}

static void destroy_patch(SurfacePatch *patch) {
    if (!patch) return;
    if (patch->mesh) gm_mesh_destroy(patch->mesh);
    free(patch->nodes); free(patch->triangles); free(patch->margins); free(patch);
}

static void cross(const double *a, const double *b, double *out);

// The final root bounds determine tolerance. Keep one margin per original
// triangle ID; BVH partitioning only changes the separate triangle-order array.
static void initialize_triangle(SurfacePatch *patch, uint32_t triangle, float *pair, uint32_t lane) {
    const GmMesh *mesh = patch->mesh;
    const uint32_t *index = mesh->indices + triangle * 3;
    double a[3], b[3], normal[3], opposite[3];
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const float *values = mesh->vertices + axis * mesh->count;
        float v0 = values[index[0]], v1 = values[index[1]], v2 = values[index[2]];
        if (pair) {
            pair[2 * axis + lane] = v0;
            pair[6 + 2 * axis + lane] = v1;
            pair[12 + 2 * axis + lane] = v2;
        }
        a[axis] = (double)v1 - v0;
        b[axis] = (double)v2 - v0;
    }
    if (observing) statistics[25] += 1;
    cross(a, b, normal);
    for (int axis = 0; axis < 3; ++axis) opposite[axis] = b[axis] - a[axis];
    double area = sqrt(gm_dot(normal, normal));
    if (area == 0) { patch->margins[triangle] = -1; return; }
    double edge = sqrt(fmax(gm_dot(a, a), fmax(gm_dot(b, b), gm_dot(opposite, opposite))));
    patch->margins[triangle] = patch->tolerance * edge / area + 32 * DBL_EPSILON;
}

static void initialize_margins(SurfacePatch *patch) {
    for (uint32_t i = 0; i < patch->node_count; ++i) {
        const SurfaceNode *node = patch->nodes + i;
        uint32_t end = node->first + node->count, j = node->first;
        for (; j + 1 < end; j += 2) {
            float *pair = patch->leaf_vertices ? patch->leaf_vertices + j * 9 : NULL;
            initialize_triangle(patch, patch->triangles[j], pair, 0);
            initialize_triangle(patch, patch->triangles[j + 1], pair, 1);
        }
        if (j < end) initialize_triangle(patch, patch->triangles[j], NULL, 0);
    }
}

// Descendants follow their parent. Compute each leaf's exact bounds once,
// then union them upwards for either a new grid or an edited mesh.
static void refit_nodes(SurfacePatch *patch) {
    const GmMesh *mesh = patch->mesh;
    for (uint32_t i = patch->node_count; i-- > 0;) {
        SurfaceNode *node = patch->nodes + i;
        LocalBox box;
        if (observing) statistics[9] += 1;
        for (uint32_t axis = 0; axis < 3; ++axis) {
            if (!node->count) {
                const SurfaceNode *a = patch->nodes + node->first, *b = a + 1;
                box.minimum[axis] = fminf(a->bounds.lanes[axis][0], a->bounds.lanes[axis][1]);
                box.maximum[axis] = fmaxf(b->bounds.lanes[axis][0], b->bounds.lanes[axis][1]);
                continue;
            }
            const float *vertices = mesh->vertices + axis * mesh->count;
            float low = FLT_MAX, high = -FLT_MAX;
            for (uint32_t j = node->first; j < node->first + node->count; ++j) {
                const uint32_t *triangle = mesh->indices + 3 * patch->triangles[j];
                for (uint32_t k = 0; k < 3; ++k) {
                    float v = vertices[triangle[k]];
                    if (v < low) low = v;
                    if (v > high) high = v;
                }
            }
            box.minimum[axis] = low; box.maximum[axis] = high;
        }
        store_local_box(patch->nodes, i, &box);
        if (observing) { statistics[16] += node->count; statistics[18] += 9.0 * node->count; }
    }
}

// Deinterleave one coordinate of a Morton cell index (at most 256 cells per side).
static uint32_t grid_axis(uint32_t code) {
    code &= 0x5555u;
    code = (code | (code >> 1)) & 0x3333u;
    code = (code | (code >> 2)) & 0x0f0fu;
    return (code | (code >> 4)) & 0xffu;
}

static void divide_ordered(SurfacePatch *patch, uint32_t index, uint32_t first, uint32_t count) {
    SurfaceNode *node = patch->nodes + index;
    if (count <= GM_LEAF_TRIANGLES) { node->first = first; node->count = count; return; }
    uint32_t left = reserve_children(patch, node);
    divide_ordered(patch, left, first, count / 2);
    divide_ordered(patch, left + 1, first + count / 2, count - count / 2);
}

// Raster cells are emitted row by row, each as one contiguous triangle fan.
// Visiting cells in Morton order groups neighbours before building the BVH.
// Original triangle IDs and their vertex order stay available for picking ties.
static void build_grid_nodes(SurfacePatch *patch) {
    if (observing) statistics[19] += 1;
    const GmMesh *mesh = patch->mesh;
    uint32_t side = mesh->segments, cells = side * side, cursor = 0;
    uint32_t extra = patch->triangle_count - 4 * cells;
    uint32_t corners = (side + 1) * (side + 1);
    for (uint32_t i = 0; i < cells; ++i) {
        uint32_t cell = grid_axis(i >> 1) * side + grid_axis(i);
        uint32_t first = 4 * cell, end;
        if (extra) {
            // Stitches add triangles only to boundary fans. Their centre vertex
            // still identifies the cell throughout the original ordered stream.
            uint32_t high = first + extra, center = corners + cell;
            while (first < high) {
                uint32_t mid = first + (high - first) / 2;
                if (mesh->indices[mid * 3] < center) first = mid + 1; else high = mid;
            }
            end = first + 4;
            while (end < patch->triangle_count && mesh->indices[end * 3] == center) ++end;
        } else end = first + 4;
        for (uint32_t j = first; j < end; ++j) patch->triangles[cursor++] = j;
    }
    divide_ordered(patch, 0, 0, patch->triangle_count);
    refit_nodes(patch);
}

static SurfacePatch *create_patch(GmMesh *mesh, size_t candidate_bytes, const SurfacePatch *prior) {
    if (!next_patch_identity) return NULL;
    uint32_t triangles = mesh->index_count / 3, capacity;
    size_t bytes;
    if (!patch_layout(triangles, &capacity, &bytes)) return NULL;
    SurfacePatch *patch = calloc(1, sizeof(SurfacePatch));
    if (!patch) return NULL;
    patch->identity = next_patch_identity++;
    patch->bytes = bytes;
    patch->nodes = malloc(capacity * sizeof(SurfaceNode));
    size_t vertex_bytes = leaf_vertex_bytes(triangles, capacity);
    size_t order_bytes = triangles * sizeof(uint32_t) + vertex_bytes;
    unsigned char *storage = malloc(order_bytes);
    // Original IDs and paired float coordinates occupy distinct regions of
    // one allocation. The four-byte ID entries keep both regions aligned.
    patch->triangles = (void *)storage;
    if (!patch->nodes || !patch->triangles || !gm_mesh_retain(mesh)) { destroy_patch(patch); return NULL; }
    patch->mesh = mesh; patch->triangle_count = triangles;
    patch->leaf_vertices = vertex_bytes ? (void *)(storage + triangles * sizeof(uint32_t)) : NULL;
    patch->node_count = 1;
    if (prior && (prior->triangle_count != triangles || prior->mesh->count != mesh->count ||
        memcmp(prior->mesh->indices, mesh->indices, (size_t)mesh->index_count * sizeof(uint32_t)))) prior = NULL;
    if (prior && !memcmp(prior->mesh->origin, mesh->origin, sizeof(mesh->origin)) &&
        !memcmp(prior->mesh->vertices, mesh->vertices, (size_t)3 * mesh->count * sizeof(float))) {
        // A shading-only edit publishes a new render mesh with identical picking inputs.
        patch->margins = malloc(triangles * sizeof(double));
        if (!patch->margins) { destroy_patch(patch); return NULL; }
        memcpy(patch->margins, prior->margins, triangles * sizeof(double));
        memcpy(patch->triangles, prior->triangles, order_bytes);
        memcpy(patch->nodes, prior->nodes, prior->node_count * sizeof(SurfaceNode));
        patch->node_count = prior->node_count; patch->maximum_radius = prior->maximum_radius;
        patch->tolerance = prior->tolerance;
        if (observing) statistics[7] += 1;
        return patch;
    }
    for (uint32_t i = 0; i < mesh->count; ++i) {
        double radius = hypot(hypot(mesh->origin[0] + mesh->vertices[i],
            mesh->origin[1] + mesh->vertices[mesh->count + i]),
            mesh->origin[2] + mesh->vertices[2 * mesh->count + i]);
        patch->maximum_radius = fmax(patch->maximum_radius, radius);
    }
    if (prior) {
        patch->node_count = prior->node_count;
        memcpy(patch->triangles, prior->triangles, triangles * sizeof(uint32_t));
        memcpy(patch->nodes, prior->nodes, prior->node_count * sizeof(SurfaceNode));
        refit_nodes(patch);
    } else if (mesh->segments) build_grid_nodes(patch);
    else {
        for (uint32_t i = 0; i < triangles; ++i) patch->triangles[i] = i;
        size_t scratch_bytes = 0;
        int scratch_allowed = triangles > GM_LEAF_TRIANGLES &&
            allocation_size(triangles, sizeof(BuildRecord), &scratch_bytes) &&
            scratch_bytes <= GM_SURFACE_BYTES - candidate_bytes;
        int cached = 0;
        if (scratch_allowed) {
            if (observing) statistics[22] += (double)scratch_bytes;
            BuildRecord *records = malloc(scratch_bytes);
            // A tried allocation failure is rollback, never a budget fallback.
            if (!records) { destroy_patch(patch); return NULL; }
            cached = initialize_records(patch, records);
            if (cached) {
                if (observing) statistics[20] += 1;
                build_node_cached(patch, records, 0, 0, triangles);
            } else if (observing) statistics[23] += 1;
            free(records);
        }
        if (!cached) {
            if (observing) {
                statistics[19] += 1;
                if (!scratch_allowed && triangles > GM_LEAF_TRIANGLES) statistics[21] += 1;
            }
            build_node(patch, 0, 0, triangles);
        }
    }
    double extent = 0;
    for (int axis = 0; axis < 3; ++axis)
        extent = fmax(extent, fmax(fabs(patch->nodes[0].bounds.root.minimum[axis]), fabs(patch->nodes[0].bounds.root.maximum[axis])));
    // Neighboring patches store the same geographic boundary relative to
    // different double origins. Float quantization can separate those edges by
    // a fraction of a local vertex ULP. Surface queries retain these relative
    // positions; raster coverage uses separate canonical world high/low planes.
    patch->tolerance = 2 * FLT_EPSILON * extent + 16 * DBL_EPSILON * GM_RADIUS;
    if (observing) statistics[7] += 1;
    // Reserve this permanent charge before any scratch decision, but allocate
    // it after scratch release and final tolerance calculation. Failure is atomic.
    patch->margins = malloc(triangles * sizeof(double));
    if (!patch->margins) { destroy_patch(patch); return NULL; }
    initialize_margins(patch);
    return patch;
}

GmSurface *gm_surface_create(void) {
    if (!next_surface_identity) return NULL;
    GmSurface *surface = calloc(1, sizeof(GmSurface));
    if (surface) surface->identity = next_surface_identity++;
    return surface;
}

static void patch_box(const SurfacePatch *patch, SurfaceBox *box) {
    for (int axis = 0; axis < 3; ++axis) {
        box->minimum[axis] = patch->mesh->origin[axis] + patch->nodes[0].bounds.root.minimum[axis] - patch->tolerance;
        box->maximum[axis] = patch->mesh->origin[axis] + patch->nodes[0].bounds.root.maximum[axis] + patch->tolerance;
    }
}

static void changed_patch(GmSurface *surface, const SurfacePatch *patch) {
    patch_box(patch, surface->changed + surface->changed_count++);
}

static void group_changes(GmSurface *surface, uint32_t group, uint32_t first, uint32_t end) {
    SurfaceBox *boxes = surface->changed, *bounds = surface->changed_groups + group;
    *bounds = boxes[first];
    for (uint32_t i = first + 1; i < end; ++i)
        for (unsigned axis = 0; axis < 3; ++axis) {
            bounds->minimum[axis] = fmin(bounds->minimum[axis], boxes[i].minimum[axis]);
            bounds->maximum[axis] = fmax(bounds->maximum[axis], boxes[i].maximum[axis]);
        }
    if (end - first <= GM_CHANGE_LEAF || group * 2 >= GM_CHANGE_GROUPS) return;
    unsigned axis = 0;
    for (unsigned other = 1; other < 3; ++other)
        if (bounds->maximum[other] - bounds->minimum[other] >
            bounds->maximum[axis] - bounds->minimum[axis]) axis = other;
    double center = bounds->minimum[axis] + bounds->maximum[axis];
    uint32_t split = first;
    for (uint32_t i = first; i < end; ++i)
        if (boxes[i].minimum[axis] + boxes[i].maximum[axis] < center) {
            SurfaceBox swap = boxes[split]; boxes[split++] = boxes[i]; boxes[i] = swap;
        }
    if (split == first || split == end) split = first + (end - first) / 2;
    surface->changed_splits[group] = split;
    group_changes(surface, group * 2, first, split);
    group_changes(surface, group * 2 + 1, split, end);
}

static double upper_centroid(SurfacePatch *const *patches, uint32_t index, uint32_t axis) {
    const SurfacePatch *patch = patches[index];
    return patch->mesh->origin[axis] +
        ((double)patch->nodes[0].bounds.root.minimum[axis] + patch->nodes[0].bounds.root.maximum[axis]) * 0.5;
}

static void build_upper(SurfaceUpper *nodes, uint32_t index, uint32_t *used, SurfacePatch *const *patches,
    uint32_t *order, uint32_t count) {
    SurfaceUpper *node = nodes + index;
    SurfaceBox bounds; patch_box(patches[order[0]], &bounds);
    for (uint32_t i = 1; i < count; ++i) {
        SurfaceBox box; patch_box(patches[order[i]], &box);
        for (uint32_t axis = 0; axis < 3; ++axis) {
            bounds.minimum[axis] = fmin(bounds.minimum[axis], box.minimum[axis]);
            bounds.maximum[axis] = fmax(bounds.maximum[axis], box.maximum[axis]);
        }
    }
    if (!index) node->bounds.root = bounds;
    else {
        uint32_t first = (index - 1) | 1u, lane = index - first;
        for (int axis = 0; axis < 3; ++axis) {
            nodes[first].bounds.lanes[axis][lane] = bounds.minimum[axis];
            nodes[first + 1].bounds.lanes[axis][lane] = bounds.maximum[axis];
        }
    }
    node->patch_index = order[0];
    if (count == 1) return;
    uint32_t axis = 0;
    for (uint32_t next = 1; next < 3; ++next)
        if (bounds.maximum[next] - bounds.minimum[next] >
            bounds.maximum[axis] - bounds.minimum[axis]) axis = next;
    // At most 256 leaves: stable insertion ordering needs no additional heap or
    // global comparator state, and the median guarantees logarithmic depth.
    for (uint32_t i = 1; i < count; ++i) {
        uint32_t item = order[i], j = i;
        double center = upper_centroid(patches, item, axis);
        while (j && upper_centroid(patches, order[j - 1], axis) > center) {
            order[j] = order[j - 1]; --j;
        }
        order[j] = item;
    }
    node->patch_index = UINT32_MAX;
    node->left = *used;
    *used += 2;
    build_upper(nodes, node->left, used, patches, order, count / 2);
    build_upper(nodes, node->left + 1, used, patches, order + count / 2, count - count / 2);
}

static int contains_patch(SurfacePatch *const *patches, uint32_t count, SurfacePatch *patch) {
    for (uint32_t i = 0; i < count; ++i) if (patches[i] == patch) return 1;
    return 0;
}

static SurfacePatch *recent_patch(const GmSurface *surface, const GmMesh *mesh) {
    for (uint32_t i = 0; i < surface->recent_count; ++i)
        if (surface->recent[i]->mesh == mesh) return surface->recent[i];
    return NULL;
}

void gm_surface_forget_recent(GmSurface *surface) {
    if (!surface) return;
    for (uint32_t i = 0; i < surface->recent_count; ++i) {
        surface->info[3] -= (double)surface->recent[i]->bytes;
        destroy_patch(surface->recent[i]);
    }
    surface->recent_count = 0;
}

int gm_surface_replace_cached(GmSurface *surface, GmMesh *const *meshes, uint32_t count,
    const uint8_t *keep, GmMesh *const *previous) {
    if (!surface || count > 256 || (count && !meshes)) return 0;
    if (!count) { gm_surface_clear(surface); return 1; }
    uint32_t triangles = 0;
    int unchanged = count == surface->count;
    for (uint32_t i = 0; i < count; ++i) {
        GmMesh *mesh = meshes[i];
        if (!mesh || !mesh->count || !mesh->index_count || mesh->index_count % 3 ||
            mesh->index_count / 3 > GM_SURFACE_TRIANGLES - triangles) return 0;
        triangles += mesh->index_count / 3;
        for (uint32_t previous = 0; previous < i; ++previous) if (meshes[previous] == mesh) return 0;
        unchanged = unchanged && surface->patches[i]->mesh == mesh;
        // A live patch in this owner retains the allocation and its immutable validation proof.
        int retained = 0;
        for (uint32_t previous = 0; previous < surface->count; ++previous)
            if (surface->patches[previous]->mesh == mesh) { retained = 1; break; }
        if (retained || recent_patch(surface, mesh)) continue;
        for (int axis = 0; axis < 3; ++axis) {
            if (observing) statistics[13] += 1;
            if (!isfinite(mesh->origin[axis])) return 0;
        }
        for (uint32_t vertex = 0; vertex < mesh->count * 3; ++vertex) {
            if (observing) statistics[14] += 1;
            if (!isfinite(mesh->vertices[vertex])) return 0;
        }
        for (uint32_t j = 0; j < mesh->index_count; ++j) {
            if (observing) statistics[15] += 1;
            if (mesh->indices[j] >= mesh->count) return 0;
        }
    }
    if (unchanged) {
        if (observing) statistics[8] += count;
        return 1;
    }
    // Reserve the complete candidate before allocating its first new patch.
    // This logical charge includes shared retained patches once; it is not the
    // simultaneous allocator-requested byte peak. Keep retained charges verbatim.
    size_t pointer_bytes, upper_bytes;
    uint32_t upper_capacity = count * 2 - 1; // count is already bounded to 256.
    if (!allocation_size(count, sizeof(SurfacePatch *), &pointer_bytes) ||
        !allocation_size(upper_capacity, sizeof(SurfaceUpper), &upper_bytes) ||
        upper_bytes > SIZE_MAX - pointer_bytes) return 0;
    size_t bytes = pointer_bytes + upper_bytes, candidate_bytes = bytes;
    if (candidate_bytes > GM_SURFACE_BYTES) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        SurfacePatch *retained = NULL;
        for (uint32_t j = 0; j < surface->count; ++j)
            if (surface->patches[j]->mesh == meshes[i]) { retained = surface->patches[j]; break; }
        if (!retained) retained = recent_patch(surface, meshes[i]);
        size_t charge;
        if (retained) charge = retained->bytes;
        else {
            uint32_t capacity;
            if (!patch_layout(meshes[i]->index_count / 3, &capacity, &charge)) return 0;
        }
        if (charge > GM_SURFACE_BYTES - candidate_bytes) return 0;
        candidate_bytes += charge;
    }
    SurfacePatch **next = calloc(count, sizeof(SurfacePatch *));
    if (!next) return 0;
    uint32_t retained_indices[256];
    uint8_t created[256] = {0};
    for (uint32_t i = 0; i < 256; ++i) retained_indices[i] = UINT32_MAX;
    int same_members = count == surface->count;
    double maximum_radius = 0;
    for (uint32_t i = 0; i < count; ++i) {
        for (uint32_t j = 0; j < surface->count; ++j)
            if (surface->patches[j]->mesh == meshes[i]) {
                next[i] = surface->patches[j]; retained_indices[j] = i; break;
            }
        if (!next[i]) { same_members = 0; next[i] = recent_patch(surface, meshes[i]); }
        if (next[i]) { if (observing) statistics[8] += 1; }
        else {
            const SurfacePatch *prior = NULL;
            if (previous && previous[i]) for (uint32_t j = 0; j < surface->count; ++j)
                if (surface->patches[j]->mesh == previous[i]) { prior = surface->patches[j]; break; }
            next[i] = create_patch(meshes[i], candidate_bytes, prior); created[i] = 1;
        }
        if (!next[i] || next[i]->bytes > GM_SURFACE_BYTES - bytes) {
            for (uint32_t j = 0; j <= i; ++j)
                if (created[j]) destroy_patch(next[j]);
            free(next); return 0;
        }
        bytes += next[i]->bytes;
        maximum_radius = fmax(maximum_radius, next[i]->maximum_radius);
    }
    SurfaceUpper *upper = same_members ? surface->upper : malloc(upper_bytes);
    if (!upper) {
        for (uint32_t i = 0; i < count; ++i)
            if (created[i]) destroy_patch(next[i]);
        free(next); return 0;
    }
    if (!same_members) {
        uint32_t order[256], used = 1;
        for (uint32_t i = 0; i < count; ++i) order[i] = i;
        build_upper(upper, 0, &used, next, order, count);
        if (observing) statistics[11] += 1;
    } else {
        // Reordering the same immutable set only changes tie-breaking indices.
        // All allocations have succeeded before touching the retained upper tree.
        for (uint32_t i = 0; i < count * 2 - 1; ++i)
            if (upper[i].patch_index != UINT32_MAX) {
                SurfacePatch *patch = surface->patches[upper[i].patch_index];
                for (uint32_t j = 0; j < count; ++j)
                    if (next[j] == patch) { upper[i].patch_index = j; break; }
            }
    }
    // Publish the correspondence only after every candidate allocation succeeds.
    surface->previous_count = surface->count;
    memcpy(surface->retained_indices, retained_indices, sizeof(retained_indices));
    // A complete replacement removes at most 256 patches and adds at most 256.
    // Publish only the immediately preceding generation's changed world bounds.
    surface->changed_count = 0;
    for (uint32_t i = 0; i < count; ++i)
        if (!contains_patch(surface->patches, surface->count, next[i])) changed_patch(surface, next[i]);
    // Transfer returning patches to the candidate; only unpublished, immutable
    // acceleration data is kept. Cached patches never participate in picking.
    for (uint32_t i = 0; i < surface->recent_count; ++i)
        if (!contains_patch(next, count, surface->recent[i])) destroy_patch(surface->recent[i]);
    surface->recent_count = 0;
    size_t budget = GM_SURFACE_BYTES - bytes;
    if (budget > 8u * 1024u * 1024u) budget = 8u * 1024u * 1024u;
    for (uint32_t i = 0; i < surface->count; ++i)
        if (!contains_patch(next, count, surface->patches[i])) {
            SurfacePatch *old = surface->patches[i];
            changed_patch(surface, old);
            if (keep && keep[i] && old->bytes <= budget) {
                surface->recent[surface->recent_count++] = old;
                budget -= old->bytes; bytes += old->bytes;
            } else destroy_patch(old);
        }
    if (surface->changed_count > GM_CHANGE_LEAF) group_changes(surface, 1, 0, surface->changed_count);
    free(surface->patches); surface->patches = next; surface->count = count;
    if (!same_members) free(surface->upper);
    surface->upper = upper;
    ++surface->generation;
    surface->info[0] += 1; surface->info[1] = count; surface->info[2] = triangles;
    surface->info[3] = bytes; surface->info[4] = maximum_radius;
    return 1;
}

int gm_surface_replace(GmSurface *surface, GmMesh *const *meshes, uint32_t count) {
    return gm_surface_replace_cached(surface, meshes, count, NULL, NULL);
}

void gm_surface_clear(GmSurface *surface) {
    gm_surface_forget_recent(surface);
    if (!surface || !surface->count) return;
    surface->changed_count = 0;
    for (uint32_t i = 0; i < surface->count; ++i) {
        changed_patch(surface, surface->patches[i]);
        destroy_patch(surface->patches[i]);
    }
    if (surface->changed_count > GM_CHANGE_LEAF) group_changes(surface, 1, 0, surface->changed_count);
    free(surface->patches); surface->patches = NULL; surface->count = 0;
    surface->previous_count = 0;
    free(surface->upper); surface->upper = NULL;
    ++surface->generation;
    surface->info[0] += 1; memset(surface->info + 1, 0, 4 * sizeof(double));
}

void gm_surface_destroy(GmSurface *surface) {
    if (!surface) return;
    gm_surface_clear(surface); free(surface);
}

const double *gm_surface_info(const GmSurface *surface) { return surface ? surface->info : NULL; }
uint64_t gm_surface_identity(const GmSurface *surface) { return surface ? surface->identity : 0; }

// Clip a nonnegative ray interval against one slab. The direction fixes the
// entering face. An origin inside the slab already satisfies its near limit.
static inline int clip_axis(double low, double high, double origin, double direction,
    double *minimum, double *maximum) {
    if (direction == 0) return origin >= low && origin <= high;
    double near, far;
    if (direction > 0) { near = low - origin; far = high - origin; }
    else { near = origin - high; far = origin - low; direction = -direction; }
    if (far < 0) return 0;
    if (near > 0) {
        double entry = near / direction;
        if (entry > *maximum) return 0;
        if (entry > *minimum) *minimum = entry;
    }
    double exit = far / direction;
    if (exit < *minimum) return 0;
    if (exit < *maximum) *maximum = exit;
    return 1;
}

static double box_distance(const LocalBox *node, const double *origin, const double *direction,
                           double minimum, double maximum, double tolerance) {
    if (observing) statistics[28] += 1;
    for (int axis = 0; axis < 3; ++axis)
        if (!clip_axis(node->minimum[axis] - tolerance, node->maximum[axis] + tolerance,
            origin[axis], direction[axis], &minimum, &maximum)) return DBL_MAX;
    return minimum;
}

#ifdef __wasm_simd128__
static inline DoublePair load_float_pair(const float *values) {
    return (DoublePair)wasm_f64x2_promote_low_f32x4(wasm_v128_load64_zero(values));
}

// Callers pass either a patch pair (float bounds plus tolerance) or an upper
// pair (world-space doubles). Inlining specializes the loads for each tree.
static inline DoublePair sibling_distances(const SurfaceNode *local, const SurfaceUpper *upper,
    const double *origin, const double *ray, double minimum, double maximum, double tolerance) {
#ifdef GM_SURFACE_TRACE_SLAB
    GM_SURFACE_TRACE_SLAB();
#endif
    DoublePair entry = {minimum, minimum}, exit = {maximum, maximum}, miss = {DBL_MAX, DBL_MAX};
    v128_t valid = wasm_i64x2_splat(-1);
    for (int axis = 0; axis < 3; ++axis) {
        DoublePair low, high;
        if (local) {
            low = load_float_pair(local[0].bounds.lanes[axis]) - tolerance;
            high = load_float_pair(local[1].bounds.lanes[axis]) + tolerance;
        } else {
            low = (DoublePair)wasm_v128_load(upper[0].bounds.lanes[axis]);
            high = (DoublePair)wasm_v128_load(upper[1].bounds.lanes[axis]);
        }
        double direction = ray[axis], start = origin[axis];
        if (direction == 0) valid &= (v128_t)((low <= start) & (high >= start));
        else {
            DoublePair near = direction > 0 ? low - start : start - high;
            DoublePair far = direction > 0 ? high - start : start - low;
            double magnitude = fabs(direction);
            entry = (DoublePair)wasm_f64x2_pmax((v128_t)entry, (v128_t)(near / magnitude));
            exit = (DoublePair)wasm_f64x2_pmin((v128_t)exit, (v128_t)(far / magnitude));
            valid &= (v128_t)((far >= 0.0) & (entry <= exit));
        }
        if (!wasm_v128_any_true(valid)) return miss;
    }
    return (DoublePair)wasm_v128_bitselect((v128_t)entry, (v128_t)miss, valid);
}
#else
static double local_child_distance(const SurfaceNode *pair, uint32_t lane, const double *origin,
    const double *ray, double minimum, double maximum, double tolerance) {
    for (int axis = 0; axis < 3; ++axis)
        if (!clip_axis(pair[0].bounds.lanes[axis][lane] - tolerance, pair[1].bounds.lanes[axis][lane] + tolerance,
            origin[axis], ray[axis], &minimum, &maximum)) return DBL_MAX;
    return minimum;
}

static double upper_child_distance(const SurfaceUpper *pair, uint32_t lane, const double *origin,
    const double *ray, double minimum, double maximum) {
    for (int axis = 0; axis < 3; ++axis)
        if (!clip_axis(pair[0].bounds.lanes[axis][lane], pair[1].bounds.lanes[axis][lane],
            origin[axis], ray[axis], &minimum, &maximum)) return DBL_MAX;
    return minimum;
}

#endif

static void cross(const double *a, const double *b, double *out) {
    out[0] = a[1] * b[2] - a[2] * b[1];
    out[1] = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
}

static inline double intersection_distance(const double *a, const double *b, const double *delta,
    const double *direction, double margin, double minimum, double maximum) {
    double p[3], q[3];
    cross(direction, b, p);
    double determinant = gm_dot(a, p);
    if (determinant == 0) return DBL_MAX;
    if (margin < 0) return DBL_MAX;
    double u = gm_dot(delta, p) / determinant;
    if (u < -margin || u > 1 + margin) return DBL_MAX;
    cross(delta, a, q);
    double v = gm_dot(direction, q) / determinant;
    if (v < -margin || u + v > 1 + margin) return DBL_MAX;
    double distance = gm_dot(b, q) / determinant;
    return distance >= minimum && distance <= maximum ? distance : DBL_MAX;
}

static double triangle_distance(const SurfacePatch *patch, uint32_t triangle, const double *origin,
                                const double *direction, double minimum, double maximum) {
    if (observing) statistics[3] += 1;
    const GmMesh *mesh = patch->mesh;
    const uint32_t *index = mesh->indices + triangle * 3;
#ifdef GM_SURFACE_TRACE_INDICES
    GM_SURFACE_TRACE_INDICES(index);
#endif
    double a[3], b[3], delta[3];
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const float *values = mesh->vertices + axis * mesh->count;
        a[axis] = (double)values[index[1]] - values[index[0]];
        b[axis] = (double)values[index[2]] - values[index[0]];
        delta[axis] = origin[axis] - values[index[0]];
    }
    return intersection_distance(a, b, delta, direction, patch->margins[triangle], minimum, maximum);
}

#ifdef __wasm_simd128__
// Each lane is one complete triangle. Keep dot products left-associated and
// promote the original vertices before subtracting, as in triangle_distance.
static inline DoublePair leaf_distances(const float *pair, const double *origin, const double *ray,
    DoublePair margin, double minimum, double maximum) {
#ifdef GM_SURFACE_TRACE_PAIR
    GM_SURFACE_TRACE_PAIR();
#endif
    DoublePair x = load_float_pair(pair), y = load_float_pair(pair + 2), z = load_float_pair(pair + 4);
    DoublePair ax = load_float_pair(pair + 6) - x, ay = load_float_pair(pair + 8) - y, az = load_float_pair(pair + 10) - z;
    DoublePair bx = load_float_pair(pair + 12) - x, by = load_float_pair(pair + 14) - y, bz = load_float_pair(pair + 16) - z;
    DoublePair px = ray[1] * bz - ray[2] * by, py = ray[2] * bx - ray[0] * bz, pz = ray[0] * by - ray[1] * bx;
    DoublePair determinant = ax * px + ay * py + az * pz;
    DoublePair dx = origin[0] - x, dy = origin[1] - y, dz = origin[2] - z;
    DoublePair u = (dx * px + dy * py + dz * pz) / determinant;
    v128_t rejected = (v128_t)((determinant == 0.0) | (margin < 0.0) | (u < -margin) | (u > 1.0 + margin));
    DoublePair miss = {DBL_MAX, DBL_MAX};
    if (wasm_i64x2_all_true(rejected)) return miss;
    DoublePair qx = dy * az - dz * ay, qy = dz * ax - dx * az, qz = dx * ay - dy * ax;
    DoublePair v = (ray[0] * qx + ray[1] * qy + ray[2] * qz) / determinant;
    rejected |= (v128_t)((v < -margin) | (u + v > 1.0 + margin));
    DoublePair distance = (bx * qx + by * qy + bz * qz) / determinant;
    v128_t valid = ~rejected & (v128_t)((distance >= minimum) & (distance <= maximum));
    return (DoublePair)wasm_v128_bitselect((v128_t)distance, (v128_t)miss, valid);
}
#else
static double leaf_distance(const SurfacePatch *patch, uint32_t triangle, const float *pair,
    uint32_t lane, const double *origin, const double *direction, double minimum, double maximum) {
    if (observing) statistics[3] += 1;
    double a[3], b[3], delta[3];
    for (uint32_t axis = 0; axis < 3; ++axis) {
        uint32_t component = 2 * axis + lane;
        double v0 = pair[component];
        a[axis] = (double)pair[6 + component] - v0;
        b[axis] = (double)pair[12 + component] - v0;
        delta[axis] = origin[axis] - v0;
    }
    return intersection_distance(a, b, delta, direction, patch->margins[triangle], minimum, maximum);
}
#endif

static double search_node(const SurfacePatch *patch, uint32_t index, const double *origin,
                          const double *direction, double minimum, double maximum,
                          uint32_t skip_triangle, uint32_t *hit_triangle) {
    if (observing) statistics[2] += 1;
    const SurfaceNode *node = patch->nodes + index;
    double closest = DBL_MAX;
    if (node->count) {
        uint32_t i = node->first, end = i + node->count;
        if (patch->leaf_vertices) for (; i + 1 < end; i += 2) {
            const float *pair = patch->leaf_vertices + 9 * i;
#ifdef __wasm_simd128__
            uint32_t first = patch->triangles[i], second = patch->triangles[i + 1];
            DoublePair margin = {patch->margins[first], patch->margins[second]};
            DoublePair hits = leaf_distances(pair, origin, direction, margin, minimum, maximum);
            if (observing) statistics[3] += (first != skip_triangle) + (second != skip_triangle);
            if (first != skip_triangle && hits[0] < closest) {
                closest = hits[0]; maximum = closest; *hit_triangle = first;
            }
            if (second != skip_triangle && hits[1] < closest) {
                closest = hits[1]; maximum = closest; *hit_triangle = second;
            }
#else
            for (uint32_t lane = 0; lane < 2; ++lane) {
                uint32_t triangle = patch->triangles[i + lane];
                if (triangle == skip_triangle) continue;
                double hit = leaf_distance(patch, triangle, pair, lane, origin, direction, minimum, maximum);
                if (hit < closest) { closest = hit; maximum = hit; *hit_triangle = triangle; }
            }
#endif
        }
        for (; i < end; ++i) {
            uint32_t triangle = patch->triangles[i];
            if (triangle == skip_triangle) continue;
            double hit = triangle_distance(patch, triangle, origin, direction, minimum, maximum);
            if (hit < closest) { closest = hit; maximum = hit; *hit_triangle = triangle; }
        }
        return closest;
    }
    uint32_t first = node->first, second = first + 1;
#ifdef GM_SURFACE_TRACE_BOUNDS
    GM_SURFACE_TRACE_BOUNDS(&patch->nodes[first].bounds, &patch->nodes[second].bounds, sizeof(LocalBox),
        &patch->nodes[first].bounds.lanes[0][0], &patch->nodes[first].bounds.lanes[0][1]);
#endif
    if (observing) statistics[28] += 2;
#ifdef __wasm_simd128__
    DoublePair entries = sibling_distances(patch->nodes + first, NULL, origin, direction, minimum, maximum, patch->tolerance);
    double near = entries[0], far = entries[1];
#else
    double near = local_child_distance(patch->nodes + first, 0, origin, direction, minimum, maximum, patch->tolerance);
    double far = local_child_distance(patch->nodes + first, 1, origin, direction, minimum, maximum, patch->tolerance);
#endif
    if (far < near) {
        first = second; second = node->first;
        double swap = near; near = far; far = swap;
    }
    if (near == DBL_MAX) return DBL_MAX;
    // Most radial rays enter only one sibling. Descend without saving a
    // continuation for a branch whose two bounds we have already tested.
    if (far == DBL_MAX)
        return search_node(patch, first, origin, direction, minimum, maximum, skip_triangle, hit_triangle);
    closest = search_node(patch, first, origin, direction, minimum, maximum, skip_triangle, hit_triangle);
    if (closest < maximum) maximum = closest;
    // Only the far limit can shrink after the near child. Its sibling's
    // original entry still bounds every possible hit, including ties.
    if (far > maximum) return closest;
    return fmin(closest, search_node(patch, second, origin, direction, minimum, maximum, skip_triangle, hit_triangle));
}

static double world_box_distance(const SurfaceBox *box, const double *origin, const double *direction,
    double minimum, double maximum) {
    for (int axis = 0; axis < 3; ++axis)
        if (!clip_axis(box->minimum[axis], box->maximum[axis], origin[axis], direction[axis],
            &minimum, &maximum)) return DBL_MAX;
    return minimum;
}

static void search_upper(const GmSurface *surface, uint32_t index, const double *origin, const double *ray,
    double minimum, double maximum, const SurfacePatch *skip_patch, uint32_t skip_triangle,
    double *closest, uint32_t *hit_patch, uint32_t *hit_triangle) {
    if (observing) statistics[10] += 1;
    const SurfaceUpper *node = surface->upper + index;
    if (node->patch_index != UINT32_MAX) {
        uint32_t i = node->patch_index;
        if (observing) statistics[1] += 1;
        const SurfacePatch *patch = surface->patches[i];
        double local[3];
        for (int axis = 0; axis < 3; ++axis) local[axis] = origin[axis] - patch->mesh->origin[axis];
        uint32_t triangle = 0;
        double root = box_distance(&patch->nodes[0].bounds.root, local, ray, minimum, maximum, patch->tolerance);
        if (root == DBL_MAX) return;
        double distance = search_node(patch, 0, local, ray, minimum, maximum,
            patch == skip_patch ? skip_triangle : UINT32_MAX, &triangle);
        if (distance != DBL_MAX && (distance < *closest || (distance == *closest && i < *hit_patch))) {
            *closest = distance; *hit_patch = i; *hit_triangle = triangle;
        }
        return;
    }
    uint32_t first = node->left, second = first + 1;
#ifdef GM_SURFACE_TRACE_BOUNDS
    GM_SURFACE_TRACE_BOUNDS(&surface->upper[first].bounds, &surface->upper[second].bounds, sizeof(SurfaceBox),
        &surface->upper[first].bounds.lanes[0][0], &surface->upper[first].bounds.lanes[0][1]);
#endif
    if (observing) statistics[28] += 2;
#ifdef __wasm_simd128__
    DoublePair entries = sibling_distances(NULL, surface->upper + first, origin, ray, minimum, maximum, 0);
    double near = entries[0], far = entries[1];
#else
    double near = upper_child_distance(surface->upper + first, 0, origin, ray, minimum, maximum);
    double far = upper_child_distance(surface->upper + first, 1, origin, ray, minimum, maximum);
#endif
    if (far < near) {
        first = second; second = node->left;
        double swap = near; near = far; far = swap;
    }
    if (near == DBL_MAX) return;
    if (far == DBL_MAX) {
        search_upper(surface, first, origin, ray, minimum, maximum, skip_patch, skip_triangle,
            closest, hit_patch, hit_triangle);
        return;
    }
    search_upper(surface, first, origin, ray, minimum, maximum, skip_patch, skip_triangle,
        closest, hit_patch, hit_triangle);
    if (*closest < maximum) maximum = *closest;
    if (far > maximum) return;
    search_upper(surface, second, origin, ray, minimum, maximum, skip_patch, skip_triangle,
        closest, hit_patch, hit_triangle);
}

static double find_hit(const GmSurface *surface, const double *origin, const double *ray,
    double minimum, double maximum, const SurfacePatch *skip_patch, uint32_t skip_triangle,
    uint32_t *hit_patch, uint32_t *hit_triangle) {
    if (observing) statistics[0] += 1;
    double closest = DBL_MAX;
    if (surface->count) {
        if (observing) statistics[28] += 1;
        double entry = world_box_distance(&surface->upper[0].bounds.root, origin, ray, minimum, maximum);
        if (entry != DBL_MAX) search_upper(surface, 0, origin, ray, minimum, maximum, skip_patch, skip_triangle,
            &closest, hit_patch, hit_triangle);
    }
    return closest;
}

static void write_hit(const double *origin, const double *ray, double closest, double *output) {
    for (int axis = 0; axis < 3; ++axis) output[axis] = origin[axis] + ray[axis] * closest;
    output[3] = closest;
    output[4] = hypot(hypot(output[0], output[1]), output[2]) - GM_RADIUS;
    output[5] = atan2(output[1], output[0]) / GM_RAD;
    output[6] = atan2(output[2], hypot(output[0], output[1])) / GM_RAD;
}

int gm_surface_intersect(const GmSurface *surface, const double *origin, const double *direction,
    double minimum, double maximum, double *output) {
    if (!surface || !surface->count || !origin || !direction || !output ||
        !isfinite(minimum) || !isfinite(maximum) || minimum < 0 || maximum < minimum) return 0;
    for (int axis = 0; axis < 3; ++axis)
        if (!isfinite(origin[axis]) || !isfinite(direction[axis])) return 0;
    double length = hypot(hypot(direction[0], direction[1]), direction[2]);
    if (!isfinite(length) || length == 0) return 0;
    double ray[3] = {direction[0] / length, direction[1] / length, direction[2] / length};
    uint32_t patch = 0, triangle = 0;
    double closest = find_hit(surface, origin, ray, minimum, maximum, NULL, UINT32_MAX, &patch, &triangle);
    if (closest == DBL_MAX) return 0;
    write_hit(origin, ray, closest, output);
    return 1;
}

const double *gm_surface_raycast(GmSurface *surface, const double *origin, const double *direction,
    double minimum, double maximum) {
    return surface && gm_surface_intersect(surface, origin, direction, minimum, maximum, surface->result)
        ? surface->result : NULL;
}

const double *gm_surface_sample(GmSurface *surface, double longitude, double latitude) {
    if (!surface || !isfinite(longitude) || !isfinite(latitude) || fabs(latitude) > 90) return NULL;
    double normal[3], origin[3], direction[3];
    if (observing) statistics[12] += 1;
    gm_normal(longitude, latitude, normal);
    double radius = surface->info[4] + fmax(1, surface->info[4] * 1e-6);
    for (int axis = 0; axis < 3; ++axis) { origin[axis] = normal[axis] * radius; direction[axis] = -normal[axis]; }
    return gm_surface_raycast(surface, origin, direction, 0, radius);
}

static void increment(uint32_t *value) { if (*value < UINT32_MAX) ++*value; }

// Count only identity comparisons for a caller's retained radial anchor.
// Replacement membership checks and upper-tree traversal are excluded.
static int retained_identity_matches(const SurfacePatch *patch, uint64_t identity) {
    if (observing) statistics[26] += 1;
    return patch->identity == identity;
}

// Callers admit only the current or immediately preceding generation. A saved
// index is merely a hint: always validate its identity, then fall back to search
// if it is corrupt or refers to a removed patch. Same-generation hints use their
// current index without remapping.
static uint32_t retained_patch_index(const GmSurface *surface, const GmSurfaceLocation *cache) {
    uint32_t index = cache->patch_index;
    if (cache->generation != surface->generation)
        index = index < surface->previous_count ? surface->retained_indices[index] : UINT32_MAX;
    if (index < surface->count && retained_identity_matches(surface->patches[index], cache->patch_id))
        return index;
    for (index = 0; index < surface->count; ++index)
        if (retained_identity_matches(surface->patches[index], cache->patch_id)) return index;
    return UINT32_MAX;
}

static int changed_group_hit(const GmSurface *surface, uint32_t group, uint32_t first, uint32_t end,
    const double *origin, const double *direction, double maximum) {
    if (group) {
        if (observing) statistics[27] += 1;
        if (world_box_distance(surface->changed_groups + group, origin, direction, 0, maximum) == DBL_MAX) return 0;
        if (end - first == 1) return 1;
        if (end - first > GM_CHANGE_LEAF && group * 2 < GM_CHANGE_GROUPS) {
            uint32_t split = surface->changed_splits[group];
            return changed_group_hit(surface, group * 2, first, split, origin, direction, maximum) ||
                changed_group_hit(surface, group * 2 + 1, split, end, origin, direction, maximum);
        }
    }
    for (uint32_t i = first; i < end; ++i) {
        if (observing) statistics[27] += 1;
        if (world_box_distance(surface->changed + i, origin, direction, 0, maximum) != DBL_MAX) return 1;
    }
    return 0;
}

static int changed_ray(const GmSurface *surface, const double *origin, const double *direction, double maximum) {
    return changed_group_hit(surface, surface->changed_count > GM_CHANGE_LEAF, 0, surface->changed_count,
        origin, direction, maximum);
}

int gm_surface_location_refresh(const GmSurface *surface, GmSurfaceLocation *cache) {
    if (!surface || !cache || cache->surface_id != surface->identity) return 1;
    if (cache->generation == surface->generation) return 0;
    if (cache->generation >= surface->generation || surface->generation - cache->generation != 1) return 1;
    uint32_t patch_index = cache->patch_index;
    if (cache->hit) {
        patch_index = retained_patch_index(surface, cache);
        if (patch_index == UINT32_MAX) return 1;
        if (cache->triangle >= surface->patches[patch_index]->triangle_count) return 1;
    }
    double origin[3], direction[3];
    double radius = surface->info[4] + fmax(1, surface->info[4] * 1e-6);
    for (int axis = 0; axis < 3; ++axis) {
        origin[axis] = cache->normal[axis] * radius;
        direction[axis] = -cache->normal[axis] / cache->normal_length;
    }
    if (changed_ray(surface, origin, direction, radius)) return 1;
    cache->generation = surface->generation; cache->patch_index = patch_index;
    if (cache->hit) {
        // An unrelated taller patch can change the radial ray origin without
        // changing the retained world anchor or its height.
        double delta[3];
        for (int axis = 0; axis < 3; ++axis) delta[axis] = cache->result[axis] - origin[axis];
        cache->result[3] = gm_dot(delta, direction);
    }
    return 0;
}

const double *gm_surface_sample_cached(GmSurface *surface, double longitude, double latitude,
    GmSurfaceLocation *cache) {
    if (!cache) return gm_surface_sample(surface, longitude, latitude);
    if (!surface || !isfinite(longitude) || !isfinite(latitude) || fabs(latitude) > 90) return NULL;
    if (cache->longitude == longitude && cache->latitude == latitude &&
        !gm_surface_location_refresh(surface, cache)) {
        increment(&cache->reuses);
        if (observing) statistics[4] += 1;
        return cache->hit ? cache->result : NULL;
    }
    double normal[3], origin[3], direction[3];
    if (observing) statistics[12] += 1;
    gm_normal(longitude, latitude, normal);
    double radius = surface->info[4] + fmax(1, surface->info[4] * 1e-6);
    double length = hypot(hypot(normal[0], normal[1]), normal[2]);
    for (int axis = 0; axis < 3; ++axis) {
        origin[axis] = normal[axis] * radius; direction[axis] = -normal[axis] / length;
    }
    int valid = cache->surface_id == surface->identity &&
        (cache->generation == surface->generation ||
        (cache->generation < surface->generation && surface->generation - cache->generation == 1 &&
         !changed_ray(surface, origin, direction, radius)));
    uint32_t patch_index = cache->patch_index;
    const SurfacePatch *patch = NULL;
    if (valid && cache->hit) {
        patch_index = retained_patch_index(surface, cache);
        if (patch_index != UINT32_MAX) patch = surface->patches[patch_index];
        valid = patch && cache->triangle < patch->triangle_count;
    }
    uint32_t triangle = 0;
    double distance = DBL_MAX;
    if (valid && patch) {
        double local[3];
        for (int axis = 0; axis < 3; ++axis) local[axis] = origin[axis] - patch->mesh->origin[axis];
        distance = triangle_distance(patch, cache->triangle, local, direction, 0, radius);
        if (distance != DBL_MAX) {
            // Overlap is legal even within one mesh. Reusing a moving candidate
            // still checks every potentially closer triangle through the BVH.
            increment(&cache->competitor_queries);
            if (observing) statistics[6] += 1;
            uint32_t competitor_patch = 0, competitor_triangle = 0;
            double competitor = find_hit(surface, origin, direction, 0, distance, patch, cache->triangle,
                &competitor_patch, &competitor_triangle);
            if (competitor < distance) {
                distance = competitor; patch_index = competitor_patch; triangle = competitor_triangle;
                increment(&cache->searches);
            } else {
                triangle = cache->triangle; increment(&cache->triangle_reuses);
                if (observing) statistics[5] += 1;
            }
        }
    }
    if (distance == DBL_MAX) {
        increment(&cache->searches);
        distance = find_hit(surface, origin, direction, 0, radius, NULL, UINT32_MAX, &patch_index, &triangle);
    }
    cache->surface_id = surface->identity; cache->generation = surface->generation;
    cache->longitude = longitude; cache->latitude = latitude;
    memcpy(cache->normal, normal, sizeof(normal)); cache->normal_length = length;
    cache->hit = distance != DBL_MAX;
    cache->patch_id = cache->hit ? surface->patches[patch_index]->identity : 0;
    cache->patch_index = patch_index; cache->triangle = triangle;
    if (!cache->hit) return NULL;
    write_hit(origin, direction, distance, cache->result);
    return cache->result;
}

uint32_t gm_surface_location_size(void) { return sizeof(GmSurfaceLocation); }

void gm_surface_location_info(const GmSurfaceLocation *cache, double *output) {
    if (!cache || !output) return;
    output[0] = cache->hit; output[1] = cache->searches; output[2] = cache->reuses;
    output[3] = cache->triangle_reuses; output[4] = cache->competitor_queries;
}
