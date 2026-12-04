// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain, prepareTerrainInput } from '../src/terrain.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

// JSON numbers erase -0. Preserve its sign in the saved characterization only.
const encoded = (value: number | null): number | string | null =>
  Object.is(value, -0) ? '-0' : value;

const cases = [
  {
    name: 'negative-zero-first',
    values: [-0, 0, -0, 0],
    validity: [1, 1, 1, 1],
    minimum: 0,
    maximum: 0,
    minimumBound: -0,
    validSamples: 4,
  },
  {
    name: 'positive-zero-first',
    values: [0, -0, 0, -0],
    validity: [1, 1, 1, 1],
    minimum: 0,
    maximum: 0,
    minimumBound: -0,
    validSamples: 4,
  },
  {
    name: 'only-negative-zero',
    values: [-0, -0, -0, -0],
    validity: [1, 1, 1, 1],
    minimum: 0,
    maximum: 0,
    minimumBound: -0,
    validSamples: 4,
  },
  {
    name: 'negative-range-with-masked-nan',
    values: [-4, NaN, -2, -1],
    validity: [1, 0, 1, 1],
    minimum: -4,
    maximum: -1,
    minimumBound: -4,
    validSamples: 3,
  },
] as const;

// This is a passing control on the old implementation, not an optimization RED.
// Native zero signs are observations until the same variant's old/new records
// have been compared exactly. No baseline file or environment variable is needed.
it.each(['scalar', 'simd'] as const)(
  'characterizes %s raw admission bounds separately from native public extrema',
  async (variant) => {
    // WebAssembly exports cannot be redefined. Observe the ordinary facade
    // supplied to the terrain owner while retaining every native operation.
    const nativeCore = await createCore(variant),
      core = { ...nativeCore, api: { ...nativeCore.api } },
      terrain = createTerrain(core, 'sphere');
    try {
      for (const row of cases) {
        const input: HeightGrid = {
          sourceId: 'raw-range',
          id: 'tile',
          revision: row.name,
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          sampleLocation: 'nodes',
          width: 2,
          height: 2,
          halo: 0,
          bounds: { west: -1, north: 1, east: 1, south: -1 },
          values: new Float32Array(row.values),
          validity: new Uint8Array(row.validity),
        };
        const prepared = prepareTerrainInput(core, input, 'sphere', () => null),
          replace = core.api.gm_terrain_replace_identified_set;
        const admissions: Array<readonly [number, number]> = [];
        const admission = vi
          .spyOn(core.api, 'gm_terrain_replace_identified_set')
          .mockImplementation((...args) => {
            admissions.push([args[6], args[7]]);
            return replace(...args);
          });
        try {
          // A single-grid guarantee includes +0 even when every valid value is
          // negative or -0. The minimum retains Math.min's known -0 meaning.
          expect(prepared.terrain.maximumMeters).toBe(0);
          terrain.setPrepared(prepared.terrain);
          expect(admission).toHaveBeenCalledTimes(1);
          expect(admissions).toEqual([[row.minimumBound, 0]]);
          const admitted = admissions[0];
          if (!admitted) throw new Error('Missing raw admission bounds.');
          const state = terrain.state.getSnapshot(),
            native = core.doubles(
              core.api.gm_terrain_info(terrain.native()),
              10
            );
          if (row.name === 'negative-zero-first')
            console.info(
              'RAW_DESCRIPTOR_LAYOUT',
              JSON.stringify({
                variant,
                memory: core.getHeightGridMemory(),
              })
            );
          expect(state.validSamples).toBe(row.validSamples);
          // Numeric range assertions intentionally do not invent a native zero
          // sign. The exact public/native correspondence remains sign-sensitive.
          expect(state.minimumMeters === row.minimum).toBe(true);
          expect(state.maximumMeters === row.maximum).toBe(true);
          expect(state.minimumBoundMeters === row.minimumBound).toBe(true);
          expect(state.maximumBoundMeters === 0).toBe(true);
          expect(state.minimumMeters).toBe(native[2]);
          expect(state.maximumMeters).toBe(native[3]);
          expect(state.minimumBoundMeters).toBe(native[8]);
          expect(state.maximumBoundMeters).toBe(native[9]);
          console.info(
            'RAW_RANGE_CHARACTERIZATION',
            JSON.stringify({
              variant,
              case: row.name,
              preparedMaximum: encoded(prepared.terrain.maximumMeters),
              admittedBounds: admitted.map(encoded),
              state: {
                minimumMeters: encoded(state.minimumMeters),
                maximumMeters: encoded(state.maximumMeters),
                minimumBoundMeters: encoded(state.minimumBoundMeters),
                maximumBoundMeters: encoded(state.maximumBoundMeters),
                validSamples: state.validSamples,
              },
            })
          );
        } finally {
          admission.mockRestore();
          prepared.terrain.dispose();
        }
      }
    } finally {
      terrain.dispose();
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);
