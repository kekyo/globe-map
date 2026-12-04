// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createElevationTxt } from '../src/elevation-decoding.ts';
import {
  createElevationModelFromSamples,
  createElevationModelComparison,
  createElevationGridNormalize,
  type ElevationGridGeometry,
} from '../src/elevation-processing.ts';

const geometry: ElevationGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
};
const decode = (core: CoordinateCore, text: string) => {
  const bytes = new TextEncoder().encode(text),
    job = createElevationTxt(core, 2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(17, 3)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};

it.each(['scalar', 'simd'] as const)(
  'normalizes %s with a shared model after callers release every input',
  async (variant) => {
    const core = await createCore(variant),
      offsets = decode(core, '10,20\n30,40'),
      raw = decode(core, '1,2\ne,4'),
      read = vi.spyOn(offsets, 'read');
    const first = createElevationModelFromSamples(core, offsets, geometry),
      second = createElevationModelFromSamples(core, offsets, geometry),
      comparison = createElevationModelComparison(core, first, second),
      normalization = createElevationGridNormalize(
        core,
        raw,
        geometry,
        1,
        4,
        first
      );
    try {
      expect(first.info()).toMatchObject({
        status: 1,
        validatedSamples: 4,
        payloadBytes: 20,
      });
      expect(comparison.info()).toMatchObject({
        status: 1,
        comparedSamples: 0,
      });
      expect(core.getElevationModelMemory().payloadBytes).toBe(0);
      expect(read).not.toHaveBeenCalled();
      offsets.dispose();
      raw.dispose();
      first.dispose();
      second.dispose();
      core.memory.grow(1);
      while (!normalization.step(1)) {}
      const output = normalization.take();
      try {
        expect([...output.read().values]).toEqual([11, 22, 0, 44]);
        expect([...output.read().validity]).toEqual([1, 1, 0, 1]);
      } finally {
        output.dispose();
      }
    } finally {
      normalization.dispose();
      comparison.release();
      first.dispose();
      second.dispose();
      offsets.dispose();
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'snapshots %s shared-model geometry and rejects incomplete or mismatched metadata',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '-0,2\ne,4');
    const create = vi.spyOn(core.api, 'gm_elevation_model_from_samples');
    try {
      for (const input of [
        null,
        { ...geometry, width: 3 },
        { ...geometry, halo: 1 },
        { ...geometry, width: 0xffffffff },
        { ...geometry, bounds: null },
      ]) {
        expect(() =>
          createElevationModelFromSamples(core, samples, input as never)
        ).toThrow(RangeError);
      }
      expect(create).not.toHaveBeenCalled();
      const info = vi
        .spyOn(core.api, 'gm_elevation_samples_info')
        .mockReturnValueOnce(0);
      try {
        expect(() =>
          createElevationModelFromSamples(core, samples, geometry)
        ).toThrow(/complete/i);
      } finally {
        info.mockRestore();
      }
      const input = { ...geometry, bounds: { ...geometry.bounds } };
      let reads = 0;
      Object.defineProperty(input.bounds, 'west', {
        get: () => {
          reads++;
          return 170;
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
        const model = createElevationModelFromSamples(core, samples, input);
        try {
          expect(reads).toBe(1);
          expect(model.info()).toMatchObject({
            width: 2,
            validCount: 3,
            minimum: -0,
            maximum: 4,
          });
          const first = model.info();
          (first.bounds as { west: number }).west = 0;
          expect(model.info().bounds.west).toBe(170);
          const read = model.read();
          expect([...new Uint32Array(read.values.buffer)]).toEqual([
            0x80000000, 0x40000000, 0, 0x40800000,
          ]);
          expect([...read.validity]).toEqual([1, 1, 0, 1]);
        } finally {
          model.dispose();
        }
      } finally {
        allocation.mockRestore();
      }
      // Correction offsets do not acquire the drawing descriptor's axis/gradient rules.
      createElevationModelFromSamples(core, samples, {
        ...geometry,
        bounds: { west: 0, east: Number.MIN_VALUE, north: 1, south: 0 },
      }).dispose();
    } finally {
      create.mockRestore();
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s interrupted shared-model allocation, copy, creation and scratch release',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    const samples = decode(core, '10,20\n30,40'),
      accepted = createElevationModelFromSamples(core, samples, geometry);
    const sampleBytes = core.getElevationMemory().currentBytes,
      modelBytes = core.getElevationModelMemory().currentBytes;
    const rejected = new Error('Shared model boundary rejected');
    try {
      for (const stage of ['allocate', 'copy', 'create', 'free'] as const) {
        for (const mode of ['throw', 'dispose', 'grow'] as const) {
          const raw = samples.retain();
          const allocate = core.allocate,
            copy = Float64Array.prototype.set,
            create = core.api.gm_elevation_model_from_samples,
            free = core.api.free;
          const interrupt = () => {
            if (mode === 'throw') throw rejected;
            if (mode === 'dispose') raw.dispose();
            if (mode === 'grow') core.memory.grow(1);
          };
          const hook =
            stage === 'allocate'
              ? vi.spyOn(core, 'allocate').mockImplementation((bytes) => {
                  if (mode === 'throw') interrupt();
                  const pointer = allocate(bytes);
                  interrupt();
                  return pointer;
                })
              : stage === 'copy'
                ? vi
                    .spyOn(Float64Array.prototype, 'set')
                    .mockImplementation(function (
                      this: Float64Array,
                      source,
                      offset
                    ) {
                      interrupt();
                      return copy.call(this, source, offset);
                    })
                : stage === 'create'
                  ? vi
                      .spyOn(core.api, 'gm_elevation_model_from_samples')
                      .mockImplementation((...args) => {
                        if (mode === 'throw') interrupt();
                        expect(() => raw.info()).toThrow(/busy/i);
                        const pointer = create(...args);
                        interrupt();
                        return pointer;
                      })
                  : vi.spyOn(core.api, 'free').mockImplementation((pointer) => {
                      free(pointer);
                      interrupt();
                    });
          try {
            if (mode === 'grow' && stage !== 'copy') {
              const model = createElevationModelFromSamples(
                core,
                raw,
                geometry
              );
              expect(model.info().count).toBe(4);
              model.dispose();
            } else
              expect(() =>
                createElevationModelFromSamples(core, raw, geometry)
              ).toThrow();
          } finally {
            hook.mockRestore();
            raw.dispose();
          }
          expect(core.getElevationMemory().currentBytes).toBe(sampleBytes);
          expect(samples.info().references).toBe(2);
          expect(core.getElevationModelMemory().currentBytes).toBe(modelBytes);
          expect(accepted.info().count).toBe(4);
        }
      }
      const rejectedNative = vi
        .spyOn(core.api, 'gm_elevation_model_from_samples')
        .mockReturnValueOnce(0);
      try {
        expect(() =>
          createElevationModelFromSamples(core, samples, geometry)
        ).toThrow(/rejected/i);
      } finally {
        rejectedNative.mockRestore();
      }
      createElevationModelFromSamples(core, samples, geometry).dispose();
      expect(core.getElevationModelMemory().currentBytes).toBe(modelBytes);
    } finally {
      accepted.dispose();
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'recovers %s shared-model registration interruption before or after registry insertion',
  async (variant) => {
    const core = await createCore(variant),
      samples = decode(core, '10,20\n30,40');
    const accepted = createElevationModelFromSamples(core, samples, geometry),
      sampleBytes = core.getElevationMemory().currentBytes,
      modelBytes = core.getElevationModelMemory().currentBytes;
    const rejected = new Error('Shared model registration rejected');
    try {
      for (const after of [false, true]) {
        for (const mode of [
          'throw',
          'source-dispose',
          'model-dispose',
          'grow',
        ] as const) {
          const raw = samples.retain(),
            original = WeakMap.prototype.set;
          let calls = 0;
          WeakMap.prototype.set = function (
            this: WeakMap<object, unknown>,
            key: object,
            value: unknown
          ) {
            calls++;
            if (after) original.call(this, key, value);
            if (mode === 'throw') throw rejected;
            if (mode === 'source-dispose') raw.dispose();
            if (mode === 'model-dispose')
              (key as { dispose: () => void }).dispose();
            if (mode === 'grow') core.memory.grow(1);
            if (!after) original.call(this, key, value);
            return this;
          };
          // Restore the global hook before assertions allocate unrelated registries.
          let result:
            ReturnType<typeof createElevationModelFromSamples> | undefined;
          let failure: unknown;
          try {
            result = createElevationModelFromSamples(core, raw, geometry);
          } catch (error) {
            failure = error;
          } finally {
            WeakMap.prototype.set = original;
            raw.dispose();
          }
          try {
            expect(calls).toBe(1);
            if (mode === 'grow') {
              expect(failure).toBeUndefined();
              expect(result!.info().count).toBe(4);
            } else {
              expect(result).toBeUndefined();
              expect(failure).toBeInstanceOf(Error);
            }
          } finally {
            result?.dispose();
          }
          expect(samples.info().references).toBe(2);
          expect(core.getElevationMemory().currentBytes).toBe(sampleBytes);
          expect(core.getElevationModelMemory().currentBytes).toBe(modelBytes);
          expect([...accepted.read().values]).toEqual([10, 20, 30, 40]);
        }
      }
      createElevationModelFromSamples(core, samples, geometry).dispose();
    } finally {
      accepted.dispose();
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);
