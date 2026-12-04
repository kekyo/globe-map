// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createMeter } from '../src/measurement.ts';

it.each(['scalar', 'simd'] as const)(
  'preserves the other active intervals during numeric longitude updates in %s',
  async (variant) => {
    const core = await createCore(variant);
    const packed = createPointStore(core),
      records = createPointStore(core);
    try {
      const interpolation = { mode: 'feedback', durationMs: 100 } as const;
      for (const store of [packed, records]) {
        store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
        store.updateMany(
          [
            {
              id: 1,
              lat: { value: 30, interpolation },
              z: { value: 500, interpolation },
            },
          ],
          10
        );
        store.evaluate(30);
      }
      packed.updateMany([{ id: 1, lng: 20 }], 40);
      records.updateMany([{ id: 1, lng: { value: 20 } }], 40);
      for (const time of [40, 70, 110]) {
        packed.evaluate(time);
        records.evaluate(time);
        expect(packed.getState(1)).toEqual(records.getState(1));
      }
      expect(packed.getState(1)?.current).toEqual({ lng: 20, lat: 30, z: 500 });
    } finally {
      packed.dispose();
      records.dispose();
    }
  }
);

it('transfers numeric longitude updates as ID/value pairs and preserves ordered, atomic updates', async () => {
  const meter = createMeter(() => performance.now());
  const store = createPointStore(await createCore('simd', meter));
  try {
    store.add([
      { id: 17, lng: 1, lat: 3, z: 0 },
      { id: -2.5, lng: 2, lat: 4, z: 0 },
    ]);
    meter.enabled = true;
    const { measurement } = meter.measureInput(() =>
      store.updateMany(
        [
          { id: -2.5, lng: 4 },
          { id: 17, lng: 3 },
        ],
        1
      )
    );
    expect(measurement?.work.pointEncodedBytes).toBe(32);
    expect(measurement?.work.intermediatePointRecords ?? 0).toBe(0);
    expect(measurement?.stages).toMatchObject({
      pointEncoding: { calls: 1 },
      pointCompactProbe: { calls: 1 },
      pointTransfer: { calls: 1 },
      pointApply: { calls: 1 },
    });
    const accepted = store.getStates([17, -2.5]);
    expect(accepted.map((point) => point?.current.lng)).toEqual([3, 4]);
    expect(() =>
      store.updateMany(
        [
          { id: 17, lng: 6 },
          { id: -2.5, lng: NaN },
        ],
        20
      )
    ).toThrow();
    expect(() =>
      store.updateMany(
        [
          { id: 17, lng: 6 },
          { id: 99, lng: 7 },
        ],
        20
      )
    ).toThrow();
    expect(store.getStates([17, -2.5])).toEqual(accepted);
    store.updateMany(
      [
        { id: 17, lng: 5 },
        { id: 17, lng: 3 },
      ],
      2
    );
    expect(store.getState(17)?.current.lng).toBe(3);
  } finally {
    store.dispose();
  }
});

it('snapshots compact updates before proxy reentry or Wasm growth, and rejects an invalid tail atomically', async () => {
  const raw = await createCore('scalar');
  let growOnReserve = false;
  const core = {
    ...raw,
    api: {
      ...raw.api,
      gm_state_reserve: (state: number, output: number, bytes: number) => {
        const pointer = raw.api.gm_state_reserve(state, output, bytes);
        if (growOnReserve && !output) {
          growOnReserve = false;
          raw.memory.grow(1);
        }
        return pointer;
      },
    },
  };
  const store = createPointStore(core);
  try {
    store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    let reentered = false;
    const update = new Proxy(
      { id: 1, lng: 20 },
      {
        getPrototypeOf: (target) => {
          if (!reentered) {
            reentered = true;
            store.updateMany([{ id: 1, lng: 10 }], 1);
          }
          return Object.getPrototypeOf(target);
        },
      }
    );
    growOnReserve = true;
    store.updateMany([update], 2);
    expect(reentered).toBe(true);
    expect(store.getState(1)?.current.lng).toBe(20);
    const accepted = store.getState(1);
    expect(() =>
      store.updateMany(
        [
          { id: 1, lng: 30 },
          { id: 1, lng: Number.NaN },
        ],
        3
      )
    ).toThrow();
    expect(store.getState(1)).toEqual(accepted);
  } finally {
    store.dispose();
  }
});

it.each([
  { path: 'compact input', tail: [], expected: 20 },
  { path: 'duplicate replay', tail: [{ id: 1, lng: 25 }], expected: 25 },
  {
    path: 'mixed-axis fallback',
    tail: [{ id: 1, lng: 25, lat: 1 }],
    expected: 25,
  },
])(
  'keeps the initial row count through $path when a row extends its input',
  async ({ tail, expected }) => {
    const store = createPointStore(await createCore('scalar'));
    try {
      store.add([
        { id: 1, lng: 0, lat: 0, z: 0 },
        { id: 2, lng: 0, lat: 0, z: 0 },
      ]);
      const updates: { id: number; lng: number; lat?: number }[] = [];
      updates.push(
        new Proxy(
          { id: 1, lng: 20 },
          {
            getPrototypeOf: (target) => {
              updates.push({ id: 2, lng: 30 });
              return Object.getPrototypeOf(target);
            },
          }
        ),
        ...tail
      );
      store.updateMany(updates, 1);
      expect(
        store.getStates([1, 2]).map((point) => point?.current.lng)
      ).toEqual([expected, 0]);
    } finally {
      store.dispose();
    }
  }
);

it('measures real point input separately and preserves accepted coordinates with recording disabled', async () => {
  const meter = createMeter(() => performance.now());
  const core = await createCore('scalar', meter);
  const store = createPointStore(core);
  try {
    store.add([
      { id: 1, lng: 0, lat: 0, z: 0 },
      { id: '1', lng: 0, lat: 0, z: 0 },
    ]);
    meter.enabled = true;
    const { measurement } = meter.measureInput(() =>
      store.updateMany(
        [
          { id: 1, lng: 2 },
          { id: '1', lng: 3 },
        ],
        1
      )
    );
    expect(measurement?.operations.gm_state_apply.calls).toBe(1);
    expect(measurement?.stages.pointEncoding.calls).toBe(1);
    expect(measurement?.work).toMatchObject({
      pointInputRecords: 2,
      intermediatePointRecords: 2,
    });
    expect(measurement?.work.pointEncodedBytes).toBeGreaterThan(2 * 328);
    expect(measurement?.work.pointInitializedBytes).toBe(
      measurement?.work.pointEncodedBytes
    );
    const observed = store.getStates([1, '1'], 1);
    meter.enabled = false;
    store.updateMany(
      [
        { id: 1, lng: 2 },
        { id: '1', lng: 3 },
      ],
      1
    );
    expect(store.getStates([1, '1'], 1)).toEqual(observed);
    expect(observed.map((point) => point?.current.lng)).toEqual([2, 3]);
  } finally {
    store.dispose();
  }
});
