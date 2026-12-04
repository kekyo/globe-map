// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';

it.each(['scalar', 'simd'] as const)(
  'owns stable %s point IDs through updates, reuse and heap growth',
  async (variant) => {
    const core = await createCore(variant),
      store = createPointStore(core);
    let allocation = 0;
    try {
      const points = Array.from({ length: 20000 }, (_, id) => ({
        id,
        lng: 139.7 + (id % 100) * 0.00001,
        lat: 35.7 + Math.floor(id / 100) * 0.00001,
        z: 10,
      }));
      store.add(points);
      expect(store.size()).toBe(points.length);
      expect(store.get(17)).toEqual(points[17]);
      expect(store.statistics().coordinates).toBe(20000);
      store.updateMany([
        { id: 17, z: 11 },
        { id: 18, z: 12 },
      ]);
      expect(store.get(17)).toEqual({ ...points[17], z: 11 });
      expect(store.get(18)).toEqual({ ...points[18], z: 12 });
      expect(store.statistics().coordinates).toBe(20002);
      store.updateMany([{ id: 17, lng: 899.999, lat: 0, z: 1000 }]);
      expect(store.get(17)).toEqual({ id: 17, lng: 899.999, lat: 0, z: 1000 });
      store.remove([18]);
      expect(store.get(18)).toBeUndefined();
      store.add([{ ...points[18], id: 'replacement' }]);
      expect(store.size()).toBe(points.length);
      const ids = [17, 'replacement', 19999],
        before = ids.map((id) => store.get(id));
      const coordinates = store.statistics().coordinates,
        heap = core.memory.buffer;
      allocation = core.allocate(heap.byteLength + 1024);
      expect(core.memory.buffer).not.toBe(heap);
      expect(ids.map((id) => store.get(id))).toEqual(before);
      expect(store.statistics().coordinates).toBe(coordinates);
    } finally {
      if (allocation) core.api.free(allocation);
      store.dispose();
    }
    expect(() => store.add([])).toThrow();
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s point batches before mutation',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      const front = { id: 'front', lng: 0, lat: 0, z: 0 };
      store.add([front]);
      for (const batch of [
        [{ ...front, id: 'new' }, front],
        [{ ...front, id: 'x', lat: 91 }],
        [{ ...front, id: 'x', z: NaN }],
        [{ ...front, id: 'x', lng: Infinity }],
        [
          { ...front, id: 'x' },
          { ...front, id: 'x' },
        ],
      ]) {
        expect(() => store.add(batch)).toThrow(RangeError);
        expect(store.size()).toBe(1);
      }
      expect(() =>
        store.updateMany([
          { ...front, z: 10 },
          { ...front, id: 'missing' },
        ])
      ).toThrow(RangeError);
      expect(store.get('front')).toEqual(front);
    } finally {
      store.dispose();
    }
  }
);
