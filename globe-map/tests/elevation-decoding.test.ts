// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import { createMeter } from '../src/measurement.ts';

const decoded = (core: CoordinateCore, text: string, width = 1, height = 1) => {
  const bytes = new TextEncoder().encode(text);
  const job = createElevationTxt(core, width, height, bytes.length);
  try {
    job.write(bytes);
    expect(job.step(bytes.length * 2 + 1, width * height)).toBe(true);
    return job.take();
  } finally {
    job.dispose();
  }
};

it.each(['scalar', 'simd'] as const)(
  'bounds %s work across a long leading-zero token without exposing a partial grid',
  async (variant) => {
    const core = await createCore(variant);
    const bytes = new TextEncoder().encode('0'.repeat(65536) + '42');
    const job = createElevationTxt(core, 1, 1, bytes.length);
    try {
      job.write(bytes);
      let pending = 0,
        complete = false;
      while (!complete) {
        const previous = job.info();
        complete = job.step(257, 1);
        const next = job.info();
        expect(
          next.utf8Bytes +
            next.txtBytes -
            previous.utf8Bytes -
            previous.txtBytes
        ).toBeLessThanOrEqual(257);
        expect(
          next.completedSamples - previous.completedSamples
        ).toBeLessThanOrEqual(1);
        if (!complete) {
          pending++;
          expect(
            next.utf8Bytes + next.txtBytes + next.completedSamples
          ).toBeGreaterThan(
            previous.utf8Bytes + previous.txtBytes + previous.completedSamples
          );
          expect(() => job.take()).toThrow(/complete/i);
        }
      }
      expect(pending).toBeGreaterThan(500);
      expect(job.info()).toMatchObject({
        utf8Bytes: bytes.length,
        txtBytes: bytes.length,
        completedSamples: 1,
        status: 1,
      });
      const samples = job.take();
      try {
        expect(samples.read()).toEqual({
          values: new Float32Array([42]),
          validity: new Uint8Array([1]),
        });
      } finally {
        samples.dispose();
      }
    } finally {
      job.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'decodes %s bounded TXT into independent immutable sample leases',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter);
    core.setElevationObservation(true);
    const bytes = new TextEncoder().encode('\ufeff-0,e,.1\r\n0,12.25,-.12\r\n');
    const original = bytes.slice();
    const job = createElevationTxt(core, 3, 2, bytes.length);
    try {
      expect(job.info()).toEqual({
        width: 3,
        height: 2,
        inputLength: bytes.length,
        utf8Bytes: 0,
        txtBytes: 0,
        completedSamples: 0,
        status: 0,
        taken: false,
      });
      const set = Uint8Array.prototype.set;
      let copies = 0;
      const copy = vi
        .spyOn(Uint8Array.prototype, 'set')
        .mockImplementation(function (this: Uint8Array, source, offset) {
          if (source === bytes) copies++;
          set.call(this, source, offset);
        });
      try {
        expect(
          meter.measureInput(() => job.write(bytes)).measurement!.work
            .elevationInputBytes
        ).toBe(bytes.length);
      } finally {
        copy.mockRestore();
      }
      expect(copies).toBe(1);
      expect(bytes).toEqual(original);
      let complete = false;
      while (!complete) {
        const previous = job.info();
        complete = job.step(1, 1);
        const next = job.info();
        expect(
          next.utf8Bytes +
            next.txtBytes -
            previous.utf8Bytes -
            previous.txtBytes
        ).toBeLessThanOrEqual(1);
        expect(
          next.completedSamples - previous.completedSamples
        ).toBeLessThanOrEqual(1);
        if (!complete)
          expect(
            next.utf8Bytes + next.txtBytes + next.completedSamples
          ).toBeGreaterThan(
            previous.utf8Bytes + previous.txtBytes + previous.completedSamples
          );
      }
      expect(job.step(1, 1)).toBe(true);
      const samples = job.take();
      const retained = samples.retain();
      try {
        expect(job.info()).toMatchObject({
          status: 1,
          taken: true,
          completedSamples: 6,
        });
        expect(samples.info()).toEqual({
          width: 3,
          height: 2,
          count: 6,
          validCount: 5,
          minimum: Math.fround(-0.12),
          maximum: 12.25,
          payloadBytes: 30,
          references: 2,
        });
        const measured = meter.measureInput(() => samples.read());
        expect(measured.measurement!.work.elevationReadBytes).toBe(30);
        expect(measured.value).toEqual({
          values: new Float32Array([-0, 0, 0.1, 0, 12.25, -0.12]),
          validity: new Uint8Array([1, 0, 1, 1, 1, 1]),
        });
        measured.value.values.fill(999);
        measured.value.validity.fill(0);
        job.dispose();
        samples.dispose();
        expect(retained.info().references).toBe(1);
        expect(retained.read().values).toEqual(
          new Float32Array([-0, 0, 0.1, 0, 12.25, -0.12])
        );
        expect(core.getElevationMemory()).toMatchObject({
          decoders: 0,
          sampleBlocks: 1,
          sampleReferences: 1,
          inputBytes: 0,
          sampleBytes: 30,
        });
      } finally {
        samples.dispose();
        retained.dispose();
      }
    } finally {
      job.dispose();
    }
    expect(core.getElevationMemory()).toMatchObject({
      decoders: 0,
      sampleBlocks: 0,
      sampleReferences: 0,
      inputBytes: 0,
      sampleBytes: 0,
      metadataBytes: 0,
      currentBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s calls without consuming writable input or completed samples',
  async (variant) => {
    const core = await createCore(variant);
    const create = vi.fn(core.api.gm_elevation_txt_create);
    const scoped = {
      ...core,
      api: { ...core.api, gm_elevation_txt_create: create },
    };
    for (const dimensions of [
      [0, 1, 1],
      [1, 0.5, 1],
      [NaN, 1, 1],
      [0x100000000, 1, 1],
      [1048577, 1, 1],
      [1, 1, -1],
      [1, 1, 0.5],
      [1, 1, 16777217],
    ]) {
      expect(() =>
        createElevationTxt(scoped, dimensions[0], dimensions[1], dimensions[2])
      ).toThrow(RangeError);
    }
    expect(create).not.toHaveBeenCalled();
    create.mockReturnValueOnce(0);
    expect(() => createElevationTxt(scoped, 1, 1, 1)).toThrow(/allocation/i);
    const job = createElevationTxt(scoped, 1, 1, 2);
    try {
      expect(() => job.step(1, 1)).toThrow(/write/i);
      expect(() => job.take()).toThrow(/complete/i);
      expect(() => job.write(new Uint8Array(1))).toThrow(RangeError);
      job.write(new TextEncoder().encode('42'));
      expect(() => job.write(new Uint8Array(2))).toThrow(/written/i);
      const before = job.info();
      for (const budgets of [
        [0, 1],
        [1, 0],
        [NaN, 1],
        [1, 1.5],
        [0x100000000, 1],
      ])
        expect(() => job.step(budgets[0], budgets[1])).toThrow(RangeError);
      expect(job.info()).toEqual(before);
      expect(job.step(4, 1)).toBe(true);
      const samples = job.take();
      try {
        expect(() => job.take()).toThrow(/taken/i);
        expect(() => job.step(1, 1)).toThrow(/taken/i);
        expect(samples.read().values[0]).toBe(42);
      } finally {
        samples.dispose();
      }
    } finally {
      job.dispose();
    }
    for (const [bytes, ErrorType] of [
      [new Uint8Array(), RangeError],
      [new TextEncoder().encode('1.'), RangeError],
      [new Uint8Array([0x20, 0xff]), TypeError],
    ] as const) {
      const invalid = createElevationTxt(core, 1, 1, bytes.length);
      try {
        invalid.write(bytes);
        expect(() => invalid.step(100, 1)).toThrow(ErrorType);
        expect(() => invalid.take()).toThrow(/complete/i);
      } finally {
        invalid.dispose();
      }
    }
    for (const status of [-3, -4]) {
      const api = {
        ...core.api,
        gm_elevation_txt_step: vi.fn(core.api.gm_elevation_txt_step),
      };
      const retry = createElevationTxt({ ...core, api }, 1, 1, 1);
      try {
        retry.write(new Uint8Array([49]));
        api.gm_elevation_txt_step.mockReturnValueOnce(status);
        expect(() => retry.step(2, 1)).toThrow(
          status === -3 ? /allocation/i : /state/i
        );
        expect(retry.step(2, 1)).toBe(true);
      } finally {
        retry.dispose();
      }
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s failed input copies without publishing or charging partial input',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter);
    const bytes = new Uint8Array([52, 50]);
    const job = createElevationTxt(core, 1, 1, 2);
    const set = Uint8Array.prototype.set;
    const failure = new Error('input copy refused');
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, input, offset) {
        if (input === bytes) {
          this[0] = 57;
          throw failure;
        }
        set.call(this, input, offset);
      });
    try {
      const owned = core.getElevationMemory().currentBytes;
      expect(() => job.write(bytes)).toThrow(failure);
      expect(job.info()).toMatchObject({
        utf8Bytes: 0,
        txtBytes: 0,
        status: 0,
      });
      expect(core.getElevationMemory().currentBytes).toBe(owned);
      expect(() => job.step(4, 1)).toThrow(/write/i);
      copy.mockRestore();
      expect(
        meter.measureInput(() => job.write(bytes)).measurement!.work
          .elevationInputBytes
      ).toBe(2);
      expect(job.step(4, 1)).toBe(true);
      const samples = job.take();
      try {
        expect(samples.read().values[0]).toBe(42);
      } finally {
        samples.dispose();
      }
    } finally {
      copy.mockRestore();
      job.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses fresh %s input and sample views across heap growth and retries detached copy input',
  async (variant) => {
    const core = await createCore(variant);
    const api = { ...core.api };
    const scoped = { ...core, api };
    const job = createElevationTxt(scoped, 2, 1, 4);
    const borrowed = core.allocate(4);
    let samples: ElevationSamples | undefined;
    try {
      const bytes = new Uint8Array(core.memory.buffer, borrowed, 4);
      bytes.set([52, 50, 44, 101]);
      job.write(bytes);
      api.gm_elevation_txt_step = (...args) => {
        const result = core.api.gm_elevation_txt_step(...args);
        core.memory.grow(1);
        return result;
      };
      expect(job.step(8, 2)).toBe(true);
      samples = job.take();
      const set = Float32Array.prototype.set;
      const copy = vi
        .spyOn(Float32Array.prototype, 'set')
        .mockImplementation(function (this: Float32Array, input, offset) {
          set.call(this, input, offset);
        });
      const mask = api.gm_elevation_samples_mask;
      api.gm_elevation_samples_mask = (pointer) => {
        core.memory.grow(1);
        return mask(pointer);
      };
      try {
        expect(samples.read()).toEqual({
          values: new Float32Array([42, 0]),
          validity: new Uint8Array([1, 0]),
        });
        copy.mockImplementationOnce(function (
          this: Float32Array,
          input,
          offset
        ) {
          core.memory.grow(1);
          set.call(this, input, offset);
        });
        const before = samples.info();
        expect(() => samples!.read()).toThrow();
        expect(samples.info()).toEqual(before);
        expect(samples.read().values[0]).toBe(42);
      } finally {
        copy.mockRestore();
      }
    } finally {
      samples?.dispose();
      job.dispose();
      core.api.free(borrowed);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'returns no partial %s read and charges only a complete explicit copy',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter);
    const samples = decoded(core, '-0,e', 2);
    const set = Uint8Array.prototype.set;
    const failure = new Error('validity copy refused');
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, input, offset) {
        if (ArrayBuffer.isView(input) && input.buffer === core.memory.buffer)
          throw failure;
        set.call(this, input, offset);
      });
    try {
      const before = core.getElevationMemory();
      const failed = meter.measureInput(() => {
        try {
          return samples.read();
        } catch (error) {
          expect(error).toBe(failure);
          return undefined;
        }
      });
      expect(failed.value).toBeUndefined();
      expect(failed.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(core.getElevationMemory()).toEqual(before);
      copy.mockRestore();
      const retry = meter.measureInput(() => samples.read());
      expect(retry.measurement!.work.elevationReadBytes).toBe(10);
      expect(retry.value).toEqual({
        values: new Float32Array([-0, 0]),
        validity: new Uint8Array([1, 0]),
      });
    } finally {
      copy.mockRestore();
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'defers %s decoder destruction through borrowed writes and rejects nested operations',
  async (variant) => {
    const core = await createCore(variant);
    const bytes = new Uint8Array([52, 50]);
    const job = createElevationTxt(core, 1, 1, 2);
    const set = Uint8Array.prototype.set;
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, input, offset) {
        if (input === bytes) {
          expect(() => job.write(bytes)).toThrow(/busy/i);
          expect(() => job.step(4, 1)).toThrow(/busy/i);
          expect(() => job.take()).toThrow(/busy/i);
          expect(() => job.info()).toThrow(/busy/i);
          job.dispose();
          job.dispose();
          expect(core.getElevationMemory().decoders).toBe(1);
          expect(() => job.info()).toThrow(/disposed/i);
        }
        set.call(this, input, offset);
      });
    try {
      expect(() => job.write(bytes)).toThrow(/disposed/i);
    } finally {
      copy.mockRestore();
      job.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    for (const operation of ['step', 'take'] as const) {
      const api = { ...core.api };
      const current = createElevationTxt({ ...core, api }, 1, 1, 1);
      current.write(new Uint8Array([49]));
      if (operation === 'step')
        api.gm_elevation_txt_step = (...args) => {
          current.dispose();
          expect(core.getElevationMemory().decoders).toBe(1);
          return core.api.gm_elevation_txt_step(...args);
        };
      else {
        expect(current.step(2, 1)).toBe(true);
        api.gm_elevation_txt_take = (pointer) => {
          const result = core.api.gm_elevation_txt_take(pointer);
          current.dispose();
          return result;
        };
      }
      try {
        expect(() =>
          operation === 'step' ? current.step(2, 1) : current.take()
        ).toThrow(/disposed/i);
      } finally {
        current.dispose();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps borrowed %s samples alive through read disposal and protects nested leases',
  async (variant) => {
    const core = await createCore(variant);
    const samples = decoded(core, '42');
    const retained = samples.retain();
    const set = Float32Array.prototype.set;
    const copy = vi
      .spyOn(Float32Array.prototype, 'set')
      .mockImplementation(function (this: Float32Array, input, offset) {
        if (ArrayBuffer.isView(input) && input.buffer === core.memory.buffer) {
          expect(() => samples.read()).toThrow(/busy/i);
          expect(() => samples.info()).toThrow(/busy/i);
          expect(() => samples.retain()).toThrow(/busy/i);
          expect(() => elevationSamplesPointer(core, samples)).toThrow(/busy/i);
          samples.dispose();
          retained.dispose();
          expect(core.getElevationMemory()).toMatchObject({
            sampleBlocks: 1,
            sampleReferences: 1,
          });
        }
        set.call(this, input, offset);
      });
    try {
      expect(() => samples.read()).toThrow(/disposed/i);
    } finally {
      copy.mockRestore();
      samples.dispose();
      retained.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases only unregistered %s transferred or retained references after JS refusal',
  async (variant) => {
    const core = await createCore(variant);
    const api = {
      ...core.api,
      gm_elevation_samples_retain: vi.fn(core.api.gm_elevation_samples_retain),
    };
    const scoped = { ...core, api };
    const original = decoded(scoped, '42');
    const rejected = new Error('lease registration refused');
    try {
      for (const after of [false, true]) {
        const bytes = new Uint8Array([49]);
        const job = createElevationTxt(scoped, 1, 1, 1);
        job.write(bytes);
        expect(job.step(2, 1)).toBe(true);
        const set = WeakMap.prototype.set;
        // A Vitest spy itself uses WeakMap.set; replace this one registration
        // boundary directly and restore it before making assertions.
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          key,
          value
        ) {
          if (after) set.call(this, key, value);
          throw rejected;
        };
        let takeError: unknown, retainError: unknown;
        try {
          try {
            job.take();
          } catch (error) {
            takeError = error;
          }
          try {
            original.retain();
          } catch (error) {
            retainError = error;
          }
        } finally {
          WeakMap.prototype.set = set;
        }
        try {
          expect(takeError).toBe(rejected);
          expect(retainError).toBe(rejected);
          expect(job.info().taken).toBe(true);
          expect(original.info().references).toBe(1);
          expect(original.read().values[0]).toBe(42);
          expect(core.getElevationMemory()).toMatchObject({
            sampleBlocks: 1,
            sampleReferences: 1,
          });
        } finally {
          job.dispose();
        }
      }
      api.gm_elevation_samples_retain.mockReturnValueOnce(0);
      expect(() => original.retain()).toThrow(/retain|reference/i);
      expect(original.info().references).toBe(1);
      const retry = original.retain();
      expect(retry.info().references).toBe(2);
      retry.dispose();
    } finally {
      original.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts only live %s sample leases in the same heap',
  async (variant) => {
    const core = await createCore(variant),
      other = await createCore(variant);
    const samples = decoded(core, '42');
    try {
      const pointer = elevationSamplesPointer(core, samples);
      expect(pointer).toBeGreaterThan(0);
      expect(
        elevationSamplesPointer({ ...core, api: { ...core.api } }, samples)
      ).toBe(pointer);
      expect(() => elevationSamplesPointer(other, samples)).toThrow(/heap/i);
      expect(() => elevationSamplesPointer(core, { ...samples })).toThrow(
        /sample|owner/i
      );
      const retained = samples.retain();
      try {
        samples.dispose();
        expect(() => elevationSamplesPointer(core, samples)).toThrow(
          /disposed/i
        );
        expect(elevationSamplesPointer(core, retained)).toBe(pointer);
        expect(() => samples.read()).toThrow(/disposed/i);
        expect(() => samples.info()).toThrow(/disposed/i);
        expect(() => samples.retain()).toThrow(/disposed/i);
      } finally {
        retained.dispose();
      }
    } finally {
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s decoded values identical with optional work and always-current ownership',
  async (variant) => {
    const core = await createCore(variant);
    const before = core.getElevationStatistics();
    const off = decoded(core, '-0,e', 2);
    try {
      const expected = off.read();
      const owned = core.getElevationMemory();
      expect(owned).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
        inputBytes: 0,
        sampleBytes: 10,
      });
      expect(owned.currentBytes).toBe(owned.metadataBytes + owned.sampleBytes);
      expect(core.getElevationStatistics()).toEqual(before);
      core.setElevationObservation(true);
      expect(core.getElevationMemory().peakBytes).toBe(owned.currentBytes);
      const on = decoded(core, '-0,e', 2);
      try {
        expect(on.read()).toEqual(expected);
        const statistics = core.getElevationStatistics();
        expect(statistics).toMatchObject({
          acceptedInputBytes: 4,
          utf8Bytes: 4,
          txtBytes: 4,
          decodedSamples: 2,
          completedGrids: 1,
          allocations: 5,
        });
        expect(core.getElevationMemory().peakBytes).toBeGreaterThan(
          core.getElevationMemory().currentBytes
        );
        const frozen = core.getElevationMemory().peakBytes;
        core.setElevationObservation(true);
        expect(core.getElevationMemory().peakBytes).toBe(frozen);
        core.resetElevationPeaks();
        expect(core.getElevationMemory().peakBytes).toBe(
          core.getElevationMemory().currentBytes
        );
        core.setElevationObservation(false);
        const lease = on.retain();
        lease.dispose();
        expect(core.getElevationStatistics()).toEqual(statistics);
        expect(core.getElevationMemory().sampleReferences).toBe(2);
      } finally {
        on.dispose();
      }
    } finally {
      off.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
