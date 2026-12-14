// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, onTestFinished } from 'vitest';
import { createCore } from '../src/core.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type {
  PointTimelineSnapshot,
  PointTimelineSource,
} from '../src/index.ts';

const snapshot = (time: number): PointTimelineSnapshot => ({
  kind: 'snapshot',
  status: 'ready',
  utcTimeMs: time,
  rows: [
    {
      point: { id: 'p', lng: time, lat: 0, z: 12, attributes: { time } },
      record: {
        id: 'p',
        observedUtcTimeMs: time,
        lifetime: 1,
        interpolation: null,
      },
    },
  ],
});
const source: PointTimelineSource = {
  getRange: async () => ({ startUtcTimeMs: 0, endUtcTimeMs: 100 }),
  getLatestTime: async () => 100,
  getAdjacentRecordTime: async (time, direction) =>
    time + (direction === 'next' ? 1 : -1),
  read: async ({ time }) => snapshot(time ?? 100),
};
const setup = async () => {
  const core = await createCore('scalar');
  const data = createGlobeDataState(core, 'sphere');
  const points = data.addSource({ type: 'points', id: 'p' });
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {},
    'sphere',
    data
  );
  onTestFinished(() => {
    engine.dispose();
    data.dispose();
  });
  return { data, engine, view: engine.getPointView(points) };
};
it('keeps the last publication during fetching, errors and out-of-order reads', async () => {
  const { view, data } = await setup();
  const calls: {
    resolve: (result: PointTimelineSnapshot) => void;
    signal: AbortSignal;
  }[] = [];
  const provider = data.createPointTimelineProvider({
    ...source,
    read: async (_, signal) =>
      await new Promise<PointTimelineSnapshot>((resolve) =>
        calls.push({ resolve, signal })
      ),
  });
  const display = view.createTimelineDisplay(provider);
  expect(await display.getLatestTime()).toBe(100);
  expect(await display.getAdjacentRecordTime(15, 'next')).toBe(16);
  expect(display.seek(10).status).toBe('pending');
  display.seek(20);
  expect(calls[0].signal.aborted).toBe(true);
  calls[1].resolve(snapshot(20));
  await expect.poll(() => display.getState().status).toBe('ready');
  calls[0].resolve(snapshot(10));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(view.getPoint('p')?.lng).toBe(20);
  expect(display.seek(30)).toMatchObject({
    displayedTime: 20,
    requestedTime: 30,
    status: 'pending',
  });
  const invalid = snapshot(30);
  calls[2].resolve({ ...invalid, rows: [...invalid.rows, ...invalid.rows] });
  await expect.poll(() => display.getState().status).toBe('error');
  expect(display.getSelected('p')?.record.observedUtcTimeMs).toBe(20);
  expect(view.getPoint('p')?.lng).toBe(20);
  display.refresh();
  calls[3].resolve({
    kind: 'snapshot',
    status: 'gap',
    utcTimeMs: 30,
    rows: [],
  });
  await expect.poll(() => display.getState().status).toBe('gap');
  expect(view.getPointCount()).toBe(0);
  display.followLatest();
  view.followSource();
  expect(calls[4].signal.aborted).toBe(true);
  calls[4].resolve(snapshot(100));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(view.getPointCount()).toBe(0);
});
it('subscribes before reading, groups pending invalidations and keeps a pinned frame', async () => {
  const { view, data } = await setup();
  let notify: (() => void) | undefined;
  let reads = 0,
    latest = 10;
  const display = view.createTimelineDisplay(
    data.createPointTimelineProvider({
      ...source,
      subscribe: (_, listener) => {
        notify = listener;
        return {
          setInterest: () => {},
          release: () => {
            notify = undefined;
          },
        };
      },
      read: async () => {
        const value = latest;
        if (++reads === 1) {
          latest = 20;
          notify?.();
          notify?.();
        }
        return snapshot(value);
      },
    })
  );
  display.followLatest();
  await expect.poll(() => display.getState().displayedTime).toBe(20);
  expect(reads).toBe(2);
  display.pin();
  latest = 30;
  notify!();
  expect(display.getState().stale).toBe(true);
  expect(view.getPoint('p')?.lng).toBe(20);
  display.unpin();
  await expect.poll(() => view.getPoint('p')?.lng).toBe(30);
  display.release();
  expect(notify).toBeUndefined();
});
