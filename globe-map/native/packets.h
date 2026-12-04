// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_PACKETS_H
#define GLOBE_MAP_PACKETS_H
#include "geometry.h"
#include "images.h"

/** Display-owned numerical image/geometry correspondence, independent of GPU resources. */
typedef struct GmPackets GmPackets;
/** Preparation/transaction results. Every negative result preserves active and candidate sets. */
enum {
    GM_PACKETS_UNCHANGED = 0, /**< Input matches active; any pending candidate is cancelled. */
    GM_PACKETS_PREPARED = 1, /**< Candidate is available, possibly reused with its existing token. */
    GM_PACKETS_INVALID = -1, /**< Invalid borrowed input, owner or stale/zero token. */
    GM_PACKETS_ALLOCATION = -2, /**< Allocation failed; retry with the same inputs. */
    GM_PACKETS_CAPACITY = -3 /**< Count, address, identity or reference capacity exhausted. */
};
/** Borrowed immutable draw descriptor, 112 bytes on WASM32; native pointers on host.
 * @remarks UV and mesh are independently owned by the packet sets. Recreate Wasm
 * views after allocating calls. Do not free, edit or retain borrowed array storage. */
typedef struct {
    uint32_t id; /**< Offset 0: owner-local never-reused UV/resource identity. */
    uint32_t index; /**< Offset 4: patch index in the geometry input for this set. */
    uint32_t patch_id; /**< Offset 8: geometry-local patch identity. */
    uint32_t image_id; /**< Offset 12: image-owner-local bitmap/texture resource ID. */
    GmMesh *mesh; /**< Offset 16: independently retained immutable geometry. */
    const float *uv; /**< Offset 20: two owned float planes, each vertex_count long. */
    uint32_t vertex_count; /**< Offset 24: initialized UV/geometry vertices. */
    uint32_t index_count; /**< Offset 28: mesh triangle index count. */
    float projection[3]; /**< Offset 32: north radians, latitude span, Mercator scale. */
    float transform[3]; /**< Offset 44: ancestor scale, horizontal and vertical offset. */
    float coverage[4]; /**< Offset 56: canonical patch west,north,east,south clipping bounds. */
    int32_t closed[2]; /**< Offset 72: inclusive world east/south edge flags. */
    int32_t clip[4]; /**< Offset 80: west,north,east,south clipping enabled flags. */
    GmTile tile; /**< Offset 96: selected geographic display leaf. */
    uint32_t image_z; /**< Offset 108: resolved texture zoom. */
} GmPacket;

/** @return Empty owned packet state, or NULL on allocation failure. */
GmPackets *gm_packets_create(void);
/** Resolve a display and prepare an immutable candidate in patch-major/image order.
 * @param owner Packet state. @param geometry Call-borrowed prepared geometry.
 * @param images Call-borrowed source image planner. @param requests Call-borrowed selections.
 * @param display Live native display ID. @return PREPARED/UNCHANGED or negative failure.
 * @remarks No image/request/geometry owner pointer is retained. The caller must clear
 * this owner before changing image-store binding or explicitly invalidating its context/
 * cache; owner-local resource IDs alone cannot distinguish replacement owners.
 * Pending-equal input reuses the same token/UVs without allocation. Active-equal input
 * cancels a different pending candidate and returns UNCHANGED. Failed attempts do not
 * consume unpublished IDs/tokens. Successfully published candidate IDs/tokens are never
 * reused, even after abort/clear. Image resolution still performs its ordinary LRU touch;
 * later packet failure does not roll it back. Shader formulas and image budgets are unchanged. */
int gm_packets_prepare(GmPackets *owner, const GmGeometry *geometry,
    GmImages *images, const GmRequests *requests, uint32_t display);
/** @param owner State. @return Pending nonzero candidate token, or zero. No allocation/work. */
uint32_t gm_packets_token(const GmPackets *owner);
/** Publish the specified pending candidate; no allocation/callbacks.
 * @param owner State. @param token Current nonzero token. @return Zero, or INVALID.
 * @remarks Old active rows expire only after success. JS must validate its source/cache
 * binding and prepare GPU leases before committing. Commit does not retain browser images. */
int gm_packets_commit(GmPackets *owner, uint32_t token);
/** Discard only the matching candidate without allocation.
 * @param owner State. @param token Current nonzero token. @return Zero, or INVALID. */
int gm_packets_abort(GmPackets *owner, uint32_t token);
/** @param owner State. @param candidate Exactly zero for active, one for pending.
 * @return Row count; zero for NULL, invalid selector, empty or absent candidate. */
uint32_t gm_packets_count(const GmPackets *owner, int candidate);
/** @param owner State. @param candidate Exactly zero for active, one for pending.
 * @return Borrowed descriptors, or NULL when empty/absent/invalid.
 * @remarks Active storage survives failed prepares and candidate changes, until commit,
 * clear or destruction. Candidate storage survives failed prepares and same-input reuse,
 * until replacement, active-equal preparation, commit, abort, clear or destruction. */
const GmPacket *gm_packets_rows(const GmPackets *owner, int candidate);
/** Release both sets; keep identity/token counters monotonic. @param owner State or NULL. */
void gm_packets_clear(GmPackets *owner);
/** @param owner State. @return Most recent status, or INVALID for NULL. No allocation/work. */
int gm_packets_error(const GmPackets *owner);
/** Release all native references and allocations. @param owner State or NULL. */
void gm_packets_destroy(GmPackets *owner);
/** Toggle optional cumulative actual work, initially disabled; reads/toggles allocate nothing.
 * @param enabled Nonzero enables increments. @return Borrowed double[14]: prepare calls,
 * patch comparisons, image-row comparisons, intersection tests, resource-key comparisons,
 * created resources, reused resources, UV builds, UV vertices, candidate reuses,
 * unchanged preparations, commits, aborts, emitted descriptor rows.
 * @remarks Failed attempts count completed work. UV builds count successful allocations. */
const double *gm_packets_observe(int enabled);
/** Always-current ownership, unaffected by observation setting.
 * @return Borrowed double[7]: owners, exclusive metadata bytes, unique UV resources,
 * UV allocation bytes, retained mesh-reference bytes, active rows, candidate rows.
 * @remarks Metadata includes owner/set/input snapshots/descriptors/hash/resources and private
 * allocation headers, including live candidate scratch; excludes UV and mesh storage.
 * UV allocations are counted once across shared active/candidate references. Input snapshots
 * retain one mesh reference per patch in each set, including patches with no image intersection.
 * An empty row commit releases old UVs but may retain these comparison-input references. Mesh-reference
 * bytes describe retained references and must not be added to gm_mesh_memory physical bytes.
 * Allocator overhead and temporary peaks are excluded. No additional allocations for observation. */
const double *gm_packets_memory(void);
#endif
