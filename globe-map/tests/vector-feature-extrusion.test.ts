// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { VectorId } from '../src/vector-types.ts';

const buildings = (ids: readonly VectorId[]) => ({
  features: ids.map((id) => ({ id, properties: { top: 45 } })),
  paths: ids.map((_, feature) => ({
    feature,
    kind: 'outer' as const,
    start: feature * 4,
    count: 4,
  })),
  coordinates: Float64Array.from(
    ids.flatMap((_, i) => [i, 0, NaN, i + 0.1, 0, NaN, i, 0.1, NaN, i, 0, NaN])
  ),
});

it.each(['scalar', 'simd'] as const)(
  'schedules independent building heights without advancing other items on the %s map clock',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ id: 'shapes', type: 'vector' });
      source.replaceGeometry(buildings([7, '7', 7n]));
      const layer = engine.addLayer({
        id: 'heights',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      expect(layer.getFeatureExtrusionInterpolationState(7)).toBeUndefined();
      engine.advance(100);
      const feedback = { mode: 'feedback', durationMs: 1000 } as const;
      layer.setFeatureExtrusionScale(
        '7',
        { value: 3, interpolation: feedback },
        700
      );
      layer.setFeatureExtrusionScale(
        7,
        { value: 0, interpolation: feedback },
        200
      );
      layer.setFeatureExtrusionScale(7n, 4, 500);
      expect(engine.moving()).toBe(false);
      expect(engine.nextMotionStart()).toBe(200);
      expect(layer.getFeatureExtrusionInterpolationState(7, 700)?.current).toBe(
        0.5
      );
      expect(
        layer.getFeatureExtrusionInterpolationState(7n, 499)?.current
      ).toBe(1);
      expect(
        layer.getFeatureExtrusionInterpolationState(7n, 500)?.current
      ).toBe(4);
      engine.advance(450);
      expect(engine.moving()).toBe(true);
      expect(layer.getFeatureExtrusionInterpolationState(7)?.current).toBe(
        0.75
      );
      expect(layer.getFeatureExtrusionInterpolationState('7')?.current).toBe(1);
      // A future retarget must preserve the original trajectory until its start.
      layer.setFeatureExtrusionScale(7, 1, 700);
      expect(layer.getFeatureExtrusionInterpolationState(7, 600)?.current).toBe(
        0.6
      );
      expect(
        layer.getFeatureExtrusionInterpolationState(7, 1200)
      ).toMatchObject({
        current: 0.75,
        target: 1,
        interpolation: { startTimeMs: 700, from: 0.5 },
      });
      layer.setExtrusionScale(2, 500);
      engine.advance(1200);
      expect(() =>
        layer.getFeatureExtrusionInterpolationState(7, 1199)
      ).toThrow(RangeError);
      expect(() =>
        layer.getFeatureExtrusionInterpolationState(999, 1199)
      ).toThrow(RangeError);
      expect(layer.getState().extrusionScale).toBe(2);
      expect(layer.getFeatureExtrusionInterpolationState('7')?.current).toBe(2);
      expect(layer.getFeatureExtrusionInterpolationState(7n)?.current).toBe(4);
      engine.advance(1700);
      expect(engine.moving()).toBe(false);
      layer.setFeatureExtrusionScale(
        7,
        { value: 2, interpolation: { mode: 'feedforward', durationMs: 500 } },
        1700
      );
      expect(
        layer.getFeatureExtrusionInterpolationState(7, 1950)
      ).toMatchObject({ current: 2, target: 2, resolvedTarget: 3 });
      expect(() => layer.setFeatureExtrusionScale(7, -1, 1800)).toThrow();
      expect(
        layer.getFeatureExtrusionInterpolationState(7, 1950)?.resolvedTarget
      ).toBe(3);
      layer.clearFeatureExtrusionScale(7);
      expect(engine.nextMotionStart()).toBeUndefined();
      expect(layer.getFeatureExtrusionInterpolationState(7)).toBeUndefined();
      expect(engine.moving()).toBe(false);
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retires only absent building identities on accepted source replacement (%s)',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ id: 'shapes', type: 'vector' });
      source.replaceGeometry(buildings([8, 9]));
      const layer = engine.addLayer({
        id: 'heights',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      const other = engine.addLayer({
        id: 'other',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      const flat = engine.addLayer({ id: 'surface', type: 'fill', source });
      expect(() => flat.setFeatureExtrusionScale(8, 2, 100)).toThrow();
      expect(() => layer.setFeatureExtrusionScale(404, 0, 100)).toThrow();
      expect(() => layer.setFeatureExtrusionScale(8, -1, 100)).toThrow();
      expect(layer.getFeatureExtrusionInterpolationState(8)).toBeUndefined();
      layer.setFeatureExtrusionScale(
        8,
        { value: 2, interpolation: { mode: 'feedback', durationMs: 1000 } },
        100
      );
      layer.setFeatureExtrusionScale(9, 3, 100);
      expect(other.getFeatureExtrusionInterpolationState(9)).toBeUndefined();
      expect(() => source.replaceGeometry(buildings([8, 8]))).toThrow();
      expect(layer.getFeatureExtrusionInterpolationState(8, 600)?.current).toBe(
        1.5
      );
      source.replaceGeometry(buildings([9]));
      source.replaceGeometry(buildings([8, 9]));
      expect(layer.getFeatureExtrusionInterpolationState(8)).toBeUndefined();
      expect(layer.getFeatureExtrusionInterpolationState(9, 600)?.current).toBe(
        3
      );
      engine.advance(150);
      expect(engine.moving()).toBe(false);
      layer.setFeatureExtrusionScale(
        8,
        { value: 0, interpolation: { mode: 'feedback', durationMs: 5000 } },
        3000
      );
      layer.release();
      expect(engine.moving()).toBe(false);
      expect(() => layer.getFeatureExtrusionInterpolationState(8)).toThrow();
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'wakes at the first surviving deadline across layers and preserves a replaced future trajectory (%s)',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ id: 'multi', type: 'vector' });
      source.replaceGeometry(buildings(['a', 'b', 'c']));
      const first = engine.addLayer({
        id: 'first',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      const second = engine.addLayer({
        id: 'second',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      first.setFeatureExtrusionScale('a', 2, 200);
      first.setFeatureExtrusionScale('a', 3, 800);
      second.setFeatureExtrusionScale('c', 6, 500);
      expect(
        first.getFeatureExtrusionInterpolationState('a', 900)?.current
      ).toBe(3);
      first.setFeatureExtrusionScale('a', 4, 400);
      expect(
        first.getFeatureExtrusionInterpolationState('a', 300)?.current
      ).toBe(2);
      expect(
        first.getFeatureExtrusionInterpolationState('a', 900)?.current
      ).toBe(4);
      first.setFeatureExtrusionScale(
        'b',
        { value: 0, interpolation: { mode: 'feedback', durationMs: 100 } },
        150
      );
      expect(engine.nextMotionStart()).toBe(150);
      first.clearFeatureExtrusionScale('b');
      expect(engine.nextMotionStart()).toBe(200);
      engine.advance(200);
      expect(engine.moving()).toBe(false);
      expect(engine.nextMotionStart()).toBe(400);
      expect(first.getFeatureExtrusionInterpolationState('a')?.current).toBe(2);
      source.replaceGeometry(buildings(['c']));
      expect(engine.nextMotionStart()).toBe(500);
      second.release();
      expect(engine.nextMotionStart()).toBeUndefined();
      expect(engine.moving()).toBe(false);
    } finally {
      engine.dispose();
    }
  }
);
