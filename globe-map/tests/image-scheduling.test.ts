// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createImageStoreFixture } from './image-store-fixture.ts';

const source = {
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/image/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};
const root = { z: 0, x: 0, y: 0 };
const limits = { maxConcurrentRequests: 1, maxCachedTiles: 1 };
afterEach(() => vi.unstubAllGlobals());

it.each(['scalar', 'simd'] as const)(
  'retries %s demand after scheduling the pump fails',
  async (variant) => {
    const core = await createCore(variant);
    const tasks: (() => void | Promise<void>)[] = [];
    const refused = new Error('pump scheduling refused');
    let reject = true;
    vi.stubGlobal('queueMicrotask', (task: () => void | Promise<void>) => {
      if (reject) throw refused;
      tasks.push(task);
    });
    const image = { close: vi.fn() } as unknown as ImageBitmap;
    const loader = vi.fn(async () => image);
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {},
      () => {},
      loader
    );
    try {
      expect(() => store.update([root])).toThrow(refused);
      expect(loader).not.toHaveBeenCalled();
      expect(store.pending()).toBe(true);
      reject = false;
      store.update([root]);
      expect(tasks).toHaveLength(1);
      let executed = 0;
      while (tasks.length) {
        expect(++executed).toBeLessThan(10);
        await tasks.shift()!();
      }
      expect(loader).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(image);
      expect(store.pending()).toBe(false);
    } finally {
      store.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases the acknowledged %s request when scheduling its loader fails',
  async (variant) => {
    const core = await createCore(variant);
    const tasks: (() => void | Promise<void>)[] = [];
    const refused = new Error('loader scheduling refused');
    let reject = false;
    vi.stubGlobal('queueMicrotask', (task: () => void | Promise<void>) => {
      if (reject) throw refused;
      tasks.push(task);
    });
    const image = { close: vi.fn() } as unknown as ImageBitmap;
    const loader = vi.fn(async () => image);
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {},
      () => {},
      loader
    );
    try {
      store.update([root]);
      expect(tasks).toHaveLength(1);
      reject = true;
      expect(() => tasks.shift()!()).toThrow(refused);
      expect(loader).not.toHaveBeenCalled();
      expect(core.doubles(core.api.gm_images_info(store.pointer), 12)[5]).toBe(
        0
      );
      expect(store.pending()).toBe(true);
      reject = false;
      store.retry();
      let executed = 0;
      while (tasks.length) {
        expect(++executed).toBeLessThan(10);
        await tasks.shift()!();
      }
      expect(loader).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(image);
      expect(store.pending()).toBe(false);
    } finally {
      store.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries deferred %s image admission without allocating a waiting-set entry',
  async (variant) => {
    const core = await createCore(variant);
    let reject = true;
    const facade = {
      ...core,
      api: {
        ...core.api,
        gm_images_success: (owner: number, id: number) =>
          reject ? -2 : core.api.gm_images_success(owner, id),
      },
    };
    const tasks: (() => void | Promise<void>)[] = [];
    vi.stubGlobal('queueMicrotask', (task: () => void | Promise<void>) =>
      tasks.push(task)
    );
    const images = [0, 1].map(
      () => ({ close: vi.fn() }) as unknown as ImageBitmap
    );
    const tiles = [root, { ...root, x: 1 }];
    const loader = vi.fn(async (tile: typeof root) => images[tile.x]);
    const store = createImageStoreFixture(
      facade,
      { ...source, tilingScheme: 'equirectangular' },
      { maxConcurrentRequests: 2, maxCachedTiles: 2 },
      () => {},
      () => {},
      loader
    );
    const add = Set.prototype.add;
    const unavailable = new Error('waiting allocation refused');
    const allocation = vi
      .spyOn(Set.prototype, 'add')
      .mockImplementation(function (this: Set<unknown>, value) {
        if (value?.pending === 'image') throw unavailable;
        return Reflect.apply(add, this, [value]);
      });
    try {
      store.update(tiles);
      await tasks.shift()!();
      await expect(Promise.resolve(tasks.shift()!())).resolves.toBeUndefined();
      await expect(Promise.resolve(tasks.shift()!())).resolves.toBeUndefined();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(store.pending()).toBe(true);
      for (const image of images) expect(image.close).not.toHaveBeenCalled();
      reject = false;
      store.update(tiles);
      let executed = 0;
      while (tasks.length) {
        expect(++executed).toBeLessThan(10);
        await tasks.shift()!();
      }
      expect(loader).toHaveBeenCalledTimes(2);
      expect(store.tiles(tiles).map((row) => row.image)).toEqual(images);
    } finally {
      allocation.mockRestore();
      store.dispose();
    }
    for (const image of images) expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases the %s request when converting a loader rejection throws',
  async (variant) => {
    const core = await createCore(variant);
    const tasks: (() => void | Promise<void>)[] = [];
    vi.stubGlobal('queueMicrotask', (task: () => void | Promise<void>) =>
      tasks.push(task)
    );
    const conversion = new Error('rejection conversion failed');
    const image = { close: vi.fn() } as unknown as ImageBitmap;
    let attempts = 0;
    const loader = vi.fn(async () => {
      if (++attempts === 1)
        throw {
          toString: () => {
            throw conversion;
          },
        };
      return image;
    });
    const changed = vi.fn();
    const failed = vi.fn();
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      changed,
      failed,
      loader
    );
    try {
      store.update([root]);
      await tasks.shift()!();
      await expect(tasks.shift()!()).rejects.toBe(conversion);
      expect(core.doubles(core.api.gm_images_info(store.pointer), 12)[5]).toBe(
        0
      );
      expect(changed).toHaveBeenCalledOnce();
      expect(failed).not.toHaveBeenCalled();
      let executed = 0;
      while (tasks.length) {
        expect(++executed).toBeLessThan(10);
        await tasks.shift()!();
      }
      expect(loader).toHaveBeenCalledTimes(2);
      expect(store.tiles([root])[0].image).toBe(image);
    } finally {
      store.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'ends %s image preparation when deferred acceptance disposes its owner',
  async (variant) => {
    const core = await createCore(variant);
    let reject = true;
    const usage = vi.fn(core.api.gm_images_prepare_usage);
    const facade = {
      ...core,
      api: {
        ...core.api,
        gm_images_prepare_usage: usage,
        gm_images_success: (owner: number, id: number) =>
          reject ? -2 : core.api.gm_images_success(owner, id),
      },
    };
    const image = { close: vi.fn() } as unknown as ImageBitmap;
    const store = createImageStoreFixture(
      facade,
      source,
      limits,
      () => {
        if (store.state().dataCount === 1) store.dispose();
      },
      () => {},
      async () => image
    );
    const requests = core.api.gm_requests_create();
    expect(requests).not.toBe(0);
    try {
      store.update([root]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(store.pending()).toBe(true);
      reject = false;
      expect(store.used(requests)).toEqual([]);
      expect(usage).not.toHaveBeenCalled();
      expect(store.state()).toEqual({
        loading: false,
        dataCount: 0,
        error: undefined,
      });
    } finally {
      store.dispose();
      core.api.gm_requests_destroy(requests);
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);
