// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createTerrain, prepareTerrainInput } from '../src/terrain.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

const grid = (height: number): HeightGrid => ({
  sourceId: 'raw-preparation',
  id: 'tile',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  width: 2,
  height: 2,
  halo: 0,
  bounds: { west: -1, north: 1, east: 1, south: -1 },
  values: new Float32Array(4).fill(height),
  validity: new Uint8Array(4).fill(1),
});

it.each(['scalar', 'simd'] as const)(
  'keeps %s raw status and metadata separate during a nested metering clock call',
  async (variant) => {
    const original = await createCore(variant),
      inner = createTerrain(original, 'sphere');
    let armed = false,
      ticks = 0,
      nested = 0;
    const meter = createMeter(() => {
      if (armed && ++ticks === 2) {
        // The export wrapper's ending clock runs after native writes output.
        // This second constructor/getter must not overwrite the first output.
        nested++;
        inner.set(grid(77));
        original.memory.grow(1);
      }
      return 0;
    });
    const core = createCoreFacade(original, meter),
      owner = createTerrain(core, 'sphere');
    owner.set(grid(21));
    inner.set(grid(8));
    meter.enabled = true;
    try {
      for (const name of [
        'gm_height_grid_create',
        'gm_height_grid_info',
      ] as const) {
        const operation = core.api[name];
        // Capture both exports before spyOn installs its replacement.
        const construct = core.api.gm_height_grid_create,
          metadata = core.api.gm_height_grid_info;
        // Both operations return a number; the argument tuple remains the exact
        // existing facade ABI through the per-branch spy below.
        const wrap =
          <T extends number[]>(call: (...args: T) => number) =>
          (...args: T): number => {
            armed = true;
            ticks = 0;
            try {
              return call(...args);
            } finally {
              armed = false;
            }
          };
        const spy =
          name === 'gm_height_grid_create'
            ? vi
                .spyOn(core.api, 'gm_height_grid_create')
                .mockImplementation(wrap(construct))
            : vi
                .spyOn(core.api, 'gm_height_grid_info')
                .mockImplementation(wrap(metadata));
        const before = owner.state.getSnapshot(),
          oldBuffer = core.memory.buffer;
        try {
          if (name === 'gm_height_grid_create') {
            const input = grid(42);
            input.values[3] = NaN;
            expect(() => meter.measureInput(() => owner.set(input))).toThrow(
              RangeError
            );
            expect(owner.state.getSnapshot()).toBe(before);
            expect(owner.sample(new Float64Array([0, 0])).heights[0]).toBe(21);
          } else {
            let preparedMaximum: number | null = null;
            meter.measureInput(() => {
              const { terrain } = prepareTerrainInput(
                core,
                grid(42),
                'sphere',
                () => undefined
              );
              try {
                preparedMaximum = terrain.maximumMeters;
                owner.setPrepared(terrain);
              } finally {
                terrain.dispose();
              }
            });
            expect(preparedMaximum).toBe(42);
            expect(owner.state.getSnapshot()).toMatchObject({
              minimumMeters: 42,
              maximumMeters: 42,
            });
            expect(owner.sample(new Float64Array([0, 0])).heights[0]).toBe(42);
          }
          expect(core.memory.buffer).not.toBe(oldBuffer);
          expect(inner.sample(new Float64Array([0, 0])).heights[0]).toBe(77);
        } finally {
          spy.mockRestore();
          expect(core.api[name]).toBe(operation);
        }
      }
      expect(nested).toBe(2);
    } finally {
      owner.dispose();
      inner.dispose();
    }
    expect(original.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s sample-invalid diagnostic priority over projected-axis rejection',
  async (variant) => {
    const core = await createCore(variant),
      owner = createTerrain(core, 'sphere');
    owner.set(grid(9));
    const previous = owner.state.getSnapshot(),
      memory = core.getHeightGridMemory();
    try {
      for (const invalid of [false, true]) {
        const input: HeightGrid = {
          ...grid(0),
          bounds: { west: 0, east: 1, north: Number.MIN_VALUE, south: 0 },
        };
        if (invalid) input.values[0] = NaN;
        let failure: unknown;
        try {
          owner.set(input);
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        if (invalid) {
          expect(failure).toBeInstanceOf(RangeError);
          expect((failure as Error).message).toBe(
            'Valid height samples need a finite positive drawing radius.'
          );
        } else {
          expect(failure).not.toBeInstanceOf(RangeError);
          expect((failure as Error).message).toBe(
            'Height grid allocation or validation failed.'
          );
        }
        expect(owner.state.getSnapshot()).toBe(previous);
        expect(core.getHeightGridMemory()).toEqual(memory);
      }
    } finally {
      owner.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s prepared raw candidates on failed registration, cancellation and later adoption',
  async (variant) => {
    // Observe a redefinable facade; WebAssembly exports themselves are fixed.
    const nativeCore = await createCore(variant),
      core = { ...nativeCore, api: { ...nativeCore.api } },
      owner = createTerrain(core, 'sphere');
    owner.set(grid(9));
    const previous = owner.state.getSnapshot(),
      memory = core.getHeightGridMemory();
    try {
      for (const phase of ['before', 'after', 'cancel'] as const) {
        const insert = WeakMap.prototype.set,
          rejected = new Error('Raw registration rejected');
        let hit = false,
          failure: unknown;
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          key,
          value
        ) {
          if (
            value?.snapshot &&
            value?.memory === core.memory &&
            value?.status === 'pending'
          ) {
            hit = true;
            if (phase !== 'before') insert.call(this, key, value);
            if (phase === 'cancel') (key as { dispose: () => void }).dispose();
            else throw rejected;
          } else return insert.call(this, key, value);
          return this;
        };
        try {
          owner.set(grid(42));
        } catch (error) {
          failure = error;
        } finally {
          WeakMap.prototype.set = insert;
        }
        expect(hit).toBe(true);
        if (phase === 'cancel')
          expect((failure as Error).message).toMatch(/disposed/);
        else expect(failure).toBe(rejected);
        expect(owner.state.getSnapshot()).toBe(previous);
        expect(core.getHeightGridMemory()).toEqual(memory);
      }
      const { terrain } = prepareTerrainInput(
        core,
        grid(42),
        'sphere',
        () => undefined
      );
      const replace = vi
        .spyOn(core.api, 'gm_terrain_replace_identified_set')
        .mockReturnValueOnce(0);
      try {
        expect(() => owner.setPrepared(terrain)).toThrow(/hierarchy/);
      } finally {
        replace.mockRestore();
        terrain.dispose();
      }
      expect(owner.state.getSnapshot()).toBe(previous);
      expect(core.getHeightGridMemory()).toEqual(memory);
      expect(owner.sample(new Float64Array([0, 0])).heights[0]).toBe(9);
    } finally {
      owner.dispose();
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);
