// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Calendar interval selected by native timeline arithmetic. */
export interface TimelineMarkInterval {
  /** Calendar unit interpreted by the caller's UTC/local calendar. */
  readonly unit: 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';
  /** Positive number of calendar units between candidates. */
  readonly count: number;
  /** Approximate duration used for selection and elapsed-time ticks. */
  readonly approximateMs: number;
}

/** Detached immutable numeric plan; calendar labels remain the caller's responsibility. */
export interface TimelineMarksPlan {
  /** Frozen interval, or null for a nonfinite/nonpositive axis width. */
  readonly interval: TimelineMarkInterval | null;
  /** At least one millisecond, preserving max(1, floor((end-start)/100)). */
  readonly shiftStep: number;
}

/** One caller-generated calendar candidate, in greedy acceptance order. */
export interface TimelineMarkCandidate {
  /** Finite UTC within +/-8.64e15; fractions and values outside the axis are allowed. */
  readonly value: number;
  /** Primitive UTF-16 string; valid pairs and isolated surrogates are retained. */
  readonly label: string;
}

/** Detached immutable label placement on the continuous millisecond axis. */
export interface TimelineMark {
  /** Absolute UTC milliseconds, preserving fractions and the zero sign. */
  readonly value: number;
  /** Label captured during preparation. */
  readonly label: string;
  /** Sequential native text width, clipped to the axis width. */
  readonly labelWidth: number;
  /** Label anchor keeping its bounds within the axis. */
  readonly align: 'start' | 'center' | 'end';
}

/** Reusable mark arithmetic on its creating factory's shared Wasm heap.
 * @remarks Calendar generation and text formatting remain with the caller.
 * Results, nested intervals and layout rows are detached and frozen. Other
 * scopes are independent; creating-scope closure disposes this calculation. */
export interface TimelineMarksCalculation extends Disposable {
  /** Actual backend of the shared heap. */
  readonly variant: 'scalar' | 'simd';
  /** Select an interval without changing the prepared candidates.
   * @param start Inclusive Date-valid UTC; fractional milliseconds are allowed.
   * @param end Inclusive Date-valid UTC, at least start.
   * @param width Numeric CSS width; nonfinite/nonpositive disables marks.
   * @returns Frozen numeric plan, including a step for disabled marks.
   * @throws RangeError for invalid input; Error for closure or reentry. */
  readonly plan: (
    start: number,
    end: number,
    width: number
  ) => TimelineMarksPlan;
  /** Atomically capture the next axis, candidates and fixed current-time label.
   * @param start Inclusive Date-valid UTC, retaining fractions.
   * @param end Inclusive Date-valid UTC, at least start.
   * @param width Numeric CSS width; disabled widths ignore candidates and nowLabel.
   * @param candidates Array of at most 1000 candidates, snapshotted in input order.
   * @param nowLabel Primitive label reused whenever now lies inside the axis.
   * @returns Frozen numeric plan for this preparation.
   * @throws RangeError for invalid values/capacity; Error for lifetime, reentry or allocation.
   * @remarks Unless disposed during the call, failure preserves the previous
   * preparation. All previously returned results remain independent and valid.
   * Growth cleanup may retire unused staging capacity even when preparation fails.
   * At most 2147483640 bytes per bank; allocation may fail below this limit. */
  readonly prepare: (
    start: number,
    end: number,
    width: number,
    candidates: readonly TimelineMarkCandidate[],
    nowLabel: string
  ) => TimelineMarksPlan;
  /** Reuse prepared input without candidate/text transfers or Wasm allocations.
   * @param now Current UTC; NaN, infinities and values outside the axis add no now mark.
   * Disabled widths ignore this argument entirely.
   * @returns Frozen array of frozen rows; equal times retain stable input-before-now order.
   * @throws RangeError for nonnumeric enabled now; Error before preparation, on closure or reentry. */
  readonly layout: (now: number) => readonly TimelineMark[];
  /** Close logically now; release all storage after any active call; idempotent. */
  readonly release: () => void;
}

/** Owned mark workspace, separate from shared heap and process memory. */
export interface TimelineMarksCalculationResources {
  /** Plan output and both banks, including deferred release and temporary growth. */
  readonly currentBytes: number;
  /** Maximum simultaneous owned bytes, including old and new growth storage. */
  readonly peakBytes: number;
  /** Shared linear-memory capacity, including other owners and unused space. */
  readonly wasmCapacityBytes: number;
}
