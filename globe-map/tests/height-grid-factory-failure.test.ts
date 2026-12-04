// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';

it.each(['scalar', 'simd'] as const)(
  'releases every %s factory input without allocating a disposal snapshot',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const complete = factory.createTxt(1, 1, 2);
    complete.write(new Uint8Array([52, 50]));
    expect(complete.step(4, 1)).toBe(true);
    const samples = complete.take();
    const pending = factory.createTxt(1, 1, 3);
    pending.write(new Uint8Array([48, 48, 55]));
    expect(inspection.core.getElevationMemory()).toMatchObject({
      decoders: 2,
      sampleBlocks: 1,
      sampleReferences: 1,
    });
    const values = Map.prototype.values;
    const refused = new Error('Disposal snapshot iterator refused.');
    let failure: unknown;
    try {
      // No assertion or asynchronous work runs while this boundary is replaced.
      // Direct map traversal must not need a newly allocated values snapshot.
      Map.prototype.values = () => {
        throw refused;
      };
      try {
        factory.release();
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.values = values;
      }
      factory.release();
      expect(inspection.core.getElevationMemory()).toMatchObject({
        decoders: 0,
        sampleBlocks: 0,
        sampleReferences: 0,
        currentBytes: 0,
      });
      expect(failure).toBeUndefined();
      expect(() => samples.read()).toThrow(/disposed/);
      expect(() => pending.step(6, 1)).toThrow(/disposed/);
    } finally {
      Map.prototype.values = values;
      // Preserve test isolation even on the old implementation's leaked scope.
      complete.release();
      pending.release();
      samples.release();
      factory.release();
      inspection.dispose();
    }
    expect(inspection.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects a new %s map scope when its root closes during registration and preserves earlier map samples',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const existing = attachHeightGridFactory(factory, wasm, undefined);
    const mapJob = existing.factory.createTxt(1, 1, 2);
    mapJob.write(new Uint8Array([52, 50]));
    expect(mapJob.step(4, 1)).toBe(true);
    const kept = mapJob.take();
    mapJob.release();
    const externalJob = factory.createTxt(1, 1, 1);
    externalJob.write(new Uint8Array([55]));
    expect(externalJob.step(2, 1)).toBe(true);
    const external = externalJob.take();
    externalJob.release();
    const set = WeakMap.prototype.set;
    let registrations = 0;
    let late: ReturnType<typeof attachHeightGridFactory> | undefined;
    let failure: unknown;
    try {
      // A Vitest spy itself uses WeakMap.set. Only the new FactoryHandle
      // publication triggers disposal; core-facade registration remains ordinary.
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        if (
          value &&
          typeof value === 'object' &&
          'heap' in value &&
          'active' in value &&
          typeof value.active === 'function'
        ) {
          registrations++;
          factory.release();
        }
        return set.call(this, key, value);
      };
      try {
        late = attachHeightGridFactory(factory, wasm, undefined);
      } catch (error) {
        failure = error;
      } finally {
        WeakMap.prototype.set = set;
      }
      expect(registrations).toBe(1);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed|closed/);
      expect(late).toBeUndefined();
      expect(() => external.read()).toThrow(/disposed/);
      expect(kept.read()).toEqual({
        values: new Float32Array([42]),
        validity: new Uint8Array([1]),
      });
      expect(existing.core.getElevationMemory()).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
      });
    } finally {
      WeakMap.prototype.set = set;
      late?.dispose();
      mapJob.release();
      externalJob.release();
      external.release();
      existing.dispose();
      factory.release();
    }
    expect(existing.core.getElevationMemory().currentBytes).toBe(0);
  }
);
