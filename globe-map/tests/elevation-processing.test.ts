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
import {
  createElevationModel,
  createElevationModelComparison,
  createElevationNormalize,
  createElevationGridNormalize,
  type ElevationGridGeometry,
} from '../src/elevation-processing.ts';
import { createMeter } from '../src/measurement.ts';

const geometry: ElevationGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
};
const decode = (core: CoordinateCore, text: string): ElevationSamples => {
  const bytes = new TextEncoder().encode(text);
  const job = createElevationTxt(core, 2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(17, 3)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};
const model = (
  core: CoordinateCore,
  values: Float32Array,
  validity: Uint8Array
) => {
  const job = createElevationModel(core, geometry);
  try {
    job.write(values, validity);
    while (!job.step(3)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};
const empty = (core: CoordinateCore) => {
  expect(core.getElevationMemory().currentBytes).toBe(0);
  expect(core.getElevationModelMemory().currentBytes).toBe(0);
};

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s geometry and snapshots metadata before native creation',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const create = vi.spyOn(core.api, 'gm_elevation_model_create');
    try {
      for (const invalid of [
        null,
        undefined,
        { ...geometry, bounds: null },
        { ...geometry, bounds: undefined },
        { ...geometry, width: 1 },
        { ...geometry, width: 1.5 },
        { ...geometry, width: 0x100000000 },
        { ...geometry, halo: 3 },
        { ...geometry, tilingScheme: 'other' },
        { ...geometry, bounds: { ...geometry.bounds, west: 180 } },
        { ...geometry, bounds: { ...geometry.bounds, north: NaN } },
      ])
        expect(() =>
          createElevationModel(core, invalid as ElevationGridGeometry)
        ).toThrow(RangeError);
      expect(create).not.toHaveBeenCalled();
      const source = { ...geometry, bounds: { ...geometry.bounds } };
      const job = createElevationModel(core, source);
      source.width = 999;
      source.bounds.west = 0;
      try {
        const info = job.info();
        expect(info).toMatchObject({ width: 2, bounds: geometry.bounds });
        (info.bounds as { west: number }).west = 0;
        expect(job.info().bounds.west).toBe(170);
      } finally {
        job.dispose();
      }
    } finally {
      create.mockRestore();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'owns %s correction input, bit-preserving reads and independent leases',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter);
    const job = createElevationModel(core, geometry);
    const words = new Uint32Array([
      0x80000000, 0x7fa00123, 0x7f800000, 0x42280000,
    ]);
    const values = new Float32Array(words.buffer);
    try {
      expect(() => job.step(1)).toThrow(/write/i);
      expect(() => job.take()).toThrow(/complete/i);
      expect(
        meter.measureInput(() =>
          job.write(values, new Uint8Array([1, 0, 0, 1]))
        ).measurement!.work.elevationModelInputBytes
      ).toBe(20);
      expect(() => job.write(values, new Uint8Array(4))).toThrow(
        /written|writ/i
      );
      for (const budget of [0, -1, 0.5, NaN, Infinity, 0x100000000])
        expect(() => job.step(budget)).toThrow(RangeError);
      for (let i = 0; i < 4; i++) {
        expect(job.step(1)).toBe(i === 3);
        expect(job.info().validatedSamples).toBe(i + 1);
      }
      expect(job.step(1)).toBe(true);
      const original = job.take();
      const retained = original.retain();
      try {
        expect(() => job.info()).toThrow(/taken|transfer/i);
        expect(() => job.take()).toThrow(/taken|transfer/i);
        const info = original.info();
        expect(info).toMatchObject({
          width: 2,
          height: 2,
          stride: 2,
          rows: 2,
          count: 4,
          validCount: 2,
          minimum: -0,
          maximum: 42,
          references: 2,
          payloadBytes: 20,
        });
        const read = meter.measureInput(() => original.read());
        expect(read.measurement!.work.elevationModelReadBytes).toBe(20);
        expect(new Uint32Array(read.value.values.buffer)).toEqual(words);
        read.value.values.fill(11);
        original.dispose();
        job.dispose();
        expect(retained.info().references).toBe(1);
        expect(new Uint32Array(retained.read().values.buffer)).toEqual(words);
      } finally {
        original.dispose();
        retained.dispose();
      }
    } finally {
      job.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'compares %s correction models without reading values into JS',
  async (variant) => {
    const core = await createCore(variant);
    const a = model(
      core,
      new Float32Array([1, NaN, -0, 4]),
      new Uint8Array([1, 0, 0, 1])
    );
    const b = model(
      core,
      new Float32Array([1, NaN, -0, 4]),
      new Uint8Array([1, 0, 0, 1])
    );
    const c = model(
      core,
      new Float32Array([1, NaN, 0, 4]),
      new Uint8Array([1, 0, 0, 1])
    );
    const readA = vi.spyOn(a, 'read').mockImplementation(() => {
      throw Error('Unexpected read.');
    });
    const same = createElevationModelComparison(core, a, a);
    const equal = createElevationModelComparison(core, a, b);
    const different = createElevationModelComparison(core, a, c);
    try {
      expect(same.info()).toEqual({ count: 4, comparedSamples: 0, status: 1 });
      expect(same.step(1)).toBe(true);
      a.dispose();
      b.dispose();
      c.dispose();
      for (let i = 1; i <= 4; i++) {
        expect(equal.step(1)).toBe(i === 4);
        expect(equal.info()).toEqual({
          count: 4,
          comparedSamples: i,
          status: Number(i === 4),
        });
      }
      expect(different.step(2)).toBe(false);
      expect(different.step(1)).toBe(true);
      expect(different.info()).toEqual({
        count: 4,
        comparedSamples: 3,
        status: 2,
      });
      expect(different.step(1)).toBe(true);
      expect(readA).not.toHaveBeenCalled();
    } finally {
      readA.mockRestore();
      same.release();
      equal.release();
      different.release();
      a.dispose();
      b.dispose();
      c.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'normalizes %s TXT directly and with a correction through bounded opaque jobs',
  async (variant) => {
    const core = await createCore(variant);
    const raw = decode(core, '-0,e\n5,10');
    const correction = model(
      core,
      new Float32Array([1, 2, 3, 4]),
      new Uint8Array(4).fill(1)
    );
    const direct = createElevationNormalize(core, raw, -0, 10);
    const grid = createElevationGridNormalize(
      core,
      raw,
      geometry,
      -0,
      10,
      correction
    );
    const forbid = vi.spyOn(raw, 'read').mockImplementation(() => {
      throw Error('Unexpected sample read.');
    });
    try {
      raw.dispose();
      correction.dispose();
      core.memory.grow(1);
      for (const job of [direct, grid]) {
        let done = false;
        while (!done) {
          const previous = job.info();
          done = job.step(1);
          const next = job.info();
          expect(
            next.validatedSamples +
              next.writtenSamples -
              previous.validatedSamples -
              previous.writtenSamples
          ).toBeLessThanOrEqual(1);
          if (!done) expect(() => job.take()).toThrow(/complete/i);
        }
        expect(job.step(1)).toBe(true);
        const result = job.take();
        try {
          expect(job.info()).toMatchObject({
            status: 1,
            taken: true,
            shared: false,
            minimumBound: job === direct ? 0 : 1,
            maximumBound: job === direct ? 10 : 14,
          });
          job.dispose();
          expect(result.read()).toEqual({
            values: new Float32Array(
              job === direct ? [0, 0, 5, 10] : [1, 0, 8, 14]
            ),
            validity: new Uint8Array([1, 0, 1, 1]),
          });
        } finally {
          result.dispose();
        }
      }
      expect(forbid).not.toHaveBeenCalled();
    } finally {
      forbid.mockRestore();
      direct.dispose();
      grid.dispose();
      raw.dispose();
      correction.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s foreign, forged and closed owners while allowing same-heap facades',
  async (variant) => {
    const core = await createCore(variant);
    const foreign = await createCore(variant);
    const facade = createCoreFacade(core, undefined);
    const a = model(
      core,
      new Float32Array(4).fill(1),
      new Uint8Array(4).fill(1)
    );
    const b = model(
      foreign,
      new Float32Array(4).fill(2),
      new Uint8Array(4).fill(1)
    );
    const raw = decode(core, '1,2\n3,4');
    try {
      expect(() => createElevationModelComparison(core, a, b)).toThrow(/heap/i);
      expect(() => createElevationModelComparison(core, a, { ...a })).toThrow(
        /owner|model/i
      );
      expect(() => createElevationNormalize(foreign, raw, 0, 4)).toThrow(
        /heap/i
      );
      expect(() => createElevationNormalize(core, { ...raw }, 0, 4)).toThrow(
        /owner|samples/i
      );
      const job = createElevationGridNormalize(facade, raw, geometry, 0, 4, a);
      job.dispose();
      a.dispose();
      expect(() => createElevationModelComparison(core, a, a)).toThrow(
        /disposed/i
      );
    } finally {
      a.dispose();
      b.dispose();
      raw.dispose();
    }
    empty(core);
    empty(foreign);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries a failed %s model write and accepts same-heap inputs after creation',
  async (variant) => {
    const core = await createCore(variant);
    const job = createElevationModel(core, geometry);
    const input = core.allocate(20);
    let spy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const values = new Float32Array(core.memory.buffer, input, 4);
      const validity = new Uint8Array(core.memory.buffer, input + 16, 4);
      values.set([1, 2, 3, 4]);
      validity.fill(1);
      const set = Uint8Array.prototype.set;
      const failure = new Error('Mask copy refused.');
      spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (
        this: Uint8Array,
        source,
        offset
      ) {
        if (source === validity) throw failure;
        set.call(this, source, offset);
      });
      expect(() => job.write(values, validity)).toThrow(failure);
      spy.mockRestore();
      spy = undefined;
      expect(() => job.step(1)).toThrow(/write/i);
      expect(job.info().validatedSamples).toBe(0);
      job.write(values, validity);
      values.fill(99);
      validity.fill(0);
      expect(job.step(4)).toBe(true);
      const result = job.take();
      try {
        expect(result.read().values).toEqual(new Float32Array([1, 2, 3, 4]));
      } finally {
        result.dispose();
      }
    } finally {
      spy?.mockRestore();
      job.dispose();
      core.api.free(input);
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s input owners alive until reentrant normalization admission unwinds',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const raw = decode(core, '1,2\n3,4');
    const correction = model(
      core,
      new Float32Array(4).fill(1),
      new Uint8Array(4).fill(1)
    );
    const create = core.api.gm_elevation_normalize_grid_create;
    const spy = vi
      .spyOn(core.api, 'gm_elevation_normalize_grid_create')
      .mockImplementation((...args) => {
        raw.dispose();
        correction.dispose();
        expect(core.getElevationMemory().sampleReferences).toBe(1);
        expect(core.getElevationModelMemory().modelReferences).toBe(1);
        expect(() => raw.info()).toThrow(/disposed/i);
        const candidate = create(...args);
        expect(candidate).toBeGreaterThan(0);
        return candidate;
      });
    try {
      expect(() =>
        createElevationGridNormalize(core, raw, geometry, 0, 4, correction)
      ).toThrow(/disposed/i);
    } finally {
      spy.mockRestore();
      raw.dispose();
      correction.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'defers %s model release through a read and rejects a grown borrowed copy',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const value = model(
      core,
      new Float32Array([1, 2, 3, 4]),
      new Uint8Array(4).fill(1)
    );
    const retained = value.retain();
    const read = core.api.gm_elevation_model_values;
    let spy = vi
      .spyOn(core.api, 'gm_elevation_model_values')
      .mockImplementation((pointer) => {
        expect(() => value.info()).toThrow(/busy/i);
        value.dispose();
        expect(core.getElevationModelMemory().modelReferences).toBe(2);
        return read(pointer);
      });
    try {
      expect(() => value.read()).toThrow(/disposed/i);
      spy.mockRestore();
      expect(retained.info().references).toBe(1);
      const set = Float32Array.prototype.set;
      let grown = false;
      const grow = vi
        .spyOn(Float32Array.prototype, 'set')
        .mockImplementation(function (this: Float32Array, source, offset) {
          set.call(this, source, offset);
          if (
            !grown &&
            source instanceof Float32Array &&
            source.buffer === core.memory.buffer
          ) {
            grown = true;
            core.memory.grow(1);
          }
        });
      try {
        expect(() => retained.read()).toThrow(/heap.*chang|grow/i);
      } finally {
        grow.mockRestore();
      }
      expect(grown).toBe(true);
      expect(retained.read().values).toEqual(new Float32Array([1, 2, 3, 4]));
    } finally {
      spy.mockRestore();
      value.dispose();
      retained.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases a transferred %s model if JS registration fails',
  async (variant) => {
    const core = await createCore(variant);
    const job = createElevationModel(core, geometry);
    job.write(new Float32Array(4).fill(42), new Uint8Array(4).fill(1));
    expect(job.step(4)).toBe(true);
    const set = WeakMap.prototype.set;
    const failure = new Error('Owner registration refused.');
    let caught: unknown;
    try {
      // Restrict the replacement to the synchronous ownership transfer.
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        set.call(this, key, value);
        throw failure;
      };
      try {
        job.take();
      } catch (error) {
        caught = error;
      } finally {
        WeakMap.prototype.set = set;
      }
      expect(caught).toBe(failure);
      expect(() => job.take()).toThrow(/taken|transfer/i);
    } finally {
      WeakMap.prototype.set = set;
      job.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s inputs after rejected allocations and cancels pending work',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const raw = decode(core, '1,2\n3,4');
    const correction = model(
      core,
      new Float32Array(4).fill(1),
      new Uint8Array(4).fill(1)
    );
    try {
      const denied = vi
        .spyOn(core.api, 'gm_elevation_normalize_grid_create')
        .mockReturnValue(0);
      try {
        expect(() =>
          createElevationGridNormalize(core, raw, geometry, 0, 4, correction)
        ).toThrow(Error);
      } finally {
        denied.mockRestore();
      }
      expect(raw.info().references).toBe(1);
      expect(correction.info().references).toBe(1);
      const compareDenied = vi
        .spyOn(core.api, 'gm_elevation_model_compare_create')
        .mockReturnValue(0);
      try {
        expect(() =>
          createElevationModelComparison(core, correction, correction)
        ).toThrow(Error);
      } finally {
        compareDenied.mockRestore();
      }
      expect(correction.info().references).toBe(1);
      for (const stop of [0, 1, 2, 7, 8]) {
        const job = createElevationGridNormalize(
          core,
          raw,
          geometry,
          0,
          4,
          correction
        );
        if (stop) expect(job.step(stop)).toBe(stop === 8);
        job.dispose();
        job.dispose();
        expect(raw.info().references).toBe(1);
        expect(correction.info().references).toBe(1);
      }
    } finally {
      raw.dispose();
      correction.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'maps %s invalid samples and correction failures to range errors',
  async (variant) => {
    const core = await createCore(variant);
    const invalid = createElevationModel(core, geometry);
    try {
      invalid.write(
        new Float32Array([1, NaN, 2, 3]),
        new Uint8Array(4).fill(1)
      );
      expect(() => invalid.step(4)).toThrow(RangeError);
      expect(() => invalid.take()).toThrow(/complete/i);
    } finally {
      invalid.dispose();
    }
    const raw = decode(core, '1,2\n3,4');
    const correction = model(
      core,
      new Float32Array(4).fill(10),
      new Uint8Array([1, 0, 1, 1])
    );
    const noOffsets = model(core, new Float32Array(4), new Uint8Array(4));
    const missing = createElevationGridNormalize(
      core,
      raw,
      geometry,
      0,
      4,
      correction
    );
    const outside = createElevationGridNormalize(
      core,
      raw,
      { ...geometry, bounds: { west: 150, east: 160, north: 10, south: 0 } },
      0,
      4,
      correction
    );
    const range = createElevationNormalize(core, raw, 0, 3);
    try {
      expect(() =>
        createElevationGridNormalize(core, raw, geometry, 0, 4, noOffsets)
      ).toThrow(RangeError);
      expect(() =>
        createElevationGridNormalize(
          core,
          raw,
          { ...geometry, width: 3 },
          0,
          4,
          correction
        )
      ).toThrow(RangeError);
      for (const job of [missing, outside, range]) {
        const before = job.info();
        for (const budget of [0, -1, 0.5, NaN, Infinity, 0x100000000])
          expect(() => job.step(budget)).toThrow(RangeError);
        expect(job.info()).toEqual(before);
        expect(() => job.step(20)).toThrow(RangeError);
        expect(() => job.take()).toThrow(/complete/i);
      }
      expect(missing.info().status).toBe(-6);
      expect(outside.info().status).toBe(-5);
      expect(range.info().status).toBe(-1);
    } finally {
      missing.dispose();
      outside.dispose();
      range.dispose();
      raw.dispose();
      correction.dispose();
      noOffsets.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases both %s comparison references when the same input closes during admission',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const value = model(
      core,
      new Float32Array(4).fill(1),
      new Uint8Array(4).fill(1)
    );
    const create = core.api.gm_elevation_model_compare_create;
    const spy = vi
      .spyOn(core.api, 'gm_elevation_model_compare_create')
      .mockImplementation((a, b) => {
        expect(a).toBe(b);
        value.dispose();
        expect(core.getElevationModelMemory().modelReferences).toBe(1);
        const candidate = create(a, b);
        expect(candidate).toBeGreaterThan(0);
        return candidate;
      });
    try {
      expect(() => createElevationModelComparison(core, value, value)).toThrow(
        /disposed/i
      );
    } finally {
      spy.mockRestore();
      value.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans the transferred %s normalization result if registration fails',
  async (variant) => {
    const core = await createCore(variant);
    const raw = decode(core, '1,2\n3,4');
    const job = createElevationNormalize(core, raw, 0, 4);
    expect(job.step(4)).toBe(true);
    const set = WeakMap.prototype.set;
    const failure = new Error('Sample registration refused.');
    let caught: unknown;
    try {
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        set.call(this, key, value);
        throw failure;
      };
      try {
        job.take();
      } catch (error) {
        caught = error;
      } finally {
        WeakMap.prototype.set = set;
      }
      expect(caught).toBe(failure);
      expect(job.info()).toMatchObject({ taken: true, shared: true });
      expect(() => job.take()).toThrow(/taken|transfer/i);
      expect(raw.info().references).toBe(1);
      expect(raw.read().values).toEqual(new Float32Array([1, 2, 3, 4]));
    } finally {
      WeakMap.prototype.set = set;
      job.dispose();
      raw.dispose();
    }
    empty(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s model candidates when writes are disposed reentrantly',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const job = createElevationModel(core, geometry);
    const write = core.api.gm_elevation_model_input_mask;
    const spy = vi
      .spyOn(core.api, 'gm_elevation_model_input_mask')
      .mockImplementation((pointer) => {
        expect(() => job.info()).toThrow(/busy/i);
        job.dispose();
        expect(core.getElevationModelMemory().models).toBe(1);
        return write(pointer);
      });
    try {
      expect(() =>
        job.write(new Float32Array(4).fill(1), new Uint8Array(4).fill(1))
      ).toThrow(/disposed/i);
      expect(() => job.step(1)).toThrow(/disposed/i);
    } finally {
      spy.mockRestore();
      job.dispose();
    }
    empty(core);
  }
);
