// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  PointTimelineWindow,
  PointHistoryRecord,
  PointTimelineRow,
  PointTimelineSnapshot,
  PointTimelineRequest,
} from 'globe-map';
import type { Query, Result, Mutation } from '../protocol.ts';
import { covers, intersects } from './subscriptions.ts';
import { positions, interval, startEnd, dayStart } from './simulator.ts';

export const createStore = () => {
  // The regular archive is procedural. Only late/corrected observations occupy storage.
  const edits = new Map<number, ReturnType<typeof positions>>();
  const at = (time: number) => edits.get(time) ?? positions(time);
  let end = startEnd;
  const adjacent = (time: number, direction: 'previous' | 'next') => {
    const next = direction === 'next';
    let t = next
      ? (Math.floor(time / interval) + 1) * interval
      : (Math.ceil(time / interval) - 1) * interval;
    if (t > 0 && t < 10000)
      t = next
        ? t <= 5000 && edits.has(5000)
          ? 5000
          : 10000
        : t >= 5000 && edits.has(5000)
          ? 5000
          : 0;
    if (next) t = Math.max(t, dayStart);
    else t = Math.min(t, end);
    return t < dayStart || t > end ? null : t;
  };
  const metadata = {
    kind: 'sample',
    endInclusive: false,
    interpolation: 'linear',
    timeBasis: 'source',
    issuedUtcTimeMs: null,
  } as const;
  const readWindow = (request: PointTimelineRequest): PointTimelineWindow => {
    const scope = request.interest.time;
    if (scope.kind !== 'range')
      throw new Error('Expected historical interest.');
    const range = {
      startUtcTimeMs: Math.max(dayStart, scope.startUtcTimeMs),
      endUtcTimeMs: Math.min(end, scope.endUtcTimeMs),
    };
    const frames: { t: number; points: ReturnType<typeof positions> }[] = [];
    let t = adjacent(range.startUtcTimeMs + 1, 'previous')!;
    do {
      frames.push({ t, points: at(t) });
      if (t >= range.endUtcTimeMs) break;
      t = adjacent(t, 'next')!;
    } while (t !== null);
    const records: PointHistoryRecord[] = [];
    for (const { id } of frames[0].points) {
      if (
        !frames.some(({ points }, i) =>
          intersects(
            request.interest,
            frames[Math.max(0, i - 1)].points[id],
            points[id]
          )
        )
      )
        continue;
      for (const { t, points } of frames) {
        const { lng, lat, z, segment, attributes } = points[id];
        records.push({
          kind: 'sample',
          id,
          utcTimeMs: t,
          endUtcTimeMs: null,
          metadata,
          segment,
          point: { id, lng, lat, z, attributes },
        });
      }
    }
    return { kind: 'window', range, records, clock: 'event', generation: 1 };
  };
  const snapshot = (request: PointTimelineRequest): PointTimelineSnapshot => {
    const time = request.time ?? end;
    if (time < dayStart || time > end)
      return {
        kind: 'snapshot',
        utcTimeMs: time,
        status: 'out-of-range',
        rows: [],
      };
    const start = adjacent(time + 1, 'previous')!;
    const next = adjacent(time, 'next');
    const rows: PointTimelineRow[] = [];
    let expiredCount = 0;
    const rightFrame = next === null ? undefined : at(next);
    for (const point of at(start)) {
      if (
        request.options.maxAgeMs != null &&
        time - start > request.options.maxAgeMs
      ) {
        expiredCount++;
        continue;
      }
      const right = rightFrame?.[point.id];
      const blend = next !== null && right && time > start;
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
        point: {
          id: selected.id,
          lng: selected.lng,
          lat: selected.lat,
          z: selected.z,
          attributes: selected.attributes,
        },
        record: {
          id: point.id,
          lifetime: 1,
          metadata,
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
          startUtcTimeMs: dayStart,
          endUtcTimeMs: end,
        };
      case 'latest':
        return end;
      case 'adjacent':
        return adjacent(query.time, query.direction);
      case 'read':
        const { request } = query;
        const span = request.interest.time;
        if (
          request.time !== null &&
          request.time >= dayStart &&
          request.time <= end &&
          span.kind === 'range' &&
          span.startUtcTimeMs < span.endUtcTimeMs
        )
          return readWindow(request);
        return snapshot(request);
    }
  };
  let revision = 0,
    updates = 0;
  const change = (mutation: Mutation) => {
    const latest = end;
    if (mutation === 'brazil') {
      const frame = at(latest);
      const old = frame[49];
      const next = { ...old, lng: old.lng + 0.01 };
      frame[49] = next;
      edits.set(latest, frame);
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
    const before = edits.get(time) ?? [];
    if (tick) end = time;
    else if (mutation === 'delete') edits.delete(time);
    else {
      const changed = positions(time);
      if (mutation === 'correct') changed[0].lng += 0.01;
      edits.set(time, changed);
    }
    const after = tick ? at(time) : (edits.get(time) ?? []);
    revision++;
    updates += Math.max(before.length, after.length);
    const left = at(tick ? latest : 0);
    const right = at(tick ? time : 10000);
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
      subjects: at(end).length,
    }),
  };
};
