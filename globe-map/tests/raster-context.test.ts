// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { loadTile } from '../src/tile-store';
import { createTileStore } from './image-store-fixture.ts';
import { createRasterSourceState } from '../src/raster-source';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { createLayerEngine } from '../src/layer-engine';
import { createViewState } from '../src/view-state.ts';
import { defaultQuality } from '../src/quality';
import type { RasterRequestContext } from '../src/types';

const definition = {
  id: 'weather',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/a/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 1,
};
const root = { z: 0, x: 0, y: 0 };
const child = { z: 1, x: 0, y: 0 };
const a = { urlTemplate: definition.urlTemplate, cacheKey: '' };
const b = { urlTemplate: '/b/{z}/{x}/{y}', cacheKey: 'generation-1/time-2' };
const settle = async (): Promise<void> =>
  await new Promise((resolve) => setImmediate(resolve));
const bitmap = (): ImageBitmap =>
  ({ width: 256, height: 256, close: vi.fn() }) as unknown as ImageBitmap;

afterEach(() => vi.unstubAllGlobals());

it.each(['scalar', 'simd'] as const)(
  'loads the street tile under the new screen centre first after leaving the previous terrain mesh (%s)',
  async (variant) => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, { signal }: RequestInit) => {
      urls.push(String(url));
      return await new Promise<Response>((_, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason), {
          once: true,
        })
      );
    });
    const core = await createCore(variant);
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const pose = { lng: 139.7671, lat: 35.677, z: 1620, pitch: 48, bearing: 0 };
    const view = createViewState(
      core,
      engine.clock,
      pose,
      { minAltitude: 1, maxAltitude: 100000 },
      800,
      600,
      45,
      false
    );
    engine.attachView(view);
    const frame = () => {
      engine.select(view.camera, 1, defaultQuality, () => true);
      engine.prepare(view.camera);
    };
    try {
      engine.setTerrain({
        sourceId: 'raised',
        id: 'ground',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        width: 2,
        height: 2,
        sampleLocation: 'nodes',
        halo: 0,
        bounds: { west: 139, east: 141, north: 37, south: 35 },
        values: new Float32Array(4).fill(1200),
        validity: new Uint8Array(4).fill(1),
      });
      frame();
      view.setView({ lng: pose.lng + 0.04 }, 0);
      expect(view.camera.unproject({ x: 400, y: 300 })).toBeNull();
      const source = engine.addSource({
        id: 'osm',
        type: 'mvt-xyz',
        urlTemplate: 'http://localhost/{z}/{x}/{y}',
        minZoom: 0,
        maxZoom: 19,
      });
      engine.addLayer({ id: 'streets', type: 'mvt', source });
      frame();
      await settle();
      const centre = view.camera.unproject({ x: 400, y: 300 })!;
      const [z, x, y] = urls
        .find((url) => !url.endsWith('/0/0/0'))!
        .split('/')
        .slice(-3)
        .map(Number);
      const size = 2 ** z;
      expect([x, y]).toEqual([
        Math.floor(((centre.lng + 180) / 360) * size),
        Math.floor(
          ((1 - Math.asinh(Math.tan((centre.lat * Math.PI) / 180)) / Math.PI) /
            2) *
            size
        ),
      ]);
    } finally {
      engine.dispose();
      view.dispose();
    }
  }
);

it('isolates context parents and restores cached imagery without refetching', async () => {
  const first = bitmap(),
    second = bitmap();
  const loaderA = vi.fn(async () => first),
    loaderB = vi.fn(async () => second);
  const changed = vi.fn();
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 2 },
    changed,
    () => {},
    loaderA
  );
  try {
    store.update([root]);
    await settle();
    expect(store.tiles([child])[0].image).toBe(first);
    changed.mockClear();
    store.setContext({ ...a }, loaderA);
    await settle();
    expect(changed).not.toHaveBeenCalled();
    expect(loaderA).toHaveBeenCalledOnce();
    store.setContext(b, loaderB);
    expect(store.tiles([child])).toEqual([]);
    expect(store.state()).toMatchObject({ loading: true, dataCount: 0 });
    await settle();
    expect(store.tiles([child])[0].image).toBe(second);
    store.setContext(a, loaderA);
    expect(store.tiles([child])[0].image).toBe(first);
    await settle();
    expect(loaderA).toHaveBeenCalledOnce();
    expect(first.close).not.toHaveBeenCalled();
  } finally {
    store.dispose();
  }
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.close).toHaveBeenCalledOnce();
});

it('distinguishes the URL and cache key independently and bounds all cached contexts', async () => {
  const images: ImageBitmap[] = [];
  const loader = vi.fn(async () => {
    const image = bitmap();
    images.push(image);
    return image;
  });
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 2 },
    () => {},
    () => {},
    loader
  );
  try {
    store.update([root]);
    await settle();
    for (const context of [
      { ...a, cacheKey: 'next' },
      { ...b, cacheKey: 'next' },
    ]) {
      store.setContext(context, loader);
      expect(store.tiles([root])).toEqual([]);
      await settle();
    }
    expect(loader).toHaveBeenCalledTimes(3);
    expect(images[0].close).toHaveBeenCalledOnce();
    expect(
      images
        .slice(1)
        .every((image) => vi.mocked(image.close).mock.calls.length === 0)
    ).toBe(true);
    expect(store.state().dataCount).toBe(1);
    store.setContext(a, loader);
    await settle();
    expect(loader).toHaveBeenCalledTimes(4);
    expect(
      images.filter((image) => vi.mocked(image.close).mock.calls.length === 0)
    ).toHaveLength(2);
  } finally {
    store.dispose();
  }
  expect(
    images.every((image) => vi.mocked(image.close).mock.calls.length === 1)
  ).toBe(true);
});

it('aborts obsolete requests and closes late responses even after returning to their context', async () => {
  const pending: {
    signal: AbortSignal;
    finish: (image: ImageBitmap) => void;
  }[] = [];
  const loader = vi.fn(
    async (_tile: unknown, signal: AbortSignal) =>
      await new Promise<ImageBitmap>((finish) =>
        pending.push({ signal, finish })
      )
  );
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 2 },
    () => {},
    () => {},
    loader
  );
  const old = bitmap(),
    current = bitmap();
  try {
    store.update([root]);
    await settle();
    store.setContext(b, loader);
    store.setContext(a, loader);
    await settle();
    expect(pending).toHaveLength(1);
    expect(pending[0].signal.aborted).toBe(true);
    expect(store.state().loading).toBe(true);
    pending[0].finish(old);
    await settle();
    expect(old.close).toHaveBeenCalledOnce();
    expect(store.tiles([root])).toEqual([]);
    expect(pending).toHaveLength(2);
    pending[1].finish(current);
    await settle();
    expect(store.tiles([root])[0].image).toBe(current);
  } finally {
    store.dispose();
  }
});

it('makes unavailable contexts empty immediately and ignores obsolete errors', async () => {
  let reject!: (reason: Error) => void;
  let signal!: AbortSignal;
  const failed = vi.fn();
  const loader = async (_tile: unknown, nextSignal: AbortSignal) => {
    signal = nextSignal;
    return await new Promise<ImageBitmap>((_resolve, failure) => {
      reject = failure;
    });
  };
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 2 },
    () => {},
    failed,
    loader
  );
  try {
    store.update([root]);
    await settle();
    store.setContext(null, null);
    expect(signal.aborted).toBe(true);
    expect(store.getContext()).toBeNull();
    expect(store.state()).toEqual({
      loading: false,
      dataCount: 0,
      error: undefined,
    });
    expect(store.pending()).toBe(false);
    reject(new Error('old failure'));
    await settle();
    expect(failed).not.toHaveBeenCalled();
    const next = bitmap();
    store.setContext(b, async () => next);
    await settle();
    expect(store.tiles([root])[0].image).toBe(next);
  } finally {
    store.dispose();
  }
});

it('keeps retry, current cache removal, all cache removal and forced reload distinct', async () => {
  const images: ImageBitmap[] = [];
  const loader = vi.fn(async () => {
    const image = bitmap();
    images.push(image);
    return image;
  });
  const reloadLoader = vi.fn(async () => {
    const image = bitmap();
    images.push(image);
    return image;
  });
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 3 },
    () => {},
    () => {},
    loader
  );
  try {
    store.update([root]);
    await settle();
    store.retry();
    await settle();
    expect(loader).toHaveBeenCalledOnce();
    store.setContext(b, loader);
    await settle();
    store.clearCache('current');
    await settle();
    expect(images[0].close).not.toHaveBeenCalled();
    expect(images[1].close).toHaveBeenCalledOnce();
    expect(loader).toHaveBeenCalledTimes(3);
    store.reload(reloadLoader);
    await settle();
    expect(images[2].close).toHaveBeenCalledOnce();
    expect(reloadLoader).toHaveBeenCalledOnce();
    store.setContext(a, loader);
    await settle();
    expect(loader).toHaveBeenCalledTimes(3);
    store.clearCache('all');
    await settle();
    expect(images[0].close).toHaveBeenCalledOnce();
    expect(images[3].close).toHaveBeenCalledOnce();
    expect(loader).toHaveBeenCalledTimes(4);
  } finally {
    store.dispose();
  }
});

it('publishes copied contexts and rejects malformed updates without modifying source state', async () => {
  const changed = vi.fn();
  const core = await createCore('scalar');
  const owner = createRasterSourceState(
    definition,
    core,
    {} as WebGL2RenderingContext,
    changed,
    () => {},
    () => {}
  );
  try {
    const context = { ...b };
    owner.source.setContext(context);
    context.cacheKey = 'mutated';
    expect(owner.source.getContext()).toEqual(b);
    expect(Object.isFrozen(owner.source.getContext())).toBe(true);
    changed.mockClear();
    owner.source.setContext({ ...b });
    expect(changed).not.toHaveBeenCalled();
    const before = owner.source.getState();
    for (const invalid of [
      undefined,
      { urlTemplate: '/bad', cacheKey: 'x' },
      { ...b, cacheKey: 3 },
      { ...b, tileSize: 512 },
    ]) {
      expect(() =>
        owner.source.setContext(invalid as RasterRequestContext)
      ).toThrow();
      expect(owner.source.getContext()).toEqual(b);
      expect(owner.source.getState()).toBe(before);
    }
    owner.source.setContext(null);
    expect(owner.source.getContext()).toBeNull();
    owner.source.retry();
    owner.source.reload();
    owner.source.clearCache();
  } finally {
    owner.dispose();
  }
  expect(() => owner.source.setContext(a)).toThrow(/disposed/);
  expect(() => owner.source.reload()).toThrow(/disposed/);
  expect(() => owner.source.clearCache()).toThrow(/disposed/);
});

it('keeps source and layer identity, settings and order when changing shared imagery', async () => {
  const gl = { isContextLost: () => true } as unknown as WebGL2RenderingContext;
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource(definition);
    const first = engine.addLayer({
      id: 'one',
      type: 'raster',
      source,
      opacity: 0.4,
    });
    const second = engine.addLayer({
      id: 'two',
      type: 'raster',
      source,
      visible: false,
    });
    const one = first.getState(),
      two = second.getState();
    source.setContext(b);
    source.setContext(null);
    source.setContext(a);
    expect(first.source).toBe(source);
    expect(second.source).toBe(source);
    expect(first.getState()).toBe(one);
    expect(second.getState()).toBe(two);
    expect(engine.getLayers()).toEqual([first, second]);
  } finally {
    engine.dispose();
  }
});

it('forces HTTP cache refresh only when explicitly reloading the raster source', async () => {
  const requests: RequestInit[] = [];
  const fetcher = vi.fn(async (_input: unknown, init: RequestInit) => {
    requests.push(init);
    return new Response('image');
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('createImageBitmap', async () => bitmap());
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    800,
    600,
    45
  );
  const owner = createRasterSourceState(
    { ...definition, maxZoom: 0 },
    core,
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    owner.registerDisplay(
      'display',
      () => true,
      () => ({ mode: 'terrain' })
    );
    owner.select(camera, 1, defaultQuality);
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].cache ?? 'default').toBe('default');
    owner.source.setContext({ ...a });
    await settle();
    expect(requests).toHaveLength(1);
    owner.source.reload();
    expect(owner.source.getState()).toMatchObject({
      loading: true,
      dataCount: 0,
    });
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1].cache).toBe('reload');
    owner.source.retry();
    await settle();
    expect(requests).toHaveLength(2);
    owner.source.clearCache();
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[2].cache ?? 'default').toBe('default');
  } finally {
    owner.dispose();
    camera.dispose();
  }
});

it('uses the requested HTTP reload policy in tile loading', async () => {
  const fetcher = vi.fn(async () => new Response('image'));
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('createImageBitmap', async () => bitmap());
  const signal = new AbortController().signal;
  await loadTile(definition, 'reload')(root, signal);
  expect(fetcher).toHaveBeenCalledWith('/a/0/0/0', { signal, cache: 'reload' });
});

it('clears a failed context and retries only the current context without discarding valid images', async () => {
  const image = bitmap();
  const failed = vi.fn();
  const loaderA = vi.fn(async () => {
    throw new Error('A unavailable');
  });
  let offline = true;
  const loaderB = vi.fn(async () => {
    if (offline) throw new Error('B unavailable');
    return image;
  });
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 2 },
    () => {},
    failed,
    loaderA
  );
  try {
    store.update([root]);
    await settle();
    expect(store.state().error?.message).toBe('A unavailable');
    store.setContext(b, loaderB);
    expect(store.state().error).toBeUndefined();
    await settle();
    expect(store.state().error?.message).toBe('B unavailable');
    offline = false;
    store.retry();
    await settle();
    expect(store.state()).toEqual({
      loading: false,
      dataCount: 1,
      error: undefined,
    });
    expect(loaderA).toHaveBeenCalledOnce();
    expect(loaderB).toHaveBeenCalledTimes(2);
    store.retry();
    await settle();
    expect(loaderB).toHaveBeenCalledTimes(2);
    expect(image.close).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(2);
  } finally {
    store.dispose();
  }
});

it('rejects a pre-reload response even when its context and tile still match', async () => {
  let finish!: (image: ImageBitmap) => void;
  const first = bitmap(),
    second = bitmap();
  const loader = vi.fn(
    async () =>
      await new Promise<ImageBitmap>((resolve) => {
        finish = resolve;
      })
  );
  const refreshed = vi.fn(async () => second);
  const store = createTileStore(
    definition,
    { maxConcurrentRequests: 1, maxCachedTiles: 1 },
    () => {},
    () => {},
    loader
  );
  try {
    store.update([root]);
    await settle();
    store.reload(refreshed);
    finish(first);
    await settle();
    expect(first.close).toHaveBeenCalledOnce();
    expect(refreshed).toHaveBeenCalledOnce();
    expect(store.tiles([root])[0].image).toBe(second);
    expect(store.getContext()).toEqual(a);
  } finally {
    store.dispose();
  }
});

it('requests visible tiles when a previously unavailable context becomes available after selection', async () => {
  const core = await createCore('scalar');
  const fetcher = vi.fn(async () => new Response('image'));
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('createImageBitmap', async () => bitmap());
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    800,
    600,
    45
  );
  let selectionDirty = true;
  const engine = createLayerEngine(
    core,
    {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext,
    (selection) => {
      selectionDirty ||= selection;
    },
    () => {},
    () => {}
  );
  const selectFrame = (): void => {
    if (selectionDirty) {
      selectionDirty = false;
      engine.select(camera, 1, defaultQuality, () => true);
    }
  };
  try {
    const source = engine.addSource({ ...definition, maxZoom: 0 });
    engine.addLayer({ id: 'delayed', type: 'raster', source });
    source.setContext(null);
    selectFrame();
    await settle();
    expect(fetcher).not.toHaveBeenCalled();
    source.setContext(b);
    selectFrame();
    await settle();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(source.getState()).toMatchObject({ loading: false, dataCount: 1 });
    source.setContext({ ...b });
    selectFrame();
    await settle();
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    engine.dispose();
    camera.dispose();
  }
});
