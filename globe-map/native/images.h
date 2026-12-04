// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_IMAGES_H
#define GLOBE_MAP_IMAGES_H
#include "requests.h"
#include <stddef.h>

/** Source-owned image planning; all browser resources remain owned by the caller. */
typedef struct GmImages GmImages;
/** Mutation results. Negative results preserve committed planning and commands. */
enum {
    GM_IMAGES_OK = 0, /**< Successful change or accepted response/start. */
    GM_IMAGES_UNCHANGED = 1, /**< Already acknowledged or identical context; do not start twice. */
    GM_IMAGES_DROP = 2, /**< Obsolete/unwanted response or cancelled start; close caller resources. */
    GM_IMAGES_INVALID = -1, /**< Invalid input or operation ordering. */
    GM_IMAGES_ALLOCATION = -2, /**< Allocation failed; retain input/resources and retry. */
    GM_IMAGES_CAPACITY = -3 /**< Address, count, identity or generation exhaustion. */
};
/** Resource actions, acknowledged individually after their JS counterpart is available. */
enum {
    GM_IMAGES_START = 1, /**< Register controller/loader/bitmap/error slots, then call start. */
    GM_IMAGES_ABORT = 2, /**< Abort the controller, retaining its request slot until settle. */
    GM_IMAGES_RELEASE = 3, /**< Close and detach the bitmap with this resource ID. */
    GM_IMAGES_ERROR_RELEASE = 4 /**< Drop the Error reference with this resource ID. */
};
/** Fixed 32-byte command; copy the array before callbacks or another native mutation. */
typedef struct {
    uint32_t operation; /**< Offset 0: one of the four resource actions. */
    uint32_t id; /**< Offset 4: nonzero owner-local never-reused request/resource ID. */
    uint32_t context; /**< Offset 8: nonzero interned context identity. */
    uint32_t z, x, y; /**< Offsets 12,16,20: requested image address. */
    double generation; /**< Offset 24: exact safe-integer visit/reload generation. */
} GmImagesCommand;
/** Fixed 32-byte resolved display row; contains IDs, never browser/native resource pointers. */
typedef struct {
    uint32_t display; /**< Offset 0: display ID, or zero for the C test/helper path. */
    uint32_t z, x, y; /**< Offsets 4,8,12: drawn footprint within the selected tile. */
    uint32_t image; /**< Offset 16: accepted request ID used as the bitmap resource ID. */
    uint32_t image_z, image_x, image_y; /**< Offsets 20,24,28: planned image, or a cached fallback. */
} GmImagesTile;

/** Create an empty source planner.
 * @param scheme Valid tiling scheme. @param minimum Minimum image zoom.
 * @param maximum Maximum image zoom, minimum<=maximum<=22.
 * @param concurrent Positive finite integer, including values above UINT32_MAX.
 * @param cached Positive finite integer; at least the scheme's one/two world roots.
 * @param retained Cache size for a small view, from the number of roots to cached.
 * Larger views may retain up to cached images to cover their visible tiles.
 * @param context Borrowed opaque UTF-8 JSON identity, or NULL for unavailable.
 * @param bytes Identity length; zero exactly when context is NULL.
 * @return Owned planner, or NULL for invalid input/allocation failure.
 * @remarks Numeric settings are not narrowed to uint32_t. Actual counts, allocations
 * and never-reused IDs are checked when required. No request owner is retained. */
GmImages *gm_images_create(GmTilingScheme scheme, uint32_t minimum, uint32_t maximum,
    double concurrent, double cached, double retained, const unsigned char *context, uint32_t bytes);
/** Defer optional parent synthesis when an image already covers each selected child.
 * @param owner New planner before its first demand update. */
void gm_images_defer_parents(GmImages *owner);
/** Read current coverage and centre order for a started request.
 * @param owner Planner. @param id Started request ID.
 * @return Lower values take precedence. Obsolete requests return infinity. */
double gm_images_priority(const GmImages *owner, uint32_t id);
/** Reserve borrowed caller input, preserving existing bytes on growth/failure.
 * @param owner Planner. @param bytes Requested capacity. @return Buffer or NULL.
 * @remarks Recreate Wasm views after allocating calls. Does not alter planning. */
void *gm_images_reserve(GmImages *owner, uint32_t bytes);
/** Change context atomically, invalidate old requests, and rebuild current demand.
 * @param owner Planner. @param context Borrowed UTF-8 identity or NULL.
 * @param bytes Byte length. @return Status; identical identity returns UNCHANGED.
 * @remarks Cached images from other identities remain within the same global budget. */
int gm_images_set_context(GmImages *owner, const unsigned char *context, uint32_t bytes);
/** Copy a committed request union directly into candidate image demand.
 * @param owner Planner. @param requests Borrowed only during this call.
 * @return Status; failure retains previous image demand even if requests already changed.
 * @remarks Retry synchronization after failure; never retain the union pointer. */
int gm_images_update_requests(GmImages *owner, const GmRequests *requests);
/** C helper for arbitrary tile fixtures and direct native composition; not a JS product input.
 * @param owner Planner. @param tiles Borrowed selected tiles. @param count Tile count.
 * @return Status. Complete coverage is coarsened before optional parents are added.
 * @remarks Apply the smallest common zoom reduction that fits the cache budget,
 * after limiting each tile to the source maximum and without going below its minimum. */
int gm_images_update_tiles(GmImages *owner, const GmTile *tiles, uint32_t count);
/** Reserve available concurrency slots and enqueue starts in wanted order.
 * @param owner Planner. @return Status. JS calls this from its existing pump microtask. */
int gm_images_pump(GmImages *owner);
/** Accept a START command after its JS resource entry has been registered.
 * @param owner Planner. @param id Command request ID. @return OK permits exactly one
 * loader invocation; UNCHANGED means already started; DROP means cancelled/obsolete.
 * @remarks This is the START acknowledgement; generic ack rejects START. No allocation.
 * A cancelled, never-started request is retired here, including its pending ABORT.
 * An already-started request always occupies its slot until settle, even after abort. */
int gm_images_start(GmImages *owner, uint32_t id);
/** Adopt a decoded bitmap already held by the JS entry for this request ID.
 * @param owner Planner. @param id Started request. @return OK if adopted, DROP if it
 * must be closed; negative failure retains the decoded bitmap/request for retry.
 * @remarks May evict an unprotected image and enqueue RELEASE. Does not settle.
 * Repeating the same success before settle returns UNCHANGED; reporting failure after
 * success is INVALID. Reports after settle are INVALID. A prior DROP remains DROP. */
int gm_images_success(GmImages *owner, uint32_t id);
/** Record a loader failure before notifying JS observers.
 * @param owner Planner. @param id Started request whose JS entry holds the Error.
 * @param now Finite Date.now-compatible time. @param random Finite value in [0,1).
 * @return Status; DROP suppresses obsolete errors. Negative failure is retryable.
 * @remarks Uses min(30000,500*2^min(attempts-1,6))*(0.8+random*0.2).
 * JS schedules the returned deadline, calls failed(), and settles in finally.
 * Repeating failure before settle returns UNCHANGED; success after failure is INVALID.
 * Reports after settle are INVALID. A prior DROP remains DROP. */
int gm_images_failure(GmImages *owner, uint32_t id, double now, double random);
/** Finish a request after its IO has ended (or its loader could not be queued).
 * @param owner Planner. @param id Request ID. @return OK or UNCHANGED if absent.
 * @remarks No allocation. The caller must not settle a response awaiting OOM retry.
 * Accepted image/Error references survive request retirement. Pump/notify follow in JS. */
int gm_images_settle(GmImages *owner, uint32_t id);
/** Acknowledge a non-START command without allocation.
 * @param owner Planner. @param operation ABORT/RELEASE/ERROR_RELEASE.
 * @param id Resource ID. @return OK, UNCHANGED if already consumed, or INVALID.
 * @remarks Copy/resolve the JS resource first, then ack before an abort/close callback.
 * Commands from older generations still release their own resources. */
int gm_images_ack(GmImages *owner, uint32_t operation, uint32_t id);
/** Clear due failures while retaining retry attempts. @param owner Planner.
 * @param now Finite UTC-compatible time. @return Status; JS pumps/notifies/reschedules. */
int gm_images_tick(GmImages *owner, double now);
/** Clear failures and retry attempts without discarding images or changing generation.
 * @param owner Planner. @return Status; JS schedules/pumps/notifies as before. */
int gm_images_retry(GmImages *owner);
/** Invalidate a visit/reload and evict cached images.
 * @param owner Planner. @param all Zero for current context, one for every context.
 * @return Status. Pending requests are aborted but keep slots until completion.
 * @remarks Reload uses current invalidation only for available contexts. Loader/cache
 * policy remains JS-owned; update it only after native mutation succeeds. */
int gm_images_invalidate(GmImages *owner, int all);
/** Read the immutable projection without allocation or observation work.
 * @param owner Planner. @return Its scheme, or -1 for NULL. Native composition only. */
GmTilingScheme gm_images_scheme(const GmImages *owner);
/** @param owner Planner. @return Last status; INVALID for NULL. */
int gm_images_error(const GmImages *owner);
/** @param owner Planner. @return Pending command count, without allocation. */
uint32_t gm_images_command_count(const GmImages *owner);
/** @param owner Planner. @return Borrowed pending commands (possibly NULL when empty).
 * @remarks No allocation. Valid only until the next mutation; copy before callbacks.
 * Reentrant mutations may invalidate STARTs but never transfer a RELEASE to another ID.
 * Unacknowledged commands remain available after JS copying/registration failure. */
const GmImagesCommand *gm_images_commands(GmImages *owner);
/** @param owner Planner. @return Borrowed double[12]: context ID, generation, visible
 * tiles, wanted tiles, all cached images, unsettled requests, current failures, highest budgeted image zoom,
 * current-context dataCount, loading, next retry due (+Infinity if none), last Error ID.
 * No allocation, LRU mutation, or work increment. */
const double *gm_images_info(const GmImages *owner);
/** Collect source-wide used images, touching LRU in visible display registration/tile order.
 * @param owner Planner. @param requests Call-borrowed display selections.
 * @return Status. Read used_count/used after success; failure preserves previous output/LRU. */
int gm_images_prepare_usage(GmImages *owner, const GmRequests *requests);
/** @param owner Planner. @param requests Source demand. @param display One registered display ID.
 * @return Status. Only this display contributes images to the usage output. */
int gm_images_prepare_display_usage(GmImages *owner, const GmRequests *requests, uint32_t display);
/** @param owner Planner. @param requests Source demand. @param display One registered display ID.
 * @return Whether this display has an admitted target or fallback still awaiting completion. */
int gm_images_display_pending(const GmImages *owner, const GmRequests *requests, uint32_t display);
/** Resolve and touch one visible display in its selected tile order.
 * A pending target can produce several disjoint rows from finer resident imagery.
 * @param owner Planner. @param requests Call-borrowed selections. @param display Live ID.
 * @return Status. Read tile_count/tiles after success; hidden displays return empty output. */
int gm_images_resolve_display(GmImages *owner, const GmRequests *requests, uint32_t display);
/** Native/test helper with the same fallback and LRU behavior.
 * @param owner Planner. @param tiles Borrowed tiles. @param count Count. @return Status. */
int gm_images_resolve_tiles(GmImages *owner, const GmTile *tiles, uint32_t count);
/** @param owner Planner. @return Number of resolved rows. */
uint32_t gm_images_tile_count(const GmImages *owner);
/** @param owner Planner. @return Borrowed rows, valid until the next successful resolve/destroy. */
const GmImagesTile *gm_images_tiles(const GmImages *owner);
/** @param owner Planner. @return Source-wide used image count. */
uint32_t gm_images_used_count(const GmImages *owner);
/** @param owner Planner. @return Borrowed IDs, valid until the next successful usage/destroy. */
const uint32_t *gm_images_used(const GmImages *owner);
/** Free all native state without browser callbacks. @param owner Planner or NULL.
 * @remarks JS marks itself disposed, cancels its timer and releases every registered
 * controller/bitmap/Error, including undecided decoded responses. Late promise results
 * must close their bitmap without calling this destroyed owner. No command drain needed. */
void gm_images_destroy(GmImages *owner);
/** @param enabled Enable actual cumulative work. @return Borrowed double[12]: updates,
 * inputTiles, wantedTiles, imageLookups, ancestorSteps, evictionCandidates, coverageChecks,
 * startedRequests, abortedRequests, acceptedImages, releasedImages, resolvedRows. */
const double *gm_images_observe(int enabled);
/** @return Borrowed double[6]: owners, exclusive allocated bytes, contexts, resource nodes,
 * pending commands, input capacity bytes (subset of exclusive). Always current. Includes
 * native buffers/retirement metadata, excludes JS/GPU resources, allocator overhead/peaks.
 * Candidate scratch is counted while allocated; no image pixel size is invented. */
const double *gm_images_memory(void);
#endif
