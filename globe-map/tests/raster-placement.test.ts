// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';

it('owns height on each display and validates placement changes before publishing', async () => {
  const gl = {
    getParameter: () => 4096,
    isContextLost: () => true,
  } as unknown as WebGL2RenderingContext;
  const invalidated = vi.fn();
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    invalidated,
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({
      id: 'image',
      type: 'raster-xyz',
      tilingScheme: 'equirectangular',
      urlTemplate: '/tiles/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
    const ground = engine.addLayer({ id: 'ground', type: 'raster', source });
    const clouds = engine.addLayer({
      id: 'clouds',
      type: 'raster',
      source,
      placement: { mode: 'constant' },
    });
    expect(ground.getState().placement).toEqual({ mode: 'terrain' });
    expect(clouds.getState().placement).toEqual({
      mode: 'constant',
      heightMeters: 0,
    });
    const configuration = source.getConfiguration();
    const context = source.getContext();
    const groundState = ground.getState();
    const changed = vi.fn();
    clouds.observeState().subscribe(changed);
    clouds.setPlacement({ mode: 'constant', heightMeters: 5000 });
    expect(clouds.getState().placement).toEqual({
      mode: 'constant',
      heightMeters: 5000,
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(invalidated).toHaveBeenLastCalledWith(true);
    expect(ground.getState()).toBe(groundState);
    expect(source.getConfiguration()).toBe(configuration);
    expect(source.getContext()).toBe(context);
    const snapshot = clouds.getState();
    clouds.setPlacement({ mode: 'constant', heightMeters: 5000 });
    expect(clouds.getState()).toBe(snapshot);
    expect(changed).toHaveBeenCalledTimes(1);
    for (const placement of [
      { mode: 'constant', heightMeters: NaN },
      { mode: 'constant', heightMeters: -6378137 },
      { mode: 'constant', heightMeters: Number.MAX_VALUE },
      { mode: 'terrain', heightMeters: 1 },
      { mode: 'unknown' },
    ]) {
      expect(() => clouds.setPlacement(placement as never)).toThrow();
      expect(clouds.getState()).toBe(snapshot);
    }
    clouds.setState({ opacity: 0.5, title: 'Upper clouds' });
    expect(clouds.getState()).toMatchObject({
      title: 'Upper clouds',
      opacity: 0.5,
      placement: { mode: 'constant', heightMeters: 5000 },
    });
    clouds.release();
    expect(() => clouds.setPlacement({ mode: 'terrain' })).toThrow();
    expect(source.getState().disposed).toBe(false);
  } finally {
    engine.dispose();
  }
});
