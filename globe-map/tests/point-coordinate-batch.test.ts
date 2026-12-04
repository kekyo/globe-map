// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createMeter } from '../src/measurement.ts';
import { createPublication } from '../src/publication.ts';

it.each(['scalar', 'simd'] as const)(
  'applies compact columns with the same interpolation and identity semantics (%s)',
  async (variant) => {
    const core = await createCore(variant);
    const compact = createPointStore(core),
      ordinary = createPointStore(core);
    const points = [
      { id: 1, lng: 179, lat: 20, z: 4, attributes: { name: 'numeric' } },
      { id: '1', lng: -179, lat: -20, z: -4 },
    ];
    const interpolation = {
      mode: 'feedforward',
      durationMs: 100,
      easing: { type: 'linear' },
    } as const;
    try {
      compact.add(points);
      ordinary.add(points);
      const batch = compact.createCoordinateBatch([1, '1'], {
        interpolation: { lng: interpolation },
      });
      expect(batch.count).toBe(2);
      expect(batch.update({ lng: new Float64Array([-179, 179]) }, 10)).toBe(
        true
      );
      ordinary.updateMany(
        [
          { id: 1, lng: { value: -179, interpolation } },
          { id: '1', lng: { value: 179, interpolation } },
        ],
        10
      );
      expect(compact.getStates([1, '1'], 60)).toEqual(
        ordinary.getStates([1, '1'], 60)
      );
      batch.configure({});
      expect(
        batch.update(
          {
            indices: new Uint32Array([1, 0, 1]),
            z: new Float64Array([8, 9, 10]),
          },
          60
        )
      ).toBe(true);
      ordinary.updateMany(
        [
          { id: '1', z: 8 },
          { id: 1, z: 9 },
          { id: '1', z: 10 },
        ],
        60
      );
      expect(compact.getStates([1, '1'], 80)).toEqual(
        ordinary.getStates([1, '1'], 80)
      );
      batch.release();
      expect(() => batch.update({ lng: new Float64Array(2) }, 90)).toThrow(
        /disposed/
      );
    } finally {
      compact.dispose();
      ordinary.dispose();
    }
  }
);

it('rejects a whole invalid batch without advancing accepted time and rejects reused generations', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([
      { id: 1, lng: 0, lat: 0, z: 0 },
      { id: 2, lng: 1, lat: 1, z: 1 },
    ]);
    const batch = store.createCoordinateBatch([1, 2]);
    const before = store.getStates([1, 2]);
    expect(
      batch.update({ indices: new Uint32Array(), lng: new Float64Array() }, 10)
    ).toBe(true);
    expect(store.getStates([1, 2])).toEqual(before);
    expect(() =>
      batch.update({ lat: new Float64Array([2, 91]) }, 100)
    ).toThrow();
    expect(store.getStates([1, 2])).toEqual(before);
    expect(batch.update({ lat: new Float64Array([2, 3]) }, 10)).toBe(true);
    store.remove([2]);
    store.add([{ id: 2, lng: 10, lat: 10, z: 10 }]);
    const recreated = store.getStates([1, 2]);
    expect(batch.update({ lng: new Float64Array([20, 30]) }, 20)).toBe(false);
    expect(store.getStates([1, 2])).toEqual(recreated);
    expect(() => store.createCoordinateBatch([1, 9])).toThrow();
    expect(() => batch.update({ lng: new Float64Array(1) }, 20)).toThrow();
    expect(() =>
      batch.update(
        { indices: new Uint32Array([2]), lng: new Float64Array([8]) },
        20
      )
    ).toThrow();
  } finally {
    store.dispose();
  }
});

it('retains accepted data across input mutation, borrowed input growth and source disposal', async () => {
  const raw = await createCore('scalar');
  let forceGrowth = false;
  let batchInput = 0;
  const core = {
    ...raw,
    api: {
      ...raw.api,
      gm_state_batch_reserve: (batch: number, bytes: number) => {
        if (forceGrowth) {
          forceGrowth = false;
          raw.memory.grow(1);
        }
        batchInput = raw.api.gm_state_batch_reserve(batch, bytes);
        return batchInput;
      },
    },
  };
  const store = createPointStore(core);
  const count = 20000;
  store.add(
    Array.from({ length: count }, (_, id) => ({ id, lng: 0, lat: 0, z: 0 }))
  );
  const batch = store.createCoordinateBatch(
    Array.from({ length: count }, (_, id) => id)
  );
  const input = core.allocate(count * 8);
  try {
    const borrowed = core.doubles(input, count);
    borrowed.fill(25);
    forceGrowth = true;
    expect(batch.update({ lng: borrowed }, 1)).toBe(true);
    expect(borrowed.byteLength).toBe(0);
    core.doubles(input, count).fill(40);
    core.memory.grow(1);
    expect(store.get(0)?.lng).toBe(25);
    batch.update(
      {
        lng: new Float64Array(count).fill(25),
        lat: new Float64Array(count).fill(30),
      },
      2
    );
    const longitude = core.doubles(batchInput, count),
      latitude = core.doubles(batchInput + count * 8, count);
    batch.update({ lng: latitude, lat: longitude }, 3);
    expect(store.get(0)).toMatchObject({ lng: 30, lat: 25 });
    const z = new Float64Array([60]);
    batch.update({ indices: new Uint32Array([count - 1]), z }, 4);
    z[0] = 70;
    expect(store.get(count - 1)?.z).toBe(60);
    store.dispose();
    expect(() => batch.update({ lng: new Float64Array(count) }, 5)).toThrow(
      /disposed/
    );
    batch.release();
  } finally {
    core.api.free(input);
    store.dispose();
  }
});

it('keeps an entire notification snapshot stable across deferred compact batches and failed input', async () => {
  const core = await createCore('scalar'),
    clock = core.api.gm_clock_create();
  const publication = createPublication(core, clock),
    store = createPointStore(core);
  store.bindClock(clock, publication);
  try {
    store.add([
      { id: 1, lng: 0, lat: 0, z: 0 },
      { id: 2, lng: 0, lat: 0, z: 0 },
    ]);
    const batch = store.createCoordinateBatch([1, 2]);
    publication.publish(() => {
      batch.update({ lng: new Float64Array([10, 20]) }, 10);
      expect(() =>
        batch.update({ lat: new Float64Array([10, 91]) }, 30)
      ).toThrow();
      batch.update(
        { indices: new Uint32Array([1]), z: new Float64Array([30]) },
        20
      );
      expect(store.getStates([1, 2]).map((value) => value?.current)).toEqual([
        { lng: 0, lat: 0, z: 0 },
        { lng: 0, lat: 0, z: 0 },
      ]);
    });
    expect(core.api.gm_scene_tick(clock, 20)).toBeGreaterThanOrEqual(0);
    store.collect(20);
    expect(store.getStates([1, 2]).map((value) => value?.current)).toEqual([
      { lng: 10, lat: 0, z: 0 },
      { lng: 20, lat: 0, z: 30 },
    ]);
    publication.publish(() => {
      store.updateMany([{ id: 2, lng: 25 }], 30);
      expect(store.getState(2)?.current).toEqual({ lng: 20, lat: 0, z: 30 });
    });
    expect(core.api.gm_scene_tick(clock, 30)).toBeGreaterThanOrEqual(0);
    store.collect(30);
    expect(store.getState(2)?.current).toEqual({ lng: 25, lat: 0, z: 30 });
  } finally {
    store.dispose();
    publication.dispose();
    core.api.gm_clock_destroy(clock);
  }
});

it('preserves coupled horizontal motion on Z input and matches an independent-axis transition', async () => {
  const core = await createCore('scalar'),
    compact = createPointStore(core),
    ordinary = createPointStore(core);
  const initial = [
    {
      id: 1,
      horizontal: {
        path: 'great-circle',
        value: { lng: 170, lat: 30 },
        interpolation: { mode: 'feedback', durationMs: 100 },
      },
      z: 0,
    },
  ] as const;
  try {
    compact.add(initial);
    ordinary.add(initial);
    const target = [
      {
        id: 1,
        horizontal: { path: 'great-circle', value: { lng: -170, lat: 50 } },
      },
    ] as const;
    compact.updateMany(target, 10);
    ordinary.updateMany(target, 10);
    const batch = compact.createCoordinateBatch([1]);
    batch.update({ z: new Float64Array([100]) }, 20);
    ordinary.updateMany([{ id: 1, z: 100 }], 20);
    expect(compact.getState(1, 50)).toEqual(ordinary.getState(1, 50));
    batch.update({ lng: new Float64Array([175]) }, 50);
    ordinary.updateMany([{ id: 1, lng: 175 }], 50);
    expect(compact.getState(1, 70)).toEqual(ordinary.getState(1, 70));
  } finally {
    compact.dispose();
    ordinary.dispose();
  }
});

it('keeps equal targets and conditional attribute failures unchanged while transferring only changed columns', async () => {
  const meter = createMeter(() => performance.now());
  const core = await createCore('scalar', meter),
    store = createPointStore(core);
  try {
    store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    const batch = store.createCoordinateBatch([1], {
      skipEqual: true,
      requireEmptyAttributes: true,
      interpolation: { lng: { mode: 'feedback', durationMs: 100 } },
    });
    batch.update({ lng: new Float64Array([10]) }, 10);
    const before = store.getState(1, 20);
    meter.enabled = true;
    const { measurement } = meter.measureInput(() =>
      batch.update({ lng: new Float64Array([10]) }, 20)
    );
    expect(store.getState(1, 20)).toEqual(before);
    expect(measurement?.work.pointCoordinateInputBytes).toBe(8);
    expect(measurement?.work.intermediatePointRecords ?? 0).toBe(0);
    expect(measurement?.work.pointEncodedBytes ?? 0).toBe(0);
    store.updateMany([{ id: 1, attributes: { extra: 1 } }], 30);
    const attributed = store.getState(1, 40);
    expect(batch.update({ lng: new Float64Array([50]) }, 40)).toBe(false);
    expect(store.getState(1, 40)).toEqual(attributed);
  } finally {
    store.dispose();
  }
});

it('keeps previous common settings after rejection and permits an empty binding', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    const empty = store.createCoordinateBatch([]);
    expect(empty.update({ lng: new Float64Array() }, 0)).toBe(true);
    store.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
    expect(() => store.createCoordinateBatch(['a', 'a'])).toThrow();
    const batch = store.createCoordinateBatch(['a'], {
      interpolation: { lng: { mode: 'feedback', durationMs: 100 } },
    });
    expect(() =>
      batch.configure({ lng: null, z: { mode: 'feedback', durationMs: -1 } })
    ).toThrow();
    batch.update({ lng: new Float64Array([10]) }, 10);
    expect(store.getState('a', 60)?.current.lng).toBe(5);
    const huge = new Float64Array();
    Object.defineProperty(huge, 'length', { value: 0x100000000 });
    const indices = new Uint32Array();
    Object.defineProperty(indices, 'length', { value: 0x100000000 });
    expect(() => batch.update({ indices, lng: huge }, 20)).toThrow(RangeError);
    expect(store.getState('a', 60)?.current.lng).toBe(5);
  } finally {
    store.dispose();
  }
});
