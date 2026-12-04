// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TIME_COVERAGE_H
#define GLOBE_MAP_TIME_COVERAGE_H
#include "time-schedule.h"
#include <stdint.h>

/** Reusable range/coverage workspace; never owns or retains input histories or schedules. */
typedef struct GmTimeCoverage GmTimeCoverage;

/** @return Independently owned workspace, or NULL on allocation failure. */
GmTimeCoverage *gm_time_coverage_create(void);
/** Reserve descriptor storage without changing borrowed query results.
 * @param query Owned workspace, or NULL.
 * @param count Required descriptor capacity; overflowing byte counts fail.
 * @return Writable descriptors or NULL on failure (also for an unallocated zero capacity).
 * @remarks Growth creates zeroed storage without copying previous descriptors. Failure
 * preserves the old capacity, descriptors and results. Capacity reuse does not allocate. */
GmTimeSource *gm_time_coverage_reserve(GmTimeCoverage *query, size_t count);
/** Clear input references without dereferencing their owners.
 * @param query Workspace, or NULL for no operation.
 * @param count Prefix length, clamped to the allocated capacity. */
void gm_time_coverage_clear(GmTimeCoverage *query, size_t count);
/** @param query Owned workspace, or NULL for no operation. */
void gm_time_coverage_destroy(GmTimeCoverage *query);

/** Query raw union or the extent of actual common known intervals.
 * @param query Workspace with initialized descriptors whose owners remain alive and
 * unchanged until return. Dangling/invalid addresses are outside the C contract.
 * @param count Used descriptor prefix, no larger than reserved capacity.
 * @param mode Zero for raw union before gaps; one for common known coverage after gaps.
 * @return Borrowed double[3]: presence, inclusive start, inclusive end; NULL on invalid
 * input or allocation failure. Absent endpoints use positive zero. No inputs or any
 * empty input yields no common range; union skips empty inputs.
 * @remarks All query APIs clear the used descriptor prefix on success and failure,
 * clamping excessive counts to capacity. A returned pointer is valid until the next
 * successful query of any kind or destruction. Failure preserves previous result
 * values and native pointer validity, but not input-owner diagnostics or performed
 * work. Live coverage respects adopted validity ends without adopting new ones. */
const double *gm_time_coverage_extent(GmTimeCoverage *query, size_t count, int mode);

/** Resolve automatic/fixed available coverage and selected-time display padding.
 * @param query Workspace and synchronous input owners, as for extent.
 * @param count Used descriptor prefix.
 * @param has_fixed Zero or one; one uses the supplied fixed range.
 * @param fixed_start Inclusive fixed beginning; ignored when has_fixed is zero.
 * @param fixed_end Inclusive fixed ending, at least fixed_start; ignored without a fixed range.
 * @param now Finite Date-range UTC milliseconds; extends present current-generation live
 * ends only in automatic mode. Other generations and absent ranges are not extended.
 * @param has_selected Zero or one; one supplies an absolute selected time.
 * @param selected Finite Date-range UTC milliseconds; ignored when has_selected is zero.
 * @return Borrowed double[7]: available presence/start/end, display presence/start/end,
 * out-of-range flag. NULL on invalid input. Flags are zero/one and absent endpoints
 * positive zero. Fixed endpoints and selected/now accept fractional milliseconds.
 * @remarks No gap or list-value traversal or allocation occurs. All descriptors are
 * validated even with a fixed range. Borrow lifetime and failure behavior follow extent. */
const double *gm_time_coverage_resolve(GmTimeCoverage *query, size_t count,
    int has_fixed, double fixed_start, double fixed_end, double now, int has_selected, double selected);

/** Compress the union of known intervals into a bounded visual grid.
 * @param query Workspace and synchronous input owners, as for extent.
 * @param count Used descriptor prefix.
 * @param start Finite Date-range inclusive display beginning; fractions are allowed.
 * @param end Finite Date-range inclusive display ending, at least start.
 * @param width Integer grid width from one through 4096.
 * @return Borrowed doubles: run count, then four values per maximal occupied run:
 * start index, exclusive end index, left percentage, width percentage. Empty coverage
 * returns a single zero. NULL indicates invalid input or allocation failure.
 * @remarks Arithmetic preserves legacy subtraction/addition/multiplication/division
 * order, including Date-boundary rounding. Borrow lifetime and failure behavior follow extent. */
const double *gm_time_coverage_bins(GmTimeCoverage *query, size_t count,
    double start, double end, uint32_t width);

/** Toggle work and simultaneous-peak observation, initially disabled.
 * @param enabled Nonzero enables observation. A transition to enabled resets peak
 * to current bytes; repeated enable preserves peak. Cumulative work is never reset.
 * @return Borrowed double[10]: query attempts, descriptor visits, live gap-node visits,
 * live input-segment visits, prepared live intervals, common candidates, coverage
 * intervals, bin-cell writes (including overlaps), output runs, output bytes.
 * @remarks Failed attempts include work performed before failure. Disabled observation
 * freezes work and peak; current ownership continues to update. No allocation occurs. */
const double *gm_time_coverage_observe(int enabled);
/** Read actual requested workspace ownership, excluding borrowed inputs.
 * @return Borrowed double[10]: owner count, descriptor capacity, descriptor bytes,
 * workspace bytes, view bytes, interval bytes, bin bytes, run bytes, total current
 * bytes, simultaneous peak bytes. Workspace includes alignment padding; view,
 * interval, bin and run bytes are its subsets, not additional allocations.
 * @remarks Current/peak include owner structs and overlapping old/candidate allocations.
 * Allocator overhead, WASM capacity, histories, schedules and JS heaps are excluded.
 * Disabled observation still tracks current ownership. No allocation occurs. */
const double *gm_time_coverage_memory(void);
#endif
