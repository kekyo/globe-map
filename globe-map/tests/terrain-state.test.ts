// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

const grid = (): HeightGrid => ({
  sourceId: 'synthetic',
  id: 'mountain',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 0, north: 1, east: 1, south: 0 },
  values: new Float32Array([0, 100, 200, 300]),
  validity: new Uint8Array([1, 1, 1, 1]),
});

it.each(['scalar', 'simd'] as const)(
  'owns copied %s terrain data and preserves valid state on rejected replacement',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    const input = grid();
    try {
      terrain.set(input);
      const accepted = terrain.state.getSnapshot();
      expect(accepted).toMatchObject({
        active: true,
        revision: 1,
        sourceId: 'synthetic',
        gridId: 'mountain',
        dataRevision: '1',
        minimumMeters: 0,
        maximumMeters: 300,
        validSamples: 4,
      });
      input.values.fill(5000);
      input.validity.fill(0);
      expect([...terrain.sample(new Float64Array([0.5, 0.5])).heights]).toEqual(
        [150]
      );
      for (const invalid of [
        { ...grid(), verticalReference: 'wgs84-ellipsoid' },
        { ...grid(), width: 3 },
        { ...grid(), unit: 'feet' },
        { ...grid(), validity: new Uint8Array([1, 2, 1, 1]) },
        { ...grid(), values: new Float32Array([0, NaN, 0, 0]) },
      ]) {
        expect(() => terrain.set(invalid as HeightGrid)).toThrow();
        expect(terrain.state.getSnapshot()).toBe(accepted);
        expect([
          ...terrain.sample(new Float64Array([0.5, 0.5])).heights,
        ]).toEqual([150]);
      }
      const missing = grid();
      missing.values[0] = NaN;
      missing.validity[0] = 0;
      terrain.set({ ...missing, revision: '2' });
      const samples = terrain.sample(new Float64Array([0, 1, 2, 1, 0, 0]));
      expect([...samples.statuses]).toEqual([2, 1, 3]);
      expect([...samples.heights]).toEqual([0, 300, 0]);
      terrain.set(null);
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: false,
        revision: 3,
        gridId: null,
        minimumMeters: null,
        validSamples: 0,
      });
      expect([
        ...terrain.sample(new Float64Array([0.5, 0.5])).statuses,
      ]).toEqual([0]);
      terrain.dispose();
      expect(terrain.state.getSnapshot()).toMatchObject({
        disposed: true,
        allocatedBytes: 0,
      });
      expect(() => terrain.set(grid())).toThrow();
    } finally {
      terrain.dispose();
    }
  }
);

it('samples borrowed coordinates even when scratch allocation grows the shared heap', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere');
  const pointer = core.allocate(16);
  try {
    terrain.set(grid());
    const coordinates = core.doubles(pointer, 2);
    coordinates.set([0.5, 0.5]);
    const allocate = core.allocate;
    const allocation = vi
      .spyOn(core, 'allocate')
      .mockImplementationOnce((size) => {
        core.memory.grow(1);
        return allocate(size);
      });
    try {
      expect([...terrain.sample(coordinates).heights]).toEqual([150]);
    } finally {
      allocation.mockRestore();
    }
  } finally {
    core.api.free(pointer);
    terrain.dispose();
  }
});
