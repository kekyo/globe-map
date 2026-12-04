// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointHeightCorrectionGrid } from '../src/height-context-types.ts';

const source: PointHeightCorrectionGrid = {
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: -0, north: 20, east: 2, south: 0 },
  values: new Float32Array([NaN, -0, 0, Infinity, 10, -10]),
  validity: new Uint8Array([0, 1, 0, 0, 1, 1]),
};

const input = (
  core: CoordinateCore,
  grid: PointHeightCorrectionGrid
): number => {
  const api = core.api,
    bounds = core.allocate(32);
  let model = 0;
  try {
    core
      .doubles(bounds, 4)
      .set([
        grid.bounds.west,
        grid.bounds.north,
        grid.bounds.east,
        grid.bounds.south,
      ]);
    model = api.gm_elevation_model_create(
      grid.width,
      grid.height,
      Number(grid.tilingScheme === 'equirectangular'),
      Number(grid.sampleLocation === 'cell-centers'),
      grid.halo,
      bounds
    );
    if (!model) throw new Error('Model allocation failed.');
    new Float32Array(
      core.memory.buffer,
      api.gm_elevation_model_input_values(model),
      grid.values.length
    ).set(grid.values);
    new Uint8Array(
      core.memory.buffer,
      api.gm_elevation_model_input_mask(model),
      grid.validity.length
    ).set(grid.validity);
    return model;
  } catch (error) {
    if (model) api.gm_elevation_model_release(model);
    throw error;
  } finally {
    api.free(bounds);
  }
};

const finish = (
  core: CoordinateCore,
  model: number,
  budget: number
): number => {
  let status = 0,
    previous = 0;
  while (!status) {
    status = core.api.gm_elevation_model_step(model, budget);
    const info = core.doubles(core.api.gm_elevation_model_info(model), 19);
    expect(info[12] - previous).toBeLessThanOrEqual(budget);
    expect(info[12] - previous).toBeGreaterThan(0);
    previous = info[12];
  }
  return status;
};

it.each(['scalar', 'simd'] as const)(
  '%s preserves correction payload bits and bounded validation ownership',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const words = new Uint32Array([
      0x7fc01234, 0x80000000, 0, 0xff800000, 0x4b189680, 0xcb189680,
    ]);
    const grid = { ...source, values: new Float32Array(words.buffer) };
    const model = input(core, grid);
    let references = 1;
    try {
      expect(api.gm_elevation_model_values(model)).toBe(0);
      expect(api.gm_elevation_model_mask(model)).toBe(0);
      expect(api.gm_elevation_model_retain(model)).toBe(0);
      const initial = [...core.doubles(api.gm_elevation_model_info(model), 19)];
      expect(api.gm_elevation_model_step(model, 0)).toBe(-4);
      expect([...core.doubles(api.gm_elevation_model_info(model), 19)]).toEqual(
        initial
      );
      expect(api.gm_elevation_model_input_values(model)).toBeGreaterThan(0);
      expect(api.gm_elevation_model_step(model, 1)).toBe(0);
      expect(api.gm_elevation_model_input_values(model)).toBe(0);
      expect(api.gm_elevation_model_input_mask(model)).toBe(0);
      for (let i = 0; i < 5; i++)
        expect(api.gm_elevation_model_step(model, 1)).toBe(i === 4 ? 1 : 0);
      expect([...core.doubles(api.gm_elevation_model_info(model), 19)]).toEqual(
        [
          3, 2, 3, 2, 6, 1, 0, 0, -0, 20, 2, 0, 6, 3, -10000000, 10000000, 1, 1,
          30,
        ]
      );
      expect([
        ...new Uint32Array(
          core.memory.buffer,
          api.gm_elevation_model_values(model),
          6
        ),
      ]).toEqual([...words]);
      expect([
        ...new Uint8Array(
          core.memory.buffer,
          api.gm_elevation_model_mask(model),
          6
        ),
      ]).toEqual([...grid.validity]);
      expect(api.gm_elevation_model_step(model, 1)).toBe(1);
      expect(api.gm_elevation_model_retain(model)).toBe(1);
      references++;
      expect(core.doubles(api.gm_elevation_model_info(model), 19)[17]).toBe(2);
      core.memory.grow(1);
      api.gm_elevation_model_release(model);
      references--;
      expect([
        ...new Uint32Array(
          core.memory.buffer,
          api.gm_elevation_model_values(model),
          6
        ),
      ]).toEqual([...words]);
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getElevationModelMemory()).toMatchObject({
        models: 1,
        modelReferences: 1,
        comparisons: 0,
        payloadBytes: 30,
      });
    } finally {
      while (references--) api.gm_elevation_model_release(model);
    }
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s model comparison agrees with the existing same-revision JS acceptance',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const baseline = input(core, source);
    expect(finish(core, baseline, 2)).toBe(1);
    const variants: PointHeightCorrectionGrid[] = [
      {
        ...source,
        values: source.values.slice(),
        validity: source.validity.slice(),
      },
      { ...source, bounds: { ...source.bounds, west: 0 } },
      { ...source, bounds: { ...source.bounds, east: 3 } },
      { ...source, tilingScheme: 'web-mercator' },
      { ...source, sampleLocation: 'cell-centers' },
      { ...source, width: 2, height: 3 },
    ];
    for (const bits of [0x7fc01234, 0xffc00001, 0x7f800001]) {
      const values = source.values.slice();
      new Uint32Array(values.buffer)[0] = bits;
      variants.push({ ...source, values });
    }
    for (const [index, value] of [
      [0, 0],
      [1, 0],
      [2, -0],
      [3, -Infinity],
      [4, 11],
    ]) {
      const values = source.values.slice();
      values[index] = value;
      variants.push({ ...source, values });
    }
    variants.push({ ...source, validity: new Uint8Array([0, 1, 1, 0, 1, 1]) });
    const model = (grid: PointHeightCorrectionGrid) => ({
      id: 'geoid',
      revision: '1',
      fromReference: 'source',
      toReference: 'sphere',
      mode: 'grid' as const,
      grid,
    });
    try {
      for (const candidate of variants) {
        const context = createPointHeightContext(core, 'sphere');
        let native = 0,
          comparison = 0;
        try {
          context.setCorrections([model(source)]);
          let equal = true;
          try {
            context.setCorrections([model(candidate)]);
          } catch (error) {
            expect(String(error)).toMatch(/revision/);
            equal = false;
          }
          native = input(core, candidate);
          expect(finish(core, native, 3)).toBe(1);
          comparison = api.gm_elevation_model_compare_create(baseline, native);
          expect(comparison).toBeGreaterThan(0);
          const initial = [
            ...core.doubles(api.gm_elevation_model_compare_info(comparison), 3),
          ];
          expect(api.gm_elevation_model_compare_step(comparison, 0)).toBe(-4);
          expect([
            ...core.doubles(api.gm_elevation_model_compare_info(comparison), 3),
          ]).toEqual(initial);
          let status = 0,
            previous = 0;
          do {
            status = api.gm_elevation_model_compare_step(comparison, 2);
            const info = core.doubles(
              api.gm_elevation_model_compare_info(comparison),
              3
            );
            expect(info[1] - previous).toBeLessThanOrEqual(2);
            if (!status) expect(info[1] - previous).toBeGreaterThan(0);
            previous = info[1];
          } while (!status);
          expect(status).toBe(equal ? 1 : 2);
          expect(api.gm_elevation_model_compare_step(comparison, 100)).toBe(
            status
          );
          api.gm_elevation_model_release(native);
          native = 0;
          expect(api.gm_elevation_model_compare_step(comparison, 1)).toBe(
            status
          );
        } finally {
          api.gm_elevation_model_compare_destroy(comparison);
          api.gm_elevation_model_release(native);
          context.dispose();
        }
      }
    } finally {
      api.gm_elevation_model_release(baseline);
    }
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s rejects invalid valid cells and releases partial model and comparison jobs',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    for (const value of [NaN, Infinity, -Infinity]) {
      const model = input(core, {
        ...source,
        values: new Float32Array(6).fill(value),
        validity: new Uint8Array(6).fill(1),
      });
      try {
        expect(finish(core, model, 2)).toBe(-1);
        expect(api.gm_elevation_model_step(model, 1)).toBe(-1);
        expect(api.gm_elevation_model_retain(model)).toBe(0);
        expect(api.gm_elevation_model_values(model)).toBe(0);
        expect(api.gm_elevation_model_compare_create(model, model)).toBe(0);
      } finally {
        api.gm_elevation_model_release(model);
      }
      expect(core.getElevationModelMemory().currentBytes).toBe(0);
    }
    for (const stop of [0, 1, 5, 6]) {
      const model = input(core, source);
      if (stop)
        expect(api.gm_elevation_model_step(model, stop)).toBe(
          stop === 6 ? 1 : 0
        );
      api.gm_elevation_model_release(model);
      expect(core.getElevationModelMemory().currentBytes).toBe(0);
    }
    const a = input(core, source),
      b = input(core, source);
    expect(finish(core, a, 6)).toBe(1);
    expect(finish(core, b, 6)).toBe(1);
    const comparison = api.gm_elevation_model_compare_create(a, b);
    expect(comparison).toBeGreaterThan(0);
    expect(api.gm_elevation_model_compare_step(comparison, 1)).toBe(0);
    api.gm_elevation_model_release(a);
    api.gm_elevation_model_release(b);
    expect(core.getElevationModelMemory()).toMatchObject({
      models: 2,
      modelReferences: 2,
      comparisons: 1,
    });
    api.gm_elevation_model_compare_destroy(comparison);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s admits all-missing models and thin geographic intervals without terrain constraints',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    for (const bounds of [
      { west: 0, north: 1, east: Number.MIN_VALUE, south: 0 },
      { west: 170, north: 10, east: 190, south: 10 - Number.EPSILON * 8 },
    ]) {
      const model = input(core, {
        ...source,
        bounds,
        tilingScheme: 'web-mercator',
        validity: new Uint8Array(6),
      });
      try {
        expect(finish(core, model, 2)).toBe(1);
        expect(
          [...core.doubles(api.gm_elevation_model_info(model), 19)].slice(
            13,
            16
          )
        ).toEqual([0, 0, 0]);
        expect([
          ...new Float32Array(
            core.memory.buffer,
            api.gm_elevation_model_values(model),
            6
          ),
        ]).toEqual([...source.values]);
      } finally {
        api.gm_elevation_model_release(model);
      }
    }
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s tracks model work and physical ownership without metering getters',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter),
      api = core.api;
    const model = input(core, source);
    expect(finish(core, model, 6)).toBe(1);
    expect(
      Object.values(core.getElevationModelStatistics()).every((x) => x === 0)
    ).toBe(true);
    const held = core.getElevationModelMemory();
    expect(held.currentBytes).toBe(held.payloadBytes + held.ownerBytes);
    expect(held.peakBytes).toBe(0);
    core.setElevationModelObservation(true);
    expect(core.getElevationModelMemory().peakBytes).toBe(held.currentBytes);
    const second = input(core, source);
    expect(finish(core, second, 2)).toBe(1);
    const comparison = api.gm_elevation_model_compare_create(model, second);
    expect(api.gm_elevation_model_compare_step(comparison, 6)).toBe(1);
    expect(core.getElevationModelStatistics()).toMatchObject({
      validatedSamples: 6,
      comparedSamples: 6,
      completedModels: 1,
      allocations: 4,
      retains: 2,
    });
    const peak = core.getElevationModelMemory().peakBytes;
    api.gm_elevation_model_compare_destroy(comparison);
    api.gm_elevation_model_release(second);
    expect(core.getElevationModelMemory().currentBytes).toBe(held.currentBytes);
    expect(core.getElevationModelMemory().peakBytes).toBe(peak);
    core.resetElevationModelPeaks();
    expect(core.getElevationModelMemory().peakBytes).toBe(held.currentBytes);
    const before = core.getElevationModelStatistics();
    const frame = meter.measureInput(() => {
      core.getElevationModelMemory();
      core.getElevationModelStatistics();
      core.resetElevationModelPeaks();
      core.setElevationModelObservation(false);
    });
    expect(frame.measurement).toMatchObject({ wasmCalls: 0 });
    expect(core.getElevationModelStatistics()).toEqual(before);
    api.gm_elevation_model_release(model);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s owns a maximum halo-two model once across retained comparisons',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    core.setElevationModelObservation(true);
    const count = 1028 * 1028;
    const values = new Float32Array(count),
      validity = new Uint8Array(count);
    new Uint32Array(values.buffer)[123] = 0x7fc01234;
    values[count - 1] = -0;
    const model = input(core, {
      ...source,
      width: 1024,
      height: 1024,
      halo: 2,
      values,
      validity,
    });
    let retained = true,
      comparison = 0;
    try {
      expect(finish(core, model, 16384)).toBe(1);
      expect(core.doubles(api.gm_elevation_model_info(model), 19)[4]).toBe(
        count
      );
      expect(core.getElevationModelStatistics().validatedSamples).toBe(count);
      comparison = api.gm_elevation_model_compare_create(model, model);
      expect(comparison).toBeGreaterThan(0);
      api.gm_elevation_model_release(model);
      retained = false;
      expect(core.getElevationModelMemory()).toMatchObject({
        models: 1,
        modelReferences: 2,
        comparisons: 1,
        payloadBytes: count * 5,
      });
      expect(api.gm_elevation_model_compare_step(comparison, 1)).toBe(1);
      expect(core.getElevationModelStatistics().comparedSamples).toBe(0);
      expect(
        core.doubles(api.gm_elevation_model_compare_info(comparison), 3)[1]
      ).toBe(0);
      const bits = new Uint32Array(
        core.memory.buffer,
        api.gm_elevation_model_values(model),
        count
      );
      expect(bits[123]).toBe(0x7fc01234);
      expect(bits[count - 1]).toBe(0x80000000);
    } finally {
      api.gm_elevation_model_compare_destroy(comparison);
      if (retained) api.gm_elevation_model_release(model);
    }
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);
