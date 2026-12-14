// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type { PointHistoryFactory } from './point-history-types.ts';
import { pointHistoryHandle } from './point-history.ts';
import type { PointTimelineWindow } from './point-timeline-types.ts';
import type { PointId } from './types.ts';

/** Construct an unpublished slice, with lifetimes inherited from before the first retained sample.
 * @param core Destination runtime. @param heights Dataset identity. @param histories Native history factory.
 * @param input Complete interval. @returns Owned history and its measured retention. */
export const loadWindow = (
  core: CoordinateCore,
  heights: PointHeightContext,
  histories: PointHistoryFactory,
  input: PointTimelineWindow
) => {
  const { range, clock, generation, records, lifetimes = [] } = input;
  if (
    input.kind !== 'window' ||
    !['event', 'arrival'].includes(clock) ||
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    !Array.isArray(records) ||
    !Array.isArray(lifetimes)
  )
    throw new RangeError('Invalid timeline window.');
  const history = histories.createPointHistory(records);
  try {
    const owner = pointHistoryHandle(core, heights, history);
    let pointer = 0;
    try {
      let count = 0;
      if (lifetimes.length) {
        const offsets = new Map<PointId, number>();
        for (const record of records) offsets.set(record.id, 0);
        const seen = new Set<PointId>();
        for (const { id, lifetime } of lifetimes) {
          if (
            !offsets.has(id) ||
            seen.has(id) ||
            !Number.isSafeInteger(lifetime) ||
            lifetime < 1 ||
            lifetime > 0xffffffff
          )
            throw new RangeError('Invalid initial lifetime.');
          seen.add(id);
          offsets.set(id, lifetime - 1);
        }
        count = offsets.size;
        pointer = core.allocate(count * 4);
        new Uint32Array(core.memory.buffer, pointer, count).set([
          ...offsets.values(),
        ]);
      }
      if (
        !core.api.gm_history_window(
          owner,
          range.startUtcTimeMs,
          range.endUtcTimeMs,
          pointer,
          count
        )
      )
        throw new RangeError('Invalid window coverage or lifetimes.');
    } finally {
      if (pointer) core.api.free(pointer);
    }
    const info = core.doubles(core.api.gm_history_info(owner), 10);
    return {
      history,
      bytes: info[8] + info[9],
      window: { range: Object.freeze({ ...range }), clock, generation },
    };
  } catch (error) {
    history.release();
    throw error;
  }
};
