// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createCore,
  createCoreFacade,
  type CoordinateCore,
} from '../src/core.ts';
import {
  createElevationTxt,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import { createElevationHalo } from '../src/elevation-halo.ts';
import { createMeter } from '../src/measurement.ts';

const decode = (
  core: CoordinateCore,
  text: string,
  width: number,
  height: number
) => {
  const bytes = new TextEncoder().encode(text),
    job = createElevationTxt(core, width, height, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(17, 3)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};

it.each(['scalar', 'simd'] as const)(
  'owns bounded %s halos without implicit sample readback',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter),
      raw = decode(core, '-0,2\ne,4', 2, 2);
    const calls = meter.measureInput(() =>
      createElevationHalo(core, new Array(9).fill(raw))
    );
    const job = calls.value;
    try {
      expect(calls.measurement!.operations.gm_elevation_halo_create.calls).toBe(
        1
      );
      expect(calls.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(raw.info().references).toBe(10);
      expect(() => job.take()).toThrow(/complete/i);
      const before = job.info();
      for (const budget of [0, -1, 0.5, NaN, Infinity, 0x100000000])
        expect(() => job.step(budget)).toThrow(RangeError);
      expect(job.info()).toEqual(before);
      raw.dispose();
      for (let i = 1; i <= 36; i++) {
        expect(job.step(1)).toBe(i === 36);
        const info = job.info();
        expect(info.copiedInterior + info.copiedBoundary).toBe(i);
      }
      expect(job.step(1)).toBe(true);
      expect(job.info()).toEqual({
        width: 2,
        height: 2,
        stride: 6,
        rows: 6,
        count: 36,
        copiedInterior: 4,
        copiedBoundary: 32,
        status: 1,
        taken: false,
      });
      const result = job.take();
      try {
        expect(job.info().taken).toBe(true);
        expect(() => job.step(1)).toThrow(/taken/i);
        expect(() => job.take()).toThrow(/taken/i);
        job.dispose();
        core.memory.grow(1);
        const output = meter.measureInput(() => result.read());
        expect(output.measurement!.work.elevationReadBytes).toBe(180);
        for (let y = 0; y < 6; y++)
          for (let x = 0; x < 6; x++) {
            const from = (y % 2) * 2 + (x % 2);
            expect(
              Object.is(output.value.values[y * 6 + x], [-0, 2, 0, 4][from])
            ).toBe(true);
            expect(output.value.validity[y * 6 + x]).toBe([1, 1, 0, 1][from]);
          }
      } finally {
        result.dispose();
      }
    } finally {
      job.dispose();
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts %s shared leases and rejects unavailable or foreign slots',
  async (variant) => {
    const core = await createCore(variant),
      foreignCore = await createCore(variant);
    const input = decode(core, '1,2\n3,4', 2, 2),
      other = input.retain();
    const foreign = decode(foreignCore, '1,2\n3,4', 2, 2);
    const closed = input.retain();
    closed.dispose();
    try {
      const job = createElevationHalo(createCoreFacade(core, undefined), [
        input,
        other,
        null,
        null,
        input,
        null,
        null,
        null,
        null,
      ]);
      try {
        expect(input.info().references).toBe(5);
        while (!job.step(7)) {}
        expect(input.info().references).toBe(2);
        const result = job.take();
        result.dispose();
      } finally {
        job.dispose();
      }
      for (const invalid of [foreign, closed, { ...input }]) {
        expect(() =>
          createElevationHalo(core, [
            input,
            null,
            invalid,
            null,
            input,
            null,
            null,
            null,
            null,
          ])
        ).toThrow(Error);
        expect(input.info().references).toBe(2);
      }
    } finally {
      input.dispose();
      other.dispose();
      foreign.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(foreignCore.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'validates %s slots and dimensions before native adoption',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const input = decode(core, '1,2\n3,4', 2, 2),
      wrong = decode(core, '1,2,3\n4,5,6', 3, 2);
    const thin = decode(core, '1\n2', 1, 2);
    const create = vi.spyOn(core.api, 'gm_elevation_halo_create');
    try {
      for (const invalid of [
        null,
        undefined,
        {},
        [],
        [input],
        new Array(9).fill(null),
        [wrong, null, null, null, input, null, null, null, null],
        new Array(9).fill(thin),
      ])
        expect(() =>
          createElevationHalo(
            core,
            invalid as readonly (ElevationSamples | null)[]
          )
        ).toThrow(RangeError);
      expect(create).not.toHaveBeenCalled();
      expect(input.info().references).toBe(1);
    } finally {
      create.mockRestore();
      input.dispose();
      wrong.dispose();
      thin.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'snapshots each %s slot once before borrowing owners',
  async (variant) => {
    const core = await createCore(variant),
      input = decode(core, '1,2\n3,4', 2, 2);
    const slots: (ElevationSamples | null)[] = new Array(9).fill(null);
    let reads = 0;
    Object.defineProperty(slots, 4, {
      get: () => {
        reads++;
        return input;
      },
    });
    const job = createElevationHalo(core, slots);
    try {
      expect(reads).toBe(1);
      const info = job.info();
      (info as { width: number }).width = 999;
      expect(job.info().width).toBe(2);
    } finally {
      job.dispose();
      input.dispose();
    }
    const doomed = decode(core, '1,2\n3,4', 2, 2);
    const reentrant: (ElevationSamples | null)[] = new Array(9).fill(doomed);
    Object.defineProperty(reentrant, 7, {
      get: () => {
        doomed.dispose();
        return doomed;
      },
    });
    expect(() => createElevationHalo(core, reentrant)).toThrow(/disposed/i);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases a successful %s native candidate if an input closes during admission',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const first = decode(core, '1,2\n3,4', 2, 2),
      second = decode(core, '5,6\n7,8', 2, 2);
    const create = core.api.gm_elevation_halo_create;
    const spy = vi
      .spyOn(core.api, 'gm_elevation_halo_create')
      .mockImplementation((slots) => {
        expect(() => first.info()).toThrow(/busy/i);
        expect(() => second.info()).toThrow(/busy/i);
        first.dispose();
        second.dispose();
        expect(core.getElevationMemory().sampleReferences).toBe(2);
        core.memory.grow(1);
        const pointer = create(slots);
        expect(pointer).toBeGreaterThan(0);
        return pointer;
      });
    try {
      expect(() =>
        createElevationHalo(core, [
          second,
          null,
          null,
          null,
          first,
          null,
          null,
          null,
          null,
        ])
      ).toThrow(/disposed/i);
    } finally {
      spy.mockRestore();
      first.dispose();
      second.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'handles %s pointer-table copy failure and growth without losing input ownership',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const input = decode(core, '1,2\n3,4', 2, 2),
      slots = new Array(9).fill(input);
    const original = core.allocate;
    const frees = vi.spyOn(core.api, 'free');
    const allocation = vi
      .spyOn(core, 'allocate')
      .mockImplementation((bytes) => {
        const pointer = original(bytes);
        core.memory.grow(1);
        return pointer;
      });
    try {
      const job = createElevationHalo(core, slots);
      job.dispose();
      expect(frees).toHaveBeenCalledTimes(1);
    } finally {
      allocation.mockRestore();
    }
    const baseline = core.getElevationMemory().currentBytes;
    for (const grow of [false, true]) {
      const freeCount = frees.mock.calls.length;
      const failure = new Error('Pointer transfer refused.');
      const copy = vi
        .spyOn(Uint32Array.prototype, 'set')
        .mockImplementation(() => {
          if (grow) core.memory.grow(1);
          else throw failure;
        });
      try {
        expect(() => createElevationHalo(core, slots)).toThrow(
          grow ? /heap.*chang|grow/i : failure
        );
      } finally {
        copy.mockRestore();
      }
      expect(input.info().references).toBe(1);
      expect(core.getElevationMemory().currentBytes).toBe(baseline);
      // Pointer scratch is outside the sample ownership counter.
      expect(frees).toHaveBeenCalledTimes(freeCount + 1);
    }
    const job = createElevationHalo(core, slots);
    job.dispose();
    frees.mockRestore();
    input.dispose();
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s inputs after native rejection and cancels each output phase',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const input = decode(core, '1,2\n3,4', 2, 2),
      slots = new Array(9).fill(input);
    const create = vi
      .spyOn(core.api, 'gm_elevation_halo_create')
      .mockReturnValue(0);
    try {
      expect(() => createElevationHalo(core, slots)).toThrow(
        /reference|allocation/i
      );
    } finally {
      create.mockRestore();
    }
    for (const progress of [0, 1, 15, 35, 36]) {
      const job = createElevationHalo(core, slots);
      if (progress) job.step(progress);
      job.dispose();
      job.dispose();
      expect(() => job.info()).toThrow(/disposed/i);
      expect(input.info().references).toBe(1);
    }
    input.dispose();
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'defers %s job release through step and take reentry',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const input = decode(core, '1,2\n3,4', 2, 2);
    const job = createElevationHalo(core, new Array(9).fill(input));
    const step = core.api.gm_elevation_halo_step;
    const stepping = vi
      .spyOn(core.api, 'gm_elevation_halo_step')
      .mockImplementation((pointer, budget) => {
        expect(() => job.info()).toThrow(/busy/i);
        job.dispose();
        return step(pointer, budget);
      });
    try {
      expect(() => job.step(5)).toThrow(/disposed/i);
    } finally {
      stepping.mockRestore();
      job.dispose();
    }
    const complete = createElevationHalo(core, new Array(9).fill(input));
    complete.step(36);
    const take = core.api.gm_elevation_halo_take;
    const taking = vi
      .spyOn(core.api, 'gm_elevation_halo_take')
      .mockImplementation((pointer) => {
        complete.dispose();
        return take(pointer);
      });
    try {
      expect(() => complete.take()).toThrow(/disposed/i);
    } finally {
      taking.mockRestore();
      complete.dispose();
      input.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases transferred %s samples when JavaScript registration throws',
  async (variant) => {
    const core = await createCore(variant),
      input = decode(core, '1,2\n3,4', 2, 2);
    const job = createElevationHalo(core, new Array(9).fill(input));
    input.dispose();
    job.step(36);
    const failure = new Error('Sample registration refused.');
    const set = WeakMap.prototype.set;
    let caught: unknown;
    try {
      // Vitest itself uses WeakMap.set to record spies. Limit the override to
      // the synchronous transfer and restore it before invoking assertions.
      WeakMap.prototype.set = () => {
        throw failure;
      };
      try {
        job.take();
      } catch (error) {
        caught = error;
      }
    } finally {
      WeakMap.prototype.set = set;
    }
    try {
      expect(caught).toBe(failure);
      expect(job.info().taken).toBe(true);
      expect(core.getElevationMemory().sampleBlocks).toBe(0);
      expect(() => job.take()).toThrow(/taken/i);
    } finally {
      job.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects oversized %s halo output as a new interior without closing the result',
  async (variant) => {
    const core = await createCore(variant);
    const row = new Array(1024).fill('1').join(',');
    const bytes = new TextEncoder().encode(
      new Array(1024).fill(row).join('\n')
    );
    const decoder = createElevationTxt(core, 1024, 1024, bytes.length);
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    const input = decoder.take();
    decoder.dispose();
    const job = createElevationHalo(core, [
      null,
      null,
      null,
      null,
      input,
      null,
      null,
      null,
      null,
    ]);
    input.dispose();
    while (!job.step(16384)) {}
    const result = job.take();
    job.dispose();
    try {
      expect(() =>
        createElevationHalo(core, new Array(9).fill(result))
      ).toThrow(RangeError);
      expect(result.info()).toMatchObject({
        width: 1028,
        height: 1028,
        count: 1056784,
        references: 1,
      });
    } finally {
      result.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
