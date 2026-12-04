// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridSamples,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

const decode = (factory: HeightGridFactory): HeightGridSamples => {
  const bytes = new TextEncoder().encode('10,e\n-0,30');
  const job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(7, 2)) {}
    return job.take();
  } finally {
    job.release();
  }
};
const central = (raw: HeightGridSamples) =>
  [null, null, null, null, raw, null, null, null, null] as const;

it.each(['scalar', 'simd'] as const)(
  'does not publish %s halo work after a slot getter closes an owner or throws',
  async (wasm) => {
    for (const action of ['scope', 'root', 'input', 'throw']) {
      const factory = await createHeightGridFactory({ wasm });
      const map = attachHeightGridFactory(factory, undefined, undefined);
      try {
        const raw = decode(factory),
          before = map.core.getElevationMemory().currentBytes;
        const refused = new Error('Slot getter refused'),
          input = new Array(9),
          reads: number[] = [];
        for (let index = 0; index < 9; index++)
          Object.defineProperty(input, index, {
            get: () => {
              reads.push(index);
              if (index === 8) {
                if (action === 'scope') map.dispose();
                if (action === 'root') factory.release();
                if (action === 'input') raw.release();
                if (action === 'throw') throw refused;
              }
              return raw;
            },
          });
        let failure: unknown;
        try {
          map.factory.createHalo(input as never);
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        if (action === 'throw') expect(failure).toBe(refused);
        expect(reads).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
        expect(map.core.getElevationMemory().currentBytes).toBe(
          action === 'scope' || action === 'throw' ? before : 0
        );
        if (action === 'throw') {
          const retry = map.factory.createHalo(central(raw));
          expect(retry.step(36)).toBe(true);
          expect(retry.take().read().values[0]).toBe(10);
        }
      } finally {
        map.dispose();
        factory.release();
      }
      expect(map.core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies a public %s stencil without readback and preserves direction references',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory),
        other = raw.retain();
      const read = vi.spyOn(raw, 'read'),
        otherRead = vi.spyOn(other, 'read');
      const job = map.factory.createHalo([
        raw,
        raw,
        other,
        raw,
        raw,
        other,
        raw,
        other,
        raw,
      ]);
      expect(raw.info().references).toBe(11);
      expect(job.info()).toEqual({
        width: 2,
        height: 2,
        stride: 6,
        rows: 6,
        count: 36,
        copiedInterior: 0,
        copiedBoundary: 0,
        status: 0,
        taken: false,
      });
      expect(() => job.take()).toThrow();
      expect(() => job.step(0)).toThrow(RangeError);
      let copied = 0;
      while (!job.step(1)) {
        const info = job.info(),
          next = info.copiedInterior + info.copiedBoundary;
        expect(next - copied).toBe(1);
        copied = next;
      }
      expect(raw.info().references).toBe(2);
      expect(job.info()).toMatchObject({
        copiedInterior: 4,
        copiedBoundary: 32,
        status: 1,
      });
      expect(job.step(3)).toBe(true);
      const result = job.take();
      expect(read).not.toHaveBeenCalled();
      expect(otherRead).not.toHaveBeenCalled();
      raw.release();
      other.release();
      job.release();
      expect(result.info()).toMatchObject({
        width: 6,
        height: 6,
        count: 36,
        validCount: 27,
        references: 1,
      });
      const data = result.read();
      for (let y = 0; y < 6; y++)
        for (let x = 0; x < 6; x++) {
          const index = (y % 2) * 2 + (x % 2);
          expect(data.values[y * 6 + x]).toBe([10, 0, -0, 30][index]);
          expect(data.validity[y * 6 + x]).toBe([1, 0, 1, 1][index]);
        }
      expect(() => job.take()).toThrow(/disposed/);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid public %s slots without disturbing accepted samples',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory),
        other = decode(foreign),
        closed = raw.retain();
      closed.release();
      const before = map.core.getElevationMemory().currentBytes;
      for (const invalid of [null, undefined, {}, [], [...central(raw), null]])
        expect(() => factory.createHalo(invalid as never)).toThrow(RangeError);
      for (const invalid of [other, closed, { ...raw }, undefined]) {
        const input = [...central(raw)];
        input[8] = invalid as HeightGridSamples;
        expect(() => factory.createHalo(input as never)).toThrow();
      }
      expect(() => factory.createHalo(Array(9).fill(null) as never)).toThrow(
        RangeError
      );
      expect(map.core.getElevationMemory().currentBytes).toBe(before);
      expect(raw.info().references).toBe(1);
      const job = factory.createHalo(central(raw));
      expect(job.step(36)).toBe(true);
      expect(job.take().read().values[0]).toBe(10);
    } finally {
      map.dispose();
      factory.release();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s map halo work alive after root closure and closes only its own results',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory);
      const job = map.factory.createHalo(central(raw));
      job.step(3);
      factory.release();
      expect(() => raw.info()).toThrow(/disposed/);
      expect(() => map.factory.createHalo(central(raw))).toThrow(/closed/);
      while (!job.step(5)) {}
      const result = job.take(),
        retained = result.retain();
      expect(job.info().taken).toBe(true);
      expect(() => job.step(1)).toThrow();
      expect(() => job.take()).toThrow();
      job.release();
      result.release();
      expect(retained.read().values[0]).toBe(10);
      map.dispose();
      expect(() => retained.read()).toThrow(/disposed/);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cancels %s map candidates without closing external inputs or another map',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const first = attachHeightGridFactory(factory, undefined, undefined);
    const second = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory);
      const pending = first.factory.createHalo(central(raw));
      const complete = first.factory.createHalo(central(raw));
      complete.step(36);
      complete.take();
      const survivor = second.factory.createHalo(central(raw));
      pending.step(1);
      first.dispose();
      expect(() => pending.step(1)).toThrow(/disposed/);
      expect(raw.info().references).toBe(2);
      expect(survivor.step(36)).toBe(true);
      expect(survivor.take().read().values[35]).toBe(30);
      expect(raw.info().references).toBe(1);
      const again = attachHeightGridFactory(factory, undefined, undefined);
      try {
        again.factory.createHalo(central(raw)).release();
      } finally {
        again.dispose();
      }
    } finally {
      first.dispose();
      second.dispose();
      factory.release();
    }
    expect(first.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s halo jobs when public registration rejects before or after insertion',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const raw = decode(factory),
        before = map.core.getElevationMemory().currentBytes;
      for (const after of [false, true]) {
        const refused = new Error('Halo job registration refused');
        let failure: unknown,
          hit = false;
        Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
          if (!hit && typeof value === 'function' && key?.release === value) {
            hit = true;
            if (after) set.call(this, key, value);
            throw refused;
          }
          return set.call(this, key, value);
        };
        try {
          map.factory.createHalo(central(raw));
        } catch (error) {
          failure = error;
        } finally {
          Map.prototype.set = set;
        }
        expect(hit).toBe(true);
        expect(failure).toBe(refused);
        expect(map.core.getElevationMemory().currentBytes).toBe(before);
        expect(raw.info().references).toBe(1);
        map.factory.createHalo(central(raw)).release();
      }
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases transferred %s halo output when either public result registry rejects',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const weakSet = WeakMap.prototype.set,
      set = Map.prototype.set;
    try {
      const raw = decode(factory);
      for (const registry of ['alias', 'owned'])
        for (const after of [false, true]) {
          const job = map.factory.createHalo(central(raw));
          job.step(36);
          const refused = new Error('Halo result registration refused');
          let failure: unknown,
            hit = false;
          if (registry === 'alias')
            WeakMap.prototype.set = function (
              this: WeakMap<object, unknown>,
              key,
              value
            ) {
              if (!hit && value && typeof value.read === 'function') {
                hit = true;
                if (after) weakSet.call(this, key, value);
                throw refused;
              }
              return weakSet.call(this, key, value);
            };
          else
            Map.prototype.set = function (
              this: Map<unknown, unknown>,
              key,
              value
            ) {
              if (
                !hit &&
                typeof value === 'function' &&
                key?.release === value
              ) {
                hit = true;
                if (after) set.call(this, key, value);
                throw refused;
              }
              return set.call(this, key, value);
            };
          try {
            job.take();
          } catch (error) {
            failure = error;
          } finally {
            WeakMap.prototype.set = weakSet;
            Map.prototype.set = set;
          }
          expect(hit).toBe(true);
          expect(failure).toBe(refused);
          expect(job.info().taken).toBe(true);
          expect(() => job.take()).toThrow();
          job.release();
          expect(map.core.getElevationMemory()).toMatchObject({
            sampleBlocks: 1,
            sampleReferences: 1,
          });
          expect(raw.read().values[3]).toBe(30);
        }
    } finally {
      WeakMap.prototype.set = weakSet;
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s halo admission if registration reentrantly closes the root',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const raw = decode(map.factory),
        before = map.core.getElevationMemory().currentBytes;
      let hit = false,
        failure: unknown;
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        const result = set.call(this, key, value);
        if (!hit && typeof value === 'function' && key?.release === value) {
          hit = true;
          factory.release();
        }
        return result;
      };
      try {
        map.factory.createHalo(central(raw));
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(hit).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/closed/);
      expect(map.core.getElevationMemory().currentBytes).toBe(before);
      expect(raw.info().references).toBe(1);
      expect(raw.read().values[0]).toBe(10);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'closes %s halo output if its map is disposed during public publication',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const raw = decode(factory),
        before = map.core.getElevationMemory().currentBytes;
      const job = map.factory.createHalo(central(raw));
      job.step(36);
      let hit = false,
        failure: unknown;
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        const result = set.call(this, key, value);
        if (!hit && typeof value === 'function' && key?.release === value) {
          hit = true;
          map.dispose();
        }
        return result;
      };
      try {
        job.take();
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(hit).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed/);
      expect(map.core.getElevationMemory().currentBytes).toBe(before);
      expect(raw.info().references).toBe(1);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'snapshots %s slot getters once and attributes work and readback to the consuming map',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const meter = createMeter(() => 0),
      otherMeter = createMeter(() => 0);
    const map = attachHeightGridFactory(factory, undefined, meter);
    const other = attachHeightGridFactory(factory, undefined, otherMeter);
    try {
      const raw = decode(factory),
        reads = new Array(9).fill(0);
      const input = new Array(9);
      for (let i = 0; i < 9; i++)
        Object.defineProperty(input, i, {
          get: () => {
            reads[i]++;
            return raw;
          },
        });
      map.core.setElevationObservation(true);
      meter.enabled = true;
      otherMeter.enabled = true;
      const before = map.core.getElevationStatistics();
      const outside = otherMeter.measureInput(() =>
        meter.measureInput(() => {
          const job = map.factory.createHalo(input as never);
          expect(job.step(36)).toBe(true);
          const result = job.take();
          job.release();
          return result;
        })
      );
      const operation = outside.value,
        result = operation.value;
      expect(reads).toEqual(Array(9).fill(1));
      expect(map.core.getElevationStatistics()).toMatchObject({
        decodedSamples: before.decodedSamples,
        completedGrids: before.completedGrids + 1,
        retains: before.retains + 9,
        releases: before.releases + 9,
      });
      expect(operation.measurement!.work).toEqual({});
      expect(operation.measurement!.operations).toMatchObject({
        gm_elevation_halo_create: { calls: 1 },
        gm_elevation_halo_step: { calls: 1 },
      });
      expect(meter.measureInput(() => result.read()).measurement!.work).toEqual(
        { elevationReadBytes: 36 * 5 }
      );
      expect(outside.measurement!.operations).toEqual({});
      expect(outside.measurement!.work).toEqual({});
    } finally {
      map.dispose();
      other.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);
