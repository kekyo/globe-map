// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';

const grid = (id: string, west: number, value: number): HeightGrid => ({
  sourceId: 'status',
  id,
  revision: String(value),
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west, east: west + 10, north: 10, south: 0 },
  values: new Float32Array(4).fill(value),
  validity: new Uint8Array(4).fill(1),
});
const collection = (
  grids: HeightGrid[],
  retainPrevious: boolean
): TerrainGridSet => ({
  sourceId: 'status',
  revision: 'collection',
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 100,
  retainPrevious,
  grids: grids.map((grid) => ({
    id: grid.id,
    parentId: null,
    level: 0,
    bounds: grid.bounds,
    grid,
  })),
});

it.each(['scalar', 'simd'] as const)(
  'matches %s full-sample status without evaluating heights or lighting gradients',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      api = core.api;
    const pointer = api.gm_terrain_observe(0);
    const work = () => [...core.doubles(pointer, 4)];
    const queries = [
      [0, 10],
      [5, 5],
      [10, 0],
      [0.000001, 10],
      [170, 5],
      [-175, 5],
      [180, 10],
    ] as const;
    const configurations: HeightGrid[] = [
      grid('full', 0, 10),
      { ...grid('masked', 0, 0), validity: new Uint8Array([1, 0, 1, 1]) },
      {
        ...grid('mercator', 0, 20),
        tilingScheme: 'web-mercator',
        validity: new Uint8Array([1, 0, 1, 1]),
      },
      {
        ...grid('cells', 170, 30),
        bounds: { west: 170, east: 190, north: 10, south: 0 },
        sampleLocation: 'cell-centers',
      },
      {
        ...grid('halo', 0, 40),
        sampleLocation: 'cell-centers',
        halo: 1,
        values: new Float32Array(16).fill(40),
        validity: new Uint8Array([
          0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0,
        ]),
      },
    ];
    try {
      expect(api.gm_terrain_status(0, 0, 0)).toBe(0);
      for (const input of configurations) {
        terrain.set(input);
        for (const [lng, lat] of queries) {
          const full = terrain.sample(new Float64Array([lng, lat])).statuses[0];
          expect(api.gm_terrain_status(terrain.native(), lng, lat)).toBe(full);
        }
      }
      expect(work()).toEqual([0, 0, 0, 0]);
      api.gm_terrain_observe(1);
      terrain.set(grid('observe', 0, 10));
      expect(api.gm_terrain_status(terrain.native(), 5, 5)).toBe(1);
      expect(work()).toEqual([0, 1, 1, 0]);
      expect(terrain.sample(new Float64Array([5, 5])).statuses[0]).toBe(1);
      expect(work()).toEqual([1, 1, 2, 8]);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'tracks %s status provenance independently from unchanged geometry and unrelated regions',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      api = core.api;
    const bounds = core.allocate(32);
    const revision = () =>
      core.doubles(api.gm_terrain_info(terrain.native()), 1)[0];
    const changed = (since: number, longitude: number) => {
      core.doubles(bounds, 4).set([longitude, 5, longitude, 5]);
      return api.gm_terrain_status_region_changed(
        terrain.native(),
        since,
        bounds
      );
    };
    try {
      const left = grid('left', -30, 10),
        right = grid('right', 20, 10);
      terrain.set(collection([left, right], false));
      let before = revision();
      terrain.set(
        collection([grid('right', 20, 30), grid('left', -30, 20)], false)
      );
      expect(changed(before, -25)).toBe(0);
      expect(changed(before, 25)).toBe(0);
      before = revision();
      const retained = collection(
        [grid('left', -30, 20), grid('right', 20, 30)],
        true
      );
      terrain.set({
        ...retained,
        grids: retained.grids.map((entry) =>
          entry.id === 'left' ? { ...entry, grid: null } : entry
        ),
      });
      expect(api.gm_terrain_status(terrain.native(), -25, 5)).toBe(4);
      expect(changed(before, -25)).toBe(1);
      expect(changed(before, 25)).toBe(0);
      core.doubles(bounds, 4).set([-25, 5, -25, 5]);
      expect(
        api.gm_terrain_region_changed(terrain.native(), before, bounds)
      ).toBe(0);
      before = revision();
      terrain.set(retained);
      expect(api.gm_terrain_status(terrain.native(), -25, 5)).toBe(1);
      expect(changed(before, -25)).toBe(1);
      expect(changed(before, 25)).toBe(0);
      before = revision();
      expect(() => terrain.set({ ...retained, maximumMeters: 0 })).toThrow();
      expect(revision()).toBe(before);
      expect(changed(before, -25)).toBe(0);
      const root = grid('parent', 0, 50),
        child = {
          ...grid('child', 0, 50),
          bounds: { west: 0, east: 5, north: 5, south: 0 },
        };
      const hierarchy: TerrainGridSet = {
        ...collection([root, child], false),
        grids: [
          {
            id: root.id,
            parentId: null,
            level: 0,
            bounds: root.bounds,
            grid: root,
          },
          {
            id: child.id,
            parentId: root.id,
            level: 1,
            bounds: child.bounds,
            grid: null,
          },
        ],
      };
      terrain.set(hierarchy);
      expect(api.gm_terrain_status(terrain.native(), 2, 2)).toBe(5);
      before = revision();
      terrain.set({
        ...hierarchy,
        retainPrevious: true,
        grids: hierarchy.grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect(api.gm_terrain_status(terrain.native(), 2, 2)).toBe(6);
      expect(changed(before, 2)).toBe(1);
      before = revision();
      terrain.set({
        ...hierarchy,
        grids: hierarchy.grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect(api.gm_terrain_status(terrain.native(), 2, 2)).toBe(2);
      expect(changed(before, 2)).toBe(1);
      // Once a status journal entry is evicted, remote regions must be conservative too.
      const old = revision();
      for (let index = 0; index < 260; index++) {
        const input = collection([grid('left', -30, 10)], true);
        terrain.set(
          index % 2
            ? {
                ...input,
                grids: input.grids.map((entry) => ({ ...entry, grid: null })),
              }
            : input
        );
      }
      expect(changed(old, 150)).toBe(1);
    } finally {
      api.free(bounds);
      terrain.dispose();
    }
  }
);
