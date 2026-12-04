// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LIVE_TIMES_H
#define GLOBE_MAP_LIVE_TIMES_H
#include <stdint.h>

/** Unique native times with independently filtered receipt-event contributions. */
typedef struct GmLiveTimes GmLiveTimes;
/** Unpublished or reversibly published contribution edit. */
typedef struct GmLiveTimesEdit GmLiveTimesEdit;

/** @return Owned empty index, or NULL on allocation failure. */
GmLiveTimes *gm_live_times_create(void);
/** Release an index after finishing every prepared edit.
 * @param index Owner or NULL. Pending edits prevent destruction and set error two. */
void gm_live_times_destroy(GmLiveTimes *index);
/** @param index Owner. @return Zero success, one allocation/capacity failure,
 * two publication/reference exhaustion, or minus one invalid input. */
int gm_live_times_error(const GmLiveTimes *index);
/** Prepare one multiset contribution change without modifying published queries.
 * @param index Owner, which must outlive the edit.
 * @param generation Positive safe integer source generation.
 * @param time Native UTC millisecond instant. Its original zero sign is retained.
 * @param receipt_event UTC millisecond event of the contributing receipt.
 * @param delta One adds an occurrence, minus one removes an existing occurrence.
 * @return Owned edit, or NULL with index error set. No pointers into input are retained.
 * @remarks Operations reconstructed from JSON must pass positive zero themselves.
 * Publishing any edit invalidates other unpublished edits prepared at the old revision. */
GmLiveTimesEdit *gm_live_times_prepare(GmLiveTimes *index, uint64_t generation,
    double time, double receipt_event, int delta);
/** Publish a prepared edit without allocation.
 * @param edit Pending edit. @return Zero success or two stale/already-published edit. */
int gm_live_times_publish(GmLiveTimesEdit *edit);
/** Release an unpublished edit, or finish published edits in reverse publication order.
 * @param edit Owned edit or NULL. @param commit Nonzero keeps its published change.
 * @remarks Publication, rollback and commit do not allocate. An out-of-order finish
 * leaves the edit alive and sets its owner's error to two. All published edits in
 * one pending stack must use the same commit decision; preparation resumes after
 * that stack has been completely finished. */
void gm_live_times_finish(GmLiveTimesEdit *edit, int commit);
/** Obtain selected endpoints without enumerating unique times or allocating.
 * @param index Owner. @param generation Positive safe integer generation.
 * @param receipt_floor Inclusive receipt-event lower bound; infinities are allowed.
 * @param time_floor Inclusive native-time lower bound; infinities are allowed.
 * @param start Output minimum with the selected contributions' original zero sign.
 * @param end Output maximum with the selected contributions' original zero sign.
 * @return One present, zero absent or invalid (inspect error). Outputs are zero when absent.
 * @remarks Pass minus infinity as time_floor to obtain the selected maximum before
 * computing a second retention floor. */
int gm_live_times_range(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double *start, double *end);
/** Obtain the nearest selected time strictly before or after a query without enumeration.
 * @param index Owner; queries see published edits, including reversible publications.
 * @param generation Positive safe integer source generation.
 * @param receipt_floor Inclusive receipt-event lower bound; infinities are allowed.
 * @param time_floor Inclusive native-time lower bound; infinities are allowed.
 * @param time Finite query within the Date range; fractional milliseconds are allowed.
 * @param direction Minus one selects the previous time, plus one the next time.
 * @param out Required output, normalized to positive zero as in explicit Set-like enumeration.
 * @return One present, zero absent or invalid (inspect error). A non-NULL output is
 * set to positive zero when absent or invalid. Valid queries clear a preceding error.
 * @remarks No allocation or time-list output is performed. Generation, time and receipt
 * maxima prune the search, but filtered queries do not have a uniform logarithmic bound. */
int gm_live_times_adjacent(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double time, int direction, double *out);
/** Explicitly enumerate sorted unique selected times, normalizing zero as a Set key.
 * @param index Owner. @param generation Positive safe integer generation.
 * @param receipt_floor Inclusive receipt-event lower bound. @param time_floor Inclusive native-time lower bound.
 * @param out Destination or NULL to count. @param capacity Available double entries.
 * @return Required entry count, or zero for invalid input (inspect error).
 * @remarks NULL or insufficient capacity writes nothing. Query work scales with the output. */
uint32_t gm_live_times_write(GmLiveTimes *index, uint64_t generation,
    double receipt_floor, double time_floor, double *out, uint32_t capacity);
/** @return Borrowed double[5]: owners, allocated unique-time nodes, allocated contribution
 * nodes, persistent bytes, temporary edit/retired bytes. Bytes include private headers. */
const double *gm_live_times_memory(void);
/** @param enabled Nonzero enables cumulative work, initially off.
 * @return Borrowed double[5]: native-time comparisons, contribution comparisons,
 * query nodes visited, unique times written, edits prepared. Failed work is included. */
const double *gm_live_times_observe(int enabled);
#endif
