// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createValueStore } from '../src/value-store';

it.each(['scalar', 'simd'] as const)(
  'writes %s point numbers directly to Wasm and copies only text bytes',
  async (variant) => {
    const core = await createCore(variant);
    const store = createPointStore(core);
    const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
    store.add([
      { id: 1, lng: 0, lat: 0, z: 0, attributes: { n: 0 } },
      { id: 2, lng: 0, lat: 0, z: 0 },
    ]);
    const writes = vi.spyOn(DataView.prototype, 'setFloat64');
    const copies = vi.spyOn(Uint8Array.prototype, 'set');
    try {
      store.updateMany(
        [
          {
            id: 1,
            lng: { value: 10, interpolation },
            lat: 2,
            z: 3,
            attributes: {
              n: { value: 4, interpolation },
              score: 7,
              flag: true,
            },
          },
          {
            id: 2,
            horizontal: {
              path: 'great-circle',
              value: { lng: 20, lat: 0 },
              interpolation,
            },
          },
        ],
        0
      );
      const outsideWrites = writes.mock.contexts.filter(
        (view) => (view as DataView).buffer !== core.memory.buffer
      ).length;
      const copiedBytes = copies.mock.calls.reduce(
        (sum, [input]) => sum + input.length,
        0
      );
      writes.mockRestore();
      copies.mockRestore();
      expect(store.getState(1, 500)).toMatchObject({
        current: { lng: 5, lat: 2, z: 3 },
        attributes: { n: 2, score: 7, flag: true },
      });
      expect(store.getState(2, 500)?.current.lng).toBeCloseTo(10, 12);
      expect({ outsideWrites, copiedBytes }).toEqual({
        outsideWrites: 0,
        copiedBytes: 10,
      });
    } finally {
      writes.mockRestore();
      copies.mockRestore();
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'writes %s display and camera updates directly to their native group',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const store = createValueStore(
      core,
      clock,
      [0, 0],
      [
        [-100, 100],
        [-100, 100],
      ],
      [0, 0],
      [0, 0]
    );
    const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
    const writes = vi.spyOn(DataView.prototype, 'setFloat64');
    const copies = vi.spyOn(Uint8Array.prototype, 'set');
    try {
      store.apply(
        [
          { value: 10, interpolation },
          { value: 20, interpolation },
        ],
        0,
        undefined
      );
      const outsideWrites = writes.mock.contexts.filter(
        (view) => (view as DataView).buffer !== core.memory.buffer
      ).length;
      const copiedBytes = copies.mock.calls.reduce(
        (sum, [input]) => sum + input.length,
        0
      );
      writes.mockRestore();
      copies.mockRestore();
      expect(store.read(500).map((value) => value.current)).toEqual([5, 10]);
      expect({ outsideWrites, copiedBytes }).toEqual({
        outsideWrites: 0,
        copiedBytes: 0,
      });
    } finally {
      writes.mockRestore();
      copies.mockRestore();
      store.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
