// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import type { SharedHeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
import { createTerrain } from '../src/terrain.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createCamera } from '../src/camera.ts';
import { defaultQuality } from '../src/quality.ts';

const bounds = { west: -30, east: -20, north: 10, south: -10 };
const geometry = {
  width: 2,
  height: 2,
  halo: 0 as const,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  bounds,
};
const grid = (factory: HeightGridFactory, text: string): SharedHeightGrid => {
  const bytes = new TextEncoder().encode(text),
    job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(65536, 16384)) {}
    const raw = job.take();
    try {
      return {
        sourceId: 'shared',
        id: 'left',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: factory.createGrid(raw, geometry),
      };
    } finally {
      raw.release();
    }
  } finally {
    job.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'preserves %s shared geometry and status journals with observation both disabled and enabled',
  async (wasm) => {
    const results: unknown[] = [];
    for (const observed of [false, true]) {
      const factory = await createHeightGridFactory({ wasm });
      const scope = attachHeightGridFactory(factory, undefined, undefined),
        core = scope.core;
      const terrain = createTerrain(core, 'sphere'),
        region = core.allocate(32);
      core.api.gm_terrain_observe(Number(observed));
      core
        .doubles(region, 4)
        .set([bounds.west, bounds.north, bounds.east, bounds.south]);
      const revision = () =>
        core.doubles(core.api.gm_terrain_info(terrain.native()), 10)[0];
      const changes = (since: number) => [
        core.api.gm_terrain_region_changed(terrain.native(), since, region),
        core.api.gm_terrain_status_region_changed(
          terrain.native(),
          since,
          region
        ),
      ];
      try {
        const a = grid(factory, '10,10\n10,e');
        terrain.set(a);
        const first = revision(),
          before = core.getHeightGridMemory();
        terrain.set({ ...a, revision: 'same payload' });
        expect(changes(first)).toEqual([0, 0]);
        expect(core.getHeightGridMemory()).toEqual(before);
        const same = revision();
        terrain.set(grid(factory, '10,10\n10,e'));
        expect(changes(same)).toEqual([0, 0]);
        const changedHeight = revision();
        terrain.set(grid(factory, '20,20\n20,e'));
        expect(changes(changedHeight)).toEqual([1, 0]);
        const changedMask = revision(),
          full = grid(factory, '20,20\n20,20');
        terrain.set(full);
        expect(changes(changedMask)).toEqual([1, 1]);
        const set: TerrainGridSet = {
          sourceId: 'shared',
          revision: 'retained',
          verticalReference: 'sphere',
          minimumMeters: 0,
          maximumMeters: 20,
          retainPrevious: true,
          grids: [{ id: 'left', parentId: null, level: 0, bounds, grid: null }],
        };
        const previous = revision();
        terrain.set(set);
        expect(changes(previous)).toEqual([0, 1]);
        const sample = terrain.sample(new Float64Array([-25, 0]));
        expect([...sample.heights]).toEqual([20]);
        expect([...sample.statuses]).toEqual([4]);
        const restored = revision();
        terrain.set({
          ...set,
          revision: 'current',
          grids: [{ ...set.grids[0], grid: full }],
        });
        expect(changes(restored)).toEqual([0, 1]);
        results.push({
          state: terrain.state.getSnapshot(),
          heights: [...sample.heights],
          statuses: [...sample.statuses],
          memory: core.getElevationMemory(),
          grids: core.getHeightGridMemory(),
        });
      } finally {
        terrain.dispose();
        core.api.free(region);
        scope.dispose();
        factory.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(
        Object.values(core.getHeightGridMemory()).every((value) => value === 0)
      ).toBe(true);
    }
    expect(results[1]).toEqual(results[0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reuses %s terrain meshes and GPU buffers after accepting a second descriptor of the same samples',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core;
    const terrain = createTerrain(core, 'sphere');
    const gl = {
      createBuffer: () => ({}),
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      bindBuffer: () => {},
      bufferData: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      deleteVertexArray: () => {},
      deleteBuffer: () => {},
    } as unknown as WebGL2RenderingContext;
    const mesh = createRasterGeometry(gl, 0, terrain, true, undefined);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, pitch: 0, bearing: 0 },
      800,
      600,
      45
    );
    const prepare = () => {
      mesh.select(camera, 1, defaultQuality);
      mesh.prepare(camera);
      for (const patch of mesh.patches()) patch.buffers();
    };
    core.setGeometryObservation(true);
    try {
      const value = grid(factory, '10,10\n10,e');
      terrain.set(value);
      prepare();
      const before = [...mesh.patches()],
        work = core.getGeometryStatistics();
      const buffers = before.map((patch) => patch.buffers());
      expect(before.length).toBeGreaterThan(0);
      expect(work.createdMeshes).toBeGreaterThan(0);
      const retained = value.data.retain();
      terrain.set({ ...value, revision: 'clone', data: retained });
      retained.release();
      value.data.release();
      factory.release();
      prepare();
      expect(mesh.patches().length).toBe(before.length);
      expect(
        mesh
          .patches()
          .every(
            (patch, i) =>
              patch.mesh === before[i].mesh && patch.buffers() === buffers[i]
          )
      ).toBe(true);
      expect(core.getGeometryStatistics().createdMeshes).toBe(
        work.createdMeshes
      );
      expect(core.getElevationMemory().sampleReferences).toBe(1);
    } finally {
      mesh.dispose();
      terrain.dispose();
      camera.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(
      Object.values(core.getGeometryMemory()).every((value) => value === 0)
    ).toBe(true);
    expect(
      Object.values(core.getMeshMemory()).every((value) => value === 0)
    ).toBe(true);
  }
);
