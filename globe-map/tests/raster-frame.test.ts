// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCamera, RADIUS } from './camera-fixture.ts';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { defaultQuality } from '../src/quality.ts';
import { createDrawFrame } from '../src/draw-frame.ts';

it('shares a conservative clip interval across selection and preparation and restores it after camera updates', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 5000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  const engine = createLayerEngine(
    core,
    {
      getParameter: () => 4096,
      getExtension: () => null,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const draw = createDrawFrame(core);
  try {
    const source = engine.addSource({
      id: 'image',
      type: 'raster-xyz',
      tilingScheme: 'equirectangular',
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
    source.setContext(null);
    engine.addLayer({ id: 'ground', type: 'raster', source });
    const clouds = engine.addLayer({
      id: 'clouds',
      type: 'raster',
      source,
      placement: { mode: 'constant', heightMeters: 5000 },
    });
    engine.select(camera, 1, defaultQuality, () => true);
    expect(camera.near).toBe(0.1);
    expect(camera.far).toBe(5000 + 2 * RADIUS + 10000);
    camera.update(camera.view, camera.width, camera.height);
    expect(camera.near).toBe(500);
    engine.prepare(camera);
    expect(camera.near).toBe(0.1);
    expect(camera.far).toBe(5000 + 2 * RADIUS + 10000);
    const frame = draw.prepare(camera, { mode: 'none' });
    expect(frame.values(22, 1)[0]).toBe(Math.fround(0.1));
    clouds.setState({ visible: false });
    engine.select(camera, 1, defaultQuality, () => true);
    expect(camera.near).toBe(500);
    expect(camera.far).toBe(5000 + 2 * RADIUS);
    clouds.setState({ visible: true });
    clouds.setPlacement({ mode: 'constant', heightMeters: 0 });
    engine.select(camera, 1, defaultQuality, () => true);
    expect(camera.near).toBe(500);
    expect(camera.far).toBe(5000 + 2 * RADIUS);
  } finally {
    draw.dispose();
    engine.dispose();
    camera.dispose();
  }
  expect(Object.values(core.getDrawMemory())).toEqual([0, 0]);
});
