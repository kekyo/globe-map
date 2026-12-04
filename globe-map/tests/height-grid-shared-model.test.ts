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
  HeightGridGeometry,
  HeightGridModel,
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
const decode = (factory: HeightGridFactory, text: string) => {
  const bytes = new TextEncoder().encode(text);
  const job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(7, 2)) {}
    return job.take();
  } finally {
    job.release();
  }
};
const builder = (factory: HeightGridFactory) => {
  const job = factory.createModel(geometry);
  job.write(new Float32Array(4).fill(2), new Uint8Array(4).fill(1));
  while (!job.step(3)) {}
  return job;
};

it.each(['scalar', 'simd'] as const)(
  'normalizes with a public %s shared model after its input lease closes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const offsets = decode(factory, '2,2\n2,2');
      const raw = decode(factory, '10,e\n-0,30');
      const offsetRead = vi.spyOn(offsets, 'read');
      const rawRead = vi.spyOn(raw, 'read');
      const model = map.factory.createModelFromSamples(offsets, geometry);
      const modelRead = vi.spyOn(model, 'read');
      expect(model.info()).toMatchObject({
        count: 4,
        validatedSamples: 4,
        validCount: 4,
        minimum: 2,
        maximum: 2,
        status: 1,
        payloadBytes: 20,
      });
      offsets.release();
      const job = map.factory.createGridNormalize(raw, geometry, 0, 30, model);
      raw.release();
      model.release();
      while (!job.step(3)) {}
      const result = job.take();
      job.release();
      expect(offsetRead).not.toHaveBeenCalled();
      expect(rawRead).not.toHaveBeenCalled();
      expect(modelRead).not.toHaveBeenCalled();
      expect(result.read()).toEqual({
        values: new Float32Array([12, 0, 2, 32]),
        validity: new Uint8Array([1, 0, 1, 1]),
      });
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses completed %s JSON metadata and shared offsets after decoder and source disposal',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const bytes = new TextEncoder().encode(
      '{"format":"chronical-elevation-grid","version":1,"verticalReference":"offset-datum","unit":"meters","tilingScheme":"equirectangular","width":2,"height":2,"sampleLocation":"nodes","halo":0,"bounds":{"west":170,"north":10,"east":190,"south":0},"values":[-0,2,null,4]}'
    );
    const decoder = factory.createJson(bytes.length);
    try {
      decoder.write(bytes);
      while (!decoder.step(31, 1)) {}
      const info = decoder.info();
      expect(info.status).toBe(1);
      const decodedGeometry: HeightGridGeometry = {
        width: info.width,
        height: info.height,
        tilingScheme: info.tilingScheme,
        sampleLocation: info.sampleLocation,
        halo: info.halo,
        bounds: {
          west: info.west,
          north: info.north,
          east: info.east,
          south: info.south,
        },
      };
      const offsets = decoder.take();
      decoder.release();
      const offsetRead = vi.spyOn(offsets, 'read');
      const model = map.factory.createModelFromSamples(
        offsets,
        decodedGeometry
      );
      const modelRead = vi.spyOn(model, 'read');
      expect(model.info()).toMatchObject({
        ...decodedGeometry,
        count: 4,
        validCount: 3,
        minimum: -0,
        maximum: 4,
      });
      offsets.release();
      const raw = decode(factory, '10,20\ne,40');
      const rawRead = vi.spyOn(raw, 'read');
      const job = map.factory.createGridNormalize(
        raw,
        decodedGeometry,
        10,
        40,
        model
      );
      raw.release();
      model.release();
      factory.release();
      while (!job.step(1)) {}
      const result = job.take();
      job.release();
      expect(offsetRead).not.toHaveBeenCalled();
      expect(rawRead).not.toHaveBeenCalled();
      expect(modelRead).not.toHaveBeenCalled();
      expect(map.core.getElevationMemory()).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
      });
      expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
      expect(result.read()).toEqual({
        values: new Float32Array([10, 22, 0, 44]),
        validity: new Uint8Array([1, 1, 0, 1]),
      });
    } finally {
      decoder.release();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((wasm) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].flatMap((after) =>
        (['take', 'retain', 'shared'] as const).map((operation) => ({
          wasm,
          registry,
          after,
          operation,
        }))
      )
    )
  )
)(
  'rejects $wasm model self-disposal in $operation $registry registration, after insertion $after',
  async ({ wasm, registry, after, operation }) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const existingBuilder = builder(factory);
    const existing = existingBuilder.take();
    existingBuilder.release();
    const raw = decode(factory, '2,2\n2,2');
    const candidate = builder(map.factory);
    const weakSet = WeakMap.prototype.set;
    const set = Map.prototype.set;
    let returned: HeightGridModel | undefined;
    let intercepted: HeightGridModel | undefined;
    let failure: unknown;
    try {
      if (registry === 'alias') {
        WeakMap.prototype.set = new Proxy(weakSet, {
          apply(target, self, args) {
            const [key, value] = args;
            // Native registration has a run handle; public aliases hold a model.
            if (
              !intercepted &&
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
            if (!intercepted && typeof key?.retain === 'function') {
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
        returned =
          operation === 'take'
            ? candidate.take()
            : operation === 'retain'
              ? existing.retain()
              : map.factory.createModelFromSamples(raw, geometry);
      } catch (error) {
        failure = error;
      } finally {
        WeakMap.prototype.set = weakSet;
        Map.prototype.set = set;
      }
      expect(intercepted).toBeDefined();
      expect(returned).toBeUndefined();
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/disposed/i);
      expect(() => intercepted!.info()).toThrow(/disposed/i);
      candidate.release();
      expect(existing.info()).toMatchObject({ minimum: 2, references: 1 });
      expect(raw.info().references).toBe(1);
      expect(map.core.getElevationModelMemory()).toMatchObject({
        models: 1,
        modelReferences: 1,
        payloadBytes: 20,
      });
    } finally {
      WeakMap.prototype.set = weakSet;
      Map.prototype.set = set;
      returned?.release();
      candidate.release();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s payload once per model and skips only identical-payload comparisons',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory, '-0,e\n2,4');
      const lease = raw.retain();
      const different = decode(factory, '-0,e\n2,4');
      map.core.setElevationObservation(true);
      map.core.setElevationModelObservation(true);
      const before = map.core.getElevationMemory();
      const work = map.core.getElevationModelStatistics();
      const a = factory.createModelFromSamples(raw, geometry);
      const b = map.factory.createModelFromSamples(lease, geometry);
      expect(raw.info().references).toBe(4);
      expect(a.info()).toMatchObject({
        minimum: -0,
        maximum: 4,
        validCount: 3,
        validatedSamples: 4,
        payloadBytes: 20,
        references: 1,
      });
      expect(map.core.getElevationMemory()).toMatchObject({
        sampleBlocks: before.sampleBlocks,
        sampleBytes: before.sampleBytes,
        currentBytes: before.currentBytes,
      });
      expect(map.core.getElevationModelMemory()).toMatchObject({
        models: 2,
        modelReferences: 2,
        payloadBytes: 0,
      });
      expect(map.core.getElevationModelStatistics()).toMatchObject({
        validatedSamples: work.validatedSamples,
        completedModels: work.completedModels + 2,
      });
      const retained = a.retain();
      const same = map.factory.compareModels(a, b);
      expect(same.info()).toEqual({ count: 4, comparedSamples: 0, status: 1 });
      expect(raw.info().references).toBe(4);
      expect(map.core.getElevationModelStatistics().comparedSamples).toBe(0);
      const c = factory.createModelFromSamples(different, geometry);
      const separate = map.factory.compareModels(a, c);
      expect(separate.info().status).toBe(0);
      expect(separate.step(1)).toBe(false);
      expect(separate.info().comparedSamples).toBe(1);
      while (!separate.step(1)) {}
      expect(separate.info()).toEqual({
        count: 4,
        comparedSamples: 4,
        status: 1,
      });
      const altered = factory.createModelFromSamples(raw, {
        ...geometry,
        bounds: { ...geometry.bounds, east: 191 },
      });
      const unequal = factory.compareModels(a, altered);
      expect(unequal.info()).toEqual({
        count: 4,
        comparedSamples: 0,
        status: 2,
      });
      const legacy = factory.createModel(geometry);
      legacy.write(
        new Float32Array([-0, 0, 2, 4]),
        new Uint8Array([1, 0, 1, 1])
      );
      legacy.step(4);
      const legacyModel = legacy.take();
      legacy.release();
      const legacyComparison = factory.compareModels(a, legacyModel);
      while (!legacyComparison.step(1)) {}
      expect(legacyComparison.info().status).toBe(1);
      const info = a.info();
      Object.assign(info.bounds, { east: 0 });
      expect(a.info().bounds.east).toBe(190);
      raw.release();
      lease.release();
      a.release();
      b.release();
      map.core.memory.grow(1);
      expect(retained.read()).toEqual({
        values: new Float32Array([-0, 0, 2, 4]),
        validity: new Uint8Array([1, 0, 1, 1]),
      });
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
  'keeps %s map models and already-created jobs alive after root and sibling close',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const first = attachHeightGridFactory(factory, undefined, undefined);
    const second = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory, '10,20\n30,40');
      const offsets = decode(first.factory, '2,2\n2,2');
      const firstModel = first.factory.createModelFromSamples(
        offsets,
        geometry
      );
      const secondModel = second.factory.createModelFromSamples(
        offsets,
        geometry
      );
      const job = second.factory.createGridNormalize(
        raw,
        geometry,
        10,
        40,
        secondModel
      );
      const comparison = second.factory.compareModels(firstModel, secondModel);
      factory.release();
      expect(() => raw.info()).toThrow(/disposed/);
      expect(() =>
        second.factory.createModelFromSamples(offsets, geometry)
      ).toThrow(/closed/);
      expect(second.factory.normalizationBounds(10, 40, secondModel)).toEqual({
        minimumMeters: 12,
        maximumMeters: 42,
      });
      const retained = secondModel.retain();
      first.dispose();
      expect(() => offsets.info()).toThrow(/disposed/);
      expect(() => firstModel.info()).toThrow(/disposed/);
      expect(retained.info().minimum).toBe(2);
      secondModel.release();
      while (!job.step(3)) {}
      expect(comparison.info().status).toBe(1);
      const result = job.take();
      job.release();
      expect(result.read().values).toEqual(new Float32Array([12, 22, 32, 42]));
    } finally {
      second.dispose();
      first.dispose();
      factory.release();
    }
    expect(second.core.getElevationMemory().currentBytes).toBe(0);
    expect(second.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s foreign, forged, disposed and busy samples without changing live owners',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const meter = createMeter(() => 0);
    const map = attachHeightGridFactory(factory, undefined, meter);
    const foreign = await createHeightGridFactory({ wasm });
    const foreignScope = attachHeightGridFactory(foreign, undefined, undefined);
    try {
      const raw = decode(map.factory, '2,2\n2,2');
      const other = decode(foreign, '2,2\n2,2');
      const closed = raw.retain();
      closed.release();
      const before = map.core.getElevationMemory().currentBytes;
      for (const bad of [other, { ...raw }, closed]) {
        expect(() =>
          map.factory.createModelFromSamples(bad, geometry)
        ).toThrow();
        expect(map.core.getElevationMemory().currentBytes).toBe(before);
        expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
        expect(raw.info().references).toBe(1);
      }
      const info = map.core.api.gm_elevation_samples_info;
      let nested: unknown;
      const spy = vi
        .spyOn(map.core.api, 'gm_elevation_samples_info')
        .mockImplementation((pointer) => {
          try {
            map.factory.createModelFromSamples(raw, geometry);
          } catch (error) {
            nested = error;
          }
          return info(pointer);
        });
      try {
        expect(raw.info().minimum).toBe(2);
      } finally {
        spy.mockRestore();
      }
      expect(nested).toBeInstanceOf(Error);
      expect((nested as Error).message).toMatch(/busy/);
      expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
      const publicInfo = vi.spyOn(raw, 'info').mockImplementation(() => {
        throw new Error(
          'The public method is not a native ownership authority'
        );
      });
      const model = map.factory.createModelFromSamples(raw, geometry);
      expect(model.info().minimum).toBe(2);
      expect(publicInfo).not.toHaveBeenCalled();
      publicInfo.mockRestore();
    } finally {
      map.dispose();
      factory.release();
      foreignScope.dispose();
      foreign.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
    expect(foreignScope.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts %s halo geometry and missing offsets while rejecting only fixed metadata mismatches',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    try {
      const raw = decode(factory, '2,2\n2,2');
      const halo = factory.createHalo([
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
      while (!halo.step(3)) {}
      const expanded = halo.take();
      halo.release();
      const model = factory.createModelFromSamples(expanded, {
        ...geometry,
        halo: 2,
      });
      expect(model.info()).toMatchObject({
        width: 2,
        height: 2,
        stride: 6,
        rows: 6,
        count: 36,
        validCount: 36,
      });
      const thin = factory.createModelFromSamples(raw, {
        ...geometry,
        bounds: { west: 0, east: Number.MIN_VALUE, north: 1, south: 0 },
      });
      expect(thin.info().minimum).toBe(2);
      const missing = decode(factory, 'e,e\ne,e');
      const empty = factory.createModelFromSamples(missing, geometry);
      expect(empty.info()).toMatchObject({
        validCount: 0,
        minimum: 0,
        maximum: 0,
        status: 1,
      });
      expect(() => factory.normalizationBounds(10, 20, empty)).toThrow(
        RangeError
      );
      const before = map.core.getElevationModelMemory().currentBytes;
      for (const invalid of [
        { ...geometry, width: 3 },
        { ...geometry, halo: 1 as const },
        { ...geometry, bounds: { ...geometry.bounds, east: 170 } },
      ]) {
        expect(() => factory.createModelFromSamples(raw, invalid)).toThrow(
          RangeError
        );
        expect(map.core.getElevationModelMemory().currentBytes).toBe(before);
      }
      expect(raw.info().references).toBe(2);
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((wasm) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].map((after) => ({ wasm, registry, after }))
    )
  )
)(
  'rolls back $wasm model publication when $registry registration fails or closes its scope, after insertion $after',
  async ({ wasm, registry, after }) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, undefined, undefined);
    const weakSet = WeakMap.prototype.set;
    const set = Map.prototype.set;
    try {
      const raw = decode(factory, '2,2\n2,2');
      const sampleBytes = inspection.core.getElevationMemory().currentBytes;
      for (const action of ['throw', 'close'] as const) {
        for (const operation of ['shared', 'take', 'retain'] as const) {
          const map = attachHeightGridFactory(factory, undefined, undefined);
          const existing = map.factory.createModelFromSamples(raw, geometry);
          const candidate =
            operation === 'take' ? builder(map.factory) : undefined;
          const refused = new Error('Model publication refused');
          let intercepted: HeightGridModel | undefined;
          let returned: HeightGridModel | undefined;
          let failure: unknown;
          const interrupt = () => {
            if (action === 'throw') throw refused;
            map.dispose();
          };
          try {
            if (registry === 'alias') {
              WeakMap.prototype.set = new Proxy(weakSet, {
                apply(target, self, args) {
                  const [key, value] = args;
                  if (
                    !intercepted &&
                    typeof key?.retain === 'function' &&
                    typeof value?.retain === 'function'
                  ) {
                    intercepted = key;
                    if (!after) interrupt();
                    const result = Reflect.apply(target, self, args);
                    if (after) interrupt();
                    return result;
                  }
                  return Reflect.apply(target, self, args);
                },
              });
            } else {
              Map.prototype.set = new Proxy(set, {
                apply(target, self, args) {
                  const key = args[0];
                  if (!intercepted && typeof key?.retain === 'function') {
                    intercepted = key;
                    if (!after) interrupt();
                    const result = Reflect.apply(target, self, args);
                    if (after) interrupt();
                    return result;
                  }
                  return Reflect.apply(target, self, args);
                },
              });
            }
            try {
              returned =
                operation === 'shared'
                  ? map.factory.createModelFromSamples(raw, geometry)
                  : operation === 'take'
                    ? candidate!.take()
                    : existing.retain();
            } catch (error) {
              failure = error;
            } finally {
              WeakMap.prototype.set = weakSet;
              Map.prototype.set = set;
            }
            expect(intercepted).toBeDefined();
            expect(returned).toBeUndefined();
            if (action === 'throw') expect(failure).toBe(refused);
            else expect(failure).toBeInstanceOf(Error);
            expect(() => intercepted!.info()).toThrow(/disposed/i);
            candidate?.release();
            expect(inspection.core.getElevationMemory().currentBytes).toBe(
              sampleBytes
            );
            expect(inspection.core.getElevationModelMemory()).toMatchObject({
              models: action === 'throw' ? 1 : 0,
              modelReferences: action === 'throw' ? 1 : 0,
              payloadBytes: 0,
            });
            expect(raw.info()).toMatchObject({
              minimum: 2,
              references: action === 'throw' ? 2 : 1,
            });
            const retry =
              action === 'throw'
                ? map
                : attachHeightGridFactory(factory, undefined, undefined);
            try {
              const accepted = retry.factory.createModelFromSamples(
                raw,
                geometry
              );
              expect(accepted.info().minimum).toBe(2);
              accepted.release();
            } finally {
              if (retry !== map) retry.dispose();
            }
          } finally {
            WeakMap.prototype.set = weakSet;
            Map.prototype.set = set;
            returned?.release();
            candidate?.release();
            map.dispose();
          }
          expect(raw.info().references).toBe(1);
        }
      }
    } finally {
      WeakMap.prototype.set = weakSet;
      Map.prototype.set = set;
      inspection.dispose();
      factory.release();
    }
    expect(inspection.core.getElevationMemory().currentBytes).toBe(0);
    expect(inspection.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s shared-model admission if metadata or public registration closes the root',
  async (wasm) => {
    for (const stage of ['metadata', 'alias', 'scope'] as const) {
      const factory = await createHeightGridFactory({ wasm });
      const map = attachHeightGridFactory(factory, undefined, undefined);
      const raw = decode(map.factory, '2,2\n2,2');
      const existing = map.factory.createModelFromSamples(raw, geometry);
      const before = map.core.getElevationModelMemory().currentBytes;
      const weakSet = WeakMap.prototype.set;
      const set = Map.prototype.set;
      let hit = false;
      let returned: HeightGridModel | undefined;
      let failure: unknown;
      const input =
        stage === 'metadata'
          ? {
              ...geometry,
              get bounds() {
                hit = true;
                factory.release();
                return geometry.bounds;
              },
            }
          : geometry;
      try {
        if (stage === 'alias') {
          WeakMap.prototype.set = new Proxy(weakSet, {
            apply(target, self, args) {
              const result = Reflect.apply(target, self, args);
              if (
                !hit &&
                typeof args[0]?.retain === 'function' &&
                typeof args[1]?.retain === 'function'
              ) {
                hit = true;
                factory.release();
              }
              return result;
            },
          });
        } else if (stage === 'scope') {
          Map.prototype.set = new Proxy(set, {
            apply(target, self, args) {
              const result = Reflect.apply(target, self, args);
              if (!hit && typeof args[0]?.retain === 'function') {
                hit = true;
                factory.release();
              }
              return result;
            },
          });
        }
        try {
          returned = map.factory.createModelFromSamples(raw, input);
        } catch (error) {
          failure = error;
        } finally {
          WeakMap.prototype.set = weakSet;
          Map.prototype.set = set;
        }
        expect(hit).toBe(true);
        expect(returned).toBeUndefined();
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toMatch(/closed/);
        expect(map.core.getElevationModelMemory().currentBytes).toBe(before);
        expect(raw.info().references).toBe(2);
        expect(existing.info().minimum).toBe(2);
        const retained = existing.retain();
        expect(retained.info().minimum).toBe(2);
        retained.release();
      } finally {
        WeakMap.prototype.set = weakSet;
        Map.prototype.set = set;
        returned?.release();
        map.dispose();
        factory.release();
      }
      expect(map.core.getElevationMemory().currentBytes).toBe(0);
      expect(map.core.getElevationModelMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'attributes %s shared admission to the destination meter without payload copies or duplicate ownership',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const firstMeter = createMeter(() => 0);
    const secondMeter = createMeter(() => 0);
    const first = attachHeightGridFactory(factory, undefined, firstMeter);
    const second = attachHeightGridFactory(factory, undefined, secondMeter);
    try {
      const raw = decode(factory, '2,2\n2,2');
      const sampleRead = vi.spyOn(raw, 'read');
      const before = first.core.getElevationMemory();
      for (const enabled of [false, true]) {
        firstMeter.enabled = enabled;
        secondMeter.enabled = enabled;
        first.core.setElevationObservation(enabled);
        first.core.setElevationModelObservation(enabled);
        const work = first.core.getElevationModelStatistics();
        const outer = firstMeter.measureInput(() =>
          secondMeter.measureInput(() =>
            second.factory.createModelFromSamples(raw, geometry)
          )
        );
        const model = outer.value.value;
        expect(model.info()).toMatchObject({
          count: 4,
          minimum: 2,
          maximum: 2,
        });
        expect(first.core.getElevationMemory()).toMatchObject({
          sampleBlocks: before.sampleBlocks,
          sampleBytes: before.sampleBytes,
          currentBytes: before.currentBytes,
          sampleReferences: 2,
        });
        expect(first.core.getElevationModelMemory()).toMatchObject({
          models: 1,
          payloadBytes: 0,
        });
        if (enabled) {
          expect(outer.measurement!.operations).toEqual({});
          expect(
            outer.value.measurement!.operations.gm_elevation_model_from_samples
              .calls
          ).toBe(1);
          expect(outer.value.measurement!.work).toEqual({});
          expect(first.core.getElevationModelStatistics()).toMatchObject({
            validatedSamples: work.validatedSamples,
            completedModels: work.completedModels + 1,
          });
        } else {
          expect(outer.measurement).toBeUndefined();
          expect(outer.value.measurement).toBeUndefined();
          expect(first.core.getElevationModelStatistics()).toEqual(work);
        }
        expect(sampleRead).not.toHaveBeenCalled();
        const read = secondMeter.measureInput(() => model.read());
        expect(read.value.values).toEqual(new Float32Array(4).fill(2));
        if (enabled)
          expect(read.measurement!.work).toEqual({
            elevationModelReadBytes: 20,
          });
        model.release();
        expect(raw.info().references).toBe(1);
        expect(first.core.getElevationModelMemory().currentBytes).toBe(0);
      }
    } finally {
      second.dispose();
      first.dispose();
      factory.release();
    }
    expect(first.core.getElevationMemory().currentBytes).toBe(0);
    expect(first.core.getElevationModelMemory().currentBytes).toBe(0);
  }
);
