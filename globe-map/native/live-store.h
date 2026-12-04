// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_STORE_H
#define GLOBE_MAP_LIVE_STORE_H
#include "history.h"

/** Mutable latest observations for one source, independent of its drawing state. */
typedef struct GmLiveStore GmLiveStore;
/** Immutable selected observations; retains neither the source nor its complete input. */
typedef struct GmLiveSelection GmLiveSelection;
/** Unpublished admission used by a future retained-history owner to compose log preflight. */
typedef struct GmLiveAdmission GmLiveAdmission;
/** Immutable complete receipt, sharing individual observations with current views. */
typedef struct GmLiveReceipt GmLiveReceipt;
/** Canonical typed identity shared within a source; immutable while retained. */
typedef struct LiveKey GmLiveKey;
/** Immutable original observation; zero signs remain available to latest readback. */
typedef struct LiveObservation GmLiveObservation;
/** Borrowed receipt metadata for native log composition. */
typedef struct {
    uint64_t sequence; /**< Assigned global receipt sequence; zero before staging. */
    uint64_t generation; /**< Source generation assigned during staging. */
    uint64_t segment; /**< Continuity segment assigned during staging. */
    uint64_t full_bytes; /**< Full snapshot raw-tuple JSON bytes. */
    uint64_t operation_bytes; /**< Complete batch-operation JSON bytes after staging. */
    uint64_t previous_arrival; /**< Prior staged arrival receipt sequence, or zero. */
    double received; /**< Integer arrival UTC milliseconds. */
    double event; /**< Event UTC milliseconds when flags bit zero is set. */
    double issued; /**< Collection issue UTC milliseconds when flags bit two is set. */
    uint32_t kind; /**< Zero snapshot, one operation batch. */
    uint32_t count; /**< Number of parsed input rows. */
    uint32_t flags; /**< Event value=1, issue property=2, issue value=4, uncertain=8. */
    uint32_t arrival; /**< Nonzero when eligible for arrival-clock recording. */
    uint32_t event_eligible; /**< Nonzero when eligible for event-clock recording. */
} GmLiveReceiptInfo;
/** Borrowed operation and its assigned event eligibility/sequence. */
typedef struct {
    GmLiveKey *id; /**< Borrowed canonical identity. */
    GmLiveObservation *observation; /**< Borrowed sample, or NULL for deletion. */
    uint64_t sequence; /**< Assigned operation sequence; zero before staging. */
    double event; /**< Operation event UTC milliseconds when has_event is nonzero. */
    uint32_t has_event; /**< Whether an event time was provided or resolved by input. */
    uint32_t eligible; /**< Whether the operation is eligible for the event clock. */
} GmLiveReceiptRow;

/** Scalar receipt-clock state of an unpublished admission. */
typedef struct {
    double last_received; /**< Most recent receipt when has_received is nonzero. */
    double reliable_received; /**< Last reliable receipt when has_reliable is nonzero. */
    int has_received; /**< Whether a receipt has been observed since resume/reset. */
    int has_reliable; /**< Whether a reliable receipt exists since resume/reset. */
    int uncertain; /**< A receipt moved backward before an explicit resume. */
    int future; /**< Most recently staged input contains a future event. */
} GmLiveAdmissionState;
/** Fixed-size latest metadata without enumerating observations. */
typedef struct {
    GmLiveReceiptInfo receipt; /**< Latest stamp and eligibility; payload-only fields remain zero. */
    uint64_t bytes; /**< Latest view logical charge, excluding the receipt's 96 bytes. */
    uint32_t present; /**< Whether the clock has a latest receipt. */
    uint32_t complete; /**< Whether a complete baseline is known. */
    uint32_t count; /**< Live observations. */
    uint32_t deleted; /**< Event deletion evidence. */
} GmLiveLatestInfo;

/** Borrowed state of one canonical identity in a latest view or reconstruction base. */
typedef struct {
    GmLiveObservation *observation; /**< Live value, or NULL for absence/deletion. */
    GmLiveReceiptInfo receipt; /**< Provenance stamp; payload fields are zero. */
    uint64_t lifetime; /**< Continuous birth token, zero for absence/deletion. */
    uint32_t present; /**< Zero absent; one with a NULL observation denotes deletion evidence. */
    uint32_t normalized; /**< Read back numeric observation zeros as JSON-normalized positive zero. */
} GmLivePointState;

/** Borrowed row of an independently owned latest selection. */
typedef struct {
    GmHistoryId id; /**< Canonical typed ID; numeric zero is positive and text is selection-owned. */
    GmLivePointState state; /**< Original observation and selected provenance; present is always one, including deletion rows with a NULL observation. */
    double age_basis; /**< Stored age origin before numeric-zero normalization. */
} GmLiveSelectionRow;

#define GM_LIVE_INPUT_HEADER 8u
#define GM_LIVE_RECEIPT_HEADER 48u
#define GM_LIVE_INPUT_RECORD 144u
#define GM_LIVE_OUTPUT_RECORD 192u
#define GM_LIVE_INPUT_MAX_BYTES (64u * 1024u * 1024u)
#define GM_LIVE_MEMBERSHIP_MAX_BYTES (32u * 1024u * 1024u)
#define GM_LIVE_MAX_SUBJECTS 100000u

/* Input header: u32 receipt count, u32 reserved zero. One unit contains either
 * snapshots or one operation batch. Receipt prefix: u32 size/kind/rowCount/flags
 * at 0/4/8/12; f64 received/event/collectionIssued at 16/24/32; reserved zero at
 * 40/44. Kind is snapshot=0 or batch=1. Flags: event value=1, issued property=2,
 * issued value=4; an explicit null issue differs from an omitted property.
 *
 * Record prefix: u32 size/op/idType/idLength at 0/4/8/12; f64 numeric ID at 16,
 * operation event at 24, observation/end/pointIssued at 32/40/48, longitude/
 * latitude/z at 56/64/72, original height at 80, numeric segment at 88;
 * u32 flags/segmentType/segmentLength/referenceToken/referenceUtf16Units at
 * 96/100/104/108/112; height unit/placement at 116/120, metadata kind/
 * interpolation/timeBasis at 124/128/132, attribute bytes at 136, reserved 140.
 * Flags: operation event=1, observation=2, end=4, point issue=8, height object=16,
 * height value=32, metadata=64, inclusive end=128. Op is sample=0/delete=1.
 * ID type is numeric=1/text=2; segment additionally accepts null=0. Each tail
 * field is independently padded to eight bytes: ID UTF-8, segment UTF-8,
 * reference UTF-16LE, then the existing packed scalar attribute representation.
 * Snapshot records are samples with no operation event. Batch operation event
 * fallback is resolved by the encoder. Deletions zero every non-ID/event field.
 * Reference tokens belong to the factory context; exact UTF-16 is used once to
 * count JSON bytes, and explicit readback resolves the token in that context.
 * The 64 MiB bound is transport capacity, not a limit on resident native state.
 */

/** @param retention_ms Nonnegative safe integer controlling event eligibility/deletion expiry.
 * @param future_tolerance_ms Nonnegative safe integer allowed future event distance.
 * @param valid_time One disables event retention/future filters; zero uses observation time.
 * @return Owned empty store or NULL for invalid settings/allocation failure. */
GmLiveStore *gm_live_store_create(double retention_ms, double future_tolerance_ms, int valid_time);
/** @param store Owner. @param bytes Transport capacity, at most 64 MiB.
 * @return Borrowed input buffer or NULL preserving the previous allocation.
 * @remarks Any allocation may grow Wasm memory; recreate borrowed JavaScript views. */
void *gm_live_store_reserve(GmLiveStore *store, uint32_t bytes);
/** Validate and atomically admit a complete unit, including receipt metadata.
 * @param store Owner. @param bytes Used input length.
 * @return Zero success, one allocation/capacity failure, two exhausted sequence/reference
 * identity, negative invalid row index minus one across the complete unit
 * (unit/receipt header errors use minus one).
 * @remarks Failure preserves both latest views, pending changes, deadlines and the shared
 * sequence. Input is never retained. A batch stages changed identities only. Sequence,
 * generation and lifetime are uint64_t internally and bounded by Number.MAX_SAFE_INTEGER.
 * Numeric ID/segment keys identify positive and negative zero equally; selected
 * observations nevertheless preserve each original numeric zero's sign.
 * This latest-state kernel does not yet implement retained-history issue precedence or
 * late-event lifetime reconstruction or timeless evidence in retained receipts;
 * the history owner must compose those in preflight. Budget/gap transitions in a
 * multi-snapshot unit must likewise be composed per receipt before final publication. */
int gm_live_store_accept(GmLiveStore *store, uint32_t bytes);
/** @param store Owner. @return Last accept/selection status using the accept result convention. */
int gm_live_store_error(const GmLiveStore *store);
/** @param store Owner or NULL. @return Detail of the most recent parse rejection:
 * zero unspecified/success, one mixed timeless/timed identity, two snapshot identity limit.
 * Reads retained diagnostics without allocation or point traversal. */
int gm_live_store_input_error(const GmLiveStore *store);
/** @param store Owner.
 * @return Borrowed double[12]: arrival count, event count, event deletion count,
 * has arrival, has event, last received time, has last received time, receipt uncertain,
 * future event, latest logical bytes, generation, continuity segment.
 * @remarks Logical bytes preserve the existing JSON accounting, not physical memory. */
const double *gm_live_store_info(GmLiveStore *store);
/** Select an independent complete or changed latest result.
 * @param store Owner. @param clock Zero arrival, one event.
 * @param max_age Nonnegative safe integer, or minus one for no age limit.
 * @param changes Zero explicitly selects all visible points, one consumes changed IDs/deadlines.
 * @param reset Nonzero forces a full change result after replacing a display.
 * @return Owned selection or NULL on failure. Only successful changed selection updates
 * the projection cursor. Age changes, clock changes and time rollback force a reset.
 * @remarks Expiry hides observations without deleting them; relaxing maximum age can restore them. */
GmLiveSelection *gm_live_store_select(GmLiveStore *store, int clock, double max_age, int changes, int reset);
/** Select one identity without enumerating other points or consuming projection work.
 * @param store Owner. @param clock Zero arrival, one event. @param type Typed ID kind.
 * @param number Numeric ID. @param text Borrowed exact UTF-8 ID. @param length Text bytes.
 * @param max_age Nonnegative safe integer, or minus one.
 * @return Owned zero/one-row selection or NULL on failure. */
GmLiveSelection *gm_live_store_query(GmLiveStore *store, int clock, uint32_t type,
    double number, const unsigned char *text, uint32_t length, double max_age);
/** Look up a canonical identity without allocation or modifying its reference count.
 * @param store Owner. @param type Numeric one or text two. @param number Numeric ID.
 * @param text Exact UTF-8 ID. @param length UTF-8 bytes.
 * @return Borrowed key or NULL; store error distinguishes invalid input from absence. */
GmLiveKey *gm_live_store_identity(GmLiveStore *store, uint32_t type,
    double number, const unsigned char *text, uint32_t length);
/** Inspect latest membership independently of display age/validity filtering.
 * @param store Owner. @param clock Zero arrival or one event. @param id Canonical key.
 * @param generation Latest receipt generation to inspect.
 * @return One for retained live membership; zero for absence or invalid arguments. */
int gm_live_store_contains(const GmLiveStore *store, int clock, const GmLiveKey *id, uint64_t generation);
/** @param selection Owned selection.
 * @return Borrowed double[16]: UTC, has UTC, status (0 ready/1 empty/2 out-of-range),
 * returned rows, expired count, reset, inspected IDs, scheduled expirations, received,
 * event, has event, receipt uncertain, complete, generation, continuity segment,
 * total visible points (which can exceed returned rows for a change result). */
const double *gm_live_selection_info(const GmLiveSelection *selection);
/** Count selected rows without serializing them.
 * @param selection Borrowed owner, or NULL.
 * @return Selected row count, including deletion rows; zero for NULL.
 * @remarks Allocates nothing, changes no references and advances no work counters. */
uint32_t gm_live_selection_count(const GmLiveSelection *selection);
/** Borrow one selected row without serializing or retaining its values.
 * @param selection Borrowed owner, which may outlive its source store.
 * @param index Zero-based selected row index.
 * @param out Independent destination for borrowed fields.
 * @return One on success; zero for NULL arguments or an invalid index, leaving out unchanged.
 * @remarks Observation/text pointers remain valid until selection destruction. The
 * observation and age_basis keep their original zero signs. When state.normalized
 * is set, callers expose observation zeros as positive zero; age_basis is normalized
 * only if the observation has an explicit observed time. Receipt clocks remain
 * unchanged. Stamps and lifetime match the selected row, with payload-only fields zero.
 * Synthetic deletion rows have no observation or provenance. No allocation,
 * reference-count change, output-buffer write or work-counter increment occurs. */
int gm_live_selection_row(const GmLiveSelection *selection, uint32_t index, GmLiveSelectionRow *out);
/** Explicitly serialize a selected slice only.
 * @param selection Owner. @param first First row. @param count Requested rows.
 * @return Borrowed header {u32 count,u32 totalBytes} and records, or NULL on failure.
 * Records reuse the input prefix, then f64 received/ageBasis/lifetime/receiptSequence/
 * generation/continuitySegment at 144/152/160/168/176/184. Tails follow offset 192.
 * Reference UTF-16 is omitted (unit count zero); the factory resolves its token.
 * A deletion row has op one. The buffer lasts until another read or destruction. */
const unsigned char *gm_live_selection_read(GmLiveSelection *selection, uint32_t first, uint32_t count);
/** @param selection Owner or NULL. Shared observations survive while another owner retains them. */
void gm_live_selection_destroy(GmLiveSelection *selection);

/** Prepare a unit without publishing it, for native retained-history composition.
 * @param store Owner, which must outlive the admission. @param bytes Used input bytes.
 * @return Owned admission or NULL with store error set. Does not advance the global sequence.
 * @remarks The future log owner can retain selected receipt references before commit;
 * no JavaScript callback runs between preflight and publication. */
GmLiveAdmission *gm_live_store_prepare(GmLiveStore *store, uint32_t bytes);
/** Parse and validate all input rows once without preparing any latest view.
 * @param store Owner. @param bytes Used transport bytes.
 * @return Owned admission or NULL with store error set.
 * @remarks Native composers stage receipts in input order, then commit once. */
GmLiveAdmission *gm_live_store_parse(GmLiveStore *store, uint32_t bytes);
/** Begin a zero-receipt transaction for source controls.
 * @param store Owner. @return Unpublished candidate or NULL with store error set. */
GmLiveAdmission *gm_live_store_begin(GmLiveStore *store);
/** Set admission policy without changing the published store.
 * @param admission Candidate. @param retention_ms Nonnegative safe duration.
 * @param valid_time Zero observation time or one valid time.
 * @return Zero success, minus one invalid policy, two completed candidate. */
int gm_live_admission_policy(GmLiveAdmission *admission, double retention_ms, int valid_time);
/** Mark both candidate latest views incomplete; the caller updates continuity separately.
 * @param admission Candidate, including after staging its final receipt.
 * @return Zero success or two completed candidate. A later full snapshot restores completeness. */
int gm_live_admission_gap(GmLiveAdmission *admission);
/** Resume receipt-clock tracking while retaining original latest values and their stamps.
 * @param admission Zero-receipt candidate. @param generation New positive safe generation.
 * @param segment New positive safe continuity segment.
 * @return Zero success or two invalid/completed candidate.
 * @remarks Publication clears event deletion evidence and snapshot barriers, marks
 * latest values incomplete and clears receipt uncertainty. Projection membership survives. */
int gm_live_admission_resume(GmLiveAdmission *admission, uint64_t generation, uint64_t segment);
/** Clear candidate latest values, receipt state and projection work.
 * @param admission Zero-receipt candidate. @param generation New positive safe generation.
 * @param segment New positive safe continuity segment. @return Zero success or two invalid candidate. */
int gm_live_admission_reset(GmLiveAdmission *admission, uint64_t generation, uint64_t segment);
/** Clear latest values and projection work while preserving receipt-clock metadata.
 * @param admission Zero-receipt candidate. @return Zero success or two invalid/completed candidate.
 * @remarks Used by transactional close; generation, uncertainty and future-event flags survive. */
int gm_live_admission_clear(GmLiveAdmission *admission);
/** @param admission Candidate. @param out Destination for its current receipt-clock state. */
void gm_live_admission_state(const GmLiveAdmission *admission, GmLiveAdmissionState *out);
/** @param admission Candidate. @param clock Zero arrival or one event.
 * @param out Destination for candidate latest metadata. Invalid input writes zeros. */
void gm_live_admission_latest(const GmLiveAdmission *admission, int clock, GmLiveLatestInfo *out);
/** @param admission Candidate. @param clock Zero arrival or one event. @param id Canonical ID.
 * @param out Borrowed point state, valid while its candidate/underlying owner remains unchanged. */
void gm_live_admission_point_state(const GmLiveAdmission *admission, int clock,
    const GmLiveKey *id, GmLivePointState *out);
/** Read latest display provenance, including snapshot-only lifetime corrections.
 * @param admission Candidate. @param clock Zero arrival or one event. @param id Canonical ID.
 * @param out Borrowed point state. Native reconstruction provenance remains separately available. */
void gm_live_admission_latest_point_state(const GmLiveAdmission *admission, int clock,
    const GmLiveKey *id, GmLivePointState *out);
/** Correct only the latest display lifetime after a snapshot-only historical reconstruction.
 * @param admission Candidate after a snapshot. @param id Existing event point identity.
 * @param lifetime Positive safe existence token.
 * @return Admission status; leaves values, native lifetime and insertion order unchanged.
 * @remarks The next eligible event batch invalidates all such overrides in constant time.
 * A following adopted snapshot inherits displayed lifetimes. Finalize before committing. */
int gm_live_admission_event_lifetime(GmLiveAdmission *admission, GmLiveKey *id, uint64_t lifetime);
/** Enumerate candidate identities in live insertion order followed by deletion insertion order.
 * @param admission Candidate. @param clock Zero arrival or one event.
 * @param out Borrowed key destinations, or NULL for required capacity only.
 * @param capacity Available entries; no output is written when insufficient.
 * @return Required number of identities. Intended for full-snapshot reconstruction. */
uint32_t gm_live_admission_ids(const GmLiveAdmission *admission, int clock, GmLiveKey **out, uint32_t capacity);
/** Override one reconstructed event identity without changing latest collection provenance.
 * @param admission Candidate after staging. @param id Canonical identity.
 * @param state Borrowed replacement, retained independently on success.
 * @return Admission status. Replaced live/deleted identities move to their insertion-order tail.
 * @remarks An existing candidate event latest is required; otherwise returns minus one.
 * Sparse batch updates retain only changed IDs. Full snapshot reconstruction
 * may copy the complete candidate view. Call finalize after the last override. */
int gm_live_admission_event_point(GmLiveAdmission *admission, GmLiveKey *id, const GmLivePointState *state);
/** Merge reconstructed complete coverage and snapshot boundary into the candidate event view.
 * @param admission Candidate. @param complete Reconstructed completeness, combined by logical OR.
 * @param snapshot_time Event snapshot boundary, combined by maximum; minus infinity means none.
 * @return Admission status, or minus one without a candidate event latest. Call finalize after the last override. */
int gm_live_admission_event_coverage(GmLiveAdmission *admission, int complete, double snapshot_time);
/** Prepare projection/deletion metadata after event reconstruction.
 * @param admission Candidate with every parsed receipt consumed.
 * @return Admission status; performs all allocations required before the allocation-free commit.
 * @remarks Staging alone already prepares this state. Repeated finalization without changes is a no-op. */
int gm_live_admission_finalize(GmLiveAdmission *admission);
/** @param store Published owner. @param clock Zero arrival or one event.
 * @param out Destination for latest metadata. Invalid input writes zeros. */
void gm_live_store_latest(const GmLiveStore *store, int clock, GmLiveLatestInfo *out);
/** Read published live points without filtering by evaluation time or changing cursors.
 * @param store Published owner. @param clock Zero arrival or one event.
 * @param timeless_only Zero reads all live observations, one only explicit timeless values.
 * @param out Borrowed state destinations, or NULL for the required count.
 * @param capacity Available entries; insufficient capacity writes nothing.
 * @return Required live count, zero for invalid arguments. States follow live insertion
 * order and include display lifetime overrides and the stored normalization marker.
 * @remarks No allocation, retain, deadline update or dirty/projection consumption occurs.
 * Observation pointers remain borrowed until the published owner changes or is destroyed. */
uint32_t gm_live_store_latest_points(const GmLiveStore *store, int clock, int timeless_only,
    GmLivePointState *out, uint32_t capacity);
/** Stage the next parsed receipt against prior staged views, without publication.
 * @param admission Candidate. @param generation Current safe positive generation.
 * @param segment Current safe positive continuity segment, including earlier receipt gaps.
 * @return Zero success or the live-store status convention; failure requires destruction.
 * @remarks No receipt is reparsed. Every receipt must be staged or skipped before commit.
 * Global sequence capacity is checked here, after any retained-history suppression. */
int gm_live_admission_stage(GmLiveAdmission *admission, uint64_t generation, uint64_t segment);
/** Consume the next validated receipt without accepting any of its observations or clocks.
 * @param admission Candidate with an unconsumed parsed receipt.
 * @return Zero success, two for an exhausted/completed candidate; does not allocate.
 * @remarks No sequence is assigned. A unit containing only skipped receipts preserves
 * the store revision unless a separate policy/continuity control changes its state. */
int gm_live_admission_skip(GmLiveAdmission *admission);
/** Set final source continuity after the last receipt, including a budget-induced gap.
 * @param admission Candidate. @param generation Positive safe generation.
 * @param segment Positive safe continuity segment.
 * @return Zero success, two invalid/completed candidate. Existing receipt stamps remain unchanged. */
int gm_live_admission_continuity(GmLiveAdmission *admission, uint64_t generation, uint64_t segment);
/** @param admission Candidate. @return Parsed receipt count. */
uint32_t gm_live_admission_count(const GmLiveAdmission *admission);
/** @param receipt Borrowed parsed or staged receipt. @param out Metadata destination.
 * Sequence/generation/segment and event eligibility are assigned only by staging. */
void gm_live_receipt_info(const GmLiveReceipt *receipt, GmLiveReceiptInfo *out);
/** @param receipt Borrowed parsed or staged receipt. @param index Row index. @param out Borrowed values.
 * @return One when the row exists. */
int gm_live_receipt_row(const GmLiveReceipt *receipt, uint32_t index, GmLiveReceiptRow *out);
/** @param admission Candidate after staging. @param key Canonical ID.
 * @return Borrowed latest arrival observation, or NULL for absence. */
GmLiveObservation *gm_live_admission_point(const GmLiveAdmission *admission, const GmLiveKey *key);
/** Enumerate staged arrival points only when a complete checkpoint is required.
 * @param admission Candidate after staging. @param out Borrowed observation destinations,
 * or NULL to measure. @param capacity Destination elements.
 * @return Required elements; insufficient capacity performs no writes. */
uint32_t gm_live_admission_points(const GmLiveAdmission *admission,
    GmLiveObservation **out, uint32_t capacity);
/** @param key Canonical key. @return Stable hash for native indexes. */
uint32_t gm_live_key_hash(const GmLiveKey *key);
/** @param key Canonical key. @return JSON scalar byte charge. */
uint64_t gm_live_key_bytes(const GmLiveKey *key);
/** @param key Canonical key or NULL. @return One on retained reference. */
int gm_live_key_retain(GmLiveKey *key);
/** @param key Owned reference or NULL. */
void gm_live_key_destroy(GmLiveKey *key);
/** @param value Immutable observation. @return Borrowed canonical ID. */
GmLiveKey *gm_live_observation_id(const GmLiveObservation *value);
/** Borrowed original fields needed by independent evaluation and explicit output. */
typedef struct {
    GmHistoryId id; /**< Original typed identity, including its numeric zero sign. */
    GmHistoryId segment; /**< Original typed segment; type zero denotes null. */
    double position[3]; /**< Original longitude, latitude and normalized source z. */
    double observed; /**< Original observation instant when has_observed is one. */
    double end; /**< Original validity end when has_end is one. */
    GmHistoryHeight height; /**< Original height object and interpretation. */
    GmHistoryMetadata metadata; /**< Original source semantics. */
    GmAttributes *attributes; /**< Borrowed immutable scalar owner, or NULL. */
    uint32_t has_observed; /**< Whether observation UTC was supplied. */
    uint32_t has_end; /**< Whether an explicit validity end was supplied. */
    uint64_t point_bytes; /**< JSON size of the public point object. */
    uint64_t height_bytes; /**< JSON size of the original height object, or zero. */
    uint64_t metadata_bytes; /**< JSON size of temporal metadata, or zero. */
} GmLiveObservationDetails;
/** @param value Immutable observation. @param out Borrowed details destination.
 * @return One success, zero for NULL arguments without writing out. No allocation occurs. */
int gm_live_observation_details(const GmLiveObservation *value, GmLiveObservationDetails *out);
/** @param value Immutable observation. @return Raw tuple JSON byte charge. */
uint64_t gm_live_observation_bytes(const GmLiveObservation *value);
/** Compare normalized raw JSON meaning, including optional field presence.
 * @param a First immutable observation. @param b Second immutable observation.
 * @return Nonzero when equal, ignoring zero sign and attribute insertion order. */
int gm_live_observation_equal(const GmLiveObservation *a, const GmLiveObservation *b);
/** Decide scalar publication priority without changing or retaining either value.
 * @param current Borrowed adopted sample, or NULL when absent/deleted.
 * @param candidate Borrowed incoming sample, or NULL for deletion.
 * @return One accepts the candidate, zero rejects an older publication of the same
 * observed target (or an incoming timeless sample).
 * @remarks Equal publication times favor the later operation. This predicate does not
 * validate receipt time/sequence or complete snapshot replacement boundaries. */
int gm_live_observation_accepts(const GmLiveObservation *current, const GmLiveObservation *candidate);
/** @param value Immutable observation. @return Nonzero for timeless metadata. */
int gm_live_observation_timeless(const GmLiveObservation *value);
/** @param value Immutable observation. @param end Explicit validity-end destination.
 * @return One when an explicit end is present; zero leaves the destination unchanged. */
int gm_live_observation_end(const GmLiveObservation *value, double *end);
/** @param value Borrowed sample or NULL.
 * @return One when the raw observation has both an explicit end and a non-null
 * point publication time, including timeless or event-ineligible samples. */
int gm_live_observation_versioned_end(const GmLiveObservation *value);
/** @param value Immutable observation.
 * @return Nonzero for explicit validity end, segment or temporal metadata requiring a reconstruction baseline. */
int gm_live_observation_interval(const GmLiveObservation *value);
/** @param value Immutable observation or NULL. @return One on retained reference. */
int gm_live_observation_retain(GmLiveObservation *value);
/** @param value Owned reference or NULL. */
void gm_live_observation_destroy(GmLiveObservation *value);
/** Publish a prepared unit after checking its store/global sequence identity again.
 * @param admission Candidate. @return Zero success, two stale/exhausted identity.
 * @remarks Allocation-free. A completed admission cannot be published again. */
int gm_live_store_commit(GmLiveAdmission *admission);
/** @param admission Candidate. @param index Receipt index.
 * @return Borrowed parsed receipt or NULL; may be retained independently.
 * @remarks Input metadata and rows are available before staging. Staging assigns
 * sequence, generation, continuity and eligibility, after which the receipt is immutable. */
GmLiveReceipt *gm_live_admission_receipt(const GmLiveAdmission *admission, uint32_t index);
/** @param receipt Immutable receipt. @return One success, zero reference-count exhaustion. */
int gm_live_receipt_retain(GmLiveReceipt *receipt);
/** @param receipt Owned reference or NULL. */
void gm_live_receipt_destroy(GmLiveReceipt *receipt);
/** @param admission Candidate or NULL. Releases only its untransferred state and receipt references. */
void gm_live_admission_destroy(GmLiveAdmission *admission);

/** @param enabled Nonzero enables cumulative work, initially disabled.
 * @return Borrowed double[8]: input rows, per-clock staged ID slots, arrival operations, event operations,
 * identity comparisons, expiry visits, selected point copies, output rows. */
const double *gm_live_store_observe(int enabled);
/** @return Borrowed double[10] current: stores, exclusive store bytes, observations,
 * exclusive observation bytes, canonical keys, exclusive key bytes, selections,
 * exclusive selection bytes, referenced attribute bytes, temporary admission bytes.
 * @remarks Store bytes include transport reservations and view/cursor indices. Attribute
 * references can share physical storage with other owners and must not be summed as
 * exclusive allocation. Allocator overhead and Wasm page capacity are excluded. */
const double *gm_live_store_memory(void);
/** @param store Owner or NULL. Independently retained selections/receipts remain valid.
 * @remarks Outstanding unpublished admissions must be destroyed first. */
void gm_live_store_destroy(GmLiveStore *store);

#endif
