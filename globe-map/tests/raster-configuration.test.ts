// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { createRasterSourceState } from '../src/raster-source';
import { defaultQuality } from '../src/quality';

const initial = {
  id: 'raster',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/old/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'Old' }],
};

it('replaces a raster configuration atomically while retaining its source identity', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    800,
    600,
    45
  );
  const raster = createRasterSourceState(
    initial,
    core,
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    raster.registerDisplay(
      'display',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const source = raster.source;
    const before = source.getConfiguration();
    expect(() => source.setConfiguration({ ...before, tileSize: 0 })).toThrow(
      RangeError
    );
    expect(() =>
      source.setConfiguration({ ...before, tileSize: 8192 })
    ).toThrow(/MAX_TEXTURE_SIZE/);
    expect(source).toBe(raster.source);
    expect(source.getConfiguration()).toEqual(before);
    expect(source.tilingScheme).toBe('web-mercator');

    source.setConfiguration({
      tilingScheme: 'equirectangular',
      urlTemplate: '/new/{z}/{x}/{y}.webp',
      tileSize: 512,
      minZoom: 0,
      maxZoom: 1,
      attributions: [{ text: 'New', url: 'https://example.test/credit' }],
      maxConcurrentRequests: 2,
      maxCachedTiles: 3,
    });
    expect(source).toBe(raster.source);
    expect(source.tilingScheme).toBe('equirectangular');
    expect(source.attributions).toEqual([
      { text: 'New', url: 'https://example.test/credit' },
    ]);
    expect(source.getConfiguration()).toMatchObject({
      tilingScheme: 'equirectangular',
      urlTemplate: '/new/{z}/{x}/{y}.webp',
      tileSize: 512,
      minZoom: 0,
      maxZoom: 1,
      maxConcurrentRequests: 2,
      maxCachedTiles: 3,
    });
    expect(source.getContext()).toEqual({
      urlTemplate: '/new/{z}/{x}/{y}.webp',
      cacheKey: '',
    });
    const context = {
      urlTemplate: '/time/123/{z}/{x}/{y}.webp',
      cacheKey: 'time-123',
    };
    source.setContext(context);
    expect(source.getContext()).toEqual(context);
    source.setConfiguration({ ...source.getConfiguration(), tileSize: 256 });
    expect(source.getContext()).toEqual(context);
    source.setContext(null);
    expect(source.getContext()).toBeNull();
    raster.select(camera, 1, defaultQuality);
  } finally {
    raster.dispose();
    camera.dispose();
  }
});

it('aborts and closes obsolete raster work when a configuration changes', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    800,
    600,
    45
  );
  let resolveResponse: ((response: Response) => void) | undefined;
  let signal: AbortSignal | undefined;
  const closed = vi.fn();
  vi.stubGlobal(
    'fetch',
    (_input: RequestInfo | URL, init: RequestInit | undefined) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveResponse = resolve;
      });
    }
  );
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 256,
    height: 256,
    close: closed,
  }));
  const raster = createRasterSourceState(
    initial,
    core,
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    raster.registerDisplay(
      'display',
      () => true,
      () => ({ mode: 'terrain' })
    );
    raster.select(camera, 1, defaultQuality);
    await vi.waitFor(() => expect(signal).toBeDefined());
    raster.source.setConfiguration({
      ...raster.source.getConfiguration(),
      urlTemplate: '/new/{z}/{x}/{y}.png',
    });
    expect(signal!.aborted).toBe(true);
    resolveResponse!(new Response('tile'));
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(raster.source.getState().dataCount).toBe(0);
    raster.select(camera, 1, defaultQuality);
    expect(raster.pending()).toBe(true);
  } finally {
    raster.dispose();
    camera.dispose();
    vi.unstubAllGlobals();
  }
});
