// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_TIME_PLAYBACK_H
#define GLOBE_MAP_TIME_PLAYBACK_H

/** Select the initial UTC for forward playback.
 * @param start Inclusive integer UTC within the Date range (+/-8.64e15 ms).
 * @param end Inclusive integer UTC within the Date range, at least start.
 * @param present Exactly zero for latest or one for a fixed current selection.
 * @param current Integer UTC within the Date range when present is one;
 * otherwise ignored, including nonfinite values.
 * @param output Caller-owned writable double[2]: selected UTC and continuation
 * flag (one iff UTC is less than end, otherwise positive zero).
 * @return Zero success, minus one invalid input or NULL output; failure leaves
 * both output elements unchanged.
 * @remarks A fixed selection in [start, end) is retained; otherwise start is
 * selected. The selected zero sign is preserved. No allocation, retained state,
 * or borrowed result exists. Invalid writable addresses are outside the contract. */
int gm_time_playback_start(double start, double end, int present,
    double current, double output[2]);

/** Advance from an anchor using the legacy elapsed-clock expression.
 * @param anchor_utc Integer UTC within the Date range (+/-8.64e15 ms).
 * @param anchor_clock Initial monotonic milliseconds; infinity is accepted
 * unless subtraction with now produces NaN.
 * @param now Current monotonic milliseconds, subject to the same subtraction rule.
 * @param speed Finite UTC milliseconds per monotonic millisecond, in (0, 1e6].
 * @param end Inclusive integer UTC within the Date range; may precede anchor_utc.
 * @param output Caller-owned writable double[2]: display UTC and continuation
 * flag (one iff UTC is less than end, otherwise positive zero).
 * @return Zero success, minus one invalid input or NULL output; failure leaves
 * both output elements unchanged.
 * @remarks Evaluates min(end, floor(anchor_utc + max(0, now - anchor_clock) *
 * speed)) in binary64 with nearest rounding and no floating-point contraction.
 * Negative elapsed time becomes positive zero. Positive overflow clamps to end;
 * NaN elapsed time is rejected. Min prefers negative zero. No allocation or
 * retained state exists; output remains owned by the caller. Invalid writable
 * addresses are outside the contract. */
int gm_time_playback_advance(double anchor_utc, double anchor_clock, double now,
    double speed, double end, double output[2]);

#endif
