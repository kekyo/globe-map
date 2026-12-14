// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  GlobeData,
  PointTimelineProvider,
  PointTimelineSubscription,
  TimelineInterest,
} from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

/** Direct renderer for the simulator's continuous tracks, using only public APIs.
 * @param data Dataset shared with the destination view. @param client Borrowed transport.
 * @returns Independent renderers with no retained observation cache. */
export const createDemoProvider = (
  data: GlobeData,
  client: DemoServerClient
): PointTimelineProvider => ({
  createDisplay: (target) => {
    const lifetime = new AbortController();
    let listener: (() => void) | undefined,
      subscription: PointTimelineSubscription | undefined;
    return {
      getRange: async () => await client.getRange(lifetime.signal),
      getLatestTime: async () => await client.getLatestTime(lifetime.signal),
      getAdjacentRecordTime: async (time, direction) =>
        await client.getAdjacentRecordTime(time, direction, lifetime.signal),
      subscribeIndex: client.subscribeIndex,
      subscribe: (changed) => {
        listener = changed;
        return () => {
          listener = undefined;
        };
      },
      render: async (request, signal) => {
        // Request both interpolation endpoints for a historical instant.
        // The demo has a single lifetime per ID and no recording gaps.
        const { time } = request;
        const interest: TimelineInterest =
          time === null
            ? request.interest
            : {
                ...request.interest,
                time: {
                  kind: 'range',
                  startUtcTimeMs: time - 1,
                  endUtcTimeMs: time + 1,
                },
              };
        if (subscription) subscription.setInterest(interest);
        else subscription = client.subscribe(interest, () => listener?.());
        const result = await client.read({ ...request, interest }, signal);
        if (signal.aborted) return;
        if (result.kind === 'snapshot') {
          target.snapshot(request, result);
          return;
        }
        if (
          time === null ||
          time < result.range.startUtcTimeMs ||
          time > result.range.endUtcTimeMs
        )
          throw new RangeError('Incomplete demo response.');
        const history = data.createPointHistory(result.records);
        try {
          target.history(request, history, time);
        } finally {
          // The view owns its confirmed frame independently of this history.
          history.release();
        }
      },
      release: () => {
        lifetime.abort();
        subscription?.release();
      },
    };
  },
});
