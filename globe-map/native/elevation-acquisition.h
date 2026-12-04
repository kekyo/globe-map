// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_ACQUISITION_H
#define GLOBE_MAP_ELEVATION_ACQUISITION_H
#include "elevation-demand.h"
#include "elevation-tiles.h"

/** Fixed-source DEM acquisition owner; browser IO and Errors stay in JS.
 * @remarks At most 64 live records and four unsettled attempts are separate sets.
 * Completed normalized interior Samples are retained without copying their payloads. */
typedef struct GmElevationAcquisition GmElevationAcquisition;
/** Results; negative results preserve records, commands, generation and input leases. */
enum {
    GM_ELEVATION_ACQUISITION_OK = 0, /**< Mutation or first acknowledgement accepted. */
    GM_ELEVATION_ACQUISITION_UNCHANGED = 1, /**< Idempotent acknowledgement or identical update. */
    GM_ELEVATION_ACQUISITION_DROP = 2, /**< Obsolete response/start; caller retains its resources. */
    GM_ELEVATION_ACQUISITION_INVALID = -1, /**< Invalid input or conflicting response. */
    GM_ELEVATION_ACQUISITION_ALLOCATION = -2, /**< Allocation failed; retry unchanged operation. */
    GM_ELEVATION_ACQUISITION_CAPACITY = -3 /**< Token, generation or Samples reference exhausted. */
};
/** Browser-resource commands. Samples are released by the native owner itself. */
enum {
    GM_ELEVATION_ACQUISITION_START = 1, /**< Register controller/IO/error entry, then start. */
    GM_ELEVATION_ACQUISITION_ABORT = 2, /**< Ack before abort callback; started slots stay occupied. */
    GM_ELEVATION_ACQUISITION_ERROR_RELEASE = 3 /**< Ack and detach the Error reference for this ID. */
};
/** One fixed 56-byte command, copied before callbacks or another native call. */
typedef struct {
    uint32_t operation; /**< Offset 0: resource action. */
    uint32_t id; /**< Offset 4: owner-local nonzero never-reused attempt/resource ID. */
    uint32_t z, x, y; /**< Offsets 8,12,16: requested address; zero outside START. */
    uint32_t reserved; /**< Offset 20: zero. */
    double bounds[4]; /**< Offset 24: west,north,east,south; zero outside START. */
} GmElevationAcquisitionCommand;

/** Create an empty owner with immutable source settings.
 * @param settings Borrowed settings validated by elevation-demand.
 * @return Owned acquisition state or NULL for invalid settings/allocation failure.
 * @remarks The initial generation is zero; no selection or request is made. */
GmElevationAcquisition *gm_elevation_acquisition_create(const GmElevationDemandSettings *settings);
/** Update from a native committed selection without JS tile export.
 * @param owner Acquisition state. @param requests Call-borrowed selection owner.
 * @param display Registered DEM display ID. @return Mutation status.
 * @remarks Survivors retain record order and new addresses append in wanted order.
 * Only membership changes advance the candidate generation. Every refresh selects
 * the first surviving nonempty Error message, even when membership is unchanged. */
int gm_elevation_acquisition_update_requests(GmElevationAcquisition *owner,
    const GmRequests *requests, uint32_t display);
/** C driver/composition input through the same bounded demand calculation.
 * @param owner Acquisition state. @param tiles Borrowed selected rows.
 * @param count Input count; NULL tiles is valid only for zero. @param limited Zero or one.
 * @return Mutation status, without changing inputs. Not a JS product collection input. */
int gm_elevation_acquisition_update_tiles(GmElevationAcquisition *owner,
    const GmRequestsTile *tiles, uint32_t count, uint32_t limited);
/** Reserve up to four unsettled slots and enqueue STARTs atomically.
 * @param owner Acquisition state. @return Status; no pending record yields UNCHANGED.
 * @remarks Select ascending zoom, then surviving record order. All required resource
 * nodes are allocated before changing records or commands. IDs never wrap or repeat. */
int gm_elevation_acquisition_pump(GmElevationAcquisition *owner);
/** Read the next command without allocation or consuming it.
 * @param owner Acquisition state. @return Borrowed command or NULL when empty/invalid.
 * @remarks Copy before callbacks. ABORTs precede Error releases, then STARTs; each
 * kind follows ID order. Unacknowledged commands survive registration failures.
 * Retired Error IDs have independent nodes, so delayed release acknowledgements
 * cannot overwrite resources when the 64 record slots are reused. */
const GmElevationAcquisitionCommand *gm_elevation_acquisition_command(GmElevationAcquisition *owner);
/** Acknowledge START after the JS controller/IO/Error resource entry is registered.
 * @param owner Acquisition state. @param id Request ID. @return OK permits one loader
 * invocation, UNCHANGED forbids a duplicate, DROP retires a cancelled unstarted slot.
 * @remarks OK consumes the command before queuing the loader. If queuing fails,
 * settle the acknowledged attempt and retry on a later external synchronization.
 * The queued loader checks its AbortSignal before IO. A cancelled started attempt
 * remains occupied until settle, even after ABORT acknowledgement. */
int gm_elevation_acquisition_start(GmElevationAcquisition *owner, uint32_t id);
/** Acknowledge one non-START command, without allocation.
 * @param owner Acquisition state. @param operation ABORT or ERROR_RELEASE.
 * @param id Resource ID. @return OK, UNCHANGED if absent, or INVALID for wrong operation.
 * @remarks Resolve/copy the JS resource first, then ack before callbacks. Releasing
 * the Error does not retire an unfinished IO slot or detach its controller. */
int gm_elevation_acquisition_ack(GmElevationAcquisition *owner, uint32_t operation, uint32_t id);
/** Adopt one completed normalized interior Samples reference.
 * @param owner Acquisition state. @param id Started attempt.
 * @param samples Same-size completed normalized samples; caller retains its own lease.
 * @return Status; only first OK retains samples and advances candidate generation.
 * @remarks An all-missing success replaces old samples. A repeated same-kind result
 * before settle returns UNCHANGED, conflicting results INVALID, obsolete results DROP.
 * No sample values or masks are read or copied. Negative failure is retryable. */
int gm_elevation_acquisition_success(GmElevationAcquisition *owner, uint32_t id,
    GmElevationSamples *samples);
/** Accept HTTP 404/204 without replacing previously acquired samples.
 * @param owner Acquisition state. @param id Started attempt. @return Response status.
 * @remarks Set no-data, clear this record's Error and advance candidate generation.
 * Retained valid samples may contribute to ready and noData simultaneously. */
int gm_elevation_acquisition_missing(GmElevationAcquisition *owner, uint32_t id);
/** Accept a failure after the JS resource entry holds its Error.
 * @param owner Acquisition state. @param id Started attempt and Error resource ID.
 * @param nonempty Exactly zero or one: whether the captured display message is nonempty.
 * @return Response status. Samples and candidate generation are unchanged.
 * @remarks The last Error is retained independently of record Errors. Successful
 * parallel responses do not clear it; refresh chooses the first nonempty record
 * message and retry clears it. An empty failure still occupies its record Error
 * and becomes lastError until refresh. ERROR_RELEASE is emitted only after both
 * kinds of reference end. The captured text itself stays with the JS resource. */
int gm_elevation_acquisition_failure(GmElevationAcquisition *owner, uint32_t id, uint32_t nonempty);
/** Finish the entire load, including decoding/normalization, without allocation.
 * @param owner Acquisition state. @param id Attempt ID. @return OK or UNCHANGED if absent.
 * @remarks This is the only way to release a started slot. A loader that cannot be
 * queued may settle either its reservation or acknowledged attempt, returning its
 * record to pending. Do not settle a response waiting for a retryable native failure. */
int gm_elevation_acquisition_settle(GmElevationAcquisition *owner, uint32_t id);
/** Invalidate attempts and collection candidates, preserving acquired samples.
 * @param owner Acquisition state. @return Status. All live records become pending.
 * @remarks Clears record/last Errors, queues ABORTs and advances generation. It does
 * not pump, clear limited, release started slots, or schedule automatic backoff. */
int gm_elevation_acquisition_retry(GmElevationAcquisition *owner);
/** Create an independent pending Tiles snapshot directly from native records.
 * @param owner Acquisition state. @param previous Completed snapshot for reuse, or NULL.
 * @param generation Destination for the captured safe-integer generation; required.
 * @return Owned pending snapshot or NULL, leaving generation unchanged on failure.
 * @remarks Neither the owner nor previous is mutated. Independent snapshots retain
 * samples until destroyed. Only promote a completed candidate after scene admission
 * and a matching generation; JS keeps the previous accepted opaque owner until then. */
GmElevationTiles *gm_elevation_acquisition_create_tiles(GmElevationAcquisition *owner,
    const GmElevationTiles *previous, double *generation);
/** Read fixed statistics without payload access, allocation or observation work.
 * @param owner Acquisition state. @return Borrowed double[16] or NULL:
 * records,budget,limited,loadingRecords,ready,noData,failed,unsettled,started,
 * inputReferenceBytes,lastErrorId,generation,selected,resourceNodes,ownerBytes,commands.
 * @remarks loadingRecords includes pending records and excludes removed attempts;
 * unsettled includes obsolete IO. Reference bytes may overlap other native owners.
 * ownerBytes is exclusive base/node allocation, already included in elevation memory.
 * Reacquire after mutation or heap growth. JS scene/timer status remains separate. */
const double *gm_elevation_acquisition_info(GmElevationAcquisition *owner);
/** Release records, Samples and all resource bookkeeping without JS callbacks.
 * @param owner Owned acquisition state or NULL, destroyed at most once.
 * @remarks JS marks disposed first, cancels timers and releases registered browser
 * resources. Late results must release their own Samples without calling this owner.
 * Independently created Tiles snapshots remain alive. */
void gm_elevation_acquisition_destroy(GmElevationAcquisition *owner);
#endif
