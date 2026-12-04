// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_EVALUATION_H
#define GLOBE_MAP_LIVE_EVALUATION_H
#include "live-store.h"
#include "layout.h"

/** Immutable evaluated live observations, independent of their history/store. */
typedef struct GmLiveEvaluation GmLiveEvaluation;

/** Completion metadata supplied by the history selector. */
typedef struct {
    double time; /**< Requested UTC, used when has_time is one. */
    double received; /**< Selected receipt UTC, used when has_received is one. */
    double event; /**< Selected event UTC, used when has_event is one. */
    uint64_t generation; /**< Positive safe recording generation. */
    uint64_t revision; /**< Nonnegative safe history revision captured by this result. */
    uint32_t has_time; /**< Whether the result has an evaluation instant. */
    uint32_t has_received; /**< Whether a receipt was selected. */
    uint32_t has_event; /**< Whether its event timestamp exists. */
    uint32_t status; /**< Ready zero, empty one, gap two, out-of-range three. */
    uint32_t clock; /**< Arrival zero or event one. */
    uint32_t complete; /**< Whether the selected membership has complete coverage. */
    uint32_t receipt_uncertain; /**< Whether its receipt time was uncertain. */
    uint32_t only_pinned; /**< Initial pinned-only metadata; later retention does not reprice this result. */
    uint32_t expired_count; /**< Already excluded observations, before the supplied rows are filtered. */
} GmLiveEvaluationInfo;

/** Borrowed candidates selected by the history algorithm. */
typedef struct {
    GmLivePointState left; /**< Present left observation, lifetime and receipt provenance. */
    const GmLivePointState *right; /**< Optional selected interpolation endpoint; NULL holds the left value. */
    double start; /**< Membership-clock interval start when right is present. */
    double end; /**< Strictly later interval end when right is present. */
} GmLiveEvaluationInput;

/** One evaluated row; pointer fields are borrowed until the result is destroyed. */
typedef struct {
    GmHistoryId id; /**< Evaluated typed ID, preserving raw zeros unless normalized. */
    GmHistoryId segment; /**< Original typed movement segment; type zero denotes null. */
    double position[3]; /**< Evaluated geographic coordinates and z. */
    GmHistoryHeight height; /**< Evaluated original height, including its interpretation. */
    GmHistoryMetadata metadata; /**< Left observation's declared temporal meaning. */
    GmAttributes *attributes; /**< Shared immutable left scalar attributes, or NULL. */
    double observed; /**< Left observation UTC when has_observed is one. */
    double received; /**< Actual left receipt UTC. */
    double age_basis; /**< Observation UTC, falling back to the selected receipt clock. */
    double interpolation_start; /**< Recorded interval start when interpolated is one. */
    double interpolation_end; /**< Recorded interval end when interpolated is one. */
    uint64_t lifetime; /**< Exact safe continuous-existence token. */
    uint64_t sequence; /**< Left receipt or operation sequence. */
    uint64_t generation; /**< Left receipt generation. */
    uint64_t continuity; /**< Left transport continuity segment. */
    uint32_t has_observed; /**< Whether an original observation instant exists. */
    uint32_t interpolated; /**< Whether compatible coordinate interpolation succeeded. */
    uint32_t normalized; /**< Shared numeric attribute zeros require JSON-positive-zero readback. */
} GmLiveEvaluationRow;

/** Validate candidates and create an independent completed result.
 * @param info Borrowed metadata; missing timestamp fields must be zero.
 * @param rows Borrowed ordered candidates; NULL is allowed for count zero.
 * @param count Number of candidates with unique typed IDs, bounded by representable indices and allocation sizes.
 * @param max_age Nonnegative safe inclusive age, or minus one for no age limit.
 * @param error Optional status destination: zero success, one allocation/capacity,
 * two reference/charge exhaustion, negative invalid row index minus one.
 * @return Owned result or NULL, without changing any input owner on failure.
 * @remarks The caller chooses endpoints, maximum-gap policy and gap boundaries.
 * This function checks age/validity and lifetime/segment/issue/height compatibility.
 * Application and source-linear metadata permit interpolation; step/discrete hold.
 * Normalized candidates use positive numeric zeros before interpolation. Successful
 * rows retain their left observation; successful interpolation also retains its
 * right observation, while computed coordinates/heights are owned by the result.
 * Nonempty results are ready; ready/empty input becomes empty if all rows expire.
 * Gap/out-of-range with no surviving rows remains unchanged. No renderer clock changes. */
GmLiveEvaluation *gm_live_evaluation_create(const GmLiveEvaluationInfo *info,
    const GmLiveEvaluationInput *rows, uint32_t count, double max_age, int *error);
/** @param result Borrowed result or NULL. @return One retained, zero reference exhaustion. */
int gm_live_evaluation_retain(GmLiveEvaluation *result);
/** @param result Owned reference or NULL. */
void gm_live_evaluation_destroy(GmLiveEvaluation *result);
/** @param result Result. @return Last read status, using create's error convention. */
int gm_live_evaluation_error(const GmLiveEvaluation *result);
/** @param result Result.
 * @return Borrowed double[15]: UTC, has UTC, status, rows, expired count, clock,
 * generation, revision, received, has received, event, has event,
 * receipt uncertain, complete, only pinned. No allocation occurs. */
const double *gm_live_evaluation_info(const GmLiveEvaluation *result);
/** @param result Result or NULL. @return Visible rows, zero for NULL. */
uint32_t gm_live_evaluation_count(const GmLiveEvaluation *result);
/** @param result Result. @param index Visible row. @param out Destination, unchanged on invalid input.
 * @return One success, zero for invalid arguments. Does not allocate. */
int gm_live_evaluation_row(const GmLiveEvaluation *result, uint32_t index, GmLiveEvaluationRow *out);
/** @param result Result. @param id Borrowed typed identity; numeric zeros identify the same row.
 * @return Visible row index, or UINT32_MAX for absence/invalid identity. Does not allocate. */
uint32_t gm_live_evaluation_find(const GmLiveEvaluation *result, const GmHistoryId *id);
/** Explicitly serialize an evaluated slice.
 * @param result Result. @param first First visible row. @param count Requested rows.
 * @return Borrowed {u32 count,totalBytes} and variable records, or NULL with result error.
 * @remarks The 216-byte prefix preserves the live selection's first 192 bytes,
 * using evaluated ID/coordinates/height. Offsets 192/200 are f64 interpolation
 * start/end, 208 is u32 interpolated, 212 is reserved zero. Padded ID/segment UTF-8
 * and scalar attributes follow. The buffer lasts until the next read/destruction.
 * Reference names are resolved through their original factory context. */
const unsigned char *gm_live_evaluation_read(GmLiveEvaluation *result, uint32_t first, uint32_t count);
/** @param result Result or NULL. @return Exact UTF-8 JSON byte charge of its 13-property
 * application evaluation object; zero for NULL. This frozen charge includes points
 * and records, not native capacity or later changes to pinned-only metadata. */
uint64_t gm_live_evaluation_bytes(const GmLiveEvaluation *result);
/** @return Borrowed double[5]: owners, visible rows, interpolated rows, exclusive
 * owner/index/row bytes, explicit output-buffer bytes. Shared observations/attributes
 * are counted by the store counters and are not added to either exclusive byte field. */
const double *gm_live_evaluation_memory(void);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[6]: input rows, expired rows, interpolation attempts,
 * interpolated rows, explicit output rows, identity comparisons. */
const double *gm_live_evaluation_observe(int enabled);
#endif
