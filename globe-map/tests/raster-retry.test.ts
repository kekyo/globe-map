// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTileStore } from './image-store-fixture.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
it('automatically recovers wanted tiles while respecting cancellation, sharing and manual retry', async () => {
  let fail = true;
  const loader = vi.fn(async () => {
    if (fail) throw new Error('offline');
    return { close: () => {} } as ImageBitmap;
  });
  const store = createTileStore(
    {
      tilingScheme: 'web-mercator',
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    },
    { maxConcurrentRequests: 1, maxCachedTiles: 1 },
    () => {},
    () => {},
    loader
  );
  store.update([{ x: 0, y: 0, z: 0 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(loader).toHaveBeenCalledOnce();
  expect(store.state().error).toBeDefined();
  fail = false;
  await vi.advanceTimersByTimeAsync(30000);
  expect(store.state()).toMatchObject({ error: undefined, dataCount: 1 });
  expect(loader).toHaveBeenCalledTimes(2);
  store.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
it('does not retry unused or disposed requests and allows an immediate manual retry', async () => {
  const loader = vi.fn(async () => {
    throw new Error('offline');
  });
  const store = createTileStore(
    {
      tilingScheme: 'web-mercator',
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    },
    { maxConcurrentRequests: 1, maxCachedTiles: 1 },
    () => {},
    () => {},
    loader
  );
  store.update([{ x: 0, y: 0, z: 0 }]);
  await vi.advanceTimersByTimeAsync(0);
  store.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(loader).toHaveBeenCalledTimes(2);
  store.update([]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(loader).toHaveBeenCalledTimes(2);
  store.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
