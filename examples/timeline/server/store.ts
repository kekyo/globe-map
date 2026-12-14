// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  PointTimelineRow,
  PointTimelineSnapshot,
  PointTimelineRequest,
} from 'globe-map';
import type { Query, Result, Mutation } from '../protocol.ts';
import { covers } from './subscriptions.ts';
import { positions, interval, startEnd } from './simulator.ts';

export const createStore = () => {
  const times = Array.from(
    { length: startEnd / interval + 1 },
    (_, i) => i * interval
  ).filter((t) => t === 0 || t >= 10000);
  const snapshots = new Map(times.map((time) => [time, positions(time)]));
  const adjacent = (time: number, direction: 'previous' | 'next') => {
    let lo = 0,
      hi = times.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (times[i] < time || (direction === 'next' && times[i] === time))
        lo = i + 1;
      else hi = i;
    }
    return times[direction === 'next' ? lo : lo - 1] ?? null;
  };
  const snapshot = (request: PointTimelineRequest): PointTimelineSnapshot => {
    const end = times[times.length - 1],
      time = request.time ?? end;
    if (time < times[0] || time > end)
      return {
        kind: 'snapshot',
        utcTimeMs: time,
        status: 'out-of-range',
        rows: [],
      };
    const start = snapshots.has(time) ? time : adjacent(time, 'previous')!;
    const next = adjacent(time, 'next');
    const rows: PointTimelineRow[] = [];
    let expiredCount = 0;
    for (const point of snapshots.get(start)!) {
      if (
        request.options.maxAgeMs != null &&
        time - start > request.options.maxAgeMs
      ) {
        expiredCount++;
        continue;
      }
      const right = next === null ? undefined : snapshots.get(next)![point.id];
      const blend =
        next !== null &&
        right &&
        time > start &&
        next - start <= (request.options.interpolation?.maxGapMs ?? 0);
      const fraction = blend ? (time - start) / (next! - start) : 0;
      const selected = blend
        ? {
            ...point,
            lng: point.lng * (1 - fraction) + right!.lng * fraction,
            lat: point.lat * (1 - fraction) + right!.lat * fraction,
          }
        : point;
      if (!covers(request.interest, selected)) continue;
      rows.push({
        point: selected,
        record: {
          id: point.id,
          lifetime: 1,
          observedUtcTimeMs: start,
          interpolation: blend
            ? { startUtcTimeMs: start, endUtcTimeMs: next! }
            : null,
        },
      });
    }
    return {
      kind: 'snapshot',
      utcTimeMs: time,
      status: rows.length ? 'ready' : 'empty',
      rows,
      expiredCount,
    };
  };
  const lookup = (query: Query): Result => {
    switch (query.kind) {
      case 'range':
        return {
          startUtcTimeMs: times[0],
          endUtcTimeMs: times[times.length - 1],
        };
      case 'latest':
        return times[times.length - 1];
      case 'adjacent':
        return adjacent(query.time, query.direction);
      case 'read':
        return snapshot(query.request);
    }
  };
  let revision = 0,
    updates = 0;
  const change = (mutation: Mutation) => {
    const latest = times[times.length - 1];
    if (mutation === 'brazil') {
      const frame = snapshots.get(latest)!;
      const old = frame[49];
      const next = { ...old, lng: old.lng + 0.01 };
      frame[49] = next;
      revision++;
      updates++;
      return {
        latest: true,
        start: latest - interval,
        end: latest,
        paths: [[old, next]],
      };
    }
    const tick = mutation === 'tick';
    const time = tick ? latest + interval : 5000;
    const before = snapshots.get(time) ?? [];
    if (mutation === 'delete') {
      if (snapshots.delete(time)) times.splice(times.indexOf(time), 1);
    } else {
      const changed = positions(time);
      if (mutation === 'correct') changed[0].lng += 0.01;
      if (!before.length) times.splice(tick ? times.length : 1, 0, time);
      snapshots.set(time, changed);
    }
    const after = snapshots.get(time) ?? [];
    revision++;
    updates += Math.max(before.length, after.length);
    const left = snapshots.get(tick ? latest : 0)!;
    const right = snapshots.get(tick ? time : 10000)!;
    // Both the previous and replacement paths matter when a historical sample changes.
    const paths = left.flatMap((p, i) =>
      tick
        ? [[p, right[i]]]
        : [before, after].map((frame) =>
            frame[i] ? [p, frame[i], right[i]] : [p, right[i]]
          )
    );
    return {
      latest: tick,
      start: tick ? latest : 0,
      end: tick ? time : 10000,
      paths,
    };
  };
  return {
    lookup,
    change,
    stats: () => ({
      revision,
      updates,
      subjects: snapshots.get(times[times.length - 1])!.length,
    }),
  };
};
