// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointTimelineQueries } from './point-timeline-types.ts';

/** Combine search candidates from independent local or remote indexes.
 * @param sources Borrowed indexes. Keep them open for the duration of each query.
 * @returns Asynchronous searches over the union. A range is an outer extent only.
 * @remarks An intersection cannot be inferred from extents or occupied bins.
 * Use a native RecordTimeQuery for exact overlap of on-device histories and schedules. */
export const combinePointTimelines = (
  sources: readonly PointTimelineQueries[]
): PointTimelineQueries => {
  const indexes = [...sources];
  const best = (
    values: (number | null)[],
    pick: (a: number, b: number) => number
  ) =>
    values.reduce<number | null>(
      (a, b) => (b === null ? a : a === null ? b : pick(a, b)),
      null
    );
  return {
    getLatestTime: async () =>
      best(
        await Promise.all(
          indexes.map(async (index) => await index.getLatestTime())
        ),
        Math.max
      ),
    getAdjacentRecordTime: async (time, direction) =>
      best(
        await Promise.all(
          indexes.map(
            async (index) => await index.getAdjacentRecordTime(time, direction)
          )
        ),
        direction === 'next' ? Math.min : Math.max
      ),
    getRange: async () => {
      const ranges = await Promise.all(
        indexes.map(async (index) => await index.getRange())
      );
      const start = best(
        ranges.map((range) => range?.startUtcTimeMs ?? null),
        Math.min
      );
      const end = best(
        ranges.map((range) => range?.endUtcTimeMs ?? null),
        Math.max
      );
      return start === null || end === null
        ? null
        : { startUtcTimeMs: start, endUtcTimeMs: end };
    },
  };
};
