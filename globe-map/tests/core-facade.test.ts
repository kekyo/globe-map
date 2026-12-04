// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createCore,
  createCoreFacade,
  type CoordinateCore,
} from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
} from '../src/elevation-decoding.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createValueStore } from '../src/value-store.ts';

// Every get* method is a pure, zero-argument statistics/ownership snapshot.
const counters = (core: CoordinateCore) =>
  Object.fromEntries(
    Object.entries(core)
      .filter(([name]) => name.startsWith('get'))
      .map(([name, getter]) => [name, (getter as () => unknown)()])
  );

it.each(['scalar', 'simd'] as const)(
  'shares %s native owners and all statistics across bare and metered facades without reinitialization',
  async (variant) => {
    const core = await createCore(variant);
    core.setElevationObservation(true);
    core.setAtlasObservation(true);
    const bytes = new TextEncoder().encode('-0,e,42');
    const job = createElevationTxt(core, 3, 1, bytes.length);
    job.write(bytes);
    expect(job.step(100, 3)).toBe(true);
    const samples = job.take();
    const atlas = createIconAtlas(core);
    const image = atlas.register(new Uint8Array([10, 20, 30, 255]), 1, 1, 64);
    try {
      const before = counters(core);
      const meterA = createMeter(() => 0),
        meterB = createMeter(() => 0);
      meterA.enabled = meterB.enabled = true;
      const a = createCoreFacade(core, meterA);
      const b = createCoreFacade(a, meterB);
      const bare = createCoreFacade(b, undefined);
      const again = createCoreFacade(bare, meterA);
      expect(a.meter).toBe(meterA);
      expect(b.meter).toBe(meterB);
      expect(bare.meter).toBeUndefined();
      expect(bare.api).toBe(core.api);
      for (const facade of [a, b, bare, again]) {
        expect(facade).not.toBe(core);
        expect(facade.memory).toBe(core.memory);
        expect(facade.variant).toBe(variant);
        expect(counters(facade)).toEqual(before);
        expect(elevationSamplesPointer(facade, samples)).toBe(
          elevationSamplesPointer(core, samples)
        );
        expect(
          facade.doubles(
            facade.api.gm_elevation_samples_info(
              elevationSamplesPointer(facade, samples)
            ),
            8
          )
        ).toEqual(new Float64Array([3, 1, 3, 2, -0, 42, 15, 1]));
        expect(facade.getElevationMemory).toBe(core.getElevationMemory);
        expect(facade.getInterpolationEvaluations).toBe(
          core.getInterpolationEvaluations
        );
        expect(facade.getMemoryGrowths).toBe(core.getMemoryGrowths);
      }
      expect(samples.read()).toEqual({
        values: new Float32Array([-0, 0, 42]),
        validity: new Uint8Array([1, 0, 1]),
      });
      expect(atlas.pixels(image)).toEqual(new Uint8Array([10, 20, 30, 255]));
      const work = core.getAtlasStatistics();
      const next = atlas.register(new Uint8Array([40, 50, 60, 255]), 1, 1, 64);
      expect(bare.getAtlasStatistics().commits).toBe(work.commits + 1);
      expect(atlas.remove(next)).toBe(true);
      const decodeWork = core.getElevationStatistics();
      const subsequent = createElevationTxt(bare, 1, 1, 1);
      try {
        subsequent.write(new Uint8Array([49]));
        expect(subsequent.step(2, 1)).toBe(true);
        expect(a.getElevationStatistics().completedGrids).toBe(
          decodeWork.completedGrids + 1
        );
      } finally {
        subsequent.dispose();
      }
    } finally {
      atlas.dispose();
      samples.dispose();
      job.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'charges %s allocations and ABI calls only to the selected facade meter',
  async (variant) => {
    const core = await createCore(variant);
    const meterA = createMeter(() => 0),
      meterB = createMeter(() => 0);
    meterA.enabled = meterB.enabled = true;
    const a = createCoreFacade(core, meterA),
      b = createCoreFacade(a, meterB);
    const bare = createCoreFacade(b, undefined),
      again = createCoreFacade(b, meterB);
    const allocate = (facade: CoordinateCore) => {
      const pointer = facade.allocate(16);
      try {
        facade.integers(pointer, 1)[0] = 42;
        expect(facade.integers(pointer, 1)[0]).toBe(42);
      } finally {
        facade.api.free(pointer);
      }
    };
    const nested = meterA.measureInput(() =>
      meterB.measureInput(() => allocate(b))
    );
    expect(nested.measurement).toMatchObject({ wasmCalls: 0, operations: {} });
    expect(nested.value.measurement).toMatchObject({
      wasmCalls: 2,
      operations: { malloc: { calls: 1 }, free: { calls: 1 } },
    });
    const repeated = meterA.measureInput(() =>
      meterB.measureInput(() => allocate(again))
    );
    expect(repeated.measurement!.wasmCalls).toBe(0);
    expect(repeated.value.measurement!.wasmCalls).toBe(2);
    const plain = meterA.measureInput(() =>
      meterB.measureInput(() => allocate(bare))
    );
    expect(plain.measurement!.wasmCalls).toBe(0);
    expect(plain.value.measurement!.wasmCalls).toBe(0);
    const original = meterB.measureInput(() =>
      meterA.measureInput(() => allocate(a))
    );
    expect(original.measurement!.wasmCalls).toBe(0);
    expect(original.value.measurement!.wasmCalls).toBe(2);
    const creation = meterA.measureInput(() =>
      meterB.measureInput(() => {
        const copy = createCoreFacade(a, meterB);
        counters(copy);
        return createCoreFacade(copy, undefined);
      })
    );
    expect(creation.measurement).toMatchObject({
      wasmCalls: 0,
      operations: {},
    });
    expect(creation.value.measurement).toMatchObject({
      wasmCalls: 0,
      operations: {},
    });
    const initiallyObserved = await createCore(variant, meterA);
    const switched = createCoreFacade(initiallyObserved, meterB);
    const fromObserved = meterA.measureInput(() =>
      meterB.measureInput(() => allocate(switched))
    );
    expect(fromObserved.measurement!.wasmCalls).toBe(0);
    expect(fromObserved.value.measurement!.wasmCalls).toBe(2);
  }
);

it.each(['scalar', 'simd'] as const)(
  'observes shared %s memory growth through fresh views from every facade',
  async (variant) => {
    const core = await createCore(variant);
    const meter = createMeter(() => 0);
    const a = createCoreFacade(core, meter),
      bare = createCoreFacade(a, undefined);
    const retained = core.allocate(8);
    core.doubles(retained, 1)[0] = 42.25;
    const views = [core, a, bare].map((facade) => facade.doubles(retained, 1));
    const before = core.getMemoryGrowths(),
      capacity = core.memory.buffer.byteLength;
    let allocation = 0;
    try {
      allocation = a.allocate(capacity + 65536);
      expect(views.every((view) => view.byteLength === 0)).toBe(true);
      expect(core.getMemoryGrowths()).toBeGreaterThan(before);
      for (const facade of [core, a, bare]) {
        expect(facade.memory.buffer).toBe(core.memory.buffer);
        expect(facade.getMemoryGrowths()).toBe(core.getMemoryGrowths());
        expect(facade.doubles(retained, 1)[0]).toBe(42.25);
        expect(counters(facade)).toEqual(counters(core));
      }
    } finally {
      if (allocation) bare.api.free(allocation);
      core.api.free(retained);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'enables %s interpolation once a metered facade exists and never resets or disables it for a bare facade',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const values = createValueStore(core, clock, [0], [[0, 100]], [0], [0]);
    try {
      values.apply(
        [{ value: 100, interpolation: { mode: 'feedback', durationMs: 100 } }],
        0,
        undefined
      );
      expect(values.read(25)[0].current).toBe(25);
      expect(core.getInterpolationEvaluations()).toBe(0);
      const meter = createMeter(() => 0);
      const observed = createCoreFacade(core, meter);
      expect(observed.getInterpolationEvaluations()).toBe(0);
      expect(values.read(50)[0].current).toBe(50);
      const counted = observed.getInterpolationEvaluations();
      expect(counted).toBeGreaterThan(0);
      const bare = createCoreFacade(observed, undefined);
      const second = createCoreFacade(
        bare,
        createMeter(() => 0)
      );
      expect(second.getInterpolationEvaluations()).toBe(counted);
      expect(values.read(75)[0].current).toBe(75);
      expect(bare.getInterpolationEvaluations()).toBeGreaterThan(counted);
      expect(core.getInterpolationEvaluations()).toBe(
        second.getInterpolationEvaluations()
      );
    } finally {
      values.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects forged %s cores before changing heap state',
  async (variant) => {
    const core = await createCore(variant);
    const before = counters(core),
      meter = createMeter(() => 0);
    for (const fake of [{ ...core }, Object.create(core), {}]) {
      expect(() => createCoreFacade(fake as CoordinateCore, meter)).toThrow(
        /core/i
      );
      expect(counters(core)).toEqual(before);
    }
    const valid = createCoreFacade(core, undefined);
    expect(createCoreFacade(valid, meter).memory).toBe(core.memory);
  }
);
