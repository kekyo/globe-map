// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_HISTORY_H
#define GLOBE_MAP_LIVE_HISTORY_H
#include "live-log.h"
#include "live-evaluation.h"
#include "time-range.h"
#include <stddef.h>

/** Shared logical history budget; each registered history retains one reference. */
typedef struct GmLiveBudget GmLiveBudget;
/** Policy-controlled retained live history, with independent latest observations. */
typedef struct GmLiveHistory GmLiveHistory;

/** @param max_bytes Nonnegative safe integer aggregate logical byte limit.
 * @return Owned budget or NULL for invalid configuration/allocation failure. */
GmLiveBudget *gm_live_budget_create(double max_bytes);
/** @param budget Borrowed owner. @return Last native status (zero success, one allocation,
 * two exhausted safe identity/charge, minus one invalid arguments). */
int gm_live_budget_error(const GmLiveBudget *budget);
/** @param budget Borrowed owner. @return Borrowed double[3]: max bytes, managed bytes,
 * registered source count. Logical charges exclude all latest observations. */
const double *gm_live_budget_info(GmLiveBudget *budget);
/** Drain all pending owners in first-mark order without allocating.
 * @param budget Borrowed owner. @return Borrowed double[count, ownerPointer...].
 * @remarks Registration reserves sufficient output capacity before linking an owner.
 * Pending marks are cleared before returning. Wasm pointers are exact numeric handles.
 * JavaScript must resolve every returned handle to its existing owner object before
 * invoking any listener. Reentry may overwrite this buffer and reuse disposed pointers. */
const double *gm_live_budget_drain(GmLiveBudget *budget);
/** @param budget Owned reference or NULL. Histories preserve their independent references. */
void gm_live_budget_release(GmLiveBudget *budget);

/** Register a source after allocating all owner and notification capacity.
 * @param budget Shared budget, retained on success. @param clock Zero arrival, one event.
 * @param retention_ms Nonnegative safe receipt duration.
 * @param max_bytes Nonnegative safe source logical byte limit.
 * @param future_tolerance_ms Nonnegative safe permitted event lead.
 * @param valid_time One for valid-time policy, zero for observation policy.
 * @param checkpoint_interval Positive safe integer snapshot interval.
 * @return Owned source or NULL with budget error set; failure does not register a source. */
GmLiveHistory *gm_live_history_create(GmLiveBudget *budget, int clock,
    double retention_ms, double max_bytes, double future_tolerance_ms,
    int valid_time, double checkpoint_interval);
/** @param history Owner. @param bytes Live-store wire capacity.
 * @return Borrowed transport buffer, or NULL preserving previous capacity. */
void *gm_live_history_reserve(GmLiveHistory *history, uint32_t bytes);
/** Atomically admit a source unit and all budget-induced changes to other owners.
 * @param history Owner. @param bytes Used transport bytes.
 * @param flags Bit zero preserves the outer acceptSnapshots wrapper: enforce after
 * every snapshot and once more after the complete collection, including an empty one.
 * Zero denotes a single snapshot or batch. All other bits are invalid.
 * @return Zero accepted; one allocation/capacity failure; two exhausted safe identity/
 * charge; negative input row index minus one (header errors use minus one).
 * @remarks Policy budget rejection accepts latest values, stops recording and adds a
 * gap; it returns zero. Timeless identity evidence includes retained snapshots and
 * every retained batch operation, across generations and clock eligibility. All
 * input rows are validated before collection issue precedence can suppress a
 * snapshot. Suppressed snapshots change neither clocks nor the shared sequence;
 * an outer collection still enforces its shared budget. Numeric/allocation failure rolls back every affected owner,
 * pending notification mark, logical charge and shared input sequence. */
int gm_live_history_accept(GmLiveHistory *history, uint32_t bytes, uint32_t flags);
/** @param history Owner. @return Last operation status using the admission convention; three denotes rejected pin budget. */
int gm_live_history_error(const GmLiveHistory *history);
/** @param history Owner, including a closed owner awaiting destruction, or NULL.
 * @return Detail of the most recent accept rejection: zero unspecified/success,
 * one mixed timeless/timed identity, two snapshot identity limit.
 * @remarks A new accept resets this scalar before validation; controls preserve it.
 * The original status and row index remain available through gm_live_history_error.
 * Reading diagnostics allocates nothing and does not observe coverage or point values. */
int gm_live_history_input_error(const GmLiveHistory *history);
/** @param history Owner, including a successfully closed owner awaiting destruction.
 * @return Borrowed budget, kept alive until this history is destroyed. */
GmLiveBudget *gm_live_history_budget(GmLiveHistory *history);
/** @param history Owner. @param clock Zero arrival, one event.
 * @return Admission status; unchanged clock is a no-op with no enforcement/notification. */
int gm_live_history_clock(GmLiveHistory *history, int clock);
/** @param history Owner. @param retention_ms New safe nonnegative receipt duration.
 * @param max_bytes New safe nonnegative source logical limit.
 * @param valid_time Zero/one new domain policy; minus one preserves the previous domain.
 * @return Admission status, or three when an existing pin exceeds the proposed limit. No policy/cache change occurs on rejection. */
int gm_live_history_limits(GmLiveHistory *history, double retention_ms, double max_bytes, int valid_time);
/** @param history Owner. @param reason Exact valid UTF-8 reason, including BOM/NUL.
 * @param length UTF-8 bytes; empty/whitespace-only reasons are invalid.
 * @param boundary Integer UTC milliseconds, used for both clocks.
 * @return Admission status; starts unknown coverage and advances the continuity segment. */
int gm_live_history_gap(GmLiveHistory *history, const unsigned char *reason, uint32_t length, double boundary);
/** @param history Owner. @param enabled Zero or one recording preference.
 * @return Admission status; unchanged preference performs no work. */
int gm_live_history_recording(GmLiveHistory *history, int enabled);
/** @param history Owner. @return Admission status. Advances generation/segment,
 * clears uncertainty/budget stop, enables recording and retains incomplete latest values. */
int gm_live_history_resume(GmLiveHistory *history);
/** @param history Owner. @return Admission status. Advances generation/segment and
 * clears all source content while preserving the recording preference. */
int gm_live_history_reset(GmLiveHistory *history);
/** @param history Owner. @param max_age Safe nonnegative inclusive age, or minus one.
 * @param changes One consumes changed IDs/deadlines; zero selects all visible values.
 * @param reset One forces a complete change selection.
 * @return Independently owned latest selection, or NULL with history error set. */
GmLiveSelection *gm_live_history_select(GmLiveHistory *history, double max_age, int changes, int reset);
/** Read source metadata without observing retained coverage.
 * @param history Owner, including a successfully closed owner, or NULL.
 * @return Borrowed double[4]: clock, current generation, history revision,
 * reconstructed identities for the last accepted receipt; NULL for NULL.
 * @remarks No allocation, range-cache observation, point readback or work counting
 * occurs. Reconstruction counts every distinct batch identity, or the starting
 * baseline's live count for a full rebuild. Suppressed receipts and controls
 * preserve the count; an accepted receipt first resets it to zero. */
const double *gm_live_history_projection_info(GmLiveHistory *history);
/** Evaluate retained history, interpolation candidates and latest timeless observations.
 * @param history Open history; its current clock chooses the recording domain.
 * @param utc Integer UTC evaluation instant.
 * @param max_age Safe nonnegative inclusive age, or minus one for unlimited age.
 * @param generation Positive safe recording generation.
 * @param max_gap Safe nonnegative application interpolation span, or minus one
 * to disable application interpolation. Source-linear interpolation remains enabled.
 * @return Independently owned evaluation, including empty/gap/out-of-range results,
 * or NULL with history error set on invalid input/allocation/reference exhaustion.
 * @remarks Successful range observations
 * preserve the legacy cache order; failure leaves that cache and retained state unchanged. */
GmLiveEvaluation *gm_live_history_evaluate(GmLiveHistory *history, double utc, double max_age, double generation, double max_gap);
/** Evaluate the latest observations after their clock instant, otherwise historical state.
 * @param history Open history. @param utc Integer UTC evaluation instant.
 * @param max_age Safe nonnegative inclusive age, or minus one for unlimited age.
 * @param max_gap Application interpolation span, with the same convention as evaluate.
 * @return Independent result or NULL with history error set.
 * @remarks The strictly later latest branch preserves display lifetime corrections,
 * observation zero normalization and receipt generation without observing range cache. */
GmLiveEvaluation *gm_live_history_current(GmLiveHistory *history, double utc, double max_age, double max_gap);
/** Evaluate and atomically replace the one fixed historical result.
 * @param history Open owner. @param utc Integer UTC evaluation instant.
 * @param max_age Inclusive safe age or minus one. @param generation Positive safe generation.
 * @param max_gap Application span or minus one; source-linear policy remains enabled.
 * @return Zero success, one allocation/capacity, two reference/safe-charge exhaustion,
 * three source/shared pin budget rejection, or negative invalid input.
 * @remarks Successful evaluation observes range cache before budget admission.
 * Later rejection preserves that observation, but preserves the old pin and every
 * retained owner/notification. Success may evict its own supporting receipts. */
int gm_live_history_pin(GmLiveHistory *history, double utc, double max_age, double generation, double max_gap);
/** @param history Open owner. @return Status using pin's convention.
 * @remarks Releases the fixed result without changing recording or revision.
 * With no pin, this is a no-op and does not mark a notification. */
int gm_live_history_unpin(GmLiveHistory *history);
/** @param history Open owner.
 * @return Independently owned reference to the current fixed evaluation, or NULL.
 * No pin sets error zero; failed retain sets error two. The evaluation's frozen
 * metadata/charge is unchanged; obtain dynamic onlyPinned from pin_info. */
GmLiveEvaluation *gm_live_history_pinned(GmLiveHistory *history);
/** @param history Owner, including a successfully closed owner.
 * @return Borrowed double[4]: present, onlyPinned, pending, frozen logical bytes.
 * Reads retained scalars only: no allocation, dependency scan or range-cache observation. */
const double *gm_live_history_pin_info(GmLiveHistory *history);
/** @param history Owner or NULL.
 * @return Current positive safe generation, or zero for NULL. This getter does not
 * allocate or populate the explicit range cache. */
double gm_live_history_generation(const GmLiveHistory *history);
/** Read the committed latest receipt time without observing retained coverage.
 * @param history Open owner, using its current arrival/event clock, or NULL.
 * @param output Non-NULL double[2], disjoint from the owner. Success writes presence
 * and time; a valid empty history writes [0, positive zero]. Failure changes neither value.
 * @return Zero success, minus one for a NULL/closed owner or NULL output. An allocated
 * owner sets error to minus one on failure and zero on success.
 * @remarks Reads committed latest metadata, not an uncommitted admission. Receipt
 * presence is independent of recording, retained coverage, point count and generation.
 * No allocation, enumeration, time-index search, adopted-end observation, revision,
 * retention, pin, budget or notification change occurs. Keep the owner alive until return. */
int gm_live_history_latest_time(GmLiveHistory *history, double output[2]);
/** @param history Owner.
 * @return Borrowed double[24]: complete, clock, generation, revision, recording,
 * recordingStatus (0 recording/1 disabled/2 clock rollback/3 budget exceeded),
 * receiptUncertain, futureEvent, futureToleranceMs, retentionMs, maxBytes,
 * hasRange, rangeStart, rangeEnd, hasLatest, latestTime, recordCount, conflictCount,
 * managedBytes, pinnedBytes, latestBytes, pending, onlyPinned, continuitySegment.
 * @remarks Missing numeric values are zero with their corresponding has flag cleared.
 * Pin charge is frozen at capture; pending compares fixed and current revision.
 * Versioned event ends preserve the explicit-query cache until a revision or
 * limit-configuration change, including configuration with identical values. */
const double *gm_live_history_info(GmLiveHistory *history);
/** Observe publication metadata and coverage without materializing range or gap output.
 * @param history Open owner, or NULL.
 * @return Borrowed double[27]: the existing info's 24 fields, all-clock range-row
 * count, all-clock gap count, and current-clock range-row count. The last count
 * also counts distinct retained generations having a range in the current clock.
 * NULL rejects a NULL or closed owner; an allocated closed owner sets error -1.
 * @remarks Observes info first, then all retained generations in the same order
 * as ranges, arrival before event. Successful observation adopts versioned event
 * ends exactly as info followed by ranges, without allocating their output buffers
 * or copying gap reasons. No revision, retention, pin, budget or notification change
 * occurs. Success clears error. The dedicated output survives other queries and
 * invalid calls until the next successful summary or owner destruction. Internal
 * generation/gap traversal is not constant work despite the fixed output size. */
const double *gm_live_history_summary(GmLiveHistory *history);
/** Read one generation's coverage without adopting a new versioned validity end.
 * @param history Open owner, using its current arrival/event clock, or NULL.
 * @param generation Positive safe integer recording generation.
 * @return Borrowed double[3]: presence, start, end. An absent valid generation or
 * range returns presence zero and positive-zero endpoints. Present endpoints retain
 * the existing range query's signed-zero behavior. NULL rejects a NULL/closed owner
 * or invalid generation; an allocated owner sets error -1 before observing ranges
 * or changing the previous output. Success clears error.
 * @remarks Respects retention floors, valid-time policy and previously adopted
 * versioned ends, but never commits a cold observation. It does not enumerate other
 * generations, gaps or record times, allocate storage, or change retained content,
 * revision, pin, budget or pending notifications. The dedicated output remains valid
 * until the next successful generation-range query or owner destruction. */
const double *gm_live_history_generation_range(GmLiveHistory *history, double generation);
/** Subtract current-clock gaps from one generation's non-adopting coverage.
 * @param history Open owner, kept alive and unchanged until return, or NULL.
 * @param generation Positive safe integer recording generation.
 * @param output Caller-owned result array with capacity elements.
 * @param scratch Caller-owned scratch array with the same capacity.
 * @param capacity Capacity of each array; byte overflow is invalid.
 * @param count Non-NULL destination for the actual count on success or required
 * upper bound (matching gaps plus one) on insufficient capacity.
 * @param work Optional double[2] accumulating visited gap nodes and input segments.
 * @return Zero success, one insufficient capacity, minus one invalid arguments.
 * Invalid calls preserve count and both arrays; insufficient capacity preserves both
 * arrays. NULL arrays with zero capacity request the required bound. An absent range
 * succeeds with count zero without requiring arrays. Otherwise adequate capacity
 * requires both arrays. Owner error is zero on success, one on insufficient capacity,
 * and minus one on invalid input.
 * @remarks All supplied writable regions must be disjoint. Gaps are half-open and
 * applied in insertion order, preserving signed zeros and the legacy start-minus-one
 * operation. No allocation or validity-end adoption occurs. Diagnostic error and
 * performed work are not rolled back; each sizing/application pass counts gap visits. */
int gm_live_history_coverage(GmLiveHistory *history, double generation,
    GmTimeRange *output, GmTimeRange *scratch, size_t capacity, size_t *count, double *work);
/** @param history Owner.
 * @return Borrowed double[count, clock,generation,start,end,...], generation in retained
 * insertion order, arrival before event. NULL indicates allocation failure. */
const double *gm_live_history_ranges(GmLiveHistory *history);
/** @param history Owner.
 * @return Borrowed packed gaps in insertion order, or NULL on allocation failure.
 * Header: u32 count,totalBytes. Each record: u32 size/reasonBytes/clock/hasEnd at
 * 0/4/8/12; f64 generation/start/end at 16/24/32; reserved zero at 40/44; exact
 * UTF-8 reason at 48, padded to eight bytes. An absent end has hasEnd=0,end=0. */
const unsigned char *gm_live_history_gaps(GmLiveHistory *history);
/** @param history Owner. @param generation Positive safe generation.
 * @return Borrowed double[count, sorted unique instants...] for the selected clock,
 * or NULL on invalid input/allocation failure. */
const double *gm_live_history_times(GmLiveHistory *history, double generation);
/** Find one strictly adjacent retained record time without enumeration or allocation.
 * @param history Open owner, using its selected arrival/event clock and retention policy.
 * @param time Finite UTC milliseconds in the Date range; fractional boundaries are allowed.
 * @param direction Minus one selects the greatest time below the boundary; one selects
 * the least time above it. Equal times are excluded.
 * @param generation Positive safe source generation.
 * @return Borrowed double[2]: presence and time, or NULL for invalid input or a closed owner.
 * Absent times and present zero times use positive zero. Inspect history error on failure.
 * @remarks Selection matches explicit record times, including independent receipt/native
 * retention floors and valid-time policy. It does not observe the adopted-coverage cache.
 * Consume the result before this owner's next adjacent query or destruction; other owners
 * do not invalidate it. Fixed output storage is physical owner memory, not retained-log budget. */
const double *gm_live_history_adjacent(GmLiveHistory *history, double time, int direction, double generation);
/** @param history Owner. @param type Numeric one/text two. @param number Numeric ID.
 * @param text Borrowed UTF-8 ID. @param length UTF-8 bytes. @param generation Safe generation.
 * @return One retained in the selected clock, zero absent, minus one invalid input. */
int gm_live_history_contains(GmLiveHistory *history, uint32_t type, double number,
    const unsigned char *text, uint32_t length, double generation);
/** Transactionally unregister this owner and enforce limits on remaining sources.
 * @param history Owner. @return Admission status. Success marks it closed; repeated
 * close is a no-op. Failure preserves a usable registered owner.
 * @remarks The owner/budget allocations remain alive for notification drain. The
 * caller marks its JavaScript owner disposed on success, drains notifications, then
 * destroys in finally, including when a listener throws. */
int gm_live_history_close(GmLiveHistory *history);
/** @param history Successfully closed owner or NULL. Allocation-free release; selected
 * observations survive independently. Registered owners must be closed first. */
void gm_live_history_destroy(GmLiveHistory *history);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[29]: transactions, budget-member visits, evictions,
 * base operation applications, reconstruction ID changes, first notification marks,
 * evidence hash comparisons, ordered evidence/issue index comparisons, evidence changes,
 * ordered event index comparisons, folded event units, full materialized snapshot rows,
 * reconstructed identities, receipt-index comparisons, receipt-query nodes visited,
 * membership/operation-receipt evidence nodes visited, coverage selection nodes visited,
 * receipt selection changes, full-generation coverage synchronizations,
 * published coverage candidate additions/removals, evaluation calls,
 * selected snapshot visits, folded evaluation units, lifetime membership changes,
 * materialized evaluation rows, evaluation candidate rows, dependency frames,
 * pin-dependency sequence comparisons, and matched dependency evictions.
 * Pin lookup counts each occupied hash slot compared, including collisions.
 * Every retained dependency eviction is checked, even after onlyPinned becomes true.
 * Sparse late batches never materialize full snapshot rows.
 * @remarks Work is cumulative, including preparation and rollback work on failed units.
 * History-exclusive bytes include evidence tables/entries. Intrusive issue nodes
 * belong to the existing log frame allocation and are counted by log memory.
 * Native-time and adopted-coverage allocations have their own gm_live_times_memory
 * and gm_live_coverage_memory counters. Frame candidate arrays belong to log memory. */
const double *gm_live_history_observe(int enabled);
/** @return Borrowed double[6]: live budgets, budget-exclusive bytes, live history owners,
 * history-exclusive bytes, in-progress transaction bytes, temporary evaluation bytes.
 * Log/store allocations retain
 * their separate counters and must not be counted again here. */
const double *gm_live_history_memory(void);

#endif
