// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
} from '../src/elevation-decoding.ts';
import { createLegacyElevationNormalizer } from './elevation-datum-legacy-fixture.ts';
import type { LegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const base: LegacyElevationGrid = {
  unit: 'meters',
  verticalReference: 'source',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
  values: new Float32Array([100, 100, 100, 100, -5, 0]),
  validity: new Uint8Array([1, 1, 1, 1, 1, 0]),
};
const correction: LegacyElevationGrid = {
  ...base,
  verticalReference: 'target',
  width: 2,
  values: new Float32Array([20, 40, 10, 30]),
  validity: new Uint8Array(4).fill(1),
};

const rawSamples = (core: CoordinateCore, grid: LegacyElevationGrid) => {
  const stride = grid.width + grid.halo * 2,
    rows = grid.height + grid.halo * 2;
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    const cells: string[] = [];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x,
        value = grid.values[i];
      cells.push(
        !grid.validity[i] ? 'e' : Object.is(value, -0) ? '-0' : String(value)
      );
    }
    lines.push(cells.join(','));
  }
  const bytes = new TextEncoder().encode(lines.join('\n'));
  const decoder = createElevationTxt(core, stride, rows, bytes.length);
  try {
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    return decoder.take();
  } finally {
    decoder.dispose();
  }
};

const modelOwner = (core: CoordinateCore, grid: LegacyElevationGrid) => {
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
    expect(model).toBeGreaterThan(0);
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
    let status = 0;
    while (!status) status = api.gm_elevation_model_step(model, 11);
    expect(status).toBe(1);
    return model;
  } catch (error) {
    api.gm_elevation_model_release(model);
    throw error;
  } finally {
    api.free(bounds);
  }
};

const compare = (
  core: CoordinateCore,
  raw: LegacyElevationGrid,
  modelGrid: LegacyElevationGrid,
  minimum: number,
  maximum: number,
  budget: number
) => {
  const input = {
    verticalReference: 'source',
    minimumMeters: minimum,
    maximumMeters: maximum,
    interpretation: { mode: 'grid' as const, modelId: 'model' },
  };
  let normalizer:
    ReturnType<typeof createLegacyElevationNormalizer> | undefined;
  let expected: LegacyElevationGrid | undefined;
  let expectedStatus = 1;
  try {
    normalizer = createLegacyElevationNormalizer(input, 'target', {
      id: 'model',
      revision: '1',
      fromReference: 'source',
      toReference: 'target',
      grid: modelGrid,
    });
    expected = normalizer.normalize(raw);
  } catch (error) {
    expect(error).toBeInstanceOf(RangeError);
    const message = String(error);
    expectedStatus = /No vertical correction covers/.test(message)
      ? -5
      : /required vertical correction/.test(message)
        ? -6
        : /declared source height/.test(message)
          ? -7
          : -1;
  }
  const api = core.api,
    samples = rawSamples(core, raw),
    model = modelOwner(core, modelGrid);
  const bounds = core.allocate(32);
  let job = 0,
    result = 0,
    modelLive = true;
  try {
    core
      .doubles(bounds, 4)
      .set([
        raw.bounds.west,
        raw.bounds.north,
        raw.bounds.east,
        raw.bounds.south,
      ]);
    job = api.gm_elevation_normalize_grid_create(
      elevationSamplesPointer(core, samples),
      raw.width,
      raw.height,
      Number(raw.tilingScheme === 'equirectangular'),
      Number(raw.sampleLocation === 'cell-centers'),
      raw.halo,
      bounds,
      minimum,
      maximum,
      model
    );
    if (!normalizer) {
      expect(job).toBe(0);
      return { status: 0, values: [] };
    }
    expect(job).toBeGreaterThan(0);
    const info = [...core.doubles(api.gm_elevation_normalize_info(job), 10)];
    expect(info[8]).toBe(normalizer.minimumMeters);
    expect(info[9]).toBe(normalizer.maximumMeters);
    expect(samples.info().references).toBe(2);
    expect(core.doubles(api.gm_elevation_model_info(model), 19)[17]).toBe(2);
    // Job retention protects both inputs across caller disposal and heap growth.
    samples.dispose();
    api.gm_elevation_model_release(model);
    modelLive = false;
    core.memory.grow(1);
    expect(api.gm_elevation_normalize_step(job, 0)).toBe(-4);
    expect([...core.doubles(api.gm_elevation_normalize_info(job), 10)]).toEqual(
      info
    );
    let status = 0,
      processed = 0;
    while (!status) {
      status = api.gm_elevation_normalize_step(job, budget);
      const progress = core.doubles(api.gm_elevation_normalize_info(job), 10);
      expect(progress[3] + progress[4] - processed).toBeLessThanOrEqual(budget);
      expect(progress[3] + progress[4] - processed).toBeGreaterThan(0);
      expect(progress[3] - progress[4]).toBeGreaterThanOrEqual(0);
      expect(progress[3] - progress[4]).toBeLessThanOrEqual(1);
      processed = progress[3] + progress[4];
      if (!status) expect(api.gm_elevation_normalize_take(job)).toBe(0);
    }
    const label = [
      raw.tilingScheme,
      raw.sampleLocation,
      raw.halo,
      modelGrid.tilingScheme,
      modelGrid.sampleLocation,
      modelGrid.halo,
    ].join('/');
    expect(status, label).toBe(expectedStatus);
    expect(api.gm_elevation_normalize_step(job, 1)).toBe(status);
    result = api.gm_elevation_normalize_take(job);
    if (!expected) {
      expect(result).toBe(0);
      return { status, values: [] };
    }
    expect(result).toBeGreaterThan(0);
    const actual = [
      ...new Float32Array(
        core.memory.buffer,
        api.gm_elevation_samples_values(result),
        raw.values.length
      ),
    ];
    expect(actual, label).toEqual([...expected.values]);
    expect([
      ...new Uint8Array(
        core.memory.buffer,
        api.gm_elevation_samples_mask(result),
        raw.values.length
      ),
    ]).toEqual([...expected.validity]);
    expect(core.doubles(api.gm_elevation_normalize_info(job), 10)[7]).toBe(0);
    expect(api.gm_elevation_normalize_take(job)).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
    return { status, values: actual };
  } finally {
    api.gm_elevation_samples_release(result);
    api.gm_elevation_normalize_destroy(job);
    samples.dispose();
    if (modelLive) api.gm_elevation_model_release(model);
    api.free(bounds);
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
};

it.each(['scalar', 'simd'] as const)(
  '%s grid normalization matches the existing dateline and missing-sample results',
  async (variant) => {
    const core = await createCore(variant);
    const wrapped = {
      ...base,
      width: 2,
      height: 1,
      sampleLocation: 'cell-centers' as const,
      bounds: { west: -180, north: 1, east: -170, south: -1 },
      values: new Float32Array([1, 1]),
      validity: new Uint8Array([1, 1]),
    };
    expect(
      compare(
        core,
        wrapped,
        {
          ...correction,
          bounds: { west: 170, north: 1, east: 190, south: -1 },
          values: new Float32Array([10, 30, 10, 30]),
        },
        1,
        1,
        1
      )
    ).toEqual({ status: 1, values: [23.5, 28.5] });
    for (const budget of [1, 3, 5, 100]) {
      expect(compare(core, base, correction, -10, 100, budget)).toEqual({
        status: 1,
        values: [120, 130, 140, 110, 15, 0],
      });
      expect(
        compare(
          core,
          base,
          { ...correction, validity: new Uint8Array([1, 0, 1, 1]) },
          -10,
          100,
          budget
        ).status
      ).toBe(-6);
      expect(
        compare(
          core,
          { ...base, bounds: { west: 150, north: 10, east: 170, south: 0 } },
          correction,
          -10,
          100,
          budget
        ).status
      ).toBe(-5);
      expect(compare(core, base, correction, -4, 100, budget).status).toBe(-7);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s preserves projection, sample-location and halo arithmetic against the JS oracle',
  async (variant) => {
    const core = await createCore(variant);
    let cases = 0;
    for (const rawScheme of ['equirectangular', 'web-mercator'] as const)
      for (const modelScheme of ['equirectangular', 'web-mercator'] as const)
        for (const rawLocation of ['nodes', 'cell-centers'] as const)
          for (const modelLocation of ['nodes', 'cell-centers'] as const)
            for (const rawHalo of [0, 1] as const)
              for (const modelHalo of [0, 1] as const) {
                const rawCount = (3 + 2 * rawHalo) ** 2,
                  modelCount = (3 + 2 * modelHalo) ** 2;
                const values = Float32Array.from(
                  { length: rawCount },
                  (_, i) => (i % 7 === 0 ? 0 : i * 3 - 11)
                );
                const validity = Uint8Array.from({ length: rawCount }, (_, i) =>
                  Number(i % 7 !== 0)
                );
                const raw: LegacyElevationGrid = {
                  ...base,
                  width: 3,
                  height: 3,
                  halo: rawHalo,
                  tilingScheme: rawScheme,
                  sampleLocation: rawLocation,
                  values,
                  validity,
                  bounds: { west: 176, north: 4, east: 184, south: -4 },
                };
                const model: LegacyElevationGrid = {
                  ...correction,
                  width: 3,
                  height: 3,
                  halo: modelHalo,
                  tilingScheme: modelScheme,
                  sampleLocation: modelLocation,
                  values: Float32Array.from({ length: modelCount }, (_, i) =>
                    Math.fround(Math.sin(i * 1.7) * 19 + 7.125)
                  ),
                  validity: new Uint8Array(modelCount).fill(1),
                  bounds: { west: 170, north: 12, east: 190, south: -12 },
                };
                expect(
                  compare(core, raw, model, -20, 100, cases % 2 ? 1 : 7).status
                ).toBe(1);
                cases++;
              }
    expect(cases).toBe(64);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s preserves zero-weight, NaN-axis and Mercator endpoint behavior',
  async (variant) => {
    const core = await createCore(variant);
    const raw: LegacyElevationGrid = {
      ...base,
      width: 1,
      height: 1,
      sampleLocation: 'cell-centers',
      values: new Float32Array([1]),
      validity: new Uint8Array([1]),
      bounds: { west: 0, north: 1e-322, east: 1, south: 0 },
    };
    const thin = {
      ...correction,
      tilingScheme: 'web-mercator' as const,
      bounds: raw.bounds,
      values: new Float32Array(4).fill(10),
    };
    expect(compare(core, raw, thin, 1, 1, 1)).toEqual({
      status: 1,
      values: [1],
    });
    const maximum = 85.0511287798066;
    const north = { west: 0, north: maximum, east: 1, south: 0 };
    const poleRaw = {
      ...base,
      width: 2,
      tilingScheme: 'web-mercator' as const,
      bounds: north,
      values: new Float32Array(4).fill(1),
      validity: new Uint8Array(4).fill(1),
    };
    expect(
      compare(core, poleRaw, { ...thin, bounds: north }, 1, 1, 3).status
    ).toBe(-5);
    const edgeRaw = {
      ...base,
      width: 2,
      values: new Float32Array([1, 0, 0, 0]),
      validity: new Uint8Array([1, 0, 0, 0]),
    };
    expect(
      compare(
        core,
        edgeRaw,
        { ...correction, validity: new Uint8Array([1, 0, 0, 0]) },
        1,
        1,
        1
      )
    ).toEqual({ status: 1, values: [21, 0, 0, 0] });
    const tinyShift = {
      ...edgeRaw,
      bounds: { ...edgeRaw.bounds, west: 170 + Number.EPSILON * 128 },
    };
    expect(
      compare(
        core,
        tinyShift,
        { ...correction, validity: new Uint8Array([1, 0, 0, 0]) },
        1,
        1,
        3
      ).status
    ).toBe(-6);
    expect(
      compare(
        core,
        { ...base, values: new Float32Array(6), validity: new Uint8Array(6) },
        { ...correction, bounds: { west: 0, north: 10, east: 1, south: 0 } },
        0,
        0,
        1
      )
    ).toEqual({ status: 1, values: [0, 0, 0, 0, 0, 0] });
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s checks corrected rounding and drawing limits after signed offsets',
  async (variant) => {
    const core = await createCore(variant);
    const raw = {
      ...base,
      values: new Float32Array(6).fill(10000000),
      validity: new Uint8Array(6).fill(1),
    };
    const offset = {
      ...correction,
      values: new Float32Array(4).fill(-10000000),
    };
    expect(compare(core, raw, offset, 10000000, 10000000, 3)).toEqual({
      status: 1,
      values: [0, 0, 0, 0, 0, 0],
    });
    for (const value of [0, -0]) {
      expect(
        compare(
          core,
          { ...raw, values: new Float32Array(6).fill(value) },
          { ...offset, values: new Float32Array(4).fill(-0) },
          -0,
          0,
          1
        )
      ).toEqual({ status: 1, values: [0, 0, 0, 0, 0, 0] });
    }
    const high = { ...raw, values: new Float32Array(6).fill(16777216) };
    expect(
      compare(
        core,
        high,
        { ...offset, values: new Float32Array(4).fill(0.02) },
        16777216,
        16777216,
        5
      ).status
    ).toBe(-1);
    expect(
      compare(
        core,
        raw,
        { ...offset, validity: new Uint8Array(4) },
        10000000,
        10000000,
        1
      ).status
    ).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s cancels grid normalization with a pending sample and released input owners',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    for (const stop of [0, 1, 2, 3, 11, 12]) {
      const samples = rawSamples(core, base),
        model = modelOwner(core, correction);
      const bounds = core.allocate(32);
      let job = 0,
        modelLive = true;
      try {
        core.doubles(bounds, 4).set([170, 10, 190, 0]);
        job = api.gm_elevation_normalize_grid_create(
          elevationSamplesPointer(core, samples),
          3,
          2,
          1,
          0,
          0,
          bounds,
          -10,
          100,
          model
        );
        expect(job).toBeGreaterThan(0);
        samples.dispose();
        api.gm_elevation_model_release(model);
        modelLive = false;
        if (stop)
          expect(api.gm_elevation_normalize_step(job, stop)).toBe(
            stop === 12 ? 1 : 0
          );
        const progress = core.doubles(api.gm_elevation_normalize_info(job), 10);
        expect(progress[3] + progress[4]).toBe(stop);
        if (stop % 2) expect(progress[3] - progress[4]).toBe(1);
        if (stop < 12) expect(api.gm_elevation_normalize_take(job)).toBe(0);
      } finally {
        api.gm_elevation_normalize_destroy(job);
        samples.dispose();
        if (modelLive) api.gm_elevation_model_release(model);
        api.free(bounds);
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getElevationModelMemory().currentBytes).toBe(0);
    }
  }
);
