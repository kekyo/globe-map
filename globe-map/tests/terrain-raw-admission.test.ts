// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createTerrain, prepareTerrainInput } from '../src/terrain.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import type {
  PointHeightCorrection,
  PointHeightCorrectionGrid,
} from '../src/height-context-types.ts';

it.each(['scalar', 'simd'] as const)(
  'prepares %s raw terrain without JS sample scans and keeps detached input values',
  async (wasm) => {
    const meter = createMeter(() => 0),
      core = await createCore(wasm, meter),
      owner = createTerrain(core, 'sphere');
    const input: HeightGrid = {
      sourceId: 'source',
      id: 'tile',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      width: 2,
      height: 2,
      halo: 0,
      bounds: { west: -1, north: 1, east: 1, south: -1 },
      values: new Float32Array([10, 20, 30, 40]),
      validity: new Uint8Array(4).fill(1),
    };
    meter.enabled = true;
    try {
      const measured = meter.measureInput(() => {
        const prepared = prepareTerrainInput(
          core,
          input,
          'sphere',
          () => 'detached'
        );
        try {
          expect(prepared.related).toBe('detached');
          expect(prepared.terrain.maximumMeters).toBe(40);
          input.values.fill(900);
          input.validity.fill(0);
          owner.setPrepared(prepared.terrain);
        } finally {
          prepared.terrain.dispose();
        }
      });
      expect(owner.state.getSnapshot()).toMatchObject({
        active: true,
        minimumMeters: 10,
        maximumMeters: 40,
        validSamples: 4,
        minimumBoundMeters: 0,
        maximumBoundMeters: 40,
      });
      expect(owner.sample(new Float64Array([0, 0]))).toEqual({
        heights: new Float64Array([25]),
        statuses: new Uint8Array([1]),
      });
      expect(measured.measurement!.operations.gm_height_grid_create.calls).toBe(
        1
      );
      expect(measured.measurement!.work.gridCopiedBytes).toBe(20);
      expect(measured.measurement!.work.gridWasmInputBytes).toBe(52);
      expect(measured.measurement!.work.gridValidatedSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridRangeSamples ?? 0).toBe(0);
    } finally {
      owner.dispose();
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts %s raw corrections without JS sample scans and preserves the previous model on rejection',
  async (wasm) => {
    const meter = createMeter(() => 0),
      core = await createCore(wasm, meter),
      owner = createPointHeightContext(core, 'sphere');
    const values = new Float32Array([10, 20, 30, 40]),
      validity = new Uint8Array(4).fill(1);
    const grid: PointHeightCorrectionGrid = {
      unit: 'meters',
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      width: 2,
      height: 2,
      halo: 0,
      bounds: { west: -1, north: 1, east: 1, south: -1 },
      values,
      validity,
    };
    const model: PointHeightCorrection = {
      id: 'offset',
      revision: '1',
      fromReference: 'input-datum',
      toReference: 'sphere',
      mode: 'grid',
      grid,
    };
    meter.enabled = true;
    let input = 0;
    try {
      const measured = meter.measureInput(() => owner.setCorrections([model]));
      values.fill(900);
      validity.fill(0);
      const memory = core.getHeightGridMemory(),
        key = owner.modelId('offset'),
        revision = core.api.gm_height_context_model_revision(
          owner.native(),
          key
        );
      expect(() =>
        owner.setCorrections([
          {
            ...model,
            revision: '2',
            grid: {
              ...grid,
              values: new Float32Array([10, 20, 30, NaN]),
              validity: new Uint8Array(4).fill(1),
            },
          },
        ])
      ).toThrow();
      expect(core.getHeightGridMemory()).toEqual(memory);
      expect(
        core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(revision);
      input = core.allocate(40);
      core.doubles(input, 3).set([0, 0, 100]);
      expect(
        core.api.gm_height_context_sample_many(
          owner.native(),
          key,
          owner.referenceId('input-datum'),
          input,
          1,
          input + 24,
          input + 32
        )
      ).toBe(1);
      expect(core.doubles(input + 24, 1)[0]).toBe(125);
      expect(core.integers(input + 32, 1)[0]).toBe(1);
      expect(measured.measurement!.operations.gm_height_grid_create.calls).toBe(
        1
      );
      expect(measured.measurement!.work.gridCopiedBytes).toBeGreaterThanOrEqual(
        20
      );
      expect(measured.measurement!.work.gridWasmInputBytes).toBe(52);
      expect(measured.measurement!.work.gridValidatedSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridRangeSamples ?? 0).toBe(0);
    } finally {
      if (input) core.api.free(input);
      owner.dispose();
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);
