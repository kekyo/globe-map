// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
  heightGridDescriptorInfo,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridSamples,
  HeightGridTileGeometry,
  HeightGridTileInput,
} from '../src/height-grid-factory-types.ts';
import { createTerrain } from '../src/terrain.ts';
import { createMeter } from '../src/measurement.ts';

const geometry: HeightGridTileGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'cell-centers',
};
const input = (samples: HeightGridSamples | null): HeightGridTileInput => ({
  z: 0,
  x: 0,
  y: 0,
  bounds: { west: -180, north: 90, east: 0, south: -90 },
  samples,
});
const decode = (
  factory: HeightGridFactory,
  text: string
): HeightGridSamples => {
  const bytes = new TextEncoder().encode(text),
    decoder = factory.createTxt(2, 2, bytes.length);
  try {
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    return decoder.take();
  } finally {
    decoder.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'keeps %s completed snapshots and terrain independent across root and map scopes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    expect(factory.createTiles).toBeTypeOf('function');
    const a = attachHeightGridFactory(factory, undefined, undefined),
      b = attachHeightGridFactory(factory, undefined, undefined);
    const first = createTerrain(a.core, 'sphere'),
      second = createTerrain(b.core, 'sphere');
    try {
      const raw = decode(factory, '42,42\n42,42'),
        normalize = factory.createNormalize(raw, 42, 42);
      while (!normalize.step(1)) {}
      const normalized = normalize.take();
      normalize.release();
      raw.release();
      const previous = factory.createTiles(geometry, [input(normalized)], null);
      while (!previous.step(3)) {}
      const next = a.factory.createTiles(
        geometry,
        [input(normalized.retain())],
        previous
      );
      const other = b.factory.createTiles(
        geometry,
        [input(normalized)],
        previous
      );
      factory.release();
      while (!next.step(1)) {}
      while (!other.step(1)) {}
      expect(next.info()).toMatchObject({
        status: 1,
        tileCount: 1,
        reusedGrids: 1,
        descriptorValidations: 0,
        copiedInterior: 0,
        copiedBoundary: 0,
      });
      expect(() => a.factory.createTiles(geometry, [], null)).toThrow(/closed/);
      const da = next.getGrid(0)!,
        db = other.getGrid(0)!;
      expect(da.info()).toMatchObject({
        halo: 2,
        stride: 6,
        rows: 6,
        count: 36,
        validCount: 36,
      });
      first.set({
        sourceId: 'cache',
        id: 'west',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: da,
      });
      second.set({
        sourceId: 'cache',
        id: 'west',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: db,
      });
      next.release();
      other.release();
      da.release();
      db.release();
      a.dispose();
      expect([...first.sample(new Float64Array([-90, 0])).heights]).toEqual([
        42,
      ]);
      first.dispose();
      expect([...second.sample(new Float64Array([-90, 0])).heights]).toEqual([
        42,
      ]);
    } finally {
      first.dispose();
      second.dispose();
      a.dispose();
      b.dispose();
      factory.release();
    }
    expect(a.core.getElevationMemory().currentBytes).toBe(0);
    expect(a.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s private metadata, unavailable rows and consumer meter ownership',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    expect(factory.createTiles).toBeTypeOf('function');
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const map = attachHeightGridFactory(factory, undefined, meter),
      raw = decode(factory, '1,2\n3,4');
    try {
      const row = input(raw),
        measured = meter.measureInput(() =>
          map.factory.createTiles(
            geometry,
            [
              row,
              {
                ...input(null),
                x: 1,
                bounds: { west: 0, north: 90, east: 180, south: -90 },
              },
            ],
            null
          )
        );
      const job = measured.value;
      expect(
        measured.measurement!.operations.gm_elevation_tiles_create.calls
      ).toBe(1);
      (row.bounds as { west: number }).west = -170;
      while (!job.step(5)) {}
      expect(job.entries()[0].bounds.west).toBe(-180);
      const entries = job.entries();
      (entries[0].bounds as { west: number }).west = -160;
      expect(job.entries()[0].bounds.west).toBe(-180);
      expect(job.info()).toMatchObject({
        tileCount: 2,
        missingInputs: 1,
        validInputs: 1,
        inputValidSamples: 4,
        outputGrids: 1,
      });
      expect(job.getGrid(1)).toBeNull();
      expect(() => job.getGrid(2)).toThrow(RangeError);
      Object.assign(job, {
        info: () => {
          throw new Error('public metadata should not run');
        },
        entries: () => {
          throw new Error('public metadata should not run');
        },
      });
      const result = meter.measureInput(() => job.getGrid(0)!);
      expect(
        result.measurement!.operations.gm_elevation_tiles_clone_grid.calls
      ).toBe(1);
      expect(
        result.measurement!.operations.gm_height_grid_from_samples
      ).toBeUndefined();
      expect(result.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(heightGridDescriptorInfo(map.core, result.value).bounds.west).toBe(
        -180
      );
      const next = map.factory.createTiles(geometry, [input(raw)], job);
      while (!next.step(1)) {}
      expect(next.info().reusedGrids).toBe(1);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s copied, foreign, incomplete and disposed snapshot owners without disturbing valid ones',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm });
    expect(factory.createTiles).toBeTypeOf('function');
    const map = attachHeightGridFactory(factory, undefined, undefined),
      raw = decode(factory, '1,2\n3,4'),
      otherRaw = decode(foreign, '5,6\n7,8');
    try {
      const pending = factory.createTiles(geometry, [input(raw)], null);
      expect(() => pending.getGrid(0)).toThrow(/complete/);
      expect(() =>
        factory.createTiles(geometry, [input(raw)], pending)
      ).toThrow(/complete/);
      while (!pending.step(5)) {}
      const other = foreign.createTiles(geometry, [input(otherRaw)], null);
      while (!other.step(5)) {}
      for (const invalid of [{ ...pending }, other])
        expect(() =>
          factory.createTiles(geometry, [input(raw)], invalid)
        ).toThrow(/Invalid|invalid|heap/);
      for (const invalid of [{ ...raw }, otherRaw])
        expect(() =>
          factory.createTiles(geometry, [input(invalid)], null)
        ).toThrow(/Invalid|invalid|heap/);
      pending.release();
      expect(() =>
        factory.createTiles(geometry, [input(raw)], pending)
      ).toThrow(/disposed/);
      expect(other.getGrid(0)!.info().minimum).toBe(5);
      const empty = factory.createTiles(geometry, [], null);
      expect(empty.step(1)).toBe(true);
      expect(empty.entries()).toEqual([]);
    } finally {
      map.dispose();
      factory.release();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reads %s caller metadata once and rejects a root closed during snapshotting',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    expect(factory.createTiles).toBeTypeOf('function');
    const map = attachHeightGridFactory(factory, undefined, undefined),
      raw = decode(map.factory, '1,2\n3,4');
    try {
      const counts = new Map<string, number>();
      const getter = <T extends object>(value: T, prefix: string): T =>
        new Proxy(value, {
          get: (target, key, receiver) => {
            if (typeof key === 'string')
              counts.set(prefix + key, (counts.get(prefix + key) ?? 0) + 1);
            return Reflect.get(target, key, receiver);
          },
        });
      const row = input(raw),
        bounds = getter(row.bounds, 'bounds.');
      const job = map.factory.createTiles(
        getter(geometry, 'geometry.'),
        [getter({ ...row, bounds }, 'row.')],
        null
      );
      expect([...counts.values()].every((count) => count === 1)).toBe(true);
      expect(counts.size).toBe(13);
      job.release();
      expect(() =>
        map.factory.createTiles(
          {
            ...geometry,
            get width() {
              factory.release();
              return 2;
            },
          },
          [input(raw)],
          null
        )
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
  'releases %s public snapshots and descriptors when registration throws before or after insertion',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    expect(factory.createTiles).toBeTypeOf('function');
    const map = attachHeightGridFactory(factory, undefined, undefined),
      raw = decode(factory, '1,2\n3,4');
    const set = Map.prototype.set,
      weakSet = WeakMap.prototype.set,
      failure = new Error('public registration refused');
    try {
      for (const collection of ['map', 'weak'] as const)
        for (const after of [false, true]) {
          const base = map.core.getElevationMemory().currentBytes;
          let caught: unknown;
          const original = collection === 'map' ? set : weakSet;
          const intercept = new Proxy(original, {
            apply: (target, self, args) => {
              const key = args[0];
              if (
                typeof key?.getGrid === 'function' &&
                (collection === 'map' || typeof args[1]?.getGrid === 'function')
              ) {
                if (after) Reflect.apply(target, self, args);
                throw failure;
              }
              return Reflect.apply(target, self, args);
            },
          });
          if (collection === 'map')
            Map.prototype.set = intercept as typeof Map.prototype.set;
          else
            WeakMap.prototype.set = intercept as typeof WeakMap.prototype.set;
          try {
            map.factory.createTiles(geometry, [input(raw)], null);
          } catch (error) {
            caught = error;
          } finally {
            Map.prototype.set = set;
            WeakMap.prototype.set = weakSet;
          }
          expect(caught).toBe(failure);
          expect(map.core.getElevationMemory().currentBytes).toBe(base);
          expect(raw.info().references).toBe(1);
        }
      const job = map.factory.createTiles(geometry, [input(raw)], null);
      while (!job.step(3)) {}
      for (const after of [false, true]) {
        const base = map.core.getHeightGridMemory();
        let caught: unknown;
        Map.prototype.set = new Proxy(set, {
          apply: (target, self, args) => {
            const key = args[0];
            if (
              typeof key?.retain === 'function' &&
              typeof key?.info === 'function'
            ) {
              if (after) Reflect.apply(target, self, args);
              throw failure;
            }
            return Reflect.apply(target, self, args);
          },
        });
        try {
          job.getGrid(0);
        } catch (error) {
          caught = error;
        } finally {
          Map.prototype.set = set;
        }
        expect(caught).toBe(failure);
        expect(map.core.getHeightGridMemory()).toEqual(base);
      }
      job.getGrid(0)!.release();
    } finally {
      Map.prototype.set = set;
      WeakMap.prototype.set = weakSet;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s registration reentry and drains scopes while keeping other owners alive',
  async (wasm) => {
    for (const operation of ['create', 'get'] as const) {
      const factory = await createHeightGridFactory({ wasm });
      expect(factory.createTiles).toBeTypeOf('function');
      const map = attachHeightGridFactory(factory, undefined, undefined),
        raw = decode(map.factory, '1,2\n3,4'),
        set = Map.prototype.set;
      try {
        const job =
          operation === 'get'
            ? map.factory.createTiles(geometry, [input(raw)], null)
            : null;
        if (job) while (!job.step(1)) {}
        Map.prototype.set = new Proxy(set, {
          apply: (target, self, args) => {
            const result = Reflect.apply(target, self, args),
              key = args[0];
            if (operation === 'create' && typeof key?.getGrid === 'function')
              factory.release();
            if (operation === 'get' && typeof key?.retain === 'function')
              map.dispose();
            return result;
          },
        });
        let caught: unknown;
        try {
          if (job) job.getGrid(0);
          else map.factory.createTiles(geometry, [input(raw)], null);
        } catch (error) {
          caught = error;
        } finally {
          Map.prototype.set = set;
        }
        expect(String(caught)).toMatch(/closed|disposed/);
        if (operation === 'create') expect(raw.info().references).toBe(1);
      } finally {
        Map.prototype.set = set;
        map.dispose();
        factory.release();
      }
      expect(map.core.getElevationMemory().currentBytes).toBe(0);
      expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);
