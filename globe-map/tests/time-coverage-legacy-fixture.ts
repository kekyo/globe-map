// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Frozen from chronical-decade/src/timeline-ranges.ts at a068e8d.
// Original SHA-256: 3059c8a32dd5504205518a9d2c8f0b6769ab6def650cd65c8b71dc968e2ec44f. Only independent type and symbol names differ.
/** Inclusive UTC interval used only by this frozen independent oracle. */
export interface LegacyTimeRange {
  /** Inclusive start. */
  readonly startUtcTimeMs: number;
  /** Inclusive end. */
  readonly endUtcTimeMs: number;
}

/** Resolves automatic coverage and display padding without changing the selected instant.
 * @param sources Selected source, or all visible following sources.
 * @param fixed Explicit user range; null follows the sources automatically.
 * @param now Actual current time for the current generation of live sources only.
 * @param selected Absolute selection, or null in latest mode.
 * @returns Available range, padded display range, and out-of-range status. */
export const legacyResolveTimelineRange = (
  sources: readonly {
    readonly range: LegacyTimeRange | null;
    readonly currentLive: boolean;
  }[],
  fixed: LegacyTimeRange | null,
  now: number,
  selected: number | null
): {
  readonly available: LegacyTimeRange | null;
  readonly display: LegacyTimeRange | null;
  readonly outOfRange: boolean;
} => {
  const available =
    fixed ??
    legacyCombineTimeRanges(
      sources.flatMap((source) =>
        source.range
          ? [
              {
                startUtcTimeMs: source.range.startUtcTimeMs,
                endUtcTimeMs: source.currentLive
                  ? Math.max(source.range.endUtcTimeMs, now)
                  : source.range.endUtcTimeMs,
              },
            ]
          : []
      ),
      'union'
    );
  const outOfRange =
    available !== null &&
    selected !== null &&
    (selected < available.startUtcTimeMs || selected > available.endUtcTimeMs);
  return {
    available,
    display: outOfRange
      ? {
          startUtcTimeMs: Math.min(available!.startUtcTimeMs, selected!),
          endUtcTimeMs: Math.max(available!.endUtcTimeMs, selected!),
        }
      : available,
    outOfRange,
  };
};

/** Compresses every known segment into a bounded visual grid.
 * @param segments Known intervals. @param range Visible inclusive extent. @param count Grid width.
 * @returns Occupied pixel runs with an exclusive end; isolated observations are never sampled away. */
export const legacyCoverageBins = (
  segments: readonly LegacyTimeRange[],
  range: LegacyTimeRange,
  count: number
): readonly { start: number; end: number }[] => {
  if (!Number.isInteger(count) || count < 1 || count > 4096)
    throw new RangeError('Invalid coverage grid.');
  const bins = new Uint8Array(count),
    duration = range.endUtcTimeMs - range.startUtcTimeMs + 1;
  if (duration <= 0) return [];
  for (const segment of segments) {
    if (
      segment.endUtcTimeMs < range.startUtcTimeMs ||
      segment.startUtcTimeMs > range.endUtcTimeMs
    )
      continue;
    const start = Math.max(
      0,
      Math.min(
        count - 1,
        Math.floor(
          ((segment.startUtcTimeMs - range.startUtcTimeMs) * count) / duration
        )
      )
    );
    const end = Math.max(
      start + 1,
      Math.min(
        count,
        Math.ceil(
          ((segment.endUtcTimeMs - range.startUtcTimeMs + 1) * count) / duration
        )
      )
    );
    bins.fill(1, start, end);
  }
  const runs: { start: number; end: number }[] = [];
  for (let index = 0; index < count; index++) {
    if (!bins[index]) continue;
    const start = index;
    while (index + 1 < count && bins[index + 1]) index++;
    runs.push({ start, end: index + 1 });
  }
  return runs;
};

/** @param ranges Included visible, following sources. @param mode Union extent or common extent.
 * @returns Inclusive range or null when no coverage/common interval exists. */
export const legacyCombineTimeRanges = (
  ranges: readonly LegacyTimeRange[],
  mode: 'union' | 'intersection'
): LegacyTimeRange | null => {
  if (!ranges.length) return null;
  let start = mode === 'union' ? Infinity : -Infinity,
    end = mode === 'union' ? -Infinity : Infinity;
  for (const range of ranges) {
    start =
      mode === 'union'
        ? Math.min(start, range.startUtcTimeMs)
        : Math.max(start, range.startUtcTimeMs);
    end =
      mode === 'union'
        ? Math.max(end, range.endUtcTimeMs)
        : Math.min(end, range.endUtcTimeMs);
  }
  return start > end ? null : { startUtcTimeMs: start, endUtcTimeMs: end };
};

/** Intersects ordered inclusive coverage segments without bridging missing intervals.
 * @param sources Coverage of each participating source. @returns Common known segments. */
export const legacyCommonTimeSegments = (
  sources: readonly (readonly LegacyTimeRange[])[]
): readonly LegacyTimeRange[] => {
  let result = sources[0] ? [...sources[0]] : [];
  for (const segments of sources.slice(1)) {
    const next: LegacyTimeRange[] = [];
    let a = 0,
      b = 0;
    while (a < result.length && b < segments.length) {
      const left = result[a],
        right = segments[b];
      const start = Math.max(left.startUtcTimeMs, right.startUtcTimeMs),
        end = Math.min(left.endUtcTimeMs, right.endUtcTimeMs);
      if (start <= end) next.push({ startUtcTimeMs: start, endUtcTimeMs: end });
      if (left.endUtcTimeMs < right.endUtcTimeMs) a++;
      else b++;
    }
    result = next;
  }
  return result;
};

/** @param range Inclusive known extent. @param gaps Half-open unknown intervals.
 * @returns Ordered inclusive segments retaining millisecond boundaries and isolated observations. */
export const legacySubtractTimeGaps = (
  range: LegacyTimeRange,
  gaps: readonly {
    readonly startUtcTimeMs: number;
    readonly endUtcTimeMs: number | null;
  }[]
): readonly LegacyTimeRange[] => {
  let segments: LegacyTimeRange[] = [range];
  for (const gap of gaps) {
    const end = gap.endUtcTimeMs ?? Infinity;
    segments = segments.flatMap((segment) => {
      if (
        gap.startUtcTimeMs > segment.endUtcTimeMs ||
        end <= segment.startUtcTimeMs
      )
        return [segment];
      const result: LegacyTimeRange[] = [];
      if (gap.startUtcTimeMs > segment.startUtcTimeMs)
        result.push({
          startUtcTimeMs: segment.startUtcTimeMs,
          endUtcTimeMs: gap.startUtcTimeMs - 1,
        });
      if (end <= segment.endUtcTimeMs)
        result.push({
          startUtcTimeMs: end,
          endUtcTimeMs: segment.endUtcTimeMs,
        });
      return result;
    });
  }
  return segments;
};
