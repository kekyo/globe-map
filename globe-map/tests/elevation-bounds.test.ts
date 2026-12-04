// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import {
  createElevationModel,
  getElevationNormalizationBounds,
} from '../src/elevation-processing.ts';
import { createLegacyElevationNormalizer } from './elevation-datum-legacy-fixture.ts';

const geometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  halo: 0 as const,
  bounds: { west: 170, east: 190, north: 10, south: 0 },
};

it.each(['scalar', 'simd'] as const)(
  'matches existing %s pre-decode bounds without raw samples',
  async (variant) => {
    const core = await createCore(variant);
    core.setElevationObservation(true);
    core.setElevationModelObservation(true);
    const max = Math.fround(3.4028234663852886e38);
    for (const [minimum, maximum, offsets] of [
      [-0, -0, null],
      [0.1, 0.3, null],
      [-6378136.75, 100, null],
      [1, max, null],
      [1, max + 2 ** 102, null],
      [1, max + 2 ** 103, null],
      [-0, -0, [-0, -0, -0, -0]],
      [-10000000, -10000000, [10000000, 10000000, 10000000, 10000000]],
      [0.1, 20, [-0.1, 0.2, 0.3, -0]],
      [-6378130, 0, [-10, -10, -10, -10]],
    ] as const) {
      const input = {
        verticalReference: 'target',
        minimumMeters: minimum,
        maximumMeters: maximum,
        interpretation: offsets
          ? { mode: 'grid' as const, modelId: 'model' }
          : { mode: 'direct' as const },
      };
      const values = offsets ? new Float32Array(offsets) : undefined;
      const validity = new Uint8Array(4).fill(1);
      const builder = values ? createElevationModel(core, geometry) : undefined;
      let model: ReturnType<NonNullable<typeof builder>['take']> | null = null;
      try {
        if (builder && values) {
          builder.write(values, validity);
          expect(builder.step(4)).toBe(true);
          model = builder.take();
        }
        let expected:
          ReturnType<typeof createLegacyElevationNormalizer> | undefined;
        try {
          expected = createLegacyElevationNormalizer(
            input,
            'target',
            values
              ? {
                  id: 'model',
                  revision: '1',
                  fromReference: 'target',
                  toReference: 'target',
                  grid: {
                    ...geometry,
                    unit: 'meters',
                    verticalReference: 'target',
                    values,
                    validity,
                  },
                }
              : undefined
          );
        } catch (error) {
          expect(error).toBeInstanceOf(RangeError);
        }
        const before = core.getElevationModelMemory();
        const modelWork = core.getElevationModelStatistics();
        const elevationWork = core.getElevationStatistics();
        if (expected) {
          const actual = getElevationNormalizationBounds(
            core,
            minimum,
            maximum,
            model
          );
          expect(actual.minimumMeters).toBe(expected.minimumMeters);
          expect(actual.maximumMeters).toBe(expected.maximumMeters);
          getElevationNormalizationBounds(core, 0, 1, null);
          expect(actual.minimumMeters).toBe(expected.minimumMeters);
          expect(actual.maximumMeters).toBe(expected.maximumMeters);
        } else
          expect(() =>
            getElevationNormalizationBounds(core, minimum, maximum, model)
          ).toThrow(RangeError);
        expect(core.getElevationModelMemory()).toEqual(before);
        expect(core.getElevationModelStatistics()).toEqual(modelWork);
        expect(core.getElevationStatistics()).toEqual(elevationWork);
      } finally {
        model?.dispose();
        builder?.dispose();
      }
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'guards %s model ownership during a no-allocation bounds query',
  async (variant) => {
    const base = await createCore(variant);
    const core = { ...base, api: { ...base.api } };
    const builder = createElevationModel(core, geometry);
    builder.write(new Float32Array(4).fill(10), new Uint8Array(4).fill(1));
    builder.step(4);
    const model = builder.take();
    builder.dispose();
    const facade = createCoreFacade(base, undefined);
    const other = await createCore(variant);
    try {
      expect(getElevationNormalizationBounds(facade, 0, 1, model)).toEqual({
        minimumMeters: 10,
        maximumMeters: 11,
      });
      expect(() => getElevationNormalizationBounds(other, 0, 1, model)).toThrow(
        /heap/i
      );
      expect(() =>
        getElevationNormalizationBounds(core, 0, 1, { ...model })
      ).toThrow(/model|owner/i);
      for (const bounds of [
        [NaN, 1],
        [0, Infinity],
        [2, 1],
      ])
        expect(() =>
          getElevationNormalizationBounds(core, bounds[0], bounds[1], model)
        ).toThrow(RangeError);
      const query = core.api.gm_elevation_normalize_bounds;
      const spy = vi
        .spyOn(core.api, 'gm_elevation_normalize_bounds')
        .mockImplementation((minimum, maximum, pointer) => {
          model.dispose();
          expect(core.getElevationModelMemory().modelReferences).toBe(1);
          return query(minimum, maximum, pointer);
        });
      try {
        expect(() =>
          getElevationNormalizationBounds(core, 0, 1, model)
        ).toThrow(/disposed/i);
      } finally {
        spy.mockRestore();
      }
    } finally {
      model.dispose();
    }
    expect(core.getElevationModelMemory().currentBytes).toBe(0);
  }
);
