// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { createRasterSourceState } from '../src/raster-source';
import { defaultQuality } from '../src/quality';
import { loadTile } from '../src/tile-store';

const definition = {
  id: 'earth',
  type: 'raster-xyz' as const,
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/{z}/{x}/{y}.jpg',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 2,
};
it('isolates an unsupported raster texture size and revalidates it after context restoration', async () => {
  let maximum = 128;
  const errors: Error[] = [];
  const core = await createCore('scalar'),
    camera = createCamera(
      core,
      { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
      800,
      600,
      45
    );
  const state = createRasterSourceState(
    definition,
    core,
    { getParameter: () => maximum } as unknown as WebGL2RenderingContext,
    () => {},
    (error) => errors.push(error),
    () => {}
  );
  try {
    state.registerDisplay(
      'display',
      () => true,
      () => ({ mode: 'terrain' })
    );
    state.select(camera, 1, defaultQuality);
    state.prepare(camera);
    expect(state.source.getState().error?.message).toContain(
      'MAX_TEXTURE_SIZE'
    );
    expect(errors).toHaveLength(1);
    state.select(camera, 1, defaultQuality);
    expect(errors).toHaveLength(1);
    state.lose();
    maximum = 4096;
    state.select(camera, 1, defaultQuality);
    expect(state.source.getState().error).toBeUndefined();
    state.lose();
    maximum = 64;
    state.select(camera, 1, defaultQuality);
    expect(errors).toHaveLength(2);
  } finally {
    state.dispose();
    camera.dispose();
  }
});

it('distinguishes HTTP, network/CORS, decode and dimension failures', async () => {
  const loader = loadTile(definition),
    tile = { z: 0, x: 1, y: 0 },
    signal = new AbortController().signal;
  try {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    await expect(loader(tile, signal)).rejects.toThrow('HTTP 404');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(loader(tile, signal)).rejects.toThrow('network or CORS');
    vi.stubGlobal('fetch', async () => new Response('invalid'));
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('Invalid image');
    });
    await expect(loader(tile, signal)).rejects.toThrow('decode failed');
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 12,
      height: 12,
      close,
    }));
    await expect(loader(tile, signal)).rejects.toThrow('expected 256×256');
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
