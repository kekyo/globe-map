// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createImageStoreFixture } from './image-store-fixture.ts';

const source = {
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/a/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};
const root = { z: 0, x: 0, y: 0 };
const limits = { maxConcurrentRequests: 1, maxCachedTiles: 1 };
const settle = async (): Promise<void> =>
  await new Promise((resolve) => setImmediate(resolve));

afterEach(() => vi.unstubAllGlobals());

it.each(['scalar', 'simd'] as const)(
  'retains a decoded %s image during admission failure without refetching or spinning',
  async (variant) => {
    const core = await createCore(variant);
    let reject = true;
    const admission = vi.fn((owner: number, id: number) =>
      reject ? -2 : core.api.gm_images_success(owner, id)
    );
    const facade = {
      ...core,
      api: { ...core.api, gm_images_success: admission },
    };
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const loader = vi.fn(async () => image);
    const failed = vi.fn();
    const store = createImageStoreFixture(
      facade,
      source,
      limits,
      () => {},
      failed,
      loader
    );
    try {
      store.update([root]);
      await settle();
      expect(admission).toHaveBeenCalledOnce();
      expect(loader).toHaveBeenCalledOnce();
      expect(failed).not.toHaveBeenCalled();
      expect(image.close).not.toHaveBeenCalled();
      expect(store.state()).toEqual({
        loading: true,
        dataCount: 0,
        error: undefined,
      });
      await settle();
      expect(admission).toHaveBeenCalledOnce();
      reject = false;
      store.update([root]);
      await settle();
      expect(admission).toHaveBeenCalledTimes(2);
      expect(loader).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(image);
      expect(store.state()).toEqual({
        loading: false,
        dataCount: 1,
        error: undefined,
      });
    } finally {
      store.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'discards an unadmitted %s bitmap when its context changes and never reuses its slot early',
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
    const loader = vi.fn(async () => first);
    const nextLoader = vi.fn(async () => second);
    const store = createImageStoreFixture(
      facade,
      source,
      limits,
      () => {},
      () => {},
      loader
    );
    try {
      store.update([root]);
      await settle();
      expect(first.close).not.toHaveBeenCalled();
      reject = false;
      store.setContext(
        { urlTemplate: '/b/{z}/{x}/{y}', cacheKey: 'next' },
        nextLoader
      );
      await settle();
      expect(first.close).toHaveBeenCalledOnce();
      expect(loader).toHaveBeenCalledOnce();
      expect(nextLoader).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(second);
    } finally {
      store.dispose();
    }
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s failure registration once without reissuing the failed request',
  async (variant) => {
    const core = await createCore(variant);
    let reject = true;
    const failure = vi.fn(
      (...args: Parameters<typeof core.api.gm_images_failure>) =>
        reject ? -2 : core.api.gm_images_failure(...args)
    );
    const facade = {
      ...core,
      api: { ...core.api, gm_images_failure: failure },
    };
    const reason = new Error('offline');
    const loader = vi.fn(async () => {
      throw reason;
    });
    const failed = vi.fn();
    const store = createImageStoreFixture(
      facade,
      source,
      limits,
      () => {},
      failed,
      loader
    );
    try {
      store.update([root]);
      await settle();
      expect(failed).not.toHaveBeenCalled();
      expect(failure).toHaveBeenCalledOnce();
      expect(store.state().error).toBeUndefined();
      reject = false;
      store.update([root]);
      await settle();
      expect(loader).toHaveBeenCalledOnce();
      expect(failure).toHaveBeenCalledTimes(2);
      expect(failed).toHaveBeenCalledExactlyOnceWith(reason);
      expect(store.state()).toEqual({
        loading: false,
        dataCount: 0,
        error: reason,
      });
    } finally {
      store.dispose();
    }
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves an unacknowledged %s start when browser resource registration fails',
  async (variant) => {
    const core = await createCore(variant);
    let reject = true;
    const NativeController = AbortController;
    vi.stubGlobal(
      'AbortController',
      new Proxy(NativeController, {
        construct: (target, args) => {
          if (reject) throw new Error('controller allocation refused');
          return Reflect.construct(target, args);
        },
      })
    );
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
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
      await settle();
      expect(loader).not.toHaveBeenCalled();
      expect(store.pending()).toBe(true);
      reject = false;
      store.update([root]);
      await settle();
      expect(loader).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(image);
    } finally {
      store.dispose();
    }
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'finishes %s failure notification before releasing its slot when retry reenters',
  async (variant) => {
    const core = await createCore(variant);
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    let attempts = 0;
    const loader = vi.fn(async () => {
      if (++attempts === 1) throw new Error('retry this');
      return image;
    });
    const failed = vi.fn(() => {
      expect(store.state().error?.message).toBe('retry this');
      store.retry();
      expect(loader).toHaveBeenCalledOnce();
      expect(store.state().error).toBeUndefined();
    });
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {},
      failed,
      loader
    );
    try {
      store.update([root]);
      await settle();
      expect(failed).toHaveBeenCalledOnce();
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
  'closes late %s bitmaps after native disposal without calling the destroyed owner',
  async (variant) => {
    const core = await createCore(variant);
    const success = vi.fn(core.api.gm_images_success);
    const finishRequest = vi.fn(core.api.gm_images_settle);
    const facade = {
      ...core,
      api: {
        ...core.api,
        gm_images_success: success,
        gm_images_settle: finishRequest,
      },
    };
    let finish!: (image: ImageBitmap) => void;
    let signal!: AbortSignal;
    const store = createImageStoreFixture(
      facade,
      source,
      limits,
      () => {},
      () => {},
      async (_tile, value) => {
        signal = value;
        return await new Promise<ImageBitmap>((resolve) => {
          finish = resolve;
        });
      }
    );
    store.update([root]);
    await settle();
    store.dispose();
    expect(signal.aborted).toBe(true);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    finish(image);
    await settle();
    expect(image.close).toHaveBeenCalledOnce();
    expect(success).not.toHaveBeenCalled();
    expect(finishRequest).not.toHaveBeenCalled();
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases a %s request slot before propagating a throwing failure observer',
  async (variant) => {
    const core = await createCore(variant);
    const tasks: (() => void | Promise<void>)[] = [];
    vi.stubGlobal('queueMicrotask', (task: () => void | Promise<void>) =>
      tasks.push(task)
    );
    const failure = new Error('observer failed');
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    let attempts = 0;
    const loader = vi.fn(async () => {
      if (++attempts === 1) throw new Error('offline');
      return image;
    });
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {},
      () => {
        throw failure;
      },
      loader
    );
    try {
      store.update([root]);
      await tasks.shift()!();
      await expect(tasks.shift()!()).rejects.toBe(failure);
      expect(store.state().error?.message).toBe('offline');
      store.retry();
      let count = 0;
      while (tasks.length) {
        expect(++count).toBeLessThan(10);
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
  'keeps the innermost %s context when abort notification reenters a context change',
  async (variant) => {
    const core = await createCore(variant);
    let finish!: (image: ImageBitmap) => void;
    const old = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const current = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const intermediate = vi.fn(async () => {
      throw new Error('obsolete loader ran');
    });
    const latest = vi.fn(async () => current);
    const lastContext = { urlTemplate: '/c/{z}/{x}/{y}', cacheKey: 'last' };
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {},
      () => {},
      async (_tile, signal) => {
        signal.addEventListener(
          'abort',
          () => store.setContext(lastContext, latest),
          { once: true }
        );
        return await new Promise<ImageBitmap>((resolve) => {
          finish = resolve;
        });
      }
    );
    try {
      store.update([root]);
      await settle();
      store.setContext(
        { urlTemplate: '/b/{z}/{x}/{y}', cacheKey: 'middle' },
        intermediate
      );
      expect(store.getContext()).toEqual(lastContext);
      finish(old);
      await settle();
      expect(old.close).toHaveBeenCalledOnce();
      expect(intermediate).not.toHaveBeenCalled();
      expect(latest).toHaveBeenCalledOnce();
      expect(store.tiles([root])[0].image).toBe(current);
    } finally {
      store.dispose();
    }
    expect(current.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s native and browser resources empty when a successful change disposes the store',
  async (variant) => {
    const core = await createCore(variant);
    const image = {
      width: 256,
      height: 256,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    const store = createImageStoreFixture(
      core,
      source,
      limits,
      () => {
        if (store.state().dataCount === 1) store.dispose();
      },
      () => {},
      async () => image
    );
    store.update([root]);
    await settle();
    expect(store.state()).toEqual({
      loading: false,
      dataCount: 0,
      error: undefined,
    });
    expect(image.close).toHaveBeenCalledOnce();
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    store.dispose();
    expect(image.close).toHaveBeenCalledOnce();
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps independent %s image resources valid when a change callback grows the heap',
  async (variant) => {
    const core = await createCore(variant);
    const images: ImageBitmap[] = [];
    const loader = vi.fn(async () => {
      const image = {
        width: 256,
        height: 256,
        close: vi.fn(),
      } as unknown as ImageBitmap;
      images.push(image);
      return image;
    });
    let grew = false;
    const definition = { ...source, tilingScheme: 'equirectangular' as const };
    const budgets = { maxConcurrentRequests: 2, maxCachedTiles: 2 };
    const store = createImageStoreFixture(
      core,
      definition,
      budgets,
      () => {
        if (!grew && store.state().dataCount > 0) {
          grew = true;
          const pointer = core.allocate(core.memory.buffer.byteLength + 1024);
          core.api.free(pointer);
        }
      },
      () => {},
      loader
    );
    const other = createImageStoreFixture(
      core,
      definition,
      budgets,
      () => {},
      () => {},
      loader
    );
    const tiles = [root, { ...root, x: 1 }];
    try {
      store.update(tiles);
      other.update(tiles);
      await settle();
      expect(grew).toBe(true);
      expect(core.getMemoryGrowths()).toBeGreaterThan(0);
      expect(store.tiles(tiles)).toHaveLength(2);
      expect(other.tiles(tiles)).toHaveLength(2);
      expect(loader).toHaveBeenCalledTimes(4);
      store.dispose();
      expect(core.getImageMemory().owners).toBe(1);
      expect(other.tiles(tiles)).toHaveLength(2);
      expect(
        images.filter((image) => vi.mocked(image.close).mock.calls.length > 0)
      ).toHaveLength(2);
    } finally {
      store.dispose();
      other.dispose();
    }
    expect(
      images.every((image) => vi.mocked(image.close).mock.calls.length === 1)
    ).toBe(true);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);
