// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade } from '../src/core.ts';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { createCore } from '../src/core';
import { createLayerEngine } from '../src/layer-engine';
import { createMeter } from '../src/measurement';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
beforeEach(() => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

it.each(['scalar', 'simd'] as const)(
  'defers accepted %s observer updates while validating them against pending history',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    const image = await engine.addIcon({
      id: 'test-image',
      image: {
        width: 1,
        height: 1,
        data: new Uint8ClampedArray(4).fill(255),
      } as ImageData,
    });
    try {
      const a = engine.addSource({ id: 'a', type: 'points' }),
        b = engine.addSource({ id: 'b', type: 'points' });
      a.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      b.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      const layer = engine.addLayer({
        style: { image, width: 8, height: 8 },
        id: 'a',
        type: 'icons',
        source: a,
        opacity: 0,
      });
      const settings = { mode: 'feedback' as const, durationMs: 1000 };
      a.update({ id: 1, lng: { value: 10, interpolation: settings } }, 0);
      b.update({ id: 1, lng: { value: 10, interpolation: settings } }, 0);
      layer.setState({ opacity: { value: 1, interpolation: settings } }, 0);
      const snapshots: unknown[] = [];
      let enabled = false,
        updated = false;
      a.observePoint(1, ['current']).subscribe(() => {
        if (!enabled || updated) return;
        updated = true;
        b.update(
          {
            id: 1,
            lng: {
              value: 20,
              interpolation: { mode: 'feedforward', durationMs: 1000 },
            },
          },
          500
        );
        b.update({ id: 1, lng: 30 }, 500);
        expect(() => b.update({ id: 1, z: 10, lng: 1e308 }, 500)).toThrow(
          RangeError
        );
        expect(() => layer.setState({ opacity: 0 }, 499)).toThrow(RangeError);
        layer.setState({ opacity: 0 }, 500);
        snapshots.push([
          b.getPointState(1)?.current.lng,
          b.getPointState(1)?.target.lng,
          layer.getState().opacity,
        ]);
      });
      const observedB = b.observePoint(1, ['current']);
      observedB.subscribe(() => {
        if (enabled && observedB.getSnapshot())
          snapshots.push([
            b.getPointState(1)?.current.lng,
            layer.getState().opacity,
          ]);
      });
      enabled = true;
      engine.advance(500);
      expect(snapshots).toEqual([
        [5, 10, 0.5],
        [5, 0.5],
      ]);
      expect(b.getPointState(1)?.target.lng).toBe(10);
      engine.advance(750);
      expect(b.getPointState(1)).toMatchObject({
        current: { lng: 13.75, z: 0 },
        target: { lng: 30, z: 0 },
        interpolation: { lng: { resolvedTarget: 40 } },
      });
      expect(layer.getState().opacity).toBe(0.375);
    } finally {
      engine.dispose();
    }
  }
);

it('evaluates the map through one native scene call and keeps shared source work independent of layer count', async () => {
  const meter = createMeter(() => performance.now()),
    core = await createCore('scalar', meter);
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'test-image',
    image: {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray(4).fill(255),
    } as ImageData,
  });
  const sample = () => ({
    ...engine.statistics(),
    interpolationEvaluations: core.getInterpolationEvaluations(),
    memoryGrowths: core.getMemoryGrowths(),
    memoryBytes: core.memory.buffer.byteLength,
  });
  try {
    const source = engine.addSource({ id: 'shared', type: 'points' });
    source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    source.update(
      {
        id: 1,
        lng: {
          value: 10,
          interpolation: { mode: 'feedback', durationMs: 1000 },
        },
      },
      0
    );
    for (let i = 0; i < 4; i++)
      engine
        .addLayer({
          style: { image, width: 8, height: 8 },
          id: String(i),
          type: 'icons',
          source,
        })
        .setState(
          {
            opacity: {
              value: 0,
              interpolation: { mode: 'feedback', durationMs: 1000 },
            },
          },
          0
        );
    meter.enabled = true;
    meter.begin(500, sample());
    engine.advance(500);
    const frame = meter.end(sample())!;
    expect(frame.updatedPoints).toBe(1);
    expect(frame.operations.gm_scene_tick?.calls).toBe(1);
    expect(frame.operations.gm_state_tick).toBeUndefined();
    expect(frame.operations.gm_values_tick).toBeUndefined();
  } finally {
    engine.dispose();
  }
});

it('retires all owners if a native scene allocation fails after accepting deferred work', async () => {
  const core = await createCore('scalar');
  let fail = false;
  const wrapped = Object.assign(createCoreFacade(core, undefined), {
    api: {
      ...core.api,
      gm_scene_tick: (clock: number, time: number) =>
        fail ? -2 : core.api.gm_scene_tick(clock, time),
    },
  });
  const engine = createLayerEngine(
    wrapped,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'test-image',
    image: {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray(4).fill(255),
    } as ImageData,
  });
  try {
    const source = engine.addSource({ id: 'source', type: 'points' }),
      layer = engine.addLayer({
        style: { image, width: 8, height: 8 },
        id: 'layer',
        type: 'icons',
        source,
      });
    source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    fail = true;
    expect(() => engine.advance(0)).toThrow('allocation');
    expect(layer.getState().disposed).toBe(true);
    expect(source.getState().disposed).toBe(true);
    expect(() => engine.getLayers()).toThrow('disposed');
    expect(() => engine.advance(1)).toThrow('disposed');
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'preserves deferred %s spherical and attribute history and drops commands for a reused feature generation',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    try {
      const trigger = engine.addSource({ id: 'trigger', type: 'points' }),
        source = engine.addSource({ id: 'values', type: 'points' });
      trigger.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      source.add([
        {
          id: 1,
          horizontal: { path: 'great-circle', value: { lng: 0, lat: 0 } },
          z: 0,
          attributes: {
            number: {
              value: 0,
              interpolation: { mode: 'feedback', durationMs: 1000 },
            },
          },
        },
      ]);
      source.update({ id: 1, attributes: { number: 10 } }, 0);
      let phase = 0;
      trigger.observePoint(1, ['current']).subscribe(() => {
        if (phase === 1) {
          phase = 0;
          for (const [lng, number] of [
            [100, 20],
            [150, 30],
          ])
            source.update(
              {
                id: 1,
                horizontal: {
                  path: 'great-circle',
                  value: { lng, lat: 0 },
                  interpolation: { mode: 'feedforward', durationMs: 1000 },
                },
                attributes: {
                  number: {
                    value: number,
                    interpolation: { mode: 'feedforward', durationMs: 1000 },
                  },
                },
              },
              500
            );
        } else if (phase === 2) {
          phase = 0;
          source.update({ id: 1, attributes: { number: 80 } }, 750);
          source.remove([1]);
          source.add([
            { id: 1, lng: 40, lat: 0, z: 0, attributes: { number: 7 } },
          ]);
        }
      });
      phase = 1;
      trigger.update({ id: 1, z: 1 }, 0);
      engine.advance(500);
      expect(source.getPointState(1)).toMatchObject({
        current: { lng: 0 },
        attributes: { number: 5 },
        interpolation: { attributes: { number: { target: 10 } } },
      });
      source.update(
        {
          id: 1,
          horizontal: { path: 'great-circle', value: { lng: 200, lat: 0 } },
          attributes: { number: 40 },
        },
        500
      );
      engine.advance(750);
      expect(source.getPointState(1)?.current.lng).toBeCloseTo(62.5, 8);
      expect(source.getPointState(1)?.attributes.number).toBe(16.25);
      const generation = source.getPointState(1)!.generation;
      phase = 2;
      trigger.update({ id: 1, z: 2 }, 750);
      engine.advance(750);
      engine.advance(800);
      expect(source.getPointState(1)).toMatchObject({
        current: { lng: 40 },
        attributes: { number: 7 },
        interpolation: { horizontal: undefined, attributes: {} },
      });
      expect(source.getPointState(1)!.generation).not.toBe(generation);
      expect(engine.moving()).toBe(false);
    } finally {
      engine.dispose();
    }
  }
);

it('retains undelivered observer changes after structural invalidation and never notifies a removed generation', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'test-image',
    image: {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray(4).fill(255),
    } as ImageData,
  });
  try {
    const source = engine.addSource({ id: 'source', type: 'points' });
    source.add([
      { id: 1, lng: 0, lat: 0, z: 0 },
      { id: 2, lng: 0, lat: 0, z: 0 },
    ]);
    const layer = engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'display',
      type: 'icons',
      source,
    });
    const first = source.observePoint(1, ['current']),
      second = source.observePoint(2, ['current']);
    let enabled = false,
      removed = false;
    const delivered: number[] = [];
    first.subscribe(() => {
      if (enabled && !removed) {
        removed = true;
        layer.release();
        source.remove([2]);
      }
    });
    first.subscribe(() => {
      if (enabled) delivered.push(1);
    });
    second.subscribe(() => {
      if (enabled && second.getSnapshot()) {
        expect(removed).toBe(false);
        delivered.push(2);
      }
    });
    source.updateMany(
      [
        { id: 1, lng: 10 },
        { id: 2, lng: 10 },
      ],
      0
    );
    enabled = true;
    engine.advance(0);
    expect(delivered.filter((id) => id === 1)).toEqual([]);
    engine.advance(1);
    expect(delivered.filter((id) => id === 1)).toEqual([1]);
    expect(second.getSnapshot()).toBeUndefined();
  } finally {
    engine.dispose();
  }
});
