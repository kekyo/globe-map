// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createImageStoreFixture } from './image-store-fixture.ts';

const source = {
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/{z}/{x}/{y}',
  tileSize: 512,
  minZoom: 0,
  maxZoom: 4,
};
const root = { z: 0, x: 0, y: 0 };
const tile = (x: number) => ({ z: 4, x, y: 0 });
const limits = {
  maxConcurrentRequests: 8,
  maxCachedTiles: 16,
  deferParents: true,
};
const bitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap;
const drain = async () => new Promise<void>((resolve) => setImmediate(resolve));

it('keeps the fallback but skips speculative images on a covered pan, including the return trip', async () => {
  const loaded: number[] = [];
  const store = createImageStoreFixture(
    await createCore('scalar'),
    source,
    limits,
    vi.fn(),
    vi.fn(),
    async (id) => {
      loaded.push(id.z);
      return bitmap();
    }
  );
  try {
    store.update([root]);
    await drain();
    store.update([tile(0)]);
    expect(store.pending()).toBe(true);
    expect(store.tiles([tile(0)])[0].imageTile).toEqual(root);
    await drain();
    const first = store.tiles([tile(0)])[0].image;
    store.update([tile(9)]);
    await drain();
    store.update([tile(0)]);
    await drain();
    expect(store.pending()).toBe(false);
    expect(store.tiles([tile(0)])[0].image).toBe(first);
    expect(loaded).toEqual([0, 4, 4]);
  } finally {
    store.dispose();
  }
});

it('uses the parent to cover a hole until the child arrives, then stops redundant parent work', async () => {
  const jobs = new Map<
    string,
    { complete: (image: ImageBitmap) => void; signal: AbortSignal }
  >();
  const store = createImageStoreFixture(
    await createCore('simd'),
    source,
    limits,
    vi.fn(),
    vi.fn(),
    async (id, signal) =>
      await new Promise<ImageBitmap>((complete) =>
        jobs.set(id.z + '/' + id.x, { complete, signal })
      )
  );
  try {
    store.update([tile(0), tile(2)]);
    await drain();
    jobs.get('3/0')!.complete(bitmap());
    jobs.get('4/2')!.complete(bitmap());
    await drain();
    expect(store.tiles([tile(0)])[0].imageTile.z).toBe(3);
    expect(jobs.get('3/1')!.signal.aborted).toBe(true);
    expect(store.pending()).toBe(true);
    for (const job of jobs.values()) job.complete(bitmap());
    await drain();
    expect(store.tiles([tile(0)])[0].imageTile.z).toBe(4);
    expect(store.pending()).toBe(false);
  } finally {
    store.dispose();
  }
});

it('retires only departing tiles and reorders received work as the centre moves', async () => {
  const jobs = new Map<number, { signal: AbortSignal; rank: () => number }>();
  const store = createImageStoreFixture(
    await createCore('scalar'),
    source,
    limits,
    vi.fn(),
    vi.fn(),
    async (id, signal, rank) => {
      if (id.z === 0) return bitmap();
      return await new Promise<ImageBitmap>((_, reject) => {
        jobs.set(id.x, { signal, rank });
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }
  );
  try {
    store.update([root]);
    await drain();
    for (let x = 0; x < 4; x++) {
      store.update([tile(x + 1), tile(x), tile(x + 2)]);
      await drain();
      expect(jobs.get(x + 1)!.rank()).toBeLessThan(jobs.get(x)!.rank());
      expect(jobs.get(x + 1)!.rank()).toBeLessThan(jobs.get(x + 2)!.rank());
    }
    expect(
      [...jobs]
        .filter(([, job]) => !job.signal.aborted)
        .map(([x]) => x)
        .sort()
    ).toEqual([3, 4, 5]);
  } finally {
    store.dispose();
  }
});
