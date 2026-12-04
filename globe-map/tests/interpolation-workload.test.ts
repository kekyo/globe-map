// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createLayerEngine } from '../src/layer-engine';
import { createWorkload } from '../src/benchmark-workload';
import { createPublicInterpolationWorkload } from '../src/interpolation-workload';

beforeEach(() => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

it('replays the same targets immediately when interpolation is disabled', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'pin',
    image: {
      width: 24,
      height: 32,
      data: new Uint8ClampedArray(3072),
    } as ImageData,
  });
  const input = createWorkload(10, 2, 42);
  try {
    const workload = createPublicInterpolationWorkload(
      engine,
      { ...engine, setView: () => {} },
      input,
      {
        items: 'multiple',
        mode: 'none',
        easing: { type: 'linear' },
        observers: 0,
        sharedLayers: 1,
      },
      false,
      image
    );
    const source = engine.getSource('benchmark-points')!;
    if (source.type !== 'points') throw new Error('Expected point source');
    workload.step(1, 0);
    engine.advance(0);
    expect(source.getPointState(0)).toMatchObject({
      current: {
        lng: input.targets[0].lng,
        lat: input.targets[0].lat,
        z: input.targets[0].z,
      },
      attributes: { score: 10 },
    });
    expect(
      source.getPointState(0)!.interpolation.lng.interpolation
    ).toBeUndefined();
    workload.step(60, 1000);
    engine.advance(1000);
    expect(source.getPointState(0)!.current.lng).toBe(input.targets[0].lng);
    workload.step(121, 2000);
    engine.advance(2000);
    expect(source.getPointState(0)!.current.lng).toBe(input.points[0].lng);
  } finally {
    engine.dispose();
  }
});

it('replays fixed public batches with numeric attributes, selective observations and shared sources', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'pin',
    image: {
      width: 24,
      height: 32,
      data: new Uint8ClampedArray(3072),
    } as ImageData,
  });
  const input = createWorkload(1000, 100, 42);
  const workload = createPublicInterpolationWorkload(
    engine,
    { ...engine, setView: () => {} },
    input,
    {
      items: 'multiple',
      mode: 'feedforward',
      easing: { type: 'linear' },
      observers: 2,
      sharedLayers: 2,
    },
    false,
    image
  );
  try {
    const source = engine.getSource('benchmark-points')!;
    if (source.type !== 'points') throw new Error('Expected point source');
    expect(engine.getLayers()).toHaveLength(2);
    expect(engine.getLayers()[0].source).toBe(engine.getLayers()[1].source);
    expect(
      source.getPointState(0)!.interpolation.lng.configuration
    ).toBeUndefined();
    workload.step(1, 0);
    engine.advance(1000);
    const point = source.getPointState(0)!;
    expect(point.current.lng).toBeCloseTo(input.targets[0].lng, 12);
    expect(point.interpolation.lng.resolvedTarget).toBeCloseTo(
      input.points[0].lng - 0.06,
      12
    );
    expect(point.attributes.score).toBe(10);
    expect(point.interpolation.attributes.score.resolvedTarget).toBe(20);
    workload.step(60, 1000);
    expect(
      source.getPointState(0)!.interpolation.lng.interpolation!.startTimeMs
    ).toBe(0);
    expect(source.getPointState(100)).toMatchObject({
      id: 100,
      current: {
        lng: input.points[100].lng,
        lat: input.points[100].lat,
        z: input.points[100].z,
      },
    });
    workload.step(121, 2000);
    engine.advance(4000);
    expect(source.getPointState(0)!.interpolation.lng.target).toBe(
      input.points[0].lng
    );
    expect(source.getPointState(0)!.current.lng).toBeCloseTo(
      input.points[0].lng + 0.03,
      12
    );
  } finally {
    engine.dispose();
  }
});

it('changes all configured appearance items and camera through public setters on the same command time', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'pin',
    image: {
      width: 24,
      height: 32,
      data: new Uint8ClampedArray(3072),
    } as ImageData,
  });
  const camera: unknown[] = [];
  const workload = createPublicInterpolationWorkload(
    engine,
    {
      ...engine,
      setView: (view, time) => {
        camera.push({ view, time });
      },
    },
    createWorkload(10, 2, 42),
    {
      items: 'all',
      mode: 'feedback',
      easing: { type: 'cubic', mode: 'out' },
      observers: 0,
      sharedLayers: 1,
    },
    true,
    image
  );
  try {
    workload.step(1, 0);
    engine.advance(1000);
    const layer = engine.getLayer('benchmark-points')!;
    expect(layer.getState().opacity).toBeCloseTo(0.5625, 12);
    if (layer.type !== 'icons') throw new Error('Expected icons');
    expect(layer.getState().style.width).toBeCloseTo(45, 12);
    expect(camera).toHaveLength(1);
    expect(camera[0]).toMatchObject({
      time: 0,
      view: { lng: { interpolation: { mode: 'feedback', durationMs: 2000 } } },
    });
  } finally {
    engine.dispose();
  }
});
