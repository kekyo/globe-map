// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from '../src/core.ts';
import { expect, it } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
  withFactoryHeightGridDescriptors,
  heightGridDescriptorInfo,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridDescriptor,
  HeightGridGeometry,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

// Keep the raw native candidate owned even if a borrow's final check rejects.
const cloneDescriptor = (
  core: CoordinateCore,
  descriptor: HeightGridDescriptor
): number => {
  let candidate = 0;
  try {
    withFactoryHeightGridDescriptors(core, [descriptor], ([pointer], check) => {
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

const geometry: HeightGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: -1, east: 1, north: 1, south: -1 },
};
const decode = (factory: HeightGridFactory) => {
  const bytes = new TextEncoder().encode('42,42\n42,42'),
    job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(16, 3)) {}
    return job.take();
  } finally {
    job.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'owns %s shared descriptors through independent factory scopes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(factory);
    try {
      const data = map.factory.createGrid(raw, geometry);
      expect(data.info()).toEqual({
        ...geometry,
        stride: 2,
        rows: 2,
        count: 4,
        validCount: 4,
        minimum: 42,
        maximum: 42,
        payloadBytes: 20,
      });
      expect(raw.info().references).toBe(2);
      const retained = data.retain();
      expect(map.core.getHeightGridMemory()).toMatchObject({
        descriptors: 2,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 40,
      });
      factory.release();
      expect(() => raw.info()).toThrow(/disposed/);
      const afterRoot = retained.retain();
      expect(afterRoot.info().minimum).toBe(42);
      expect(() => map.factory.createGrid(raw, geometry)).toThrow(/closed/);
      data.release();
      retained.release();
      expect(afterRoot.info().count).toBe(4);
      map.dispose();
      expect(() => afterRoot.info()).toThrow(/disposed/);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s descriptor clones with independent terrain owners',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined),
      api = map.core.api;
    const raw = decode(factory),
      data = factory.createGrid(raw, geometry);
    const a = api.gm_terrain_create(),
      b = api.gm_terrain_create(),
      storage = map.core.allocate(32);
    let first = 0,
      second = 0;
    try {
      first = cloneDescriptor(map.core, data);
      second = cloneDescriptor(map.core, data);
      expect(first).not.toBe(second);
      expect(api.gm_terrain_replace(a, first)).toBe(1);
      first = 0;
      expect(api.gm_terrain_replace(b, second)).toBe(1);
      second = 0;
      raw.release();
      data.release();
      factory.release();
      map.core.doubles(storage, 2).set([0, 0]);
      expect(
        api.gm_terrain_sample_many(a, storage, 1, storage + 16, storage + 24)
      ).toBe(1);
      expect(map.core.doubles(storage + 16, 1)[0]).toBe(42);
      api.gm_terrain_clear(a);
      expect(
        api.gm_terrain_sample_many(b, storage, 1, storage + 16, storage + 24)
      ).toBe(1);
      expect(map.core.doubles(storage + 16, 1)[0]).toBe(42);
    } finally {
      api.gm_height_grid_destroy(first);
      api.gm_height_grid_destroy(second);
      api.gm_terrain_destroy(a);
      api.gm_terrain_destroy(b);
      api.free(storage);
      map.dispose();
      factory.release();
    }
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s forged and foreign descriptors without closing their owners',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(factory),
      other = decode(foreign);
    try {
      expect(() => factory.createGrid(other, geometry)).toThrow(/heap/);
      expect(() => factory.createGrid({ ...raw }, geometry)).toThrow(
        /Invalid|invalid/
      );
      const data = factory.createGrid(raw, geometry),
        otherData = foreign.createGrid(other, geometry);
      for (const invalid of [{ ...data }, otherData]) {
        expect(() => heightGridDescriptorInfo(map.core, invalid)).toThrow();
        expect(() => cloneDescriptor(map.core, invalid)).toThrow();
      }
      expect(heightGridDescriptorInfo(map.core, data).validCount).toBe(4);
      data.release();
      expect(() => cloneDescriptor(map.core, data)).toThrow(/disposed/);
      expect(otherData.info().count).toBe(4);
    } finally {
      map.dispose();
      factory.release();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s descriptor metadata and attributes calls to its map meter',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      meter = createMeter(() => 0);
    meter.enabled = true;
    const map = attachHeightGridFactory(factory, undefined, meter),
      raw = decode(factory);
    try {
      const input = { ...geometry, bounds: { ...geometry.bounds } };
      const measured = meter.measureInput(() =>
          map.factory.createGrid(raw, input)
        ),
        data = measured.value;
      expect(
        measured.measurement!.operations.gm_height_grid_from_samples.calls
      ).toBe(1);
      expect(measured.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(
        measured.measurement!.work.gridWasmInputBytes ?? 0
      ).toBeLessThanOrEqual(32);
      input.bounds.west = -100;
      const info = data.info();
      (info.bounds as { west: number }).west = -50;
      expect(heightGridDescriptorInfo(map.core, data).bounds.west).toBe(-1);
      const clone = meter.measureInput(() => data.retain());
      expect(
        clone.measurement!.operations.gm_height_grid_clone_shared.calls
      ).toBe(1);
      expect(
        clone.measurement!.operations.gm_height_grid_from_samples
      ).toBeUndefined();
      expect(clone.measurement!.work.elevationReadBytes ?? 0).toBe(0);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans up %s descriptors when scope registration fails before or after insertion',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(factory),
      set = Map.prototype.set;
    const failure = new Error('Descriptor registration refused.');
    try {
      for (const after of [false, true]) {
        let caught: unknown;
        Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
          if (
            typeof key?.info === 'function' &&
            typeof key?.retain === 'function'
          ) {
            if (after) set.call(this, key, value);
            throw failure;
          }
          return set.call(this, key, value);
        };
        try {
          map.factory.createGrid(raw, geometry);
        } catch (error) {
          caught = error;
        } finally {
          Map.prototype.set = set;
        }
        expect(caught).toBe(failure);
        expect(raw.info().references).toBe(1);
        expect(map.core.getHeightGridMemory().descriptors).toBe(0);
      }
      map.factory.createGrid(raw, geometry).release();
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects new %s descriptors when a metadata getter closes the root',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(map.factory);
    try {
      expect(() =>
        map.factory.createGrid(raw, {
          ...geometry,
          get width() {
            factory.release();
            return 2;
          },
        })
      ).toThrow(/closed/);
      expect(raw.info().references).toBe(1);
      expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases newly registered %s descriptors when the root closes during registration',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(map.factory),
      set = Map.prototype.set;
    let caught: unknown;
    try {
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        const result = set.call(this, key, value);
        if (
          typeof key?.info === 'function' &&
          typeof key?.retain === 'function'
        )
          factory.release();
        return result;
      };
      try {
        map.factory.createGrid(raw, geometry);
      } catch (error) {
        caught = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(String(caught)).toMatch(/closed|disposed/);
      expect(raw.info().references).toBe(1);
      expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases a %s cloned lease when public retain registration closes its map',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const raw = decode(factory),
      data = map.factory.createGrid(raw, geometry),
      set = Map.prototype.set;
    let caught: unknown;
    try {
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        const result = set.call(this, key, value);
        if (
          typeof key?.info === 'function' &&
          typeof key?.retain === 'function'
        )
          map.dispose();
        return result;
      };
      try {
        data.retain();
      } catch (error) {
        caught = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(String(caught)).toMatch(/closed|disposed/);
      expect(raw.info().references).toBe(1);
      expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);
