// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { defaultQuality } from '../src/quality.ts';

afterEach(() => vi.unstubAllGlobals());
it.each([
  ['scalar', 'dispose'],
  ['simd', 'dispose'],
  ['scalar', 'configure'],
  ['simd', 'configure'],
] as const)(
  'stops %s source preparation when admitted imagery notifies %s',
  async (variant, action) => {
    const raw = await createCore(variant);
    let reject = true;
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_success: (pointer: number, id: number) =>
          reject ? -2 : raw.api.gm_images_success(pointer, id),
      },
    };
    const images: ImageBitmap[] = [];
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => {
      const image = {
        width: 256,
        height: 256,
        close: vi.fn(),
      } as unknown as ImageBitmap;
      images.push(image);
      return image;
    });
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const owner = createRasterSourceState(
      {
        id: 'image',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      {
        getParameter: () => 4096,
        getExtension: () => null,
      } as unknown as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    owner.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    let notified = false;
    const subscription = owner.source.observeState().subscribe(() => {
      if (notified || owner.source.getState().dataCount === 0) return;
      notified = true;
      if (action === 'dispose') owner.dispose();
      else
        owner.source.setConfiguration({
          ...owner.source.getConfiguration(),
          tileSize: 512,
        });
    });
    try {
      owner.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      expect(images).toHaveLength(2);
      expect(owner.source.getState().dataCount).toBe(0);
      reject = false;
      expect(() => owner.prepare(camera)).not.toThrow();
      expect(notified).toBe(true);
      if (action === 'configure') {
        expect(owner.source.getConfiguration().tileSize).toBe(512);
        expect(core.getImageMemory().owners).toBe(1);
      } else expect(core.getImageMemory().owners).toBe(0);
    } finally {
      subscription();
      owner.dispose();
      camera.dispose();
    }
    expect(
      images.every((image) => vi.mocked(image.close).mock.calls.length === 1)
    ).toBe(true);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);
