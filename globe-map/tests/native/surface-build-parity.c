#include <assert.h>
#include <stdio.h>
#ifdef __wasm_simd128__
static unsigned pair_tests, slab_tests;
#define GM_SURFACE_TRACE_SLAB() (++slab_tests)
#define GM_SURFACE_TRACE_PAIR() (++pair_tests)
#endif
#include "../../native/surface.c"

#ifndef GM_PARITY_VARIANT
#error "Set GM_PARITY_VARIANT to the actual host, scalar, or simd configuration."
#endif
#ifdef NDEBUG
#error "This test-only executable requires active C assertions."
#endif

// Private production definitions are included once; no production export or
// hand-copied structure layout is introduced by this executable.
static GmMesh *irregular_mesh(uint32_t mode) {
    uint32_t triangles = 17, vertices = triangles * 3;
    GmMesh *m = calloc(1, sizeof(GmMesh)); assert(m);
    m->count = vertices; m->index_count = vertices; m->references = 1;
    m->origin[0] = GM_RADIUS + 100;
    m->vertices = calloc((size_t)vertices * 8, sizeof(float));
    m->indices = malloc((size_t)vertices * sizeof(uint32_t)); assert(m->vertices && m->indices);
    for (uint32_t i = 0; i < triangles; ++i) for (uint32_t c = 0; c < 3; ++c) {
        uint32_t v = i * 3 + c; m->indices[v] = v;
        m->vertices[v] = mode == 1 ? ((i + c) % 2 ? -0.0f : 0.0f) :
            mode == 3 ? -0.0f : mode == 4 ? 0.0f :
            mode == 5 ? (i % 2 ? -0.0f : 0.0f) : -(float)(i % 3);
        m->vertices[vertices + v] = (c == 0 ? -10.0f : c == 1 ? 10.0f : 0.0f) + (float)(i % 5) - 2;
        m->vertices[2 * vertices + v] = (c == 2 ? 10.0f : -10.0f) + (float)(i % 7) - 3;
    }
    if (mode == 2) { m->vertices[vertices + 48] = FLT_MAX / 32; m->vertices[2 * vertices + 49] = -FLT_MAX / 32; }
    return m;
}


// Exact predecessor triangle function, with recorder writes removed only.
// This is a test reference; no production query helper computes expected values.
static double reference_triangle_distance(const GmMesh *mesh, uint32_t triangle, const double *origin,
                                const double *direction, double minimum, double maximum, double tolerance) {
    const uint32_t *index = mesh->indices + triangle * 3;
    double a[3], b[3], delta[3], p[3], q[3];
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const float *values = mesh->vertices + axis * mesh->count;
        a[axis] = (double)values[index[1]] - values[index[0]];
        b[axis] = (double)values[index[2]] - values[index[0]];
        delta[axis] = origin[axis] - values[index[0]];
    }
    cross(direction, b, p);
    double determinant = gm_dot(a, p);
    if (determinant == 0) return DBL_MAX;
    double normal[3], opposite[3];
    cross(a, b, normal);
    for (int axis = 0; axis < 3; ++axis) opposite[axis] = b[axis] - a[axis];
    double area = sqrt(gm_dot(normal, normal));
    if (area == 0) return DBL_MAX;
    double edge = sqrt(fmax(gm_dot(a, a), fmax(gm_dot(b, b), gm_dot(opposite, opposite))));
    double margin = tolerance * edge / area + 32 * DBL_EPSILON;
    double u = gm_dot(delta, p) / determinant;
    if (u < -margin || u > 1 + margin) return DBL_MAX;
    cross(delta, a, q);
    double v = gm_dot(direction, q) / determinant;
    if (v < -margin || u + v > 1 + margin) return DBL_MAX;
    double distance = gm_dot(b, q) / determinant;
    return distance >= minimum && distance <= maximum ? distance : DBL_MAX;
}

static double reference_margin(const SurfacePatch *patch, uint32_t triangle) {
    const GmMesh *mesh = patch->mesh;
    const uint32_t *index = mesh->indices + triangle * 3;
    double a[3], b[3], normal[3], opposite[3];
    for (uint32_t axis = 0; axis < 3; ++axis) {
        const float *values = mesh->vertices + axis * mesh->count;
        a[axis] = (double)values[index[1]] - values[index[0]];
        b[axis] = (double)values[index[2]] - values[index[0]];
    }
    cross(a, b, normal);
    for (int axis = 0; axis < 3; ++axis) opposite[axis] = b[axis] - a[axis];
    double area = sqrt(gm_dot(normal, normal));
    if (area == 0) return -1;
    double edge = sqrt(fmax(gm_dot(a, a), fmax(gm_dot(b, b), gm_dot(opposite, opposite))));
    double tolerance = patch->tolerance;
    return tolerance * edge / area + 32 * DBL_EPSILON;
}

static uint32_t compare_query_cases(const SurfacePatch *patch, int regular_fixture) {
    uint32_t cases = 0;
    for (uint32_t triangle = 0; triangle < patch->triangle_count; ++triangle) {
        double expected_margin = reference_margin(patch, triangle);
        assert(!memcmp(patch->margins + triangle, &expected_margin, sizeof(double)));
        const GmMesh *mesh = patch->mesh;
        const uint32_t *index = mesh->indices + triangle * 3;
        double center[3], vertex[3], edge[3];
        for (uint32_t axis = 0; axis < 3; ++axis) {
            const float *values = mesh->vertices + axis * mesh->count;
            vertex[axis] = values[index[0]];
            center[axis] = .2 * values[index[0]] + .3 * values[index[1]] + .5 * values[index[2]];
            edge[axis] = ((double)values[index[0]] + values[index[1]]) * .5;
        }
        // All fixture triangles lie in constant-local-x planes. Front/back,
        // a vertex, an edge, an offset ray, parallel and grazing are separate rays.
        double origins[7][3] = {{center[0]+10,center[1],center[2]},
            {center[0]-10,center[1],center[2]}, {vertex[0]+10,vertex[1],vertex[2]},
            {edge[0]+10,edge[1],edge[2]}, {center[0]+10,center[1]+100,center[2]+100},
            {center[0],center[1],center[2]}, {center[0]+1e-12,center[1],center[2]}};
        double directions[7][3] = {{-1,0,0},{1,0,0},{-1,0,0},{-1,0,0},
            {-1,0,0},{0,1,0},{-1e-12,1,0}};
        for (uint32_t ray = 0; ray < 7; ++ray) {
            double expected = reference_triangle_distance(mesh, triangle, origins[ray], directions[ray], 0, 2000, patch->tolerance);
            double actual = triangle_distance(patch, triangle, origins[ray], directions[ray], 0, 2000);
            assert(!memcmp(&actual, &expected, sizeof(double))); ++cases;
            if (ray == 5) assert(expected == DBL_MAX);
            if (regular_fixture && triangle == 0) {
                if (ray == 4 || ray == 5) assert(expected == DBL_MAX);
                else assert(expected != DBL_MAX && expected >= 0 && expected <= 2000);
            }
            if (expected != DBL_MAX) {
                double clipped_expected = reference_triangle_distance(mesh, triangle, origins[ray], directions[ray], expected, expected, patch->tolerance);
                double clipped_actual = triangle_distance(patch, triangle, origins[ray], directions[ray], expected, expected);
                assert(clipped_expected == expected);
                assert(!memcmp(&clipped_actual, &clipped_expected, sizeof(double))); ++cases;
                if (expected > 0) {
                    clipped_expected = reference_triangle_distance(mesh, triangle, origins[ray], directions[ray], 0, 0, patch->tolerance);
                    clipped_actual = triangle_distance(patch, triangle, origins[ray], directions[ray], 0, 0);
                    assert(clipped_expected == DBL_MAX && clipped_actual == DBL_MAX); ++cases;
                }
            }
        }
    }
    return cases;
}

// Evaluate leaves in isolation to check equal hits, pruning at an exact
// endpoint and skipping either lane (including the odd final triangle).
static void compare_leaf_hits(const SurfacePatch *patch) {
    for (uint32_t i = 0; i < patch->node_count; ++i) {
        const SurfaceNode *node = patch->nodes + i;
        if (!node->count) continue;
        for (uint32_t skip = 0; skip <= node->count; ++skip) {
            uint32_t omitted = skip == node->count ? UINT32_MAX : patch->triangles[node->first + skip];
            const double origin[3] = {10, 0, 0}, direction[3] = {-1, 0, 0};
            double limit = 2000;
            for (int pass = 0; pass < 2; ++pass) {
                uint32_t expected_id = UINT32_MAX, actual_id = UINT32_MAX;
                double expected = DBL_MAX;
                for (uint32_t j = node->first; j < node->first + node->count; ++j) {
                    uint32_t id = patch->triangles[j];
                    if (id == omitted) continue;
                    double hit = reference_triangle_distance(patch->mesh, id, origin, direction, 0, limit, patch->tolerance);
                    if (hit < expected) { expected = hit; expected_id = id; }
                }
                double actual = search_node(patch, i, origin, direction, 0, limit, omitted, &actual_id);
                assert(expected_id == actual_id && !memcmp(&actual, &expected, sizeof(double)));
                limit = expected;
            }
        }
    }
}

static void compare_fixture(uint32_t mode) {
    GmSurface *surface = gm_surface_create();
    GmMesh *mesh = irregular_mesh(mode);
    assert(surface);
    double before[24]; memcpy(before, gm_surface_observe(1), sizeof(before));
    assert(gm_surface_replace(surface, &mesh, 1));
    const double *after = gm_surface_observe(1);
    double candidate[8];
    for (uint32_t i = 0; i < 8; ++i) candidate[i] = after[16 + i] - before[16 + i];
    int fallback = mode == 1 || mode == 5;
    assert(candidate[3] == fallback && candidate[4] == !fallback);
    assert(candidate[5] == 0 && candidate[6] > 0 && candidate[7] == fallback);
    SurfacePatch *patch = surface->patches[0];
    SurfacePatch reference = {0};
    reference.mesh = mesh; reference.triangle_count = patch->triangle_count;
    size_t order_bytes = (size_t)reference.triangle_count * sizeof(uint32_t);
    // A binary tree with T leaves has at most 2*T-1 nodes. This small test
    // allocation does not depend on the optimized builder's capacity formula.
    reference.nodes = calloc((size_t)reference.triangle_count * 2 - 1, sizeof(SurfaceNode));
    reference.triangles = malloc(order_bytes);
    assert(reference.nodes && reference.triangles);
    for (uint32_t i = 0; i < reference.triangle_count; ++i) reference.triangles[i] = i;
    // Original uncached implementation, with no cached function imported or called.
    // Observe its source work in a separate window after saving candidate work;
    // reference work is never reported as work of the public replacement.
    double reference_before[3];
    memcpy(reference_before, gm_surface_observe(1) + 16, sizeof(reference_before));
    reference.node_count = 1;
    build_node(&reference, 0, 0, reference.triangle_count);
    const double *reference_after = gm_surface_observe(1) + 16;
    double reference_work[3];
    for (uint32_t i = 0; i < 3; ++i) reference_work[i] = reference_after[i] - reference_before[i];
    assert(candidate[0] == 17 + (fallback ? reference_work[0] : 0));
    assert(candidate[1] == 51 + (fallback ? reference_work[1] : 0));
    assert(candidate[2] == 153 + (fallback ? reference_work[2] : 0));
    assert(reference.node_count == patch->node_count);
    assert(!memcmp(reference.triangles, patch->triangles, order_bytes));
    for (uint32_t i = 0; i < patch->node_count; ++i) {
        const SurfaceNode *actual = patch->nodes + i, *expected = reference.nodes + i;
        assert(!memcmp(&actual->bounds, &expected->bounds, sizeof(actual->bounds)));
        assert(actual->first == expected->first && actual->count == expected->count);
    }
    double extent = 0;
    for (int axis = 0; axis < 3; ++axis)
        extent = fmax(extent, fmax(fabs(reference.nodes[0].bounds.root.minimum[axis]), fabs(reference.nodes[0].bounds.root.maximum[axis])));
    reference.tolerance = 2 * FLT_EPSILON * extent + 16 * DBL_EPSILON * GM_RADIUS;
    assert(!memcmp(&reference.tolerance, &patch->tolerance, sizeof(double)));
    double origin[3] = {GM_RADIUS + 1000, 0, 0}, direction[3] = {-1, 0, 0};
    const double *hit = gm_surface_raycast(surface, origin, direction, 0, 2000);
    assert(hit);
    double expected_hit[7]; memcpy(expected_hit, hit, sizeof(expected_hit));
    SurfacePatch saved = *patch;
    // Only the private acceleration arrays are temporarily substituted in this
    // test. Mesh contents remain immutable while registered with the surface.
    patch->nodes = reference.nodes; patch->triangles = reference.triangles;
    patch->tolerance = reference.tolerance;
    hit = gm_surface_raycast(surface, origin, direction, 0, 2000);
    assert(hit && !memcmp(expected_hit, hit, sizeof(expected_hit)));
    *patch = saved;
    double query_before = statistics[24];
    uint32_t query_cases = compare_query_cases(patch, mode == 0);
    compare_leaf_hits(patch);
    assert(query_cases >= patch->triangle_count * 7 && statistics[24] == query_before);
    // Check the public nearest distance against the old per-triangle calculation.
    double local_origin[3];
    for (int axis = 0; axis < 3; ++axis) local_origin[axis] = origin[axis] - mesh->origin[axis];
    double reference_closest = DBL_MAX;
    for (uint32_t triangle = 0; triangle < patch->triangle_count; ++triangle) {
        double distance = reference_triangle_distance(mesh, triangle, local_origin, direction, 0, 2000, patch->tolerance);
        if (distance < reference_closest) reference_closest = distance;
    }
    assert(!memcmp(expected_hit + 3, &reference_closest, sizeof(double)));
    printf("%s{\"mode\":%u,\"triangles\":%u,\"nodes\":%u,\"builder\":\"%s\",\"scratchBytesRequested\":%.0f,\"strictEqual\":true,",
        mode ? "," : "", mode, patch->triangle_count, patch->node_count,
        fallback ? "signed-zero-fallback" : "cached", candidate[6]);
    printf("\"sourceWork\":[%.0f,%.0f,%.0f],\"uncachedBuilds\":%.0f,\"cachedBuilds\":%.0f,\"budgetFallbackBuilds\":%.0f,\"signedZeroFallbackBuilds\":%.0f,\"referenceSourceWork\":[%.0f,%.0f,%.0f],\"queryCases\":%u,\"marginEntries\":%u,\"queryStrictEqual\":true}",
        candidate[0], candidate[1], candidate[2], candidate[3], candidate[4], candidate[5], candidate[7],
        reference_work[0], reference_work[1], reference_work[2], query_cases, patch->triangle_count);
    free(reference.nodes); free(reference.triangles);
    gm_surface_destroy(surface); assert(mesh->references == 1); gm_mesh_destroy(mesh);
}

static void compare_tie(void) {
    GmSurface *surface = gm_surface_create();
    GmMesh *meshes[2] = {irregular_mesh(0), irregular_mesh(0)};
    assert(surface && gm_surface_replace(surface, meshes, 2));
    GmSurfaceLocation cached = {0};
    assert(gm_surface_sample_cached(surface, 0, 0, &cached) && cached.patch_index == 0);
    uint64_t identity = cached.patch_id;
    GmMesh *reverse[2] = {meshes[1], meshes[0]};
    assert(gm_surface_replace(surface, reverse, 2));
    assert(!gm_surface_location_refresh(surface, &cached));
    assert(cached.patch_id == identity && cached.patch_index == 1);
    GmSurfaceLocation fresh = {0};
    assert(gm_surface_sample_cached(surface, 0, 0, &fresh) && fresh.patch_index == 0);
    gm_surface_destroy(surface);
    assert(meshes[0]->references == 1 && meshes[1]->references == 1);
    gm_mesh_destroy(meshes[0]); gm_mesh_destroy(meshes[1]);
}

static void compare_degenerate(void) {
    GmSurface *surface = gm_surface_create(); GmMesh *mesh = irregular_mesh(0);
    for (uint32_t v = 0; v < mesh->count; ++v) {
        mesh->vertices[mesh->count + v] = (float)(v % 3);
        mesh->vertices[2 * mesh->count + v] = 0;
    }
    assert(surface && gm_surface_replace(surface, &mesh, 1));
    SurfacePatch *patch = surface->patches[0];
    for (uint32_t triangle = 0; triangle < patch->triangle_count; ++triangle) assert(patch->margins[triangle] == -1);
    assert(compare_query_cases(patch, 0) == patch->triangle_count * 7);
    // Collinearity rejects at determinant zero. It does not dynamically prove
    // the exceptional nonzero-determinant/computed-zero-area query branch.
    gm_surface_destroy(surface); assert(mesh->references == 1); gm_mesh_destroy(mesh);
}

static void compare_varied_margins(void) {
    GmSurface *surface = gm_surface_create(); GmMesh *mesh = irregular_mesh(0);
    for (uint32_t triangle = 0; triangle < 17; ++triangle)
        for (uint32_t corner = 0; corner < 3; ++corner) {
            uint32_t vertex = triangle * 3 + corner;
            mesh->vertices[mesh->count + vertex] =
                mesh->vertices[mesh->count + vertex] * (float)(triangle + 1) + (float)((17 - triangle) * 1000);
            mesh->vertices[2 * mesh->count + vertex] *= (float)(triangle + 1);
        }
    assert(surface && gm_surface_replace(surface, &mesh, 1));
    SurfacePatch *patch = surface->patches[0]; int reordered = 0, different = 0;
    for (uint32_t triangle = 0; triangle < 17; ++triangle) {
        reordered |= patch->triangles[triangle] != triangle;
        different |= patch->margins[triangle] != patch->margins[0];
    }
    assert(reordered && different);
    assert(compare_query_cases(patch, 0) >= 17 * 7);
    gm_surface_destroy(surface); assert(mesh->references == 1); gm_mesh_destroy(mesh);
}

static void compare_nonzero_determinant_zero_area(void) {
    // Root's executed baseline-v2 case2 reaches area-zero after a nonzero
    // determinant in host/scalar/SIMD. Keep runtime normalization, not folding.
    GmMesh mesh = {0}; float vertices[9] = {0,1,1,0,1,1,0,3,3};
    uint32_t indices[3] = {0,1,2};
    mesh.count = 3; mesh.index_count = 3; mesh.vertices = vertices;
    mesh.indices = indices; mesh.references = 1; mesh.origin[0] = GM_RADIUS;
    GmSurface *surface = gm_surface_create(); GmMesh *input = &mesh;
    double construction_before = gm_surface_observe(1)[25];
    assert(surface && gm_surface_replace(surface, &input, 1));
    assert(statistics[25] - construction_before == 1);
    SurfacePatch *patch = surface->patches[0]; assert(patch->margins[0] == -1);
    volatile double inputs[3] = {3,5,7}; double direction[3];
    for (uint32_t axis = 0; axis < 3; ++axis) direction[axis] = inputs[axis];
    double length = hypot(hypot(direction[0], direction[1]), direction[2]);
    double ray[3] = {direction[0]/length,direction[1]/length,direction[2]/length};
    double edge[3] = {1,1,3}, normal[3], cross_ray[3], local[3] = {0};
    cross(edge, edge, normal); assert(sqrt(gm_dot(normal, normal)) == 0);
    cross(ray, edge, cross_ray); double determinant = gm_dot(edge, cross_ray);
    assert(determinant == 0x1p-53);
    double expected = reference_triangle_distance(&mesh, 0, local, ray, 0, 10, patch->tolerance);
    double actual = triangle_distance(patch, 0, local, ray, 0, 10);
    assert(expected == DBL_MAX && actual == DBL_MAX);
    double triangles = statistics[3], query = statistics[24];
    assert(!gm_surface_raycast(surface, mesh.origin, direction, 0, 10));
    assert(statistics[3] - triangles == 1 && statistics[24] == query);
    gm_surface_destroy(surface); assert(mesh.references == 1);
}

static void compare_shared_edge(void) {
    GmMesh mesh = {0};
    float vertices[12] = {0,0,0,0, 0,10,0,10, 0,0,10,10};
    uint32_t indices[6] = {0,1,2, 1,3,2};
    mesh.count = 4; mesh.index_count = 6; mesh.vertices = vertices;
    mesh.indices = indices; mesh.references = 1; mesh.origin[0] = GM_RADIUS + 100;
    GmSurface *surface = gm_surface_create(); GmMesh *input = &mesh;
    assert(surface && gm_surface_replace(surface, &input, 1));
    SurfacePatch *patch = surface->patches[0];
    double local[3] = {10,5,5}, direction[3] = {-1,0,0};
    double expected[2];
    for (uint32_t triangle = 0; triangle < 2; ++triangle) {
        expected[triangle] = reference_triangle_distance(&mesh, triangle, local, direction, 0, 20, patch->tolerance);
        double actual = triangle_distance(patch, triangle, local, direction, 0, 20);
        assert(expected[triangle] == 10 && !memcmp(&actual, expected + triangle, sizeof(double)));
        double margin = reference_margin(patch, triangle);
        assert(!memcmp(&margin, patch->margins + triangle, sizeof(double)));
    }
    double origin[3] = {mesh.origin[0]+10,5,5};
    const double *hit = gm_surface_raycast(surface, origin, direction, 0, 20);
    assert(hit && hit[3] == expected[0] && hit[1] == 5 && hit[2] == 5);
    uint32_t hit_patch = UINT32_MAX, hit_triangle = UINT32_MAX;
    double nearest = find_hit(surface, origin, direction, 0, 20, NULL, UINT32_MAX, &hit_patch, &hit_triangle);
    // The old strict-less nearest reduction keeps original triangle0 on this leaf tie.
    assert(nearest == expected[0] && hit_patch == 0 && hit_triangle == 0);
    gm_surface_destroy(surface); assert(mesh.references == 1);
}

static void compare_oblique_planes(void) {
    GmSurface *surface = gm_surface_create(); GmMesh *mesh = irregular_mesh(0);
    const float x_offsets[3] = {.1234567f, .2345678f, -.8765432f};
    for (uint32_t triangle = 0; triangle < 17; ++triangle)
        for (uint32_t corner = 0; corner < 3; ++corner) {
            uint32_t vertex = triangle * 3 + corner;
            mesh->vertices[vertex] += x_offsets[corner] * (float)(triangle + 1);
            mesh->vertices[mesh->count + vertex] += (float)(triangle * 1000);
        }
    assert(surface && gm_surface_replace(surface, &mesh, 1));
    SurfacePatch *patch = surface->patches[0];
    double query_before = statistics[24];
    for (uint32_t triangle = 0; triangle < patch->triangle_count; ++triangle) {
        const uint32_t *index = mesh->indices + triangle * 3;
        double a[3], b[3], normal[3], center[3];
        for (uint32_t axis = 0; axis < 3; ++axis) {
            const float *values = mesh->vertices + axis * mesh->count;
            a[axis] = (double)values[index[1]] - values[index[0]];
            b[axis] = (double)values[index[2]] - values[index[0]];
            center[axis] = .25 * values[index[0]] + .25 * values[index[1]] + .5 * values[index[2]];
        }
        cross(a, b, normal);
        for (uint32_t axis = 0; axis < 3; ++axis) assert(normal[axis] != 0);
        double margin = reference_margin(patch, triangle);
        assert(!memcmp(&margin, patch->margins + triangle, sizeof(double)));
        // Both faces, with non-axis rays and all three normal components active.
        volatile double inputs[2][3] = {{-1,.17,-.21}, {1,-.29,.31}};
        double directions[2][3];
        for (uint32_t face = 0; face < 2; ++face)
            for (uint32_t axis = 0; axis < 3; ++axis) directions[face][axis] = inputs[face][axis];
        assert(gm_dot(normal, directions[0]) < 0 && gm_dot(normal, directions[1]) > 0);
        for (uint32_t face = 0; face < 2; ++face) {
            double origin[3], world[3], local[3], ray[3];
            for (uint32_t axis = 0; axis < 3; ++axis) origin[axis] = center[axis] - 10 * directions[face][axis];
            double expected = reference_triangle_distance(mesh, triangle, origin, directions[face], 0, 2000, patch->tolerance);
            double actual = triangle_distance(patch, triangle, origin, directions[face], 0, 2000);
            assert(expected != DBL_MAX && !memcmp(&actual, &expected, sizeof(double)));
            actual = triangle_distance(patch, triangle, origin, directions[face], expected, expected);
            assert(!memcmp(&actual, &expected, sizeof(double)));
            double length = hypot(hypot(directions[face][0], directions[face][1]), directions[face][2]);
            for (uint32_t axis = 0; axis < 3; ++axis) {
                world[axis] = mesh->origin[axis] + origin[axis];
                local[axis] = world[axis] - mesh->origin[axis];
                ray[axis] = directions[face][axis] / length;
            }
            double closest = DBL_MAX;
            for (uint32_t other = 0; other < patch->triangle_count; ++other) {
                double distance = reference_triangle_distance(mesh, other, local, ray, 0, 2000, patch->tolerance);
                if (distance < closest) closest = distance;
            }
            const double *hit = gm_surface_raycast(surface, world, directions[face], 0, 2000);
            assert(closest != DBL_MAX && hit && !memcmp(hit + 3, &closest, sizeof(double)));
        }
    }
    assert(statistics[24] == query_before);
    gm_surface_destroy(surface); assert(mesh->references == 1); gm_mesh_destroy(mesh);
}

// Compare both siblings with the single-box slab solver, including face and
// interval endpoints, signed-zero directions and one-sided misses.
static void compare_sibling_intervals(void) {
    SurfaceUpper upper[2];
    SurfaceNode local[2];
    SurfaceBox boxes[2] = {{{-1, -2, -3}, {1, 2, 3}}, {{1, 0, -1}, {4, 3, 2}}};
    for (int axis = 0; axis < 3; ++axis) for (int lane = 0; lane < 2; ++lane) {
        local[0].bounds.lanes[axis][lane] = (float)(upper[0].bounds.lanes[axis][lane] = boxes[lane].minimum[axis]);
        local[1].bounds.lanes[axis][lane] = (float)(upper[1].bounds.lanes[axis][lane] = boxes[lane].maximum[axis]);
    }
    const double origins[][3] = {{0,0,0}, {1,0,-1}, {-4,0,0}, {6,1,0}, {2,3,0}, {-2,-2,4}};
    const double rays[][3] = {{1,0,0}, {-1,-0.0,0}, {0,-1,0}, {1,.25,-.5}, {-.5,-.25,1}, {0,0,1}};
    for (int o = 0; o < 6; ++o) for (int r = 0; r < 6; ++r) for (int interval = 0; interval < 4; ++interval) {
        double start = interval == 1 ? 1 : 0, end = interval == 2 ? 0 : interval == 3 ? 1 : 6;
        for (int world = 0; world <= 1; ++world) {
            double tolerance = world ? 0 : .125;
#ifdef __wasm_simd128__
            DoublePair actual = sibling_distances(world ? NULL : local, world ? upper : NULL,
                origins[o], rays[r], start, end, tolerance);
#endif
            for (int lane = 0; lane < 2; ++lane) {
                SurfaceBox box = boxes[lane];
                for (int axis = 0; axis < 3; ++axis) {
                    box.minimum[axis] -= tolerance; box.maximum[axis] += tolerance;
                }
                double expected = world_box_distance(&box, origins[o], rays[r], start, end);
#ifdef __wasm_simd128__
                double hit = actual[lane];
#else
                double hit = world ? upper_child_distance(upper, lane, origins[o], rays[r], start, end) :
                    local_child_distance(local, lane, origins[o], rays[r], start, end, tolerance);
#endif
                assert(!memcmp(&hit, &expected, sizeof(hit)));
            }
        }
    }
}

int main(void) {
    compare_sibling_intervals();
    assert(sizeof(statistics) / sizeof(*statistics) == 29);
    printf("{\"format\":1,\"kind\":\"surface-cached-build-parity\",\"variant\":\"%s\",\"counterCount\":29,\"fixtures\":[", GM_PARITY_VARIANT);
    for (uint32_t mode = 0; mode < 6; ++mode) compare_fixture(mode);
    compare_tie();
    compare_degenerate();
    compare_varied_margins();
    compare_nonzero_determinant_zero_area();
    compare_shared_edge();
    compare_oblique_planes();
#ifdef __wasm_simd128__
    assert(pair_tests > 0);
    assert(slab_tests > 0);
#endif
    puts("],\"tieStable\":true,\"degenerateSentinelStored\":true,\"variedOriginalIdsVerified\":true,\"sharedEdgeTieVerified\":true,\"areaZeroAfterNonzeroDeterminant\":true,\"obliquePlanesBothFacesVerified\":true,\"status\":\"PASS\"}");
    return 0;
}
