// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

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
  'evaluates only moving items once per scene in %s, independently of shared layers',
  async (variant) => {
    const core = await createCore(
      variant,
      createMeter(() => 0)
    );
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
    const source = engine.addSource({ id: 'points', type: 'points' });
    source.add(
      Array.from({ length: 1000 }, (_, id) => ({ id, lng: 0, lat: 0, z: 0 }))
    );
    engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'one',
      type: 'icons',
      source,
    });
    engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'two',
      type: 'icons',
      source,
    });
    try {
      const still = core.getInterpolationEvaluations();
      engine.advance(0);
      expect(core.getInterpolationEvaluations() - still).toBe(0);
      source.updateMany(
        Array.from({ length: 100 }, (_, id) => ({
          id,
          lng: {
            value: 1,
            interpolation: { mode: 'feedback' as const, durationMs: 1000 },
          },
        })),
        0
      );
      const before = core.getInterpolationEvaluations(),
        transformed = engine.statistics().transformedPoints;
      engine.advance(500);
      expect(core.getInterpolationEvaluations() - before).toBe(100);
      expect(engine.statistics().transformedPoints - transformed).toBe(100);
      engine.advance(1000);
      const completed = core.getInterpolationEvaluations();
      engine.advance(2000);
      expect(core.getInterpolationEvaluations()).toBe(completed);
    } finally {
      engine.dispose();
    }
  }
);

it('counts attribute and appearance evaluation without transforming static coordinates', async () => {
  const core = await createCore(
    'scalar',
    createMeter(() => 0)
  );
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
  const source = engine.addSource({ id: 'points', type: 'points' });
  source.add(
    Array.from({ length: 1000 }, (_, id) => ({
      id,
      lng: 0,
      lat: 0,
      z: 0,
      attributes: { n: 0 },
    }))
  );
  const layer = engine.addLayer({
    id: 'one',
    type: 'icons',
    source,
    style: { image, height: 8, width: 10, color: [1, 0, 0, 1] },
  });
  const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
  try {
    source.update(
      { id: 0, attributes: { n: { value: 10, interpolation } } },
      0
    );
    layer.setState({ opacity: { value: 0.5, interpolation } }, 0);
    layer.setStyle(
      {
        width: { value: 20, interpolation },
        color: [{ value: 0, interpolation }, {}, {}, {}],
      },
      0
    );
    const before = core.getInterpolationEvaluations(),
      transformed = engine.statistics().transformedPoints;
    engine.advance(500);
    expect(core.getInterpolationEvaluations() - before).toBe(4);
    expect(engine.statistics().transformedPoints).toBe(transformed);
  } finally {
    engine.dispose();
  }
});
