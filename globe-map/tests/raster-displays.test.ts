// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readRasterDisplayTiles } from './raster-source-fixture.ts';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createRasterSourceState,
  createRasterSourceData,
} from '../src/raster-source.ts';
import { defaultQuality } from '../src/quality.ts';
import { createCamera } from '../src/camera.ts';
import { createCore } from '../src/core.ts';
const definition = {
  id: 'shared',
  type: 'raster-xyz' as const,
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/tiles/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 8,
  maxZoom: 8,
  maxConcurrentRequests: 64,
  maxCachedTiles: 64,
};
const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
};

afterEach(() => vi.unstubAllGlobals());

it('reports a shared source as pending only in the view waiting for its imagery', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 2000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  vi.stubGlobal(
    'fetch',
    (_: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason))
      )
  );
  const data = createRasterSourceData(
    definition,
    core,
    () => {},
    () => {},
    () => {}
  );
  const gl = { getParameter: () => 4096 } as unknown as WebGL2RenderingContext;
  const a = data.attach(gl),
    b = data.attach(gl);
  try {
    a.registerDisplay(
      'tiles',
      () => true,
      () => ({ mode: 'terrain' })
    );
    b.registerDisplay(
      'tiles',
      () => false,
      () => ({ mode: 'terrain' })
    );
    a.select(camera, 1, defaultQuality);
    b.select(camera, 1, defaultQuality);
    expect(a.pending()).toBe(true);
    expect(b.pending()).toBe(false);
    expect(data.source.getState().loading).toBe(true);
  } finally {
    a.dispose();
    b.dispose();
    data.dispose();
    camera.dispose();
  }
});

it('requests both raster placements and removing one display keeps the other request alive', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 },
    800,
    600,
    45
  );
  const pending: {
    url: string;
    signal: AbortSignal;
    finish: (response: Response) => void;
  }[] = [];
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit) =>
      new Promise<Response>((finish) => {
        pending.push({ url, signal: init.signal!, finish });
      })
  );
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 256,
    height: 256,
    close: vi.fn(),
  }));
  const owner = createRasterSourceState(
    definition,
    core,
    {
      getParameter: () => 4096,
      getExtension: () => null,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    owner.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const clouds = owner.registerDisplay(
      'clouds',
      () => true,
      () => ({ mode: 'constant', heightMeters: 5000 })
    );
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(pending.map((item) => item.url)).toEqual(
      expect.arrayContaining(['/tiles/8/255/127', '/tiles/8/255/126'])
    );
    expect(pending).toHaveLength(22);
    clouds.dispose();
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(
      pending.find((item) => item.url === '/tiles/8/255/126')!.signal.aborted
    ).toBe(true);
    expect(
      pending.find((item) => item.url === '/tiles/8/255/127')!.signal.aborted
    ).toBe(false);
    expect(pending).toHaveLength(22);
    expect(pending.filter((item) => !item.signal.aborted)).toHaveLength(4);
  } finally {
    owner.dispose();
    for (const item of pending) item.finish(new Response('tile'));
    await settle();
    camera.dispose();
  }
});

it('reuses shared decoded imagery when a display changes height, disappears or restores its context', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 },
    800,
    600,
    45
  );
  const fetcher = vi.fn(async () => new Response('tile'));
  const images: {
    width: number;
    height: number;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('createImageBitmap', async () => {
    const image = { width: 256, height: 256, close: vi.fn() };
    images.push(image);
    return image;
  });
  let height = 5000;
  const owner = createRasterSourceState(
    definition,
    core,
    {
      getParameter: () => 4096,
      getExtension: () => null,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const ground = owner.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const clouds = owner.registerDisplay(
      'clouds',
      () => true,
      () => ({ mode: 'constant', heightMeters: height })
    );
    owner.select(camera, 1, defaultQuality);
    await settle();
    const cloudOnly = () =>
      readRasterDisplayTiles(core, clouds).find(
        (tile) => tile.imageTile.x === 255 && tile.imageTile.y === 126
      )?.image;
    const original = cloudOnly();
    expect(original).toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(22);
    height = 0;
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(cloudOnly()).toBeUndefined();
    expect(
      new Set(readRasterDisplayTiles(core, clouds).map((tile) => tile.image))
    ).toEqual(
      new Set(readRasterDisplayTiles(core, ground).map((tile) => tile.image))
    );
    height = 5000;
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(cloudOnly()).toBe(original);
    ground.dispose();
    owner.lose();
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(cloudOnly()).toBe(original);
    expect(fetcher).toHaveBeenCalledTimes(22);
    expect(images.every((image) => image.close.mock.calls.length === 0)).toBe(
      true
    );
  } finally {
    owner.dispose();
    camera.dispose();
  }
  expect(images.every((image) => image.close.mock.calls.length === 1)).toBe(
    true
  );
});

it('uses remaining visibility immediately when another display is removed before the next frame', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 },
    800,
    600,
    45
  );
  const signals: AbortSignal[] = [];
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    signals.push(options.signal!);
    return await new Promise<Response>((_resolve, reject) => {
      options.signal!.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError'))
      );
    });
  });
  const owner = createRasterSourceState(
    definition,
    core,
    {
      getParameter: () => 4096,
      getExtension: () => null,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  let visible = true;
  try {
    owner.registerDisplay(
      'ground',
      () => visible,
      () => ({ mode: 'terrain' })
    );
    const clouds = owner.registerDisplay(
      'clouds',
      () => true,
      () => ({ mode: 'constant', heightMeters: 5000 })
    );
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(signals).toHaveLength(22);
    visible = false;
    // A newly registered, not-yet-selected display must also fit the filter batch.
    owner.registerDisplay(
      'pending',
      () => true,
      () => ({ mode: 'terrain' })
    );
    clouds.dispose();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await settle();
    expect(owner.pending()).toBe(false);
  } finally {
    owner.dispose();
    camera.dispose();
    await settle();
  }
  expect(
    Object.values(core.getRequestMemory()).every((value) => value === 0)
  ).toBe(true);
});

it('shares texture uploads and mipmaps while releasing only unused GPU images', async () => {
  const { createRasterTextures } = await import('../src/raster-textures.ts');
  const upload = vi.fn(),
    mipmap = vi.fn(),
    removed = vi.fn(),
    parameter = vi.fn();
  const gl = {
    getExtension: () => ({
      MAX_TEXTURE_MAX_ANISOTROPY_EXT: 100,
      TEXTURE_MAX_ANISOTROPY_EXT: 101,
    }),
    getParameter: () => 4,
    createTexture: () => ({}),
    deleteTexture: removed,
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: upload,
    texParameteri: () => {},
    texParameterf: parameter,
    generateMipmap: mipmap,
    TEXTURE0: 0,
    TEXTURE_2D: 1,
    RGBA: 2,
    UNSIGNED_BYTE: 3,
    TEXTURE_MAG_FILTER: 4,
    LINEAR: 5,
    TEXTURE_WRAP_S: 6,
    TEXTURE_WRAP_T: 7,
    CLAMP_TO_EDGE: 8,
    TEXTURE_MIN_FILTER: 9,
    LINEAR_MIPMAP_LINEAR: 10,
  } as unknown as WebGL2RenderingContext;
  const first = {
    width: 256,
    height: 256,
    close: vi.fn(),
  } as unknown as ImageBitmap;
  const second = {
    width: 256,
    height: 256,
    close: vi.fn(),
  } as unknown as ImageBitmap;
  const cache = createRasterTextures(gl, undefined);
  try {
    cache.prepare([1, 2]);
    cache.bind(1, () => first, {
      ...defaultQuality,
      textureFiltering: 'trilinear',
      anisotropy: 16,
    });
    cache.bind(1, () => first, {
      ...defaultQuality,
      textureFiltering: 'trilinear',
      anisotropy: 16,
    });
    cache.bind(2, () => second, defaultQuality);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(mipmap).toHaveBeenCalledTimes(2);
    expect(parameter).toHaveBeenCalledWith(gl.TEXTURE_2D, 101, 4);
    cache.prepare([2]);
    expect(removed).toHaveBeenCalledTimes(1);
    cache.bind(2, () => second, defaultQuality);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(first.close).not.toHaveBeenCalled();
  } finally {
    cache.dispose();
  }
  cache.dispose();
  expect(removed).toHaveBeenCalledTimes(2);
  expect(second.close).not.toHaveBeenCalled();
});

it('restarts detail selection in one view without clearing the other camera’s split history', async () => {
  const core = await createCore('scalar');
  const data = createRasterSourceData(
    definition,
    core,
    () => {},
    () => {},
    () => {}
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 2000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const gl = {
    getParameter: () => 4096,
    getExtension: () => null,
  } as unknown as WebGL2RenderingContext;
  vi.stubGlobal(
    'fetch',
    (_: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason))
      )
  );
  const a = data.attach(gl),
    b = data.attach(gl);
  try {
    const [left, right] = [a, b].map((view) => {
      const display = view
        .registerDisplay(
          'tiles',
          () => true,
          () => ({ mode: 'terrain' })
        )
        .packetSource();
      view.select(camera, 1, defaultQuality);
      return () =>
        core.doubles(
          core.api.gm_requests_slot_info(display.requests, display.display),
          4
        )[3];
    });
    const retained = right();
    expect(left()).toBeGreaterThan(0);
    expect(retained).toBeGreaterThan(0);
    a.resetSplits();
    expect(left()).toBe(0);
    expect(right()).toBe(retained);
  } finally {
    a.dispose();
    b.dispose();
    data.dispose();
    camera.dispose();
  }
});
