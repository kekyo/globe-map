// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "packets.h"
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define PACKETS_PI 3.14159265358979323846

typedef union { size_t bytes; double alignment; void *pointer; } PacketAllocation;
typedef struct PacketResource PacketResource;
struct PacketResource {
    uint32_t id, references;
    GmTilingScheme scheme;
    GmTile tile;
    GmMesh *mesh;
    float *uv;
    float projection[3], coverage[4];
    int32_t closed[2], clip[4];
};
typedef struct {
    GmTilingScheme scheme;
    uint32_t patch_count, retained_patches, image_count, count;
    GmGeometryPatch *patches;
    GmImagesTile *images;
    GmPacket *rows;
    PacketResource **resources, **hash;
    size_t hash_capacity;
} PacketSet;
struct GmPackets {
    PacketSet *active, *candidate;
    uint32_t last_id, last_token, token;
    int error;
};
#if UINTPTR_MAX == UINT32_MAX
typedef char packets_stride[(sizeof(GmPacket) == 112) ? 1 : -1];
typedef char packets_tile_offset[(offsetof(GmPacket, tile) == 96) ? 1 : -1];
typedef char packets_mesh_offset[(offsetof(GmPacket, mesh) == 16) ? 1 : -1];
typedef char packets_uv_offset[(offsetof(GmPacket, uv) == 20) ? 1 : -1];
typedef char packets_projection_offset[(offsetof(GmPacket, projection) == 32) ? 1 : -1];
typedef char packets_transform_offset[(offsetof(GmPacket, transform) == 44) ? 1 : -1];
typedef char packets_coverage_offset[(offsetof(GmPacket, coverage) == 56) ? 1 : -1];
typedef char packets_closed_offset[(offsetof(GmPacket, closed) == 72) ? 1 : -1];
typedef char packets_clip_offset[(offsetof(GmPacket, clip) == 80) ? 1 : -1];
#endif
static int packets_observing;
static double packets_work[14], packets_memory[7];
static void packets_work_add(uint32_t field, double amount) {
    if (packets_observing) packets_work[field] += amount;
}
static int packets_status(GmPackets *owner, int status) {
    if (owner) owner->error = status;
    return status;
}
static int packets_size(size_t count, size_t size) {
    return !count || size <= (SIZE_MAX - sizeof(PacketAllocation)) / count;
}
static void *packets_alloc(size_t count, size_t size) {
    if (!count) return NULL;
    if (!packets_size(count, size)) return NULL;
    size_t bytes = sizeof(PacketAllocation) + count * size;
    PacketAllocation *allocation = calloc(1, bytes);
    if (!allocation) return NULL;
    allocation->bytes = bytes; packets_memory[1] += (double)bytes;
    return allocation + 1;
}
static void packets_free(void *pointer) {
    if (!pointer) return;
    PacketAllocation *allocation = (PacketAllocation *)pointer - 1;
    packets_memory[1] -= (double)allocation->bytes; free(allocation);
}
static size_t packets_mesh_bytes(const GmMesh *mesh) {
    return sizeof(*mesh) + (size_t)mesh->count * (GM_RASTER_PLANES * sizeof(float) + 2 * sizeof(double))
        + (size_t)mesh->index_count * sizeof(uint32_t);
}
static size_t packets_uv_bytes(const GmMesh *mesh) { return (size_t)mesh->count * 2 * sizeof(float); }
static void packets_resource_release(PacketResource *resource) {
    if (!resource || --resource->references) return;
    // Every set that references this UV resource independently retains its input
    // meshes. Release UVs before the set drops those mesh references.
    packets_memory[2] -= 1;
    packets_memory[3] -= (double)packets_uv_bytes(resource->mesh);
    free(resource->uv); packets_free(resource);
}
static void packets_set_destroy(PacketSet *set) {
    if (!set) return;
    for (uint32_t i = 0; i < set->count; ++i) packets_resource_release(set->resources[i]);
    for (uint32_t i = 0; i < set->retained_patches; ++i) {
        GmMesh *mesh = set->patches[i].mesh;
        packets_memory[4] -= (double)packets_mesh_bytes(mesh); gm_mesh_destroy(mesh);
    }
    packets_free(set->hash); packets_free(set->resources); packets_free(set->rows);
    packets_free(set->images); packets_free(set->patches); packets_free(set);
}
static int packets_equal(const PacketSet *set, GmTilingScheme scheme,
    const GmGeometryPatch *patches, uint32_t patch_count,
    const GmImagesTile *images, uint32_t image_count) {
    if (!set) return !patch_count && !image_count;
    if (set->scheme != scheme || set->patch_count != patch_count || set->image_count != image_count) return 0;
    for (uint32_t i = 0; i < patch_count; ++i) {
        packets_work_add(1, 1);
        if (set->patches[i].mesh != patches[i].mesh || set->patches[i].identity != patches[i].identity) return 0;
    }
    for (uint32_t i = 0; i < image_count; ++i) {
        packets_work_add(2, 1);
        if (memcmp(set->images + i, images + i, sizeof(*images))) return 0;
    }
    return 1;
}
static size_t packets_hash(GmMesh *mesh, GmTilingScheme scheme, GmTile tile) {
    uintptr_t hash = ((uintptr_t)mesh >> 3) ^ ((uintptr_t)scheme * 2654435761u);
    hash = hash * 16777619u ^ tile.z; hash = hash * 16777619u ^ tile.x;
    return (size_t)(hash * 16777619u ^ tile.y);
}
static PacketResource *packets_find(const PacketSet *set, GmMesh *mesh, GmTilingScheme scheme, GmTile tile) {
    if (!set || !set->hash_capacity) return NULL;
    size_t slot = packets_hash(mesh, scheme, tile) & (set->hash_capacity - 1);
    while (set->hash[slot]) {
        PacketResource *resource = set->hash[slot]; packets_work_add(4, 1);
        if (resource->mesh == mesh && resource->scheme == scheme && resource->tile.z == tile.z
            && resource->tile.x == tile.x && resource->tile.y == tile.y) return resource;
        slot = (slot + 1) & (set->hash_capacity - 1);
    }
    return NULL;
}
static void packets_insert(PacketSet *set, PacketResource *resource) {
    size_t slot = packets_hash(resource->mesh, resource->scheme, resource->tile) & (set->hash_capacity - 1);
    while (set->hash[slot] && set->hash[slot] != resource) slot = (slot + 1) & (set->hash_capacity - 1);
    set->hash[slot] = resource;
}
static void packets_bounds(GmTilingScheme scheme, GmTile tile, double *bounds) {
    double rows = (double)(1u << tile.z), columns = rows * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
    gm_tile_location(scheme, tile.x / columns, tile.y / rows, bounds);
    gm_tile_location(scheme, (tile.x + 1) / columns, (tile.y + 1) / rows, bounds + 2);
}
static int packets_intersects(const double *patch, const double *image) {
    packets_work_add(3, 1);
    return !(patch[2] <= image[0] || patch[0] >= image[2] || patch[1] <= image[3] || patch[3] >= image[1]);
}
static PacketResource *packets_resource_create(const GmGeometryPatch *patch,
    GmTilingScheme scheme, GmTile tile, const double *bounds, uint32_t id) {
    PacketResource *resource = packets_alloc(1, sizeof(*resource));
    if (!resource) return NULL;
    resource->uv = gm_mesh_uv(patch->mesh, scheme, tile.z, tile.x, tile.y);
    if (!resource->uv) { packets_free(resource); return NULL; }
    resource->id = id; resource->references = 1; resource->mesh = patch->mesh;
    resource->scheme = scheme; resource->tile = tile;
    if (scheme == GM_WEB_MERCATOR) {
        resource->projection[0] = (float)(bounds[1] * PACKETS_PI / 180);
        resource->projection[1] = (float)((bounds[1] - bounds[3]) * PACKETS_PI / 180);
        resource->projection[2] = (float)((double)(1u << tile.z) / (2 * PACKETS_PI));
    }
    resource->closed[0] = tile.x + 1 == (1u << tile.z) * (scheme == GM_EQUIRECTANGULAR ? 2u : 1u);
    resource->closed[1] = tile.y + 1 == (1u << tile.z);
    resource->clip[0] = bounds[0] > patch->bounds[0]; resource->clip[1] = bounds[1] < patch->bounds[1];
    resource->clip[2] = bounds[2] < patch->bounds[2]; resource->clip[3] = bounds[3] > patch->bounds[3];
    resource->coverage[0] = (float)((bounds[0] - patch->bounds[0]) / (patch->bounds[2] - patch->bounds[0]));
    resource->coverage[1] = (float)((patch->bounds[1] - bounds[1]) / (patch->bounds[1] - patch->bounds[3]));
    resource->coverage[2] = (float)((bounds[2] - patch->bounds[0]) / (patch->bounds[2] - patch->bounds[0]));
    resource->coverage[3] = (float)((patch->bounds[1] - bounds[3]) / (patch->bounds[1] - patch->bounds[3]));
    packets_memory[2] += 1; packets_memory[3] += (double)packets_uv_bytes(patch->mesh);
    packets_work_add(5, 1); packets_work_add(7, 1); packets_work_add(8, patch->mesh->count);
    return resource;
}
GmPackets *gm_packets_create(void) {
    GmPackets *owner = packets_alloc(1, sizeof(*owner));
    if (owner) packets_memory[0] += 1;
    return owner;
}
int gm_packets_prepare(GmPackets *owner, const GmGeometry *geometry,
    GmImages *images, const GmRequests *requests, uint32_t display) {
    if (!owner || !geometry || !images || !requests) return packets_status(owner, GM_PACKETS_INVALID);
    packets_work_add(0, 1);
    GmTilingScheme scheme = gm_images_scheme(images);
    int status = gm_images_resolve_display(images, requests, display);
    if (status < 0) return packets_status(owner, status);
    uint32_t patch_count = (uint32_t)gm_geometry_info(geometry)[0], image_count = gm_images_tile_count(images);
    const GmGeometryPatch *patches = gm_geometry_patches(geometry);
    const GmImagesTile *rows = gm_images_tiles(images);
    if (owner->candidate && packets_equal(owner->candidate, scheme, patches, patch_count, rows, image_count)) {
        packets_work_add(9, 1); return packets_status(owner, GM_PACKETS_PREPARED);
    }
    if (packets_equal(owner->active, scheme, patches, patch_count, rows, image_count)) {
        if (owner->candidate) {
            packets_memory[6] -= owner->candidate->count;
            packets_set_destroy(owner->candidate); owner->candidate = NULL; owner->token = 0;
        }
        packets_work_add(10, 1); return packets_status(owner, GM_PACKETS_UNCHANGED);
    }
    if (owner->last_token == UINT32_MAX || !packets_size(patch_count, sizeof(GmGeometryPatch))
        || !packets_size(image_count, sizeof(GmImagesTile)) || !packets_size(image_count, sizeof(double) * 4))
        return packets_status(owner, GM_PACKETS_CAPACITY);
    PacketSet *next = packets_alloc(1, sizeof(*next));
    double *bounds = NULL;
    if (!next) return packets_status(owner, GM_PACKETS_ALLOCATION);
    next->scheme = scheme; next->patch_count = patch_count; next->image_count = image_count;
    next->patches = packets_alloc(patch_count, sizeof(*next->patches));
    next->images = packets_alloc(image_count, sizeof(*next->images));
    bounds = packets_alloc(image_count, sizeof(double) * 4);
    status = GM_PACKETS_ALLOCATION;
    if ((patch_count && !next->patches) || (image_count && (!next->images || !bounds))) goto failure;
    if (image_count) memcpy(next->images, rows, (size_t)image_count * sizeof(*rows));
    // Input snapshots retain every compared mesh, not only intersecting ones;
    // replacement geometry cannot recycle an address into a false cache hit.
    for (uint32_t i = 0; i < patch_count; ++i) {
        if (patches[i].mesh->count > UINT32_MAX / 2
            || !packets_size(patches[i].mesh->count, 2 * sizeof(float)) || !gm_mesh_retain(patches[i].mesh)) {
            status = GM_PACKETS_CAPACITY; goto failure;
        }
        next->patches[i] = patches[i]; ++next->retained_patches;
        packets_memory[4] += (double)packets_mesh_bytes(patches[i].mesh);
    }
    for (uint32_t i = 0; i < image_count; ++i)
        packets_bounds(scheme, (GmTile){rows[i].z, rows[i].x, rows[i].y}, bounds + (size_t)i * 4);
    uint32_t count = 0;
    // Count before allocating descriptor/hash storage. Changed inputs may pay
    // two intersection passes; equal inputs never enter either pass.
    for (uint32_t i = 0; i < patch_count; ++i)
        for (uint32_t j = 0; j < image_count; ++j)
            if (packets_intersects(patches[i].bounds, bounds + (size_t)j * 4)) {
                if (count == UINT32_MAX) { status = GM_PACKETS_CAPACITY; goto failure; }
                ++count;
            }
    if (!packets_size(count, sizeof(GmPacket)) || !packets_size(count, sizeof(PacketResource *))) {
        status = GM_PACKETS_CAPACITY; goto failure;
    }
    size_t capacity = count ? 8 : 0;
    while (capacity && count >= capacity / 2) {
        if (capacity > SIZE_MAX / 2) { status = GM_PACKETS_CAPACITY; goto failure; }
        capacity *= 2;
    }
    if (!packets_size(capacity, sizeof(PacketResource *))) { status = GM_PACKETS_CAPACITY; goto failure; }
    next->rows = packets_alloc(count, sizeof(*next->rows));
    next->resources = packets_alloc(count, sizeof(*next->resources));
    next->hash = packets_alloc(capacity, sizeof(*next->hash)); next->hash_capacity = capacity;
    if (count && (!next->rows || !next->resources || !next->hash)) { status = GM_PACKETS_ALLOCATION; goto failure; }
    uint32_t last_id = owner->last_id;
    for (uint32_t i = 0; i < patch_count; ++i)
        for (uint32_t j = 0; j < image_count; ++j) {
            const GmGeometryPatch *patch = patches + i;
            const GmImagesTile *image = rows + j;
            if (!packets_intersects(patch->bounds, bounds + (size_t)j * 4)) continue;
            GmTile tile = {image->z, image->x, image->y};
            // UV identity excludes the resolved image. Parent-to-child arrival
            // updates sampling transforms without replacing geographic UVs.
            PacketResource *resource = packets_find(next, patch->mesh, scheme, tile);
            if (!resource) resource = packets_find(owner->candidate, patch->mesh, scheme, tile);
            if (!resource) resource = packets_find(owner->active, patch->mesh, scheme, tile);
            if (resource) {
                if (resource->references == UINT32_MAX) { status = GM_PACKETS_CAPACITY; goto failure; }
                ++resource->references; packets_work_add(6, 1);
            } else {
                if (last_id == UINT32_MAX) { status = GM_PACKETS_CAPACITY; goto failure; }
                resource = packets_resource_create(patch, scheme, tile, bounds + (size_t)j * 4, last_id + 1);
                if (!resource) { status = GM_PACKETS_ALLOCATION; goto failure; }
                ++last_id;
            }
            packets_insert(next, resource);
            GmPacket *row = next->rows + next->count;
            *row = (GmPacket){.id = resource->id, .index = i, .patch_id = patch->identity,
                .tile = tile, .image_z = image->image_z, .image_id = image->image, .mesh = patch->mesh, .uv = resource->uv,
                .vertex_count = patch->vertex_count, .index_count = patch->index_count};
            memcpy(row->projection, resource->projection, sizeof(row->projection));
            memcpy(row->coverage, resource->coverage, sizeof(row->coverage));
            memcpy(row->closed, resource->closed, sizeof(row->closed));
            memcpy(row->clip, resource->clip, sizeof(row->clip));
            double scale = ldexp(1.0, (int)image->image_z - (int)image->z);
            row->transform[0] = (float)scale;
            row->transform[1] = (float)(image->x * scale - image->image_x);
            row->transform[2] = (float)(image->y * scale - image->image_y);
            next->resources[next->count++] = resource; packets_work_add(13, 1);
        }
    packets_free(bounds);
    // All allocations and reference increments are complete. Publish only now,
    // so failure cleanup cannot invalidate either previously published set.
    if (owner->candidate) packets_memory[6] -= owner->candidate->count;
    packets_set_destroy(owner->candidate);
    owner->candidate = next; owner->last_id = last_id;
    owner->token = ++owner->last_token; packets_memory[6] += next->count;
    return packets_status(owner, GM_PACKETS_PREPARED);
failure:
    packets_free(bounds); packets_set_destroy(next); return packets_status(owner, status);
}
uint32_t gm_packets_token(const GmPackets *owner) { return owner ? owner->token : 0; }
int gm_packets_commit(GmPackets *owner, uint32_t token) {
    if (!owner || !token || owner->token != token) return packets_status(owner, GM_PACKETS_INVALID);
    if (owner->active) packets_memory[5] -= owner->active->count;
    packets_memory[6] -= owner->candidate->count;
    packets_set_destroy(owner->active); owner->active = owner->candidate;
    owner->candidate = NULL; owner->token = 0; packets_memory[5] += owner->active->count;
    packets_work_add(11, 1); return packets_status(owner, 0);
}
int gm_packets_abort(GmPackets *owner, uint32_t token) {
    if (!owner || !token || owner->token != token) return packets_status(owner, GM_PACKETS_INVALID);
    packets_memory[6] -= owner->candidate->count;
    packets_set_destroy(owner->candidate); owner->candidate = NULL; owner->token = 0;
    packets_work_add(12, 1); return packets_status(owner, 0);
}
uint32_t gm_packets_count(const GmPackets *owner, int candidate) {
    const PacketSet *set = owner && (candidate == 0 || candidate == 1) ? (candidate ? owner->candidate : owner->active) : NULL;
    return set ? set->count : 0;
}
const GmPacket *gm_packets_rows(const GmPackets *owner, int candidate) {
    const PacketSet *set = owner && (candidate == 0 || candidate == 1) ? (candidate ? owner->candidate : owner->active) : NULL;
    return set ? set->rows : NULL;
}
void gm_packets_clear(GmPackets *owner) {
    if (!owner) return;
    if (owner->active) packets_memory[5] -= owner->active->count;
    if (owner->candidate) packets_memory[6] -= owner->candidate->count;
    packets_set_destroy(owner->active); packets_set_destroy(owner->candidate);
    owner->active = owner->candidate = NULL; owner->token = 0;
}
int gm_packets_error(const GmPackets *owner) { return owner ? owner->error : GM_PACKETS_INVALID; }
void gm_packets_destroy(GmPackets *owner) {
    if (!owner) return;
    gm_packets_clear(owner); packets_free(owner); packets_memory[0] -= 1;
}
const double *gm_packets_observe(int enabled) { packets_observing = enabled != 0; return packets_work; }
const double *gm_packets_memory(void) { return packets_memory; }
