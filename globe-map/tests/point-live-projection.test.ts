// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createPointLiveProjection } from '../src/point-live-projection.ts';
import type {
  PointLiveProjectionChange,
  PointLivePrepareOptions,
} from '../src/point-live-projection-types.ts';

const gl = { isContextLost: () => true } as WebGL2RenderingContext;
const point = (id: string, lng: number): PointLiveProjectionChange => ({
  id,
  point: { id, lng, lat: 0, z: 10, attributes: { label: id } },
  record: { lifetime: 1, segment: null },
});
const options = { interpolation: {}, timestampMs: 100 } as const;

it('exports the source-bound projection factory', () => {
  expect(typeof createPointLiveProjection).toBe('function');
});

it.each(['scalar', 'simd'] as const)(
  'prepares %s changes without publishing and preserves separate remove/add/update notices',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    const source = engine.addSource({ id: 'live', type: 'points' }),
      projection = engine.getPointView(source).createLiveProjection();
    let off = () => {};
    try {
      const initial = projection.prepare([point('a', 0), point('b', 5)], {
        ...options,
        snapshot: true,
      });
      expect(initial.apply('replace')).toEqual({ changed: true, count: 2 });
      initial.release();
      const counts: number[] = [];
      off = source
        .observeState()
        .subscribe(() => counts.push(source.getPointCount()));
      counts.length = 0;
      const change = point('a', 20);
      const prepared = projection.prepare(
        [{ id: 'b', point: null, record: null }, point('c', 10), change],
        {
          interpolation: { lng: { mode: 'feedback', durationMs: 1000 } },
          timestampMs: 100,
        }
      );
      expect(source.getPoint('b')).toBeDefined();
      expect(source.getPoint('c')).toBeUndefined();
      expect(source.getPoint('a')!.lng).toBe(0);
      expect(prepared.apply('remove')).toEqual({ changed: true, count: 1 });
      expect(prepared.apply('add')).toEqual({ changed: true, count: 1 });
      expect(prepared.apply('update')).toEqual({ changed: true, count: 1 });
      expect(counts).toEqual([1, 2]);
      expect(source.getPointState('a')).toMatchObject({
        current: { lng: 0 },
        target: { lng: 20 },
      });
      prepared.release();
      const identical = projection.prepare([change], {
        ...options,
        timestampMs: 200,
      });
      expect(identical.apply('remove')).toEqual({ changed: false, count: 0 });
      expect(identical.apply('add')).toEqual({ changed: false, count: 0 });
      expect(identical.apply('update')).toEqual({ changed: false, count: 0 });
      identical.release();
      expect(
        source.getPointState('a')!.interpolation.lng!.configuration!.durationMs
      ).toBe(1000);
      const snapshot = projection.prepare([point('a', 20), point('c', 10)], {
        ...options,
        snapshot: true,
        timestampMs: 200,
      });
      snapshot.apply('replace');
      snapshot.release();
      const sameSnapshot = projection.prepare(
        [point('a', 20), point('c', 10)],
        { ...options, snapshot: true, timestampMs: 200 }
      );
      expect(sameSnapshot.apply('replace')).toEqual({
        changed: false,
        count: 2,
      });
      sameSnapshot.release();
    } finally {
      off();
      engine.dispose();
    }
  }
);

it('rejects invalid candidates without superseding an accepted preparation and guards ownership after disposal', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'live', type: 'points' }),
    projection = engine.getPointView(source).createLiveProjection();
  try {
    const prepared = projection.prepare([point('a', 5)], {
      ...options,
      snapshot: true,
    });
    for (const invalid of [
      {},
      { interpolation: undefined },
      { interpolation: { bad: null } },
      { interpolation: { lng: { mode: 'feedback', durationMs: NaN } } },
      { ...options, timestampMs: -1 },
      { ...options, timestampMs: null },
      { ...options, snapshot: 'yes' },
      { ...options, heightPolicy: {} },
    ])
      expect(() =>
        projection.prepare([point('a', 9)], invalid as PointLivePrepareOptions)
      ).toThrow();
    expect(source.getPointCount()).toBe(0);
    expect(prepared.apply('replace')).toEqual({ changed: true, count: 1 });
    expect(() => prepared.apply('replace')).toThrow();
    prepared.release();
    prepared.release();
    const old = projection.prepare([point('a', 10)], options);
    const current = projection.prepare([point('a', 11)], options);
    expect(() => old.apply('remove')).toThrow(/superseded|generation/i);
    projection.release();
    projection.release();
    expect(() => current.apply('remove')).toThrow(/disposed/i);
    old.release();
    current.release();
    expect(source.getPoint('a')!.lng).toBe(5);
    const second = engine.getPointView(source).createLiveProjection(),
      pending = second.prepare([point('b', 2)], options);
    source.release();
    pending.release();
    second.release();
    expect(() => pending.apply('remove')).toThrow(/disposed/i);
  } finally {
    engine.dispose();
  }
});

it('rechecks native targets after another caller changes the same observation identity', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'live', type: 'points' }),
    projection = engine.getPointView(source).createLiveProjection();
  try {
    const observation = point('a', 5);
    const initial = projection.prepare([observation], {
      ...options,
      snapshot: true,
    });
    initial.apply('replace');
    initial.release();
    const prepared = projection.prepare([observation], {
      ...options,
      timestampMs: 200,
    });
    prepared.apply('remove');
    prepared.apply('add');
    source.update({ id: 'a', lng: 99, attributes: { label: 'external' } }, 150);
    expect(prepared.apply('update')).toEqual({ changed: true, count: 1 });
    prepared.release();
    expect(source.getPointState('a')).toMatchObject({
      target: { lng: 5 },
      attributes: { label: 'a' },
    });
  } finally {
    engine.dispose();
  }
});
