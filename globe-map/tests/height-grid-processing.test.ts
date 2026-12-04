// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
  heightSamplesPointer,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridGeometry,
  HeightGridModel,
  HeightGridSamples,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

const geometry: HeightGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
};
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
const correction = (
  factory: HeightGridFactory,
  offset: number
): HeightGridModel => {
  const job = factory.createModel(geometry);
  try {
    job.write(new Float32Array(4).fill(offset), new Uint8Array(4).fill(1));
    while (!job.step(3)) {}
    return job.take();
  } finally {
    job.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'queries %s conservative bounds before raw input without allocations or references',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const foreign = await createHeightGridFactory({ wasm });
    try {
      expect(factory.normalizationBounds(-0, -0, null)).toEqual({
        minimumMeters: 0,
        maximumMeters: 0,
      });
      expect(map.core.getElevationMemory().sampleBlocks).toBe(0);
      const model = correction(factory, 2),
        other = correction(foreign, 2);
      map.core.setElevationObservation(true);
      map.core.setElevationModelObservation(true);
      const before = {
        samples: map.core.getElevationMemory(),
        models: map.core.getElevationModelMemory(),
        sampleWork: map.core.getElevationStatistics(),
        modelWork: map.core.getElevationModelStatistics(),
      };
      const direct = factory.normalizationBounds(0.1, 30, null);
      const corrected = map.factory.normalizationBounds(0.1, 30, model);
      expect(direct).toEqual({
        minimumMeters: Math.min(0.1, Math.fround(0.1)),
        maximumMeters: 30,
      });
      expect(corrected).toEqual({
        minimumMeters: Math.min(2.1, Math.fround(2.1)),
        maximumMeters: 32,
      });
      for (const [minimum, maximum] of [
        [NaN, 1],
        [0, Infinity],
        [1, 0],
        [-6378137, 1],
      ])
        expect(() =>
          factory.normalizationBounds(minimum, maximum, null)
        ).toThrow(RangeError);
      for (const invalid of [{ ...model }, other])
        expect(() => factory.normalizationBounds(0, 30, invalid)).toThrow();
      expect({
        samples: map.core.getElevationMemory(),
        models: map.core.getElevationModelMemory(),
        sampleWork: map.core.getElevationStatistics(),
        modelWork: map.core.getElevationModelStatistics(),
      }).toEqual(before);
      const raw = decode(factory);
      const job = factory.createGridNormalize(raw, geometry, 0.1, 30, model);
      expect(job.info()).toMatchObject({
        minimumBound: corrected.minimumMeters,
        maximumBound: corrected.maximumMeters,
      });
      const empty = factory.createModel(geometry);
      empty.write(new Float32Array(4).fill(NaN), new Uint8Array(4));
      empty.step(4);
      expect(() => factory.normalizationBounds(0, 30, empty.take())).toThrow(
        RangeError
      );
      model.release();
      expect(() => factory.normalizationBounds(0, 30, model)).toThrow(
        /disposed/
      );
    } finally {
      map.dispose();
      factory.release();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'closes %s taken candidates if their scope is disposed during result publication',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const raw = decode(factory),
        external = correction(factory, 2);
      const originalElevation =
        inspection.core.getElevationMemory().currentBytes;
      const originalModels =
        inspection.core.getElevationModelMemory().currentBytes;
      for (const kind of ['model', 'normalize']) {
        const map = attachHeightGridFactory(factory, undefined, undefined);
        const job =
          kind === 'model'
            ? map.factory.createModel(geometry)
            : map.factory.createNormalize(raw, 0, 30);
        if ('write' in job)
          job.write(new Float32Array(4), new Uint8Array(4).fill(1));
        while (!job.step(3)) {}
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
          map.dispose();
        }
        expect(hit).toBe(true);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toMatch(/disposed/);
        expect(inspection.core.getElevationMemory().currentBytes).toBe(
          originalElevation
        );
        expect(inspection.core.getElevationModelMemory().currentBytes).toBe(
          originalModels
        );
      }
      expect(raw.read().values[0]).toBe(10);
      expect(external.read().values[0]).toBe(2);
    } finally {
      Map.prototype.set = set;
      inspection.dispose();
      factory.release();
    }
    expect(inspection.core.getElevationMemory().currentBytes).toBe(0);
    expect(inspection.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s native registrations when public job or lease acceptance throws',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const raw = decode(factory),
        model = correction(factory, 2);
      const elevationBefore = map.core.getElevationMemory().currentBytes;
      const modelBefore = map.core.getElevationModelMemory().currentBytes;
      for (const after of [false, true]) {
        for (const operation of [
          () => map.factory.createModel(geometry),
          () => map.factory.compareModels(model, model),
          () => map.factory.createNormalize(raw, 0, 30),
          () => map.factory.createGridNormalize(raw, geometry, 0, 30, model),
          () => model.retain(),
        ]) {
          const refused = new Error('Public owner registration refused');
          let failure: unknown,
            hit = false;
          Map.prototype.set = function (
            this: Map<unknown, unknown>,
            key,
            value
          ) {
            if (!hit && typeof value === 'function' && key?.release === value) {
              hit = true;
              if (after) set.call(this, key, value);
              throw refused;
            }
            return set.call(this, key, value);
          };
          try {
            operation();
          } catch (error) {
            failure = error;
          } finally {
            Map.prototype.set = set;
          }
          expect(hit).toBe(true);
          expect(failure).toBe(refused);
          expect(map.core.getElevationMemory().currentBytes).toBe(
            elevationBefore
          );
          expect(map.core.getElevationModelMemory().currentBytes).toBe(
            modelBefore
          );
          expect(raw.info().references).toBe(1);
          expect(model.info().references).toBe(1);
          operation().release();
        }
      }
      expect(raw.read().values[0]).toBe(10);
      expect(model.read().values[0]).toBe(2);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases only the transferred %s reference when public take registration fails',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = WeakMap.prototype.set;
    try {
      const raw = decode(factory),
        model = correction(factory, 2);
      for (const after of [false, true]) {
        const builder = map.factory.createModel(geometry);
        builder.write(new Float32Array(4).fill(2), new Uint8Array(4).fill(1));
        builder.step(4);
        const normalize = map.factory.createNormalize(raw, 0, 30);
        while (!normalize.step(4)) {}
        for (const job of [builder, normalize]) {
          const refused = new Error('Public result alias refused');
          let failure: unknown,
            hit = false;
          WeakMap.prototype.set = function (
            this: WeakMap<object, unknown>,
            key,
            value
          ) {
            if (!hit && value && typeof value.read === 'function') {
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
            WeakMap.prototype.set = set;
          }
          expect(hit).toBe(true);
          expect(failure).toBe(refused);
          expect(() => job.take()).toThrow();
          job.release();
        }
        expect(map.core.getElevationMemory()).toMatchObject({
          sampleBlocks: 1,
          sampleReferences: 1,
        });
        expect(map.core.getElevationModelMemory()).toMatchObject({
          models: 1,
          modelReferences: 1,
        });
      }
      expect(raw.read().values[0]).toBe(10);
      expect(model.read().values[0]).toBe(2);
    } finally {
      WeakMap.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s candidates closed during publication and preserves earlier map owners',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const set = Map.prototype.set;
    try {
      const model = correction(map.factory, 2);
      let hit = false,
        failure: unknown;
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        if (!hit && typeof value === 'function' && key?.release === value) {
          hit = true;
          factory.release();
        }
        return set.call(this, key, value);
      };
      try {
        map.factory.createModel(geometry);
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(hit).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/closed/);
      expect(model.info().references).toBe(1);
      expect(model.read().values[0]).toBe(2);
      // Retaining existing references is allowed after root closure, but a map
      // closing during its new lease registration must release that lease too.
      hit = false;
      failure = undefined;
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        if (!hit && typeof value === 'function' && key?.release === value) {
          hit = true;
          map.dispose();
        }
        return set.call(this, key, value);
      };
      try {
        model.retain();
      } catch (error) {
        failure = error;
      } finally {
        Map.prototype.set = set;
      }
      expect(hit).toBe(true);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed/);
    } finally {
      Map.prototype.set = set;
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'processes public %s models and samples without reading arrays during normalization',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory),
        model = correction(factory, 2);
      const rawRead = vi.spyOn(raw, 'read'),
        modelRead = vi.spyOn(model, 'read');
      const direct = map.factory.createNormalize(raw, -0, 30);
      const grid = map.factory.createGridNormalize(
        raw,
        geometry,
        -0,
        30,
        model
      );
      let previous = 0;
      while (!grid.step(1)) {
        const info = grid.info(),
          next = info.validatedSamples + info.writtenSamples;
        expect(next - previous).toBeLessThanOrEqual(1);
        previous = next;
      }
      while (!direct.step(3)) {}
      const normalized = direct.take(),
        corrected = grid.take();
      expect(rawRead).not.toHaveBeenCalled();
      expect(modelRead).not.toHaveBeenCalled();
      expect(normalized.read()).toEqual({
        values: new Float32Array([10, 0, 0, 30]),
        validity: new Uint8Array([1, 0, 1, 1]),
      });
      expect(corrected.read()).toEqual({
        values: new Float32Array([12, 0, 2, 32]),
        validity: new Uint8Array([1, 0, 1, 1]),
      });
      expect(raw.read().values[2]).toBe(-0);
      expect(grid.info()).toMatchObject({
        taken: true,
        shared: false,
        minimumBound: 2,
        maximumBound: 32,
      });
      const duplicate = model.retain(),
        different = correction(map.factory, 3);
      const same = map.factory.compareModels(model, duplicate);
      expect(same.step(1)).toBe(true);
      expect(same.info().status).toBe(1);
      const unequal = factory.compareModels(model, different);
      expect(unequal.step(1)).toBe(true);
      expect(unequal.info()).toMatchObject({ status: 2, comparedSamples: 1 });
      model.release();
      duplicate.release();
      expect(same.info().status).toBe(1);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'continues existing %s map jobs and bounds queries after closing the root scope',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory),
        model = correction(factory, 2);
      const local = correction(map.factory, 2);
      const builder = map.factory.createModel(geometry);
      builder.write(new Float32Array(4).fill(2), new Uint8Array(4).fill(1));
      const direct = map.factory.createNormalize(raw, 0, 30);
      const grid = map.factory.createGridNormalize(raw, geometry, 0, 30, model);
      const comparison = map.factory.compareModels(model, local);
      expect(map.factory.normalizationBounds(0, 30, local)).toEqual({
        minimumMeters: 2,
        maximumMeters: 32,
      });
      factory.release();
      expect(() => raw.info()).toThrow(/disposed/);
      expect(() => model.info()).toThrow(/disposed/);
      expect(() => factory.normalizationBounds(0, 30, null)).toThrow(
        /disposed/
      );
      expect(map.factory.normalizationBounds(0, 30, local)).toEqual({
        minimumMeters: 2,
        maximumMeters: 32,
      });
      expect(map.factory.normalizationBounds(-0, 30, null)).toEqual({
        minimumMeters: 0,
        maximumMeters: 30,
      });
      for (const create of [
        () => map.factory.createModel(geometry),
        () => map.factory.compareModels(local, local),
        () => map.factory.createNormalize(raw, 0, 30),
        () => map.factory.createGridNormalize(raw, geometry, 0, 30, local),
      ])
        expect(create).toThrow(/closed/);
      while (!builder.step(2)) {}
      const completed = builder.take();
      expect(completed.info().minimum).toBe(2);
      while (!direct.step(3)) {}
      while (!grid.step(3)) {}
      while (!comparison.step(2)) {}
      expect(direct.take().read().values[0]).toBe(10);
      expect(grid.take().read().values[0]).toBe(12);
      expect(comparison.info().status).toBe(1);
      expect(local.retain().info().minimum).toBe(2);
    } finally {
      factory.release();
      map.dispose();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects forged, foreign and disposed %s inputs without disturbing independent scopes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const other = attachHeightGridFactory(foreign, undefined, undefined);
    try {
      const raw = decode(factory),
        model = correction(factory, 2);
      const foreignRaw = decode(foreign),
        foreignModel = correction(foreign, 2);
      for (const bad of [{ ...raw }, foreignRaw]) {
        expect(() => map.factory.createNormalize(bad, 0, 30)).toThrow();
        expect(() =>
          map.factory.createGridNormalize(bad, geometry, 0, 30, model)
        ).toThrow();
      }
      for (const bad of [{ ...model }, foreignModel]) {
        expect(() => map.factory.compareModels(model, bad)).toThrow();
        expect(() =>
          map.factory.createGridNormalize(raw, geometry, 0, 30, bad)
        ).toThrow();
      }
      const same = map.factory.createNormalize(raw, 0, 30);
      while (!same.step(3)) {}
      const local = same.take();
      map.dispose();
      expect(() => local.info()).toThrow(/disposed/);
      expect(raw.read().values[0]).toBe(10);
      expect(model.read().values[0]).toBe(2);
      const again = attachHeightGridFactory(factory, undefined, undefined);
      try {
        const compare = again.factory.compareModels(model, model);
        expect(compare.step(1)).toBe(true);
        model.release();
        raw.release();
        expect(() => again.factory.compareModels(model, model)).toThrow(
          /disposed/
        );
        expect(() => again.factory.createNormalize(raw, 0, 30)).toThrow(
          /disposed/
        );
      } finally {
        again.dispose();
      }
    } finally {
      map.dispose();
      factory.release();
      other.dispose();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
    expect(other.core.getElevationMemory().currentBytes).toBe(0);
    expect(other.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'attributes %s map processing to its meter and drains every owner without snapshots',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const map = attachHeightGridFactory(factory, undefined, meter);
    try {
      const raw = decode(factory);
      const external = meter.measureInput(() => correction(factory, 2));
      expect(external.measurement!.work).toEqual({});
      const operation = meter.measureInput(() => {
        const model = correction(map.factory, 2);
        const grid = map.factory.createGridNormalize(
          raw,
          geometry,
          0,
          30,
          model
        );
        while (!grid.step(3)) {}
        const result = grid.take();
        const direct = map.factory.createNormalize(result, 0, 32);
        while (!direct.step(3)) {}
        const shared = direct.take();
        expect(heightSamplesPointer(map.core, shared)).toBe(
          heightSamplesPointer(map.core, result)
        );
        map.factory.compareModels(model, external.value);
        map.factory.createModel(geometry);
        return result;
      });
      expect(operation.measurement!.work).toEqual({
        elevationModelInputBytes: 20,
      });
      expect(operation.measurement!.operations).toMatchObject({
        gm_elevation_model_create: { calls: 2 },
        gm_elevation_normalize_grid_create: { calls: 1 },
        gm_elevation_model_compare_create: { calls: 1 },
      });
      expect(
        meter.measureInput(() => operation.value.read()).measurement!.work
      ).toEqual({ elevationReadBytes: 20 });
      const values = Map.prototype.values;
      try {
        Map.prototype.values = () => {
          throw new Error('No disposal snapshot');
        };
        map.dispose();
      } finally {
        Map.prototype.values = values;
      }
      expect(external.value.read().values[0]).toBe(2);
      expect(raw.read().values[0]).toBe(10);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);
