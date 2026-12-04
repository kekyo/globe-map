// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readRasterDisplayTiles } from './raster-source-fixture.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { defaultQuality } from '../src/quality.ts';

const configuration = {
  id: 'imagery',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/base/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};
const gl = {
  getParameter: () => 4096,
  getExtension: () => null,
} as unknown as WebGL2RenderingContext;
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['scalar', 'prepare', 'update'],
  ['simd', 'prepare', 'update'],
  ['scalar', 'retry', 'update'],
  ['simd', 'retry', 'update'],
  ['scalar', 'prepare', 'filter'],
  ['simd', 'prepare', 'filter'],
  ['scalar', 'retry', 'filter'],
  ['simd', 'retry', 'filter'],
] as const)(
  'resynchronizes %s image demand through %s after %s fails',
  async (variant, recovery, failure) => {
    const raw = await createCore(variant);
    let reject = true;
    const update = vi.fn((owner: number, requests: number) =>
      reject && failure === 'update'
        ? -2
        : raw.api.gm_images_update_requests(owner, requests)
    );
    const filter = vi.fn((owner: number, count: number) =>
      reject && failure === 'filter'
        ? -2
        : raw.api.gm_requests_filter(owner, count)
    );
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_update_requests: update,
        gm_requests_filter: filter,
      },
    };
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const fetch = vi.fn(async () => new Response('image'));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('createImageBitmap', async () => image);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const owner = createRasterSourceState(
      configuration,
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const display = owner.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    try {
      expect(() => owner.select(camera, 1, defaultQuality)).toThrow(
        failure === 'update'
          ? /Image planning failed/
          : /Request selection failed/
      );
      expect(fetch).not.toHaveBeenCalled();
      reject = false;
      if (recovery === 'prepare') owner.prepare(camera);
      else owner.source.retry();
      await new Promise((resolve) => setImmediate(resolve));
      expect(fetch).toHaveBeenCalledOnce();
      expect(filter).toHaveBeenCalledTimes(2);
      expect(update).toHaveBeenCalledTimes(failure === 'update' ? 2 : 1);
      expect(readRasterDisplayTiles(core, display)[0].image).toBe(image);
      expect(owner.source.getState()).toMatchObject({
        loading: false,
        dataCount: 1,
      });
      owner.prepare(camera);
      expect(update).toHaveBeenCalledTimes(failure === 'update' ? 2 : 1);
    } finally {
      owner.dispose();
      camera.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each([
  ['scalar', 'fail'],
  ['simd', 'fail'],
  ['scalar', 'replace'],
  ['simd', 'replace'],
  ['scalar', 'dispose'],
  ['simd', 'dispose'],
] as const)(
  'preserves %s image synchronization when acceptance observers %s',
  async (variant, action) => {
    const raw = await createCore(variant);
    let rejectImage = true,
      rejectUpdate = false;
    const update = vi.fn((owner: number, requests: number) =>
      rejectUpdate ? -2 : raw.api.gm_images_update_requests(owner, requests)
    );
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_update_requests: update,
        gm_images_success: (owner: number, id: number) =>
          rejectImage ? -2 : raw.api.gm_images_success(owner, id),
      },
    };
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => image);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const owner = createRasterSourceState(
      configuration,
      core,
      gl,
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
    const unsubscribe = owner.source.observeState().subscribe(() => {
      if (notified || owner.source.getState().dataCount === 0) return;
      notified = true;
      if (action === 'dispose') owner.dispose();
      else if (action === 'replace')
        owner.source.setConfiguration({
          ...configuration,
          urlTemplate: '/next/{z}/{x}/{y}',
        });
      else {
        rejectUpdate = true;
        expect(() => owner.select(camera, 1, defaultQuality)).toThrow(
          /Image planning failed/
        );
        rejectUpdate = false;
      }
    });
    try {
      owner.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      expect(owner.source.getState().dataCount).toBe(0);
      rejectUpdate = true;
      expect(() => owner.select(camera, 1, defaultQuality)).toThrow(
        /Image planning failed/
      );
      rejectUpdate = false;
      rejectImage = false;
      expect(() => owner.prepare(camera)).not.toThrow();
      expect(notified).toBe(true);
      if (action === 'fail') {
        // The outer successful synchronization must not clear the observer's failure.
        expect(update).toHaveBeenCalledTimes(4);
        owner.prepare(camera);
        expect(update).toHaveBeenCalledTimes(5);
        owner.prepare(camera);
        expect(update).toHaveBeenCalledTimes(5);
      } else if (action === 'replace') {
        expect(owner.source.getConfiguration().urlTemplate).toBe(
          '/next/{z}/{x}/{y}'
        );
        expect(core.getImageMemory().owners).toBe(1);
        const previous = update.mock.calls.length;
        owner.prepare(camera);
        expect(update).toHaveBeenCalledTimes(previous + 1);
        expect(owner.source.getState().dataCount).toBe(0);
      } else {
        expect(core.getImageMemory().owners).toBe(0);
        expect(owner.source.getState().disposed).toBe(true);
      }
    } finally {
      unsubscribe();
      owner.dispose();
      camera.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);
