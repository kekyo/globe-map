// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointHistory } from './point-history-types.ts';
import type { PointLiveHistory } from './point-live-history-types.ts';
import type { RecordTimeFactory } from './record-time-types.ts';
import type { PointTimelineProvider } from './point-timeline-types.ts';

/** Adapt native histories once per binding, never once per point.
 * @param input Borrowed dataset history. @param times Dataset query factory.
 * @returns Provider with synchronous selection and native time lookup. */
export const nativeTimeline = (
  input: PointHistory | PointLiveHistory,
  times: RecordTimeFactory
): PointTimelineProvider => ({
  createDisplay: (target) => {
    const index = times.createRecordTimeQuery();
    const source =
      'selectLatest' in input
        ? { kind: 'live-history' as const, history: input }
        : { kind: 'history' as const, history: input };
    return {
      ...(source.kind === 'live-history'
        ? { subscribeIndex: source.history.subscribe }
        : {}),
      getRange: () => index.range([source], 'union'),
      getLatestTime: () => index.latestTime([source]),
      getAdjacentRecordTime: (time, direction) =>
        index.adjacentRecordTime([source], time, direction),
      render: (request) => {
        const { time, options } = request;
        if (source.kind === 'history') {
          target.history(
            request,
            source.history,
            time ?? source.history.latestUtcTimeMs ?? 0
          );
        } else if (time === null) {
          // Changed-ID sets are consumable. Each view needs independent membership.
          const latest = source.history.selectLatest(
            options.maxAgeMs ?? null,
            false,
            false
          );
          try {
            target.latest(request, latest);
          } finally {
            latest.release();
          }
        } else {
          const evaluation = source.history.selectAt(
            time,
            options.maxAgeMs ?? null,
            undefined,
            options.interpolation
          );
          try {
            target.evaluation(request, evaluation);
          } finally {
            evaluation.release();
          }
        }
      },
      subscribe: (listener) =>
        source.kind === 'live-history'
          ? source.history.subscribe(listener)
          : () => {},
      release: index.release,
    };
  },
});
