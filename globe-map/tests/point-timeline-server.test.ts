// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { it, expect } from 'vitest';
import { createStore } from '../../examples/timeline/server/store.ts';
import type {
  PointTimelineRequest,
  PointTimelineSnapshot,
} from '../src/index.ts';

const request: PointTimelineRequest = {
  time: 2500,
  options: { interpolation: { maxGapMs: 10000 } },
  interest: {
    time: { kind: 'range', startUtcTimeMs: 2500, endUtcTimeMs: 2500 },
    tiles: [{ z: 0, x: 1, y: 0 }],
    trackedIds: [],
  },
};
it('revises historical interpolation and navigation independently of the latest time', () => {
  const db = createStore();
  const read = () =>
    db.lookup({ kind: 'read', request }) as PointTimelineSnapshot;
  const next = () =>
    db.lookup({ kind: 'adjacent', direction: 'next', time: 2500 });
  const first = read();
  expect(next()).toBe(10000);
  db.change('late');
  expect(next()).toBe(5000);
  expect(db.lookup({ kind: 'latest' })).toBe(60000);
  const late = read();
  expect(late.rows[0].point.lng).not.toBe(first.rows[0].point.lng);
  db.change('correct');
  expect(read().rows[0].point.lng).not.toBe(late.rows[0].point.lng);
  db.change('delete');
  expect(next()).toBe(10000);
  expect(read()).toEqual(first);
});
it('serves only local records around a playhead a day back', () => {
  const db = createStore();
  const time = -86_396_000;
  const result = db.lookup({
    kind: 'read',
    request: {
      ...request,
      time,
      interest: {
        ...request.interest,
        time: {
          kind: 'range',
          startUtcTimeMs: time - 2000,
          endUtcTimeMs: time + 2000,
        },
      },
    },
  });
  expect(result).toMatchObject({
    kind: 'window',
    range: { startUtcTimeMs: time - 2000, endUtcTimeMs: time + 2000 },
  });
  if (typeof result === 'object' && result && 'records' in result)
    expect(result.records.length).toBeLessThanOrEqual(7 * 56);
});
