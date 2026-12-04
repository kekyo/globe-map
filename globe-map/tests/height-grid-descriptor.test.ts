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
  elevationSamplesPointer,
} from '../src/elevation-decoding.ts';
import { createElevationHalo } from '../src/elevation-halo.ts';
import type { ElevationGridGeometry } from '../src/elevation-processing.ts';
import {
  createHeightGridDescriptor,
  withHeightGridDescriptors,
  getHeightGridDescriptorInfo,
  type NativeHeightGridDescriptor,
} from '../src/height-grid-descriptor.ts';
import { createMeter } from '../src/measurement.ts';

// Keep the raw native candidate owned even if a borrow's final check rejects.
const cloneDescriptor = (
  core: CoordinateCore,
  descriptor: NativeHeightGridDescriptor
): number => {
  let candidate = 0;
  try {
    withHeightGridDescriptors(core, [descriptor], ([pointer], check) => {
      candidate = core.api.gm_height_grid_clone_shared(pointer);
      check();
      if (!candidate) throw new Error('Descriptor clone rejected');
    });
    return candidate;
  } catch (error) {
    if (candidate) core.api.gm_height_grid_destroy(candidate);
    throw error;
  }
};

const geometry: ElevationGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: -180, north: 90, east: 180, south: -90 },
};
const decode = (core: CoordinateCore, text: string) => {
  const bytes = new TextEncoder().encode(text),
    job = createElevationTxt(core, 2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(65536, 16384)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};

it.each(['scalar', 'simd'] as const)(
  'shares %s descriptor payload with two independent terrains after its inputs close',
  async (wasm) => {
    const meter = createMeter(() => 0),
      core = await createCore(wasm, meter);
    const samples = decode(core, '0,10\n30,80'),
      read = vi.spyOn(samples, 'read');
    const api = core.api,
      storage = core.allocate(96),
      a = api.gm_terrain_create(),
      b = api.gm_terrain_create();
    let first = 0,
      second = 0;
    meter.enabled = true;
    const measured = meter.measureInput(() =>
      createHeightGridDescriptor(core, samples, geometry)
    );
    const descriptor = measured.value;
    try {
      expect(
        measured.measurement!.operations.gm_height_grid_from_samples.calls
      ).toBe(1);
      expect(measured.measurement!.work).toEqual({});
      const cloned = meter.measureInput(() => {
        first = cloneDescriptor(core, descriptor);
        second = cloneDescriptor(core, descriptor);
      });
      expect(
        cloned.measurement!.operations.gm_height_grid_clone_shared.calls
      ).toBe(2);
      expect(cloned.measurement!.work).toEqual({});
      expect(first).not.toBe(second);
      expect(read).not.toHaveBeenCalled();
      expect(core.getHeightGridMemory()).toMatchObject({
        descriptors: 3,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 60,
      });
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 4,
        sampleBytes: 20,
      });
      expect(api.gm_terrain_replace(a, first)).toBe(1);
      first = 0;
      expect(api.gm_terrain_replace(b, second)).toBe(1);
      second = 0;
      descriptor.dispose();
      samples.dispose();
      expect(core.getElevationMemory().sampleReferences).toBe(2);
      core.memory.grow(1);
      core.doubles(storage, 6).set([-180, 0, 180, 90, 0, -90]);
      for (const terrain of [a, b]) {
        expect(
          api.gm_terrain_sample_many(
            terrain,
            storage,
            3,
            storage + 48,
            storage + 72
          )
        ).toBe(1);
        expect(Array.from(core.doubles(storage + 48, 3))).toEqual([0, 30, 80]);
        expect(
          Array.from(new Uint8Array(core.memory.buffer, storage + 72, 3))
        ).toEqual([1, 1, 1]);
      }
      api.gm_terrain_clear(a);
      expect(core.getHeightGridMemory().descriptors).toBe(1);
      expect(
        api.gm_terrain_sample_many(b, storage, 3, storage + 48, storage + 72)
      ).toBe(1);
      expect(core.doubles(storage + 48, 3)[1]).toBe(30);
    } finally {
      descriptor.dispose();
      samples.dispose();
      api.gm_height_grid_destroy(first);
      api.gm_height_grid_destroy(second);
      api.gm_terrain_destroy(a);
      api.gm_terrain_destroy(b);
      api.free(storage);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s metadata independent and verifies exact descriptor ownership across facades',
  async (wasm) => {
    const core = await createCore(wasm),
      foreign = await createCore(wasm);
    const samples = decode(core, '-0,e\n2,4');
    const input = { ...geometry, bounds: { ...geometry.bounds } };
    const descriptor = createHeightGridDescriptor(core, samples, input);
    let retained: NativeHeightGridDescriptor | undefined,
      clone = 0;
    try {
      expect(descriptor.info()).toEqual({
        ...geometry,
        stride: 2,
        rows: 2,
        count: 4,
        validCount: 3,
        minimum: -0,
        maximum: 4,
        payloadBytes: 20,
      });
      input.width = 100;
      input.bounds.west = 0;
      const info = descriptor.info();
      (info.bounds as { west: number }).west = 999;
      expect(descriptor.info().bounds.west).toBe(-180);
      expect(descriptor.info().width).toBe(2);
      const publicInfo = vi.spyOn(descriptor, 'info').mockImplementation(() => {
        throw new Error('Public method must not be used internally');
      });
      try {
        expect(
          getHeightGridDescriptorInfo(
            createCoreFacade(core, undefined),
            descriptor
          ).minimum
        ).toBe(-0);
        clone = cloneDescriptor(createCoreFacade(core, undefined), descriptor);
        expect(clone).toBeGreaterThan(0);
        retained = descriptor.retain();
      } finally {
        publicInfo.mockRestore();
      }
      for (const operation of [getHeightGridDescriptorInfo, cloneDescriptor]) {
        expect(() => operation(foreign, descriptor)).toThrow(/heap/i);
        expect(() => operation(core, { ...descriptor })).toThrow();
      }
      descriptor.dispose();
      samples.dispose();
      expect(retained!.info().minimum).toBe(-0);
      expect(() => descriptor.info()).toThrow(/disposed/i);
      expect(() => descriptor.retain()).toThrow(/disposed/i);
      expect(() => cloneDescriptor(core, descriptor)).toThrow(/disposed/i);
      expect(() => getHeightGridDescriptorInfo(core, descriptor)).toThrow(
        /disposed/i
      );
    } finally {
      retained?.dispose();
      descriptor.dispose();
      samples.dispose();
      core.api.gm_height_grid_destroy(clone);
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s invalid geometry, sample dimensions and unavailable inputs before native creation',
  async (wasm) => {
    const base = await createCore(wasm),
      core = { ...base, api: { ...base.api } },
      foreignCore = await createCore(wasm);
    const samples = decode(core, '0,10\n30,80'),
      foreign = decode(foreignCore, '0,10\n30,80');
    const closed = samples.retain();
    closed.dispose();
    const create = vi.spyOn(core.api, 'gm_height_grid_from_samples');
    try {
      for (const bad of [
        null,
        undefined,
        {},
        { ...geometry, bounds: null },
        { ...geometry, width: 1 },
        { ...geometry, width: 3 },
        { ...geometry, halo: 1 },
        { ...geometry, tilingScheme: 'bad' },
        { ...geometry, sampleLocation: 'bad' },
        { ...geometry, bounds: { ...geometry.bounds, east: -180 } },
      ])
        expect(() =>
          createHeightGridDescriptor(core, samples, bad as never)
        ).toThrow(RangeError);
      for (const bad of [foreign, closed, { ...samples }])
        expect(() => createHeightGridDescriptor(core, bad, geometry)).toThrow();
      expect(create).not.toHaveBeenCalled();
      expect(samples.info().references).toBe(1);
    } finally {
      create.mockRestore();
      samples.dispose();
      foreign.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(foreignCore.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s samples after native drawing or allocation rejection and permits retry',
  async (wasm) => {
    const base = await createCore(wasm),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '0,10\n30,80'),
      before = core.getElevationMemory().currentBytes;
    try {
      // These legal geographic metadata values collapse projected axes or make
      // finite sample differences exceed the native derivative range.
      for (const bounds of [
        { west: 0, north: 1, east: Number.MIN_VALUE, south: 0 },
        { west: 0, north: 1, east: 1e-305, south: 0 },
      ])
        expect(() =>
          createHeightGridDescriptor(core, samples, { ...geometry, bounds })
        ).toThrow(Error);
      const rejected = vi
        .spyOn(core.api, 'gm_height_grid_from_samples')
        .mockReturnValue(0);
      try {
        expect(() =>
          createHeightGridDescriptor(core, samples, geometry)
        ).toThrow(/allocation|validation|reference/i);
      } finally {
        rejected.mockRestore();
      }
      expect(samples.info().references).toBe(1);
      expect(core.getElevationMemory().currentBytes).toBe(before);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      createHeightGridDescriptor(core, samples, geometry).dispose();
      // Deliberately malformed native fixture, not a value obtainable from a
      // valid decoder: ensure the descriptor does not bypass radius validation.
      const pointer = core.api.gm_elevation_samples_values(
        elevationSamplesPointer(core, samples)
      );
      core.floats(pointer, 4)[0] = -6378137;
      expect(() => createHeightGridDescriptor(core, samples, geometry)).toThrow(
        Error
      );
      core.floats(pointer, 4)[0] = 0;
      createHeightGridDescriptor(core, samples, geometry).dispose();
    } finally {
      samples.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'snapshots %s geometry before allocation and defers sample release through admission',
  async (wasm) => {
    const base = await createCore(wasm),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '0,10\n30,80'),
      input = { ...geometry, bounds: { ...geometry.bounds } };
    let reads = 0;
    Object.defineProperty(input.bounds, 'west', {
      get: () => {
        reads++;
        return -180;
      },
    });
    const allocate = core.allocate;
    const allocation = vi
      .spyOn(core, 'allocate')
      .mockImplementation((bytes) => {
        input.width = 9;
        const pointer = allocate(bytes);
        core.memory.grow(1);
        return pointer;
      });
    try {
      const descriptor = createHeightGridDescriptor(core, samples, input);
      expect(reads).toBe(1);
      expect(descriptor.info().width).toBe(2);
      descriptor.dispose();
    } finally {
      allocation.mockRestore();
    }
    const create = core.api.gm_height_grid_from_samples;
    const admission = vi
      .spyOn(core.api, 'gm_height_grid_from_samples')
      .mockImplementation((...args) => {
        expect(() => samples.info()).toThrow(/busy/i);
        samples.dispose();
        expect(core.getElevationMemory().sampleReferences).toBe(1);
        core.memory.grow(1);
        const pointer = create(...args);
        expect(pointer).toBeGreaterThan(0);
        return pointer;
      });
    try {
      expect(() => createHeightGridDescriptor(core, samples, geometry)).toThrow(
        /disposed/i
      );
    } finally {
      admission.mockRestore();
      samples.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s bounds transfer and allocation failures without retaining a partial descriptor',
  async (wasm) => {
    const base = await createCore(wasm),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '0,10\n30,80'),
      before = core.getElevationMemory().currentBytes;
    const rejected = new Error('Bounds allocation rejected');
    const allocation = vi.spyOn(core, 'allocate').mockImplementationOnce(() => {
      throw rejected;
    });
    try {
      expect(() => createHeightGridDescriptor(core, samples, geometry)).toThrow(
        rejected
      );
    } finally {
      allocation.mockRestore();
    }
    for (const mode of ['throw', 'grow', 'dispose']) {
      const raw = samples.retain(),
        original = Float64Array.prototype.set;
      const copy = vi
        .spyOn(Float64Array.prototype, 'set')
        .mockImplementation(function (this: Float64Array, source, offset) {
          if (mode === 'throw') throw rejected;
          if (mode === 'grow') core.memory.grow(1);
          if (mode === 'dispose') raw.dispose();
          return original.call(this, source, offset);
        });
      try {
        expect(() => createHeightGridDescriptor(core, raw, geometry)).toThrow();
      } finally {
        copy.mockRestore();
        raw.dispose();
      }
      expect(samples.info().references).toBe(1);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getElevationMemory().currentBytes).toBe(before);
    }
    try {
      createHeightGridDescriptor(core, samples, geometry).dispose();
    } finally {
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s clone candidates when their input is closed during native adoption',
  async (wasm) => {
    const base = await createCore(wasm),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '0,10\n30,80');
    try {
      for (const method of ['retain', 'clone']) {
        const descriptor = createHeightGridDescriptor(core, samples, geometry);
        const clone = core.api.gm_height_grid_clone_shared;
        const rejected = vi
          .spyOn(core.api, 'gm_height_grid_clone_shared')
          .mockReturnValueOnce(0);
        try {
          expect(() => descriptor.retain()).toThrow(Error);
        } finally {
          rejected.mockRestore();
        }
        expect(descriptor.info().count).toBe(4);
        const reentrant = vi
          .spyOn(core.api, 'gm_height_grid_clone_shared')
          .mockImplementation((pointer) => {
            expect(() => getHeightGridDescriptorInfo(core, descriptor)).toThrow(
              /busy/i
            );
            descriptor.dispose();
            expect(core.getHeightGridMemory().descriptors).toBe(1);
            core.memory.grow(1);
            const result = clone(pointer);
            expect(result).toBeGreaterThan(0);
            return result;
          });
        try {
          expect(() =>
            method === 'retain'
              ? descriptor.retain()
              : cloneDescriptor(core, descriptor)
          ).toThrow(/disposed/i);
        } finally {
          reentrant.mockRestore();
          descriptor.dispose();
        }
        expect(core.getHeightGridMemory().descriptors).toBe(0);
        expect(samples.info().references).toBe(1);
      }
    } finally {
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s JavaScript descriptor registration before and after insertion',
  async (wasm) => {
    const core = await createCore(wasm),
      samples = decode(core, '0,10\n30,80');
    const descriptor = createHeightGridDescriptor(core, samples, geometry),
      set = WeakMap.prototype.set;
    try {
      const before = core.getHeightGridMemory();
      for (const operation of [
        () => createHeightGridDescriptor(core, samples, geometry),
        () => descriptor.retain(),
      ])
        for (const after of [false, true]) {
          const refused = new Error('Descriptor registration refused');
          let failure: unknown,
            hit = false;
          WeakMap.prototype.set = function (
            this: WeakMap<object, unknown>,
            key,
            value
          ) {
            hit = true;
            if (after) set.call(this, key, value);
            throw refused;
          };
          try {
            operation();
          } catch (error) {
            failure = error;
          } finally {
            WeakMap.prototype.set = set;
          }
          expect(hit).toBe(true);
          expect(failure).toBe(refused);
          expect(core.getHeightGridMemory()).toEqual(before);
          expect(samples.info().references).toBe(2);
          operation().dispose();
        }
    } finally {
      WeakMap.prototype.set = set;
      descriptor.dispose();
      samples.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'never returns a %s descriptor closed during registration or input disposal',
  async (wasm) => {
    const core = await createCore(wasm),
      set = WeakMap.prototype.set;
    for (const action of ['candidate', 'input']) {
      const samples = decode(core, '0,10\n30,80');
      let failure: unknown,
        hit = false;
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        const result = set.call(this, key, value);
        if (!hit) {
          hit = true;
          if (action === 'candidate')
            (key as NativeHeightGridDescriptor).dispose();
          else samples.dispose();
        }
        return result;
      };
      try {
        createHeightGridDescriptor(core, samples, geometry);
      } catch (error) {
        failure = error;
      } finally {
        WeakMap.prototype.set = set;
        samples.dispose();
      }
      expect(hit).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed/i);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s all-missing and negative-zero metadata without sample readback',
  async (wasm) => {
    const core = await createCore(wasm);
    for (const text of ['e,e\ne,e', '-0,-0\n-0,-0']) {
      const samples = decode(core, text),
        read = vi.spyOn(samples, 'read');
      const descriptor = createHeightGridDescriptor(core, samples, geometry);
      samples.dispose();
      try {
        const missing = text[0] === 'e';
        expect(descriptor.info()).toMatchObject({
          validCount: missing ? 0 : 4,
          minimum: missing ? 0 : -0,
          maximum: missing ? 0 : -0,
        });
        expect(read).not.toHaveBeenCalled();
      } finally {
        descriptor.dispose();
      }
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts the maximum %s halo and retains its payload without another copy',
  async (wasm) => {
    const core = await createCore(wasm),
      row = Array(1024).fill('1').join(',');
    const bytes = new TextEncoder().encode(Array(1024).fill(row).join('\n'));
    const decoder = createElevationTxt(core, 1024, 1024, bytes.length);
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    const raw = decoder.take();
    decoder.dispose();
    const halo = createElevationHalo(core, [
      null,
      null,
      null,
      null,
      raw,
      null,
      null,
      null,
      null,
    ]);
    raw.dispose();
    while (!halo.step(16384)) {}
    const samples = halo.take();
    halo.dispose();
    const descriptor = createHeightGridDescriptor(core, samples, {
      ...geometry,
      width: 1024,
      height: 1024,
      sampleLocation: 'cell-centers',
      halo: 2,
    });
    samples.dispose();
    try {
      expect(descriptor.info()).toMatchObject({
        width: 1024,
        height: 1024,
        stride: 1028,
        rows: 1028,
        count: 1056784,
        validCount: 1056784,
        minimum: 1,
        maximum: 1,
        payloadBytes: 5283920,
      });
      expect(core.getHeightGridMemory()).toMatchObject({
        descriptors: 1,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 5283920,
      });
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 1,
        sampleBytes: 5283920,
      });
    } finally {
      descriptor.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
