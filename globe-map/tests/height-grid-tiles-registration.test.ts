// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridDescriptor,
  HeightGridTiles,
} from '../src/height-grid-factory-types.ts';

it.each(
  (['scalar', 'simd'] as const).flatMap((variant) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].map((after) => ({ variant, registry, after }))
    )
  )
)(
  'rejects $variant tile self-disposal in $registry registration, after insertion $after',
  async ({ variant, registry, after }) => {
    const factory = await createHeightGridFactory({ wasm: variant }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const decoder = factory.createTxt(2, 2, 11);
    decoder.write(new TextEncoder().encode('42,42\n42,42'));
    while (!decoder.step(64, 4)) {}
    const raw = decoder.take();
    decoder.release();
    const geometry = {
      width: 2,
      height: 2,
      tilingScheme: 'equirectangular' as const,
      sampleLocation: 'cell-centers' as const,
    };
    const entries = [
      {
        z: 0,
        x: 0,
        y: 0,
        bounds: { west: -180, north: 90, east: 0, south: -90 },
        samples: raw,
      },
    ];
    const before = map.core.getElevationMemory().currentBytes,
      descriptors = map.core.getHeightGridMemory(),
      set = Map.prototype.set,
      weakSet = WeakMap.prototype.set;
    let failure: unknown,
      returned: HeightGridTiles | undefined,
      intercepted: HeightGridTiles | undefined;
    try {
      if (registry === 'alias') {
        WeakMap.prototype.set = new Proxy(weakSet, {
          apply(target, self, args) {
            const [key, value] = args;
            if (
              typeof key?.getGrid === 'function' &&
              typeof value?.getGrid === 'function'
            ) {
              intercepted = key;
              if (!after) key.release();
              const result = Reflect.apply(target, self, args);
              if (after) key.release();
              return result;
            }
            return Reflect.apply(target, self, args);
          },
        });
      } else {
        Map.prototype.set = new Proxy(set, {
          apply(target, self, args) {
            const key = args[0];
            if (typeof key?.getGrid === 'function') {
              intercepted = key;
              if (!after) key.release();
              const result = Reflect.apply(target, self, args);
              if (after) key.release();
              return result;
            }
            return Reflect.apply(target, self, args);
          },
        });
      }
      try {
        returned = map.factory.createTiles(geometry, entries, null);
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.set = set;
        WeakMap.prototype.set = weakSet;
      }
      expect(intercepted).toBeDefined();
      expect(returned).toBeUndefined();
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed/i);
      expect(() => intercepted!.info()).toThrow(/disposed/i);
      expect(map.core.getElevationMemory().currentBytes).toBe(before);
      expect(map.core.getHeightGridMemory()).toEqual(descriptors);
      expect(raw.info().references).toBe(1);
      const retry = map.factory.createTiles(geometry, entries, null);
      while (!retry.step(3)) {}
      const grid = retry.getGrid(0)!;
      expect(grid.info().minimum).toBe(42);
      grid.release();
      retry.release();
    } finally {
      Map.prototype.set = set;
      WeakMap.prototype.set = weakSet;
      returned?.release();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((variant) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].map((after) => ({ variant, registry, after }))
    )
  )
)(
  'rejects $variant descriptor self-disposal in $registry registration, after insertion $after',
  async ({ variant, registry, after }) => {
    const factory = await createHeightGridFactory({ wasm: variant }),
      map = attachHeightGridFactory(factory, undefined, undefined);
    const decoder = factory.createTxt(2, 2, 11);
    decoder.write(new TextEncoder().encode('42,42\n42,42'));
    while (!decoder.step(64, 4)) {}
    const raw = decoder.take();
    decoder.release();
    const geometry = {
      width: 2,
      height: 2,
      tilingScheme: 'equirectangular' as const,
      sampleLocation: 'nodes' as const,
    };
    const bounds = { west: -180, north: 90, east: 0, south: -90 };
    const tiles = map.factory.createTiles(
      geometry,
      [{ z: 0, x: 0, y: 0, bounds, samples: raw }],
      null
    );
    while (!tiles.step(1)) {}
    const existing = tiles.getGrid(0)!;
    const set = Map.prototype.set,
      weakSet = WeakMap.prototype.set;
    try {
      // The same public adoption boundary serves tile clones, direct grids and leases.
      for (const operation of [
        () => tiles.getGrid(0)!,
        () => map.factory.createGrid(raw, { ...geometry, halo: 0, bounds }),
        () => existing.retain(),
      ]) {
        const before = map.core.getElevationMemory().currentBytes,
          references = raw.info().references,
          descriptors = map.core.getHeightGridMemory();
        let failure: unknown,
          returned: HeightGridDescriptor | undefined,
          intercepted: HeightGridDescriptor | undefined;
        if (registry === 'alias') {
          WeakMap.prototype.set = new Proxy(weakSet, {
            apply(target, self, args) {
              const [key, value] = args;
              if (
                typeof key?.retain === 'function' &&
                typeof value?.retain === 'function'
              ) {
                intercepted = key;
                if (!after) key.release();
                const result = Reflect.apply(target, self, args);
                if (after) key.release();
                return result;
              }
              return Reflect.apply(target, self, args);
            },
          });
        } else {
          Map.prototype.set = new Proxy(set, {
            apply(target, self, args) {
              const key = args[0];
              if (typeof key?.retain === 'function') {
                intercepted = key;
                if (!after) key.release();
                const result = Reflect.apply(target, self, args);
                if (after) key.release();
                return result;
              }
              return Reflect.apply(target, self, args);
            },
          });
        }
        try {
          returned = operation();
        } catch (error) {
          failure = error;
        } finally {
          Map.prototype.set = set;
          WeakMap.prototype.set = weakSet;
        }
        expect(intercepted).toBeDefined();
        expect(returned).toBeUndefined();
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toMatch(/disposed/i);
        expect(() => intercepted!.info()).toThrow(/disposed/i);
        expect(map.core.getElevationMemory().currentBytes).toBe(before);
        expect(map.core.getHeightGridMemory()).toEqual(descriptors);
        expect(raw.info().references).toBe(references);
        expect(existing.info().minimum).toBe(42);
        const retry = operation();
        expect(retry.info().minimum).toBe(42);
        retry.release();
      }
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
