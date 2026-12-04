// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Frozen from chronical-decade/src/timeline-ranges.ts at 1517ad5a05f07a551ffc98e80976edc5578c2978.
// Original SHA-256: d7b8f9ad5a49c83905c4ae9e187666e4ae5096bb463242a900fc2ae507a383a3. No product/native imports or observation hooks.

/** Independent arithmetic provider schedule used by the frozen oracle. */
export interface LegacyRegularSchedule {
  /** Inclusive declared coverage start. */
  readonly startUtcTimeMs: number;
  /** Inclusive declared coverage end, not necessarily a record. */
  readonly endUtcTimeMs: number;
  /** Positive integer interval, evaluated with the original double arithmetic. */
  readonly stepMs: number;
}

/** Time-navigation input without expanding regularly spaced observations. */
export interface LegacyRecordSchedule {
  /** Sorted distinct record times. */
  readonly records: readonly number[];
  /** Arithmetic regular schedule, or null for an explicit list. */
  readonly regular: LegacyRegularSchedule | null;
}

/** @param schedules Selected source or the union of following sources. @param time Current UTC.
 * @param direction Strict previous/next record. @returns Nearest record or null at the boundary. */
export const legacyScheduleAdjacent = (
  schedules: readonly LegacyRecordSchedule[],
  time: number,
  direction: 'previous' | 'next'
): number | null => {
  let candidate: number | null = null;
  const accept = (value: number | undefined): void => {
    if (
      value === undefined ||
      (direction === 'previous' ? value >= time : value <= time)
    )
      return;
    if (
      candidate === null ||
      (direction === 'previous' ? value > candidate : value < candidate)
    )
      candidate = value;
  };
  for (const { records, regular } of schedules) {
    let low = 0,
      high = records.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (direction === 'previous' ? records[mid] < time : records[mid] <= time)
        low = mid + 1;
      else high = mid;
    }
    accept(records[direction === 'previous' ? low - 1 : low]);
    if (regular) {
      const { startUtcTimeMs: start, endUtcTimeMs: end, stepMs } = regular;
      const last = Math.floor((end - start) / stepMs);
      const index =
        direction === 'previous'
          ? Math.min(last, Math.ceil((time - start) / stepMs) - 1)
          : Math.max(0, Math.floor((time - start) / stepMs) + 1);
      if (index >= 0 && index <= last) accept(start + index * stepMs);
    }
  }
  return candidate;
};
