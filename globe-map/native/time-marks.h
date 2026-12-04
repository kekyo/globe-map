// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GM_TIME_MARKS_H
#define GM_TIME_MARKS_H

#include <stdint.h>

/** Select the calendar interval and keyboard jump size for an axis.
 * @param start Finite UTC milliseconds within +/-8.64e15; fractions are retained.
 * @param end Inclusive finite UTC within the same bounds, at least start.
 * @param width Axis width in CSS pixels. Nonfinite or nonpositive disables marks.
 * @param output Caller-owned double[5]: enabled, unit (second/minute/hour/day/
 * month/year = 0..5), interval count, approximate milliseconds, and shift step.
 * @return Zero on success; minus one for an invalid range or NULL output.
 * @remarks Disabled marks produce zero in the first four fields but still return
 * max(1, floor((end-start)/100)) as the step. Failure preserves all output.
 * No allocation or retained state. Use binary64 nearest rounding without
 * floating-point contraction. The caller supplies valid writable storage. */
int gm_time_marks_plan(double start, double end, double width, double output[5]);

/** Measure a label using the existing code-point iteration and sequential sum.
 * @param text Caller-owned UTF-16 units; NULL is allowed only for zero length.
 * @param length Number of UTF-16 units, including any unpaired surrogates.
 * @param width Positive finite clipping width in CSS pixels.
 * @param output Caller-owned double[1] receiving the clipped width.
 * @return Zero on success; minus one for invalid width or required NULL storage.
 * @remarks Each code point contributes 10 when its first unit exceeds 255, else
 * 6.2. Valid surrogate pairs contribute once; isolated surrogates also contribute
 * once. Add in input order, then clip. Failure preserves output. Input and output
 * must not overlap; valid readable/writable addresses remain the caller's duty.
 * No allocation or retained state; binary64 nearest rounding is required. */
int gm_time_marks_label_width(const uint16_t *text, uint32_t length,
    double width, double output[1]);

/** Position candidates in input order, prioritize now, then stably sort by time.
 * @param start Finite UTC milliseconds within +/-8.64e15; fractions are retained.
 * @param end Inclusive finite UTC within the same bounds, at least start.
 * @param width Axis width; nonfinite or nonpositive returns zero after range
 * validation without consulting any remaining input or output storage.
 * @param now Current UTC; only a value in [start,end] adds a current-time mark.
 * NaN and infinities are outside any valid axis.
 * @param candidates Caller-owned count triples: UTC, UTF-16 offset, UTF-16 length.
 * UTC may be fractional or outside the axis but must be Date-valid. Offsets and
 * lengths must be exact nonnegative uint32 values within text_length. NULL is
 * allowed only when count is zero. Input order determines greedy acceptance.
 * @param count Ordinary candidate count, at most 1000.
 * @param text Shared caller-owned UTF-16 label storage; NULL only if text_length=0.
 * @param text_length Number of accessible UTF-16 units in text.
 * @param now_offset Current label offset, consulted only when now is in range.
 * @param now_length Current label length, consulted only when now is in range.
 * @param output Caller-owned rows of double[4]: original index, UTC, label width,
 * alignment (start/center/end = 0/1/2). Now uses index=count and is appended before
 * stable sorting. Equal timestamps are retained, including signed zeros.
 * @param capacity Accessible output rows, at least count plus in-range now.
 * NULL output is allowed only when that maximum row count is zero.
 * @return Number of accepted rows (0..1001), or minus one on invalid input.
 * @remarks Validate all consumed input before writing; failure preserves the
 * entire output. Unused rows are unchanged. Inputs and output must not overlap;
 * callers supply valid addresses, lengths and alignment. No allocation, borrowed
 * result or retained state. Uses binary64 nearest rounding without contraction
 * and the original strict 8px comparisons; no pre-sort or deduplication. */
int gm_time_marks_layout(double start, double end, double width, double now,
    const double *candidates, uint32_t count, const uint16_t *text,
    uint32_t text_length, uint32_t now_offset, uint32_t now_length,
    double *output, uint32_t capacity);

#endif
