// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Detached result of one forward-playback calculation. */
export interface TimelineCalculationResult {
  /** Integer UTC milliseconds, with the native zero sign preserved. */
  readonly utcTimeMs: number;
  /** Whether the time is strictly before the inclusive end. */
  readonly playing: boolean;
}

/** Synchronous playback arithmetic sharing its creating factory's Wasm memory.
 * @remarks Owns a fixed output buffer, not a clock, scheduler or playback state.
 * Closing the creating factory closes this calculation. Other scopes are independent. */
export interface TimelineCalculation extends Disposable {
  /** Actual backend of the shared heap. */
  readonly variant: 'scalar' | 'simd';
  /** Select a fixed time in [start, end), otherwise start.
   * @param startUtcTimeMs Integer UTC within the Date range (+/-8.64e15 ms).
   * @param endUtcTimeMs Inclusive integer UTC within the Date range, at least start.
   * @param currentUtcTimeMs Fixed integer UTC in the Date range, or null for latest.
   * @returns Frozen independent result; a single-point range does not play.
   * @throws RangeError for invalid numbers; Error for disposal or reentry. */
  readonly start: (
    startUtcTimeMs: number,
    endUtcTimeMs: number,
    currentUtcTimeMs: number | null
  ) => TimelineCalculationResult;
  /** Calculate min(end, floor(anchorUtc + max(0, nowClock - anchorClock) * speed)).
   * @param anchorUtcTimeMs Integer UTC within the Date range.
   * @param anchorClockMs Initial monotonic milliseconds.
   * @param nowClockMs Current monotonic milliseconds.
   * @param speed Finite UTC milliseconds per clock millisecond, in (0, 1e6].
   * @param endUtcTimeMs Inclusive integer UTC within the Date range.
   * @returns Frozen independent display time and continuation flag.
   * @throws RangeError for invalid numbers or NaN elapsed time; Error for disposal or reentry.
   * @remarks Clocks may be infinite if their difference is not NaN. Negative elapsed
   * time becomes zero and positive overflow clamps to end. End may precede anchor.
   * This operation preserves the subtraction, multiplication, addition and floor order. */
  readonly advance: (
    anchorUtcTimeMs: number,
    anchorClockMs: number,
    nowClockMs: number,
    speed: number,
    endUtcTimeMs: number
  ) => TimelineCalculationResult;
  /** Close the calculation, freeing its output after any active call; idempotent. */
  readonly release: () => void;
}

/** Logical scratch ownership of one calculation, separate from shared heap capacity. */
export interface TimelineCalculationResources {
  /** Currently owned output bytes, including a pending deferred release. */
  readonly currentBytes: number;
  /** Maximum simultaneous owned output bytes since creation. */
  readonly peakBytes: number;
  /** Shared Wasm linear-memory capacity; includes unused space and other owners. */
  readonly wasmCapacityBytes: number;
}
