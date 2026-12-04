// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TIME_SCHEDULE_H
#define GLOBE_MAP_TIME_SCHEDULE_H
#include "history.h"
#include "live-history.h"
#include "time-range.h"
#include <stddef.h>

/** Immutable provider-declared record times, independently owned after creation. */
typedef struct GmTimeSchedule GmTimeSchedule;
/** Reusable descriptor storage and fixed result; does not own its input histories or schedules. */
typedef struct GmTimeQuery GmTimeQuery;

/** Discriminator for a synchronously borrowed time source. */
enum {
    GM_TIME_SOURCE_SCHEDULE = 0, /**< Immutable provider list or regular schedule. */
    GM_TIME_SOURCE_HISTORY = 1, /**< Sealed finite history. */
    GM_TIME_SOURCE_LIVE_HISTORY = 2 /**< Open live history; generation follows the query contract. */
};

/** Borrowed input; neither the descriptor nor its owner is retained by a query. */
typedef struct {
    int kind; /**< One GM_TIME_SOURCE_* discriminator. */
    union {
        const GmTimeSchedule *schedule; /**< Owner for GM_TIME_SOURCE_SCHEDULE. */
        GmHistory *history; /**< Owner for GM_TIME_SOURCE_HISTORY. */
        GmLiveHistory *live_history; /**< Owner for GM_TIME_SOURCE_LIVE_HISTORY. */
    } owner; /**< The member selected by kind must name a live, non-NULL allocation. */
    double generation; /**< Live: positive safe generation for adjacent/coverage, reserved zero
                        * for latest. Ignored for other kinds. */
} GmTimeSource;

/** Copy a nonempty, strictly increasing provider list into an independent owner.
 * @param times Borrowed integer UTC milliseconds, each within the Date range.
 * Equal values, including opposite zero signs, are invalid; individual signs are preserved.
 * @param count Number of readable values. Size overflow is checked before reading values.
 * @param output Non-NULL destination, disjoint from the input, unchanged on failure.
 * @return Zero success, minus one invalid input, one size overflow/allocation failure.
 * @remarks The caller owns the successful result. When replacing a schedule, create
 * the candidate first, exchange the caller's reference, then destroy the old owner.
 * A failed candidate does not modify the old owner or the output pointer. */
int gm_time_schedule_create_list(const double *times, size_t count, GmTimeSchedule **output);

/** Create a regular schedule without expanding its record times.
 * @param start Integer UTC milliseconds within the Date range.
 * @param end Integer UTC milliseconds, at least start and within the Date range.
 * The computed double difference end - start must be a nonnegative safe integer.
 * @param step Positive safe integer interval in milliseconds, possibly beyond the Date limit.
 * @param output Non-NULL destination, unchanged on failure.
 * @return Zero success, minus one invalid input, one allocation failure.
 * @remarks Ownership and replacement follow gm_time_schedule_create_list. */
int gm_time_schedule_create_regular(double start, double end, double step, GmTimeSchedule **output);

/** Release an independently owned provider schedule.
 * @param schedule Owner with no active borrows, or NULL for no operation. */
void gm_time_schedule_destroy(GmTimeSchedule *schedule);

/** Borrow coverage directly from an immutable provider schedule.
 * @param schedule Non-NULL owner, kept alive until all borrowed values are consumed.
 * @param times Non-NULL destination; receives the existing list values, or NULL for regular coverage.
 * @param count Non-NULL destination; receives the list length, or zero for regular coverage.
 * @param range Non-NULL destination for the inclusive declared extent. Regular coverage
 * uses the declared end, without rounding it to the final scheduled observation.
 * @return Zero success, minus one for a NULL argument; outputs remain unchanged on failure.
 * @remarks Output destinations must be disjoint. No allocation, copy of list values,
 * expansion of regular schedules, or ownership transfer occurs. */
int gm_time_schedule_coverage(const GmTimeSchedule *schedule,
    const double **times, size_t *count, GmTimeRange *range);

/** Select one strictly adjacent time across provider schedules and native histories.
 * @param sources Borrowed descriptors, in tie-breaking order; NULL is allowed for zero count.
 * @param count Number of readable descriptors; overflowing byte counts are invalid.
 * @param time Finite Date-range UTC milliseconds; fractional query boundaries are allowed.
 * @param direction Minus one selects the greatest time below the boundary; one selects
 * the least time above it. Equal times are excluded.
 * @param output Non-NULL double[2], disjoint from all descriptors and owners. Success writes
 * presence and time; an absent candidate uses positive zero. Failure leaves both values unchanged.
 * @return Zero success, minus one invalid input, an unsealed finite owner, or a closed live owner.
 * @remarks Sources and owners must remain allocated until return; invalid/dangling addresses
 * are outside the C contract. No allocation, retention, time enumeration, regular expansion,
 * or adopted-coverage observation occurs. Descriptor kinds, pointers and generations are
 * validated before individual queries. Owner diagnostics, borrowed result buffers and performed
 * work counters are not rolled back on failure. Equal candidates keep the first source's sign.
 * Regular selection preserves the legacy ceil/floor, increment/decrement, clamp, multiplication,
 * addition and final strict comparison order, including floating-point rounding. */
int gm_time_sources_adjacent(const GmTimeSource *sources, size_t count,
    double time, int direction, double output[2]);

/** Select the greatest current latest time across provider schedules and native histories.
 * @param sources Borrowed descriptors; NULL is allowed for zero count. Live descriptors
 * require reserved generation zero: this query never selects a recording generation.
 * @param count Number of readable descriptors; overflowing byte counts are invalid.
 * @param output Non-NULL double[2], disjoint from descriptors and owners. Success writes
 * presence and time; no candidate writes [0, positive zero]. Failure leaves both unchanged.
 * @return Zero success, minus one invalid input, an unsealed finite owner or a closed live owner.
 * @remarks Reads finite actual last-record metadata, provider declared end (not the final
 * regular scheduled instant), and live committed latest at its current clock. Latest receipts
 * need not belong to a retained/current generation or contain any points. Equal zero candidates
 * prefer positive zero, matching Math.max independently of source order; all-negative-zero
 * candidates retain negative zero. All descriptor kinds, pointers and live reserved values
 * are validated before reading owners. No allocation, enumeration, time-index search or
 * adopted-coverage observation occurs. Work and owner diagnostics are not rolled back on
 * failure. Keep descriptors and owners allocated until return; dangling addresses are outside
 * the C contract. */
int gm_time_sources_latest(const GmTimeSource *sources, size_t count, double output[2]);

/** Toggle cumulative work and simultaneous peak observation, initially disabled.
 * @param enabled Nonzero enables observation. Work totals are never reset by this call.
 * @return Borrowed double[8]: query attempts, descriptor visits, list comparisons,
 * regular evaluations, finite queries, live queries, present candidates, output bytes.
 * @remarks Counts both adjacent and latest aggregate queries, including failed attempts and
 * performed work. Descriptor visits count validation and selection. Latest reads fixed
 * metadata, adding no list comparisons or regular evaluations. Each successful query writes
 * 16 bytes, even when no candidate exists.
 * A disabled-to-enabled transition resets provider, query and combined peaks to their current
 * ownership; repeated enable preserves them. Disabled observation freezes counters and peaks
 * but still tracks current ownership.
 * Individual histories have independent observation switches. No allocation occurs. */
const double *gm_time_schedule_observe(int enabled);

/** Read provider schedule ownership independently of the live allocation ledger.
 * @return Borrowed double[4]: owners, copied list values, current bytes, simultaneous peak bytes.
 * @remarks Bytes include the actual requested owner and value allocation. Overlapping old/new
 * candidates count simultaneously. Descriptors/output owned by callers, borrowed histories,
 * allocator overhead and Wasm capacity are excluded. Current ownership is updated even while
 * observation is disabled. No allocation occurs; copy these mutable counters before later work. */
const double *gm_time_schedule_memory(void);

/** Create an empty query workspace with a fixed double[2] result initialized to zero.
 * @return Independently owned workspace, or NULL on allocation failure. */
GmTimeQuery *gm_time_query_create(void);

/** Reserve reusable typed descriptors without acquiring their owners.
 * @param query Live workspace, or NULL to return NULL.
 * @param count Required descriptor capacity. Zero performs no allocation.
 * @return Borrowed descriptor storage, or NULL for a NULL owner, size overflow,
 * allocation failure, or a zero request on a workspace with no storage.
 * @remarks Failure preserves capacity, descriptors and fixed result. Growth allocates
 * zeroed storage and then frees the old storage without copying its descriptors.
 * A request within capacity returns the existing storage unchanged. Initialize every
 * descriptor used by the next query. The pointer expires on growth or destruction.
 * Wasm32 descriptors occupy 16 bytes: int kind at 0, uint32 owner address at 4,
 * double generation at 8. Host callers use the native GmTimeSource layout. */
GmTimeSource *gm_time_query_reserve(GmTimeQuery *query, size_t count);

/** Query the initialized descriptor prefix, then clear that borrowed input.
 * @param query Live workspace; callers keep it and all input owners alive until return.
 * @param count Number of initialized descriptors, at most the reserved capacity.
 * @param time Finite Date-range UTC milliseconds, including fractional boundaries.
 * @param direction Minus one for previous, one for next; equal times are excluded.
 * @return Borrowed double[2] presence/time, or NULL for invalid input or workspace.
 * Failure preserves the previous fixed result. Consume the result before the next
 * successful query or destruction, or copy it to independent numbers.
 * @remarks Delegates to gm_time_sources_adjacent without allocation or retention.
 * The used prefix is cleared on success and failure; over-capacity requests clear
 * the allocated capacity only. NULL/over-capacity calls do not reach the aggregate
 * query and do not advance its work counters. Owner diagnostics are not rolled back. */
const double *gm_time_query_adjacent(GmTimeQuery *query, size_t count, double time, int direction);

/** Query latest times from the initialized descriptor prefix, then clear that borrowed input.
 * @param query Live workspace; keep it and all input owners alive until return.
 * @param count Number of initialized descriptors, at most the reserved capacity.
 * @return Borrowed double[2] presence/time, or NULL for invalid input or workspace. Failure
 * preserves the previous fixed result. The next successful latest or adjacent query shares
 * and replaces this output; consume or copy it before that call or workspace destruction.
 * @remarks Delegates to gm_time_sources_latest without allocation or retention. Live
 * descriptors require reserved generation zero. The used prefix is cleared on success
 * and failure; over-capacity requests clear allocated capacity only. NULL/over-capacity
 * calls do not reach the aggregate or advance its work counters. Diagnostics are not rolled back. */
const double *gm_time_query_latest(GmTimeQuery *query, size_t count);

/** Clear a descriptor prefix, including after a caller abandons a prepared query.
 * @param query Live workspace, or NULL for no operation.
 * @param count Requested prefix, clamped to allocated capacity before touching memory.
 * @remarks Preserves the fixed result, work counters, capacity and input owners.
 * Performs no allocation and never dereferences the discarded owner addresses. */
void gm_time_query_clear(GmTimeQuery *query, size_t count);

/** Destroy a workspace and its storage without releasing any input owners.
 * @param query Workspace with no active borrow, or NULL for no operation. */
void gm_time_query_destroy(GmTimeQuery *query);

/** Read query ownership and the combined provider/query allocation totals.
 * @return Borrowed double[8]: query owners, allocated descriptor capacity,
 * descriptor bytes, fixed output bytes, query current bytes, query simultaneous
 * peak bytes, combined provider/query current bytes, combined simultaneous peak bytes.
 * @remarks Descriptor and fixed output bytes are subsets of query current bytes,
 * which also includes owner management. Reserve growth includes overlapping old/new
 * storage in peaks. Combined peaks are measured at allocation events, not summed
 * from individual peaks. gm_time_schedule_observe controls all these peaks.
 * Current ownership always advances. Borrowed histories, allocator-private memory,
 * static counters and Wasm capacity are excluded. Reading allocates nothing. */
const double *gm_time_query_memory(void);

#endif
