// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createPointTransport } from '../src/point-transport';
import * as L from '../src/layout';

it.each(['scalar', 'simd'] as const)(
  'merges ordered %s coordinate and attribute patches atomically',
  async (variant) => {
    const core = await createCore(variant);
    const store = createPointStore(core);
    store.add([
      {
        id: 1,
        lng: 179,
        lat: 35,
        z: 2,
        attributes: { name: '東京', active: true, nullable: null },
      },
      { id: '1', lng: 0, lat: 0, z: 0 },
    ]);
    store.updateMany([
      { id: 1, lng: 181 },
      {
        id: 1,
        z: 10,
        attributes: { name: '更新', count: 3 },
        removeAttributes: ['active'],
      },
    ]);
    expect(store.getState(1)).toMatchObject({
      id: 1,
      current: { lng: 181, lat: 35, z: 10 },
      target: { lng: 181, lat: 35, z: 10 },
      attributes: { name: '更新', count: 3, nullable: null },
      interpolation: {
        lng: { interpolation: undefined, configuration: undefined },
      },
    });
    expect(store.getState(1)!.attributes).not.toHaveProperty('active');
    expect(store.getState('1')!.current.lng).toBe(0);
    const before = store.getState(1);
    for (const batch of [
      [
        { id: 1, z: 90 },
        { id: 'missing', lng: 2 },
      ],
      [
        { id: 1, z: 90 },
        { id: 1, lat: 91 },
      ],
      [{ id: 1, attributes: { count: NaN } }],
    ]) {
      expect(() => store.updateMany(batch)).toThrow(RangeError);
      expect(store.getState(1)).toEqual(before);
    }
    const copy = store.getState(1)!;
    (copy.attributes as Record<string, unknown>).name = 'mutated copy';
    expect(store.getState(1)!.attributes.name).toBe('更新');
    expect(
      store.getStates([1, 'missing', '1']).map((state) => state?.id)
    ).toEqual([1, undefined, '1']);
    store.remove([1]);
    store.add([{ id: 1, lng: -720, lat: -90, z: -1 }]);
    expect(store.getState(1)!.generation).not.toBe(before!.generation);
    expect(store.getState(1)!.attributes).toEqual({});
    const allocation = core.allocate(16 * 1024 * 1024);
    expect(store.getState(1)!.current).toEqual({ lng: -720, lat: -90, z: -1 });
    core.api.free(allocation);
    store.dispose();
    expect(() => store.getState(1)).toThrow();
  }
);

it.each(['scalar', 'simd'] as const)(
  'validates %s byte bounds and retries an undersized output without applying twice',
  async (variant) => {
    const core = await createCore(variant);
    const owner = core.api.gm_state_create();
    const transport = createPointTransport(core, owner);
    try {
      const points = [
        {
          id: '容量の確認',
          lng: 10,
          lat: 20,
          z: 30,
          attributes: { long: '値'.repeat(300) },
        },
      ];
      let bytes = transport.encode(L.ADD, points, 0);
      const pointer = core.api.gm_state_reserve(owner, 0, bytes);
      new DataView(core.memory.buffer).setUint32(pointer + L.HEADER, 7, true);
      expect(core.api.gm_state_apply(owner, bytes)).toBeLessThan(0);
      expect(core.api.gm_state_count(owner)).toBe(0);
      bytes = transport.encode(L.ADD, points, 0);
      expect(core.api.gm_state_apply(owner, bytes)).toBe(0);
      bytes = transport.encode(L.QUERY, [{ id: '容量の確認' }], 0);
      const short = core.api.gm_state_reserve(owner, 1, 16);
      new Uint8Array(core.memory.buffer, short, 16).fill(0x5a);
      const needed = core.api.gm_state_query(owner, bytes, 0, 0);
      expect(needed).toBeGreaterThan(256);
      expect([...new Uint8Array(core.memory.buffer, short, 16)]).toEqual(
        Array(16).fill(0x5a)
      );
      const output = core.api.gm_state_reserve(owner, 1, needed);
      expect(core.api.gm_state_query(owner, bytes, 0, 0)).toBe(needed);
      expect(new DataView(core.memory.buffer).getUint32(output + 4, true)).toBe(
        1
      );
      expect(transport.query(['容量の確認'], undefined)[0]).toMatchObject({
        current: { lng: 10, lat: 20, z: 30 },
        attributes: points[0].attributes,
      });
      expect(core.api.gm_state_count(owner)).toBe(1);
      expect(() => transport.query(['容量の確認'], NaN)).toThrow(RangeError);
    } finally {
      core.api.gm_state_destroy(owner);
    }
  }
);
