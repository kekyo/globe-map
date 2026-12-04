// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointStore } from '../src/points.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';

const grid: HeightGrid = {
  sourceId: 'ground',
  id: 'tile',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west: -1, east: 1, north: 1, south: -1 },
  values: new Float32Array(4).fill(5000),
  validity: new Uint8Array(4).fill(1),
};
const previous: TerrainGridSet = {
  sourceId: 'ground',
  revision: '2',
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 5000,
  retainPrevious: true,
  grids: [
    { id: 'tile', parentId: null, level: 0, bounds: grid.bounds, grid: null },
  ],
};

it.each(['scalar', 'simd'] as const)(
  'refreshes %s only affected anchors when patches are added, removed or restored',
  async (variant) => {
    const core = await createCore(variant),
      points = createPointStore(core),
      terrain = createTerrain(core, 'sphere'),
      api = core.api;
    const surface = api.gm_surface_create(),
      input = core.allocate(12);
    const meshes = [
      api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
      api.gm_mesh_create(1, 10, 1200, 512, 10, 0, 0, 20000, 0),
      api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 10000, 0),
    ];
    const replace = (selected: number[]) => {
      core.integers(input, selected.length).set(selected);
      expect(api.gm_surface_replace(surface, input, selected.length)).toBe(1);
    };
    const state = () => points.getHeights(['a'])[0]!;
    try {
      terrain.set(grid);
      replace([meshes[0]]);
      points.add([
        {
          id: 'a',
          lng: 0.02,
          lat: -0.08,
          z: 20,
          placement: { mode: 'relative-to-terrain' },
        },
      ]);
      points.resolveHeights(surface, terrain.native());
      const original = state();
      expect(original.status).toBe('resolved');
      expect(original.surfaceStatus).toBe('valid');
      core.setHeightObservation(true);
      core.setSurfaceObservation(true);
      const before = core.getHeightStatistics();
      replace([meshes[0], meshes[1]]);
      expect(points.resolveHeights(surface, terrain.native())).toBe(0);
      expect(
        core.getHeightStatistics().heightEvaluations - before.heightEvaluations
      ).toBe(0);
      expect(state()).toEqual(original);
      replace(meshes);
      expect(points.resolveHeights(surface, terrain.native())).toBe(1);
      expect(state().position!.z).toBeGreaterThan(original.position!.z + 4900);
      replace([]);
      points.resolveHeights(surface, terrain.native());
      expect(state().status).toBe('surface-unavailable');
      terrain.set(previous);
      points.resolveHeights(surface, terrain.native());
      expect(state().status).toBe('surface-unavailable');
      replace([meshes[0]]);
      points.resolveHeights(surface, terrain.native());
      expect(state()).toMatchObject({
        status: 'resolved',
        surfaceStatus: 'previous',
      });
      expect(state().position!.z).toBeCloseTo(original.position!.z, 6);
      const beforeCurrent = state();
      terrain.set(grid);
      points.resolveHeights(surface, terrain.native());
      expect(state()).toMatchObject({
        status: 'resolved',
        surfaceStatus: 'valid',
      });
      expect(state().position).toEqual(beforeCurrent.position);
    } finally {
      points.dispose();
      terrain.dispose();
      api.gm_surface_destroy(surface);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'updates %s provenance after equal-height current data becomes previous data',
  async (variant) => {
    const core = await createCore(variant),
      points = createPointStore(core),
      terrain = createTerrain(core, 'sphere'),
      api = core.api;
    const surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
      input = core.allocate(4);
    try {
      terrain.set(grid);
      core.integers(input, 1)[0] = mesh;
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      points.add([
        {
          id: 'a',
          lng: 0.02,
          lat: -0.08,
          z: 0,
          placement: { mode: 'clamp-to-terrain' },
        },
      ]);
      points.resolveHeights(surface, terrain.native());
      const original = points.getHeights(['a'])[0]!;
      core.setHeightObservation(true);
      core.setSurfaceObservation(true);
      terrain.set(previous);
      expect(points.resolveHeights(surface, terrain.native())).toBe(1);
      expect(points.getHeights(['a'])[0]).toMatchObject({
        position: original.position,
        surfaceStatus: 'previous',
      });
      expect(core.getHeightStatistics()).toMatchObject({
        heightEvaluations: 1,
        terrainStatusQueries: 1,
        gradientNodes: 0,
      });
      expect(core.getSurfaceStatistics()).toMatchObject({
        searches: 0,
        radialRayBuilds: 0,
      });
    } finally {
      points.dispose();
      terrain.dispose();
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);

it.each([
  ['scalar', 'source'],
  ['simd', 'source'],
  ['scalar', 'view'],
  ['simd', 'view'],
] as const)(
  'reuses %s %s ground and status for height-only updates at ordinary and wrapped longitudes',
  async (variant, owner) => {
    const core = await createCore(variant),
      heights = createPointHeightContext(core, 'sphere'),
      points = createPointStore(core, heights),
      terrain = createTerrain(core, 'sphere'),
      api = core.api;
    const view =
      owner === 'view' ? api.gm_points_view_create(points.nativePoints()) : 0;
    const resolve = () => {
      if (owner === 'source')
        return points.resolveHeights(surface, terrain.native());
      expect(api.gm_points_view_sync(view, points.nativePoints())).toBe(1);
      return api.gm_points_resolve_heights(
        view,
        surface,
        terrain.native(),
        heights.native()
      );
    };
    const surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
      input = core.allocate(4);
    try {
      terrain.set(grid);
      core.integers(input, 1)[0] = mesh;
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      points.add(
        [0.02, 360.02].map((lng, id) => ({
          id,
          lng,
          lat: -0.08,
          z: 20,
          placement: { mode: 'relative-to-terrain' as const },
        }))
      );
      resolve();
      const original = points.getHeights([0, 1], view);
      const batch = points.createCoordinateBatch([0, 1]);
      core.setHeightObservation(true);
      core.setSurfaceObservation(true);
      for (const index of [0, 1]) {
        if (index === 1) {
          const far = {
            ...grid,
            id: 'far',
            bounds: { west: 20, east: 22, north: 1, south: -1 },
          };
          terrain.set({
            ...previous,
            retainPrevious: false,
            grids: [grid, far].map((entry) => ({
              id: entry.id,
              parentId: null,
              level: 0,
              bounds: entry.bounds,
              grid: entry,
            })),
          });
        }
        const before = core.getHeightStatistics();
        expect(
          batch.update(
            { indices: new Uint32Array([index]), z: new Float64Array([50]) },
            index + 1
          )
        ).toBe(true);
        expect(resolve()).toBe(1);
        expect(points.getHeights([index], view)[0]!.position!.z).toBeCloseTo(
          original[index]!.position!.z + 30,
          6
        );
        const after = core.getHeightStatistics();
        expect(after.heightEvaluations - before.heightEvaluations).toBe(1);
        expect(after.terrainStatusQueries - before.terrainStatusQueries).toBe(
          0
        );
        expect(after.gradientNodes - before.gradientNodes).toBe(0);
        expect(after.normalBuilds - before.normalBuilds).toBe(0);
        expect(core.getSurfaceStatistics()).toMatchObject({
          searches: 0,
          radialRayBuilds: 0,
        });
      }
      batch.release();
    } finally {
      if (view) api.gm_points_destroy(view);
      points.dispose();
      heights.dispose();
      terrain.dispose();
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);
