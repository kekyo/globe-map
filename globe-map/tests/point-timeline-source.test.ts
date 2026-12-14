// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, onTestFinished } from 'vitest';
import { createStore } from '../../examples/timeline/server/store.ts';
import { combinePointTimelines } from '../src/index.ts';
import { createCore } from '../src/core.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type {
  PointTimelineProvider,
  PointTimelineRequest,
  PointTimelineTarget,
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
it('preserves lifetime, coverage, expiry and interpolation while reusing one bounded window', async () => {
  const { data, view } = await setup();
  const sample = (utcTimeMs: number) => ({
    kind: 'sample' as const,
    id: 'p',
    utcTimeMs,
    endUtcTimeMs: null,
    segment: 'a',
    point: { id: 'p', lng: utcTimeMs, lat: 0, z: 0, attributes: {} },
  });
  const records = [
    sample(0),
    { kind: 'delete' as const, id: 'p', utcTimeMs: 1 },
    sample(2),
    sample(10),
    sample(100),
  ];
  const full = data.histories.createPointHistory(records);
  const interpolation = { maxGapMs: 10 };
  let reads = 0,
    notify = () => {};
  const remote = data.createPointTimelineProvider(
    {
      ...source,
      subscribe: (_, listener) => {
        notify = listener;
        return { setInterest: () => {}, release: () => {} };
      },
      read: async ({ time }) => {
        reads++;
        if (time === 50)
          return { kind: 'snapshot', status: 'gap', utcTimeMs: 50, rows: [] };
        if (time === null) return snapshot(100);
        return {
          kind: 'window',
          clock: 'event',
          generation: 1,
          range:
            time < 10
              ? { startUtcTimeMs: 2, endUtcTimeMs: 9 }
              : { startUtcTimeMs: 10, endUtcTimeMs: 20 },
          records: time < 10 ? [sample(2), sample(10)] : [sample(10)],
          lifetimes: [{ id: 'p', lifetime: 2 }],
        };
      },
    },
    { windowMs: 32, maxBytes: 1024 * 1024 }
  );
  const display = view.createTimelineDisplay(remote, {
    interpolation,
    maxAgeMs: 6,
  });
  const wait = async () =>
    await new Promise<void>((resolve) => setImmediate(resolve));
  display.seek(6);
  await wait();
  expect(display.getState().status).toBe('ready');
  for (const t of [6, 2, 7, 9, 8]) {
    const result = full.evaluate(t, 6, interpolation);
    expect(display.seek(t)).toMatchObject({
      status: result.status,
      expiredCount: result.expiredCount,
    });
    expect(display.getSelected('p')?.record).toEqual(result.records[0]);
    expect(display.getSelected('p')?.point).toEqual(result.points[0]);
  }
  expect(reads).toBe(1);
  expect(display.getCacheStats()).toMatchObject({ hits: 5, reads: 1 });
  expect(display.getCacheStats().bytes).toBeGreaterThan(0);
  expect(display.getCacheStats().bytes).toBeLessThanOrEqual(1024 * 1024);
  display.seek(12);
  await wait();
  expect(display.getState().status).toBe('ready');
  expect(display.getSelected('p')?.record.lifetime).toBe(2);
  display.seek(50);
  await wait();
  expect(display.getState().status).toBe('gap');
  expect(display.getCacheStats().bytes).toBe(0);
  display.seek(6);
  await wait();
  expect(display.getSelected('p')?.record).toEqual(
    full.evaluate(6, 6, interpolation).records[0]
  );
  expect(reads).toBe(4);
  notify();
  await wait();
  expect(reads).toBe(5);
  display.refresh();
  await wait();
  expect(reads).toBe(6);
  expect(await display.getRange()).toEqual(full.range);
  display.release();
  full.release();
});
it('discards invalidated intervals and releases oversized windows without losing the selected frame', async () => {
  const { data, view } = await setup();
  for (const maxBytes of [1024 * 1024, 0]) {
    let reads = 0,
      notify = () => {};
    const display = view.createTimelineDisplay(
      data.createPointTimelineProvider(
        {
          ...source,
          subscribe: (_, listener) => {
            notify = listener;
            return { setInterest: () => {}, release: () => {} };
          },
          read: async () => {
            reads++;
            if (reads === 1) notify();
            return {
              kind: 'window',
              clock: 'event',
              generation: reads,
              range: { startUtcTimeMs: 5, endUtcTimeMs: 15 },
              records: [
                {
                  kind: 'sample',
                  id: 1,
                  utcTimeMs: 5,
                  endUtcTimeMs: null,
                  segment: null,
                  point: { id: 1, lat: 0, lng: reads, z: 0, attributes: {} },
                },
              ],
            };
          },
        },
        { maxBytes, windowMs: 10 }
      )
    );
    display.seek(10);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(display.getSelected(1)?.point.lng).toBe(2);
    expect(display.getCacheStats().bytes).toBeLessThanOrEqual(maxBytes);
    display.release();
    expect(display.getCacheStats().bytes).toBe(0);
  }
});
it('matches snapshot coordinates and provenance a day apart with a fixed cache budget', async () => {
  const { data, view } = await setup();
  const store = createStore();
  const maxBytes = 256 * 1024;
  const totals = [];
  const samples = [];
  for (const windowMs of [0, 10000]) {
    let bytes = 0;
    const display = view.createTimelineDisplay(
      data.createPointTimelineProvider(
        {
          ...source,
          read: async (request) => {
            const value = store.lookup({ kind: 'read', request });
            if (!value || typeof value !== 'object' || !('kind' in value))
              throw new Error('Missing observations.');
            bytes += new TextEncoder().encode(JSON.stringify(value)).length;
            return value;
          },
        },
        { windowMs, maxBytes }
      )
    );
    const observed = [];
    for (const start of [-86394000, 35000, -86394000]) {
      for (let t = start; t < start + 2000; t += 125) {
        display.seek(t);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(display.getState().status).toBe('ready');
        expect(display.getCacheStats().bytes).toBeLessThanOrEqual(maxBytes);
        observed.push(display.getSelected(0));
      }
    }
    totals.push({ ...display.getCacheStats(), bytesReceived: bytes });
    samples.push(observed);
    display.release();
  }
  expect(samples[0]).toEqual(samples[1]);
  expect(totals[0].reads).toBe(48);
  expect(totals[1].reads).toBe(3);
  expect(totals[1].hits).toBe(45);
  expect(totals[1].bytesReceived).toBeLessThan(totals[0].bytesReceived);
});
it('accepts a public renderer and rejects foreign, released or obsolete results before publication', async () => {
  const { view, data } = await setup();
  const foreign = await setup();
  const create = (owner: typeof data, lng: number) =>
    owner.histories.createPointHistory([
      {
        kind: 'sample',
        id: 'p',
        utcTimeMs: 10,
        endUtcTimeMs: null,
        point: { id: 'p', lng, lat: 0, z: 0, attributes: {} },
        segment: null,
      },
    ]);
  let track = create(data, 1);
  let target!: PointTimelineTarget,
    last!: PointTimelineRequest,
    notify = () => {};
  const provider: PointTimelineProvider = {
    createDisplay: (destination) => {
      target = destination;
      return {
        getRange: () => track.range,
        getLatestTime: () => track.latestUtcTimeMs,
        getAdjacentRecordTime: (time, direction) =>
          track.adjacentRecordTime(time, direction),
        render: (request) => {
          last = request;
          destination.history(request, track, request.time ?? 10);
        },
        subscribe: (listener) => {
          notify = listener;
          return () => {
            notify = () => {};
          };
        },
        release: () => track.release(),
      };
    },
  };
  const display = view.createTimelineDisplay(provider);
  expect(display.followLatest().status).toBe('ready');
  const previous = last;
  track.release();
  track = create(data, 2);
  notify();
  expect(view.getPoint('p')?.lng).toBe(2);
  expect(() => target.snapshot(previous, snapshot(10))).toThrow();
  expect(() => target.snapshot(last, snapshot(10))).toThrow();
  track.release();
  track = create(foreign.data, 7);
  expect(() => display.seek(10)).toThrow();
  expect(display.getSelected('p')?.point.lng).toBe(2);
  track.release();
  track = create(data, 9);
  track.release();
  expect(() => display.seek(10)).toThrow();
  expect(view.getPoint('p')?.lng).toBe(2);
  display.release();
  expect(() => target.snapshot(last, snapshot(10))).toThrow();
});
it('combines native and remote search candidates without enumerating the history', async () => {
  const { view, data } = await setup();
  const remote = view.createTimelineDisplay(
    data.createPointTimelineProvider(source)
  );
  const index = combinePointTimelines([
    remote,
    {
      getRange: () => ({ startUtcTimeMs: -10, endUtcTimeMs: 20 }),
      getLatestTime: () => 20,
      getAdjacentRecordTime: () => null,
    },
  ]);
  expect(await index.getRange()).toEqual({
    startUtcTimeMs: -10,
    endUtcTimeMs: 100,
  });
  expect(await index.getLatestTime()).toBe(100);
  expect(await index.getAdjacentRecordTime(10, 'previous')).toBe(9);
});
it('notifies global time-index observers without reloading local coordinates', async () => {
  const { view, data } = await setup();
  let updates = 0,
    announce: (() => void) | undefined;
  const display = view.createTimelineDisplay(
    data.createPointTimelineProvider({
      ...source,
      subscribeIndex: (listener) => {
        announce = listener;
        return () => {
          announce = undefined;
        };
      },
    })
  );
  display.subscribeIndex!(() => updates++);
  display.followLatest();
  await new Promise<void>((resolve) => setImmediate(resolve));
  announce!();
  expect(updates).toBe(1);
  expect(display.getCacheStats().reads).toBe(1);
  display.release();
  expect(announce).toBeUndefined();
});
