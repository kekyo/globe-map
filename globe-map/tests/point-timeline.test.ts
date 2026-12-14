// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';

it.each(['scalar', 'simd'] as const)(
  'plays independent finite and live histories in %s',
  async (wasm) => {
    const core = await createCore(wasm);
    const data = createGlobeDataState(core, 'sphere');
    const points = data.addSource({ type: 'points', id: 'vehicles' });
    const open = () =>
      createLayerEngine(
        core,
        { isContextLost: () => true } as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {},
        'sphere',
        data
      );
    const a = open(),
      b = open();
    const left = a.getPointView(points),
      right = b.getPointView(points);
    const point = (lng: number) => ({
      id: 'p',
      lng,
      lat: 0,
      z: 0,
      attributes: {},
    });
    try {
      const track = data.histories.createPointHistory(
        [0, 10].map((time) => ({
          kind: 'sample',
          utcTimeMs: time,
          segment: 'trip',
          id: 'p',
          endUtcTimeMs: null,
          point: point(time),
        }))
      );
      const first = left.createTimelineDisplay(track, {
        interpolation: { maxGapMs: 10 },
      });
      expect(first.seek(5)).toMatchObject({
        status: 'ready',
        count: 1,
        displayedTime: 5,
      });
      expect(first.getSelected('p')?.point.lng).toBeCloseTo(5);
      expect(first.getRange()).toEqual(track.range);
      expect(first.getAdjacentRecordTime(5, 'next')).toBe(10);
      expect(first.followLatest().displayedTime).toBe(10);
      expect(first.seek(11).status).toBe('out-of-range');
      expect(right.getPointCount()).toBe(0);
      const live = data.liveHistories.createPointLiveHistory(
        { clock: 'event' },
        data.liveHistories.createPointLiveHistoryBudget(1000000)
      );
      const receive = (event: number, arrival: number, lng: number) =>
        live.accept({
          eventUtcTimeMs: event,
          receivedUtcTimeMs: arrival,
          points: [{ ...point(lng), observedUtcTimeMs: event }],
        });
      receive(0, 0, -16);
      receive(10000, 10000, 16);
      const latest = left.createTimelineDisplay(live),
        past = right.createTimelineDisplay(live, {
          interpolation: { maxGapMs: 10000 },
        });
      expect(() => first.seek(5)).toThrow();
      expect(latest.followLatest().status).toBe('ready');
      past.seek(2500);
      expect(past.getSelected('p')?.point.lng).toBeCloseTo(-8);
      receive(5000, 11000, -3);
      expect(past.getSelected('p')?.point.lng).toBeCloseTo(-9.5);
      expect(past.getAdjacentRecordTime(2500, 'next')).toBe(5000);
      expect(latest.getLatestTime()).toBe(10000);
      expect(left.getPoint('p')?.lng).toBe(16);
      past.pin();
      receive(2500, 12000, -5);
      expect(past.getState().stale).toBe(true);
      expect(past.getSelected('p')?.point.lng).toBeCloseTo(-9.5);
      past.unpin();
      expect(right.getPoint('p')?.lng).toBe(-5);
      left.followSource();
      receive(13000, 13000, 20);
      expect(left.getPointCount()).toBe(0);
      expect(past.followLatest().displayedTime).toBe(13000);
      expect(right.getPoint('p')?.lng).toBe(20);
      past.release();
      past.release();
    } finally {
      a.dispose();
      b.dispose();
      data.dispose();
    }
  }
);
