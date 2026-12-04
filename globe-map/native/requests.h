// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_REQUESTS_H
#define GLOBE_MAP_REQUESTS_H
#include "raster.h"
#include <stddef.h>

/** Resident source demand, with independently retained display hysteresis. */
typedef struct GmRequests GmRequests;
/** Results of request mutations; negative results preserve committed state. */
enum {
    GM_REQUESTS_OK = 0, /**< Successful publication. */
    GM_REQUESTS_INVALID = -1, /**< Invalid settings, batch, camera or slot. */
    GM_REQUESTS_ALLOCATION = -2, /**< Allocation failed; the same input may be retried. */
    GM_REQUESTS_CAPACITY = -3 /**< Integer/address/identity capacity exhausted. */
};
/** Input row with fixed 24-byte layout on host and Wasm. */
typedef struct {
    uint32_t id; /**< Offset 0: nonzero owner-local slot ID. */
    uint32_t visible; /**< Offset 4: exactly zero or one. */
    uint32_t mode; /**< Offset 8: constant imagery 0, terrain imagery 1, DEM 2, surface cartography 3, constant cartography 4. */
    uint32_t reserved; /**< Offset 12: zero. */
    double height; /**< Offset 16: finite shell height; zero for modes one, two and three. */
} GmRequestsInput;
/** Borrowed selected tile, fixed 48-byte layout; no image or mesh ownership. */
typedef struct {
    uint32_t z, x, y; /**< Offsets 0,4,8: XYZ address. */
    uint32_t grid; /**< Offset 12: dyadic level from the underlying selection. */
    double bounds[4]; /**< Offset 16: west,north,east,south, in geographic degrees. */
} GmRequestsTile;
/** Native-only borrowed display view; its pointer layout is not a Wasm wire ABI. */
typedef struct {
    uint32_t id; /**< Stable display ID. */
    uint32_t visible; /**< Last published union visibility. */
    uint32_t count; /**< Selected descriptor count. */
    const GmRequestsTile *tiles; /**< Borrowed descriptors, invalid after owner mutation. */
} GmRequestsDisplay;
/** @param owner Demand. @return Number of registered displays; zero for NULL. */
uint32_t gm_requests_display_count(const GmRequests *owner);
/** Read registration-order display metadata without allocation or observation work.
 * @param owner Demand. @param index Zero-based registration index. @param out Destination.
 * @return One on success, zero on invalid input (out unchanged). Borrow until mutation. */
int gm_requests_display_at(const GmRequests *owner, uint32_t index, GmRequestsDisplay *out);
/** Read one live display by stable identity without allocation.
 * @param owner Demand. @param id Display ID. @param out Destination.
 * @return One on success, zero on invalid input (out unchanged). Borrow until mutation. */
int gm_requests_display(const GmRequests *owner, uint32_t id, GmRequestsDisplay *out);

/** @return Empty owned demand, or NULL on allocation failure. */
GmRequests *gm_requests_create(void);
/** Register one empty slot at the end of source registration order.
 * @param owner Source demand. @return Nonzero never-reused ID, or zero (see error).
 * @remarks Success reserves 24 input bytes per live slot, so remove/filter never need allocation.
 * Existing selections and union are preserved on allocation/exhaustion failure. */
uint32_t gm_requests_add(GmRequests *owner);
/** Reserve writable input bytes without changing committed demand.
 * @param owner Source demand. @param bytes Required byte capacity.
 * @return Borrowed input buffer, or NULL on failure. Contents survive growth.
 * @remarks Recreate Wasm views after this call. No retained camera/terrain pointer. */
void *gm_requests_reserve(GmRequests *owner, uint32_t bytes);
/** Atomically select all registered slots and their stable ordered union.
 * @param owner Source demand, with exactly count input rows in its reserved buffer.
 * @param camera Finite camera with positive viewport, clip and FOV.
 * @param scheme Valid projection. @param tile_size Positive image/sample edge size.
 * @param min_zoom Minimum zoom. @param max_zoom Maximum zoom, min<=max<=22.
 * @param dpr Positive finite buffer ratio. @param error Positive finite geometry error.
 * @param density Positive finite image density. @param terrain Borrowed terrain or NULL.
 * @param bounds Optional borrowed [west,north,east,south], only for DEM mode.
 * @param count Every live slot exactly once; input order does not change registration order.
 * @return OK or negative failure; selection, histories, settings and union are atomic.
 * @remarks Mode one falls back to a sphere without active terrain. Mode two requires
 * active terrain and tile_size<=1024; callers return empty without calling select
 * when terrain is absent, retaining DEM settings/history. DEM settings identity is
 * scheme/tile_size/zoom/bounds (numeric comparison); a changed identity resets only
 * DEM hysteresis. DEM leaves below min_zoom are suppressed and mark limited.
 * Hidden slots publish no tiles but retain split history. Other setting/height changes
 * do not implicitly reset imagery hysteresis: configuration callers use clear/reset.
 * Per-slot 256 leaves remain bounded; the source union has no additional tile budget.
 * All validation/allocation precedes publication. Camera/terrain/bounds are not retained. */
int gm_requests_select(GmRequests *owner, GmCamera *camera, GmTilingScheme scheme,
    uint32_t tile_size, uint32_t min_zoom, uint32_t max_zoom, double dpr,
    double error, double density, const GmTerrain *terrain, const double *bounds,
    uint32_t count);
/** Selects the listed displays for one camera. Other cameras retain their tile sets and hysteresis.
 * @copydetails gm_requests_select
 * @param count Number of distinct slots contributed by this view. */
int gm_requests_select_view(GmRequests *owner, GmCamera *camera, GmTilingScheme scheme,
    uint32_t tile_size, uint32_t min_zoom, uint32_t max_zoom, double dpr,
    double error, double density, const GmTerrain *terrain, const double *bounds,
    uint32_t count);
/** Remove one live slot and rebuild the union without allocation.
 * @param owner Source demand. @param id Live slot. @return OK or INVALID.
 * @remarks Remaining registration/footprint order and histories are preserved. */
int gm_requests_remove(GmRequests *owner, uint32_t id);
/** Refresh only union visibility from the reserved full batch, without allocation.
 * @param owner Source demand. @param count Every remaining slot exactly once.
 * @return OK or INVALID. Only id/visible are read; selection and hysteresis are retained. */
int gm_requests_filter(GmRequests *owner, uint32_t count);
/** Clear all selected tiles and hysteresis, retaining slot IDs and input capacity.
 * @param owner Source demand or NULL. No allocation; the next select starts fresh. */
void gm_requests_clear(GmRequests *owner);
/** Clear only split history; current selections and union are unchanged.
 * @param owner Source demand or NULL. No allocation. */
void gm_requests_reset_splits(GmRequests *owner);
/** Clears one display’s split history while preserving all committed tile choices.
 * @param owner Shared raster demand. @param id Registered display identity. */
void gm_requests_reset_slot_splits(GmRequests *owner, uint32_t id);
/** @param owner Demand. @return Last mutation status, or INVALID for NULL. */
int gm_requests_error(const GmRequests *owner);
/** @param owner Demand. @return Borrowed double[8]: slot count, union count,
 * selected tile count, split count, visible limited slots, input capacity bytes,
 * owner-exclusive allocated bytes, last issued slot ID. No allocation/work increment. */
const double *gm_requests_info(const GmRequests *owner);
/** @param owner Demand. @param id Live slot. @return Borrowed double[4], or NULL:
 * selected count, shared grid zoom, limited, retained split count. No allocation.
 * @remarks Borrowed metadata is valid only until the next successful owner mutation. */
const double *gm_requests_slot_info(const GmRequests *owner, uint32_t id);
/** @param owner Demand. @param id Live slot. @return Borrowed descriptors, or NULL
 * when absent/empty. Valid until the next successful select/clear/remove/destroy.
 * Recreate Wasm views after any allocating call; retain no JS views across notifications. */
const GmRequestsTile *gm_requests_tiles(const GmRequests *owner, uint32_t id);
/** @param owner Demand. @return Borrowed source union (info[1] GmTile elements), or
 * NULL when empty. Registration order then footprint order; duplicate first occurrence
 * wins. Valid until select/filter/remove/clear/destroy. No per-tile ABI calls needed. */
const GmTile *gm_requests_union(const GmRequests *owner);
/** Release all demand, input and histories. @param owner Demand or NULL. */
void gm_requests_destroy(GmRequests *owner);
/** Toggle cumulative actual work; attempts can count even when publication fails.
 * @param enabled Nonzero enables observation. @return Borrowed double[8]: select calls,
 * selected slots (gm_select calls), selected leaves, validated input rows, slot identity
 * comparisons, union tile comparisons, emitted union tiles, computed bounds.
 * @remarks Metadata/getter reads do not increment work; toggling never changes selection. */
const double *gm_requests_observe(int enabled);
/** Always-current ownership. @return Borrowed double[4]: owners, exclusive allocated
 * bytes, input capacity bytes, retained GmSelection bytes. The last two are subsets
 * of exclusive bytes. Includes owner/slot/output/union/hash capacities; excludes
 * unpublished candidates, temporary validation data, allocator overhead and peaks.
 * No geometry/mesh/live-ledger storage is included. */
const double *gm_requests_memory(void);
#endif
