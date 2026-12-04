// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { RASTER_PLANES } from '../src/layout.ts';
import { createTerrain } from '../src/terrain.ts';
import { createCamera } from './camera-fixture.ts';
import { buildMeshEdges, createTileMesh, tileKey } from './mesh-fixture.ts';
import { selectTiles } from './selection-fixture.ts';

for (const variant of ['scalar', 'simd'] as const)
  it.each(['flat', 'remote-spike', 'remote-missing'] as const)(
    `uses summaries for repeated dense terrain selection with %s in ${variant}`,
    async (scenario) => {
      const core = await createCore(variant);
      const terrain = createTerrain(core, 'sphere');
      const camera = createCamera(
        core,
        { lng: 0.125, lat: 0.875, z: 20000, bearing: 0, pitch: 0 },
        1000,
        800,
        45
      );
      const initial = core.getTerrainSummaryStatistics();
      const values = new Float32Array(513 * 513);
      const validity = new Uint8Array(values.length).fill(1);
      if (scenario === 'remote-spike') values[values.length - 1] = 1000;
      if (scenario === 'remote-missing') validity[validity.length - 1] = 0;
      const bounds = { west: 0, north: 1, east: 1, south: 0 };
      const coordinates = new Float64Array([0.125, 1, 0.875, 0]);
      const select = () =>
        selectTiles(
          camera,
          {
            tilingScheme: 'equirectangular',
            urlTemplate: '/{z}/{x}/{y}',
            tileSize: 256,
            minZoom: 0,
            maxZoom: 14,
          },
          1,
          new Set(),
          { geometryErrorPixels: 0.075, tileResolutionScale: 1 },
          0,
          terrain.native(),
          true
        );
      try {
        terrain.set({
          sourceId: 'summary-query',
          revision: '1',
          verticalReference: 'sphere',
          minimumMeters: -200,
          maximumMeters: 3000,
          retainPrevious: false,
          grids: [
            {
              id: 'grid',
              parentId: null,
              level: 0,
              bounds,
              grid: {
                sourceId: 'summary-query',
                id: 'grid',
                revision: '1',
                verticalReference: 'sphere',
                unit: 'meters',
                tilingScheme: 'equirectangular',
                width: 513,
                height: 513,
                sampleLocation: 'nodes',
                halo: 0,
                bounds,
                values,
                validity,
              },
            },
          ],
        });
        const memory = core.getTerrainSummaryMemory();
        const summaryBytes = scenario === 'flat' ? 0 : 16200;
        expect(memory).toEqual({
          summaries: Number(scenario !== 'flat'),
          summaryReferences: Number(scenario !== 'flat'),
          referenceBytes: summaryBytes,
          currentBytes: summaryBytes,
          peakBytes: 0,
        });
        const sampled = terrain.sample(coordinates);
        expect([...sampled.heights]).toEqual([
          0,
          scenario === 'remote-spike' ? 1000 : 0,
        ]);
        expect([...sampled.statuses]).toEqual([
          1,
          scenario === 'remote-missing' ? 2 : 1,
        ]);
        const expected = select();
        expect(core.getTerrainSummaryStatistics()).toEqual(initial);

        core.setTerrainSummaryObservation(true);
        const observedMemory = { ...memory, peakBytes: summaryBytes };
        expect(core.getTerrainSummaryMemory()).toEqual(observedMemory);
        expect(select()).toEqual(expected);
        const first = core.getTerrainSummaryStatistics();
        if (scenario === 'flat') expect(first).toEqual(initial);
        else {
          expect.soft(first.queryBlocks).toBeGreaterThan(0);
          // The frozen 3b WASM scans 86,728 nodes for this same selection.
          expect.soft(first.querySamples).toBeLessThan(86728);
          expect(first).toEqual({
            ...initial,
            querySamples: first.querySamples,
            queryBlocks: first.queryBlocks,
          });
        }
        for (let repetition = 1; repetition < 8; ++repetition)
          expect(select()).toEqual(expected);
        const repeated = core.getTerrainSummaryStatistics();
        expect(repeated).toEqual({
          ...initial,
          querySamples: first.querySamples * 8,
          queryBlocks: first.queryBlocks * 8,
        });
        expect(terrain.sample(coordinates)).toEqual(sampled);
        expect(core.getTerrainSummaryStatistics()).toEqual(repeated);
        core.setTerrainSummaryObservation(false);
        expect(select()).toEqual(expected);
        expect(terrain.sample(coordinates)).toEqual(sampled);
        expect(core.getTerrainSummaryStatistics()).toEqual(repeated);

        const edges = buildMeshEdges(
          expected.tiles,
          expected.gridZooms,
          'equirectangular',
          core
        );
        let vertices = 0,
          triangles = 0;
        try {
          for (const [index, tile] of expected.tiles.entries()) {
            const mesh = createTileMesh(
              tile,
              expected.gridZooms[index],
              edges.get(tileKey(tile)),
              'equirectangular',
              core,
              0,
              terrain.native()
            );
            try {
              vertices += mesh.vertices.length / RASTER_PLANES;
              triangles += mesh.indices.length / 3;
            } finally {
              mesh.dispose();
            }
          }
        } finally {
          edges.dispose();
        }
        expect.soft(vertices).toBeLessThanOrEqual(262144);
        expect.soft(triangles).toBeLessThanOrEqual(1048576);
        expect.soft(expected.tiles).toHaveLength(36);
        expect.soft(vertices).toBe(180);
        expect.soft(triangles).toBe(144);
        expect.soft(expected.geometryLimited).toBe(false);
        expect(core.getTerrainSummaryStatistics()).toEqual(repeated);
        expect(core.getTerrainSummaryMemory()).toEqual(observedMemory);
        console.info(
          JSON.stringify({
            scenario: 'terrain-summary-query-public',
            variant,
            terrain: scenario,
            gridNodes: values.length,
            observedSelections: 8,
            first,
            repeated,
            summaryMemory: observedMemory,
            tiles: expected.tiles.length,
            vertices,
            triangles,
            geometryLimited: expected.geometryLimited,
            errorPixels: 0.075,
            sampledHeights: [...sampled.heights],
            sampledStatuses: [...sampled.statuses],
          })
        );
      } finally {
        terrain.dispose();
        camera.dispose();
      }
      expect(core.getTerrainSummaryMemory()).toEqual({
        summaries: 0,
        summaryReferences: 0,
        referenceBytes: 0,
        currentBytes: 0,
        peakBytes: scenario === 'flat' ? 0 : 16200,
      });
      expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
      expect(core.getHeightGridMemory()).toEqual({
        descriptors: 0,
        descriptorBytes: 0,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 0,
      });
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  );

it.each(['scalar', 'simd'] as const)(
  'reuses %s DEM bounds on a camera turn and refreshes them after replacement',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const terrain = createTerrain(core, 'sphere');
    const pose = { lng: 0.5, lat: 0.5, z: 20000, bearing: 0, pitch: 42 };
    const camera = createCamera(core, pose, 800, 600, 45);
    const geometry = api.gm_geometry_create(0, 1);
    const values = Float32Array.from(
      { length: 129 * 129 },
      (_, i) => Math.floor(i / 129) * 2 + (i % 129)
    );
    const grid = {
      sourceId: 'dem',
      id: 'ridge',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      halo: 0,
      width: 129,
      height: 129,
      bounds: { west: 0, east: 1, north: 1, south: 0 },
      values,
      validity: new Uint8Array(values.length).fill(1),
    } as const;
    const work = () => {
      const s = core.getTerrainSummaryStatistics();
      return s.querySamples + s.queryBlocks;
    };
    const select = (owner: number) => {
      api.gm_geometry_reset_splits(owner);
      const before = work();
      expect(
        api.gm_geometry_select(owner, camera.pointer, 1, 1, 1, terrain.native())
      ).toBe(0);
      return work() - before;
    };
    const patches = (owner: number) => {
      expect(
        api.gm_geometry_prepare(owner, terrain.native())
      ).toBeGreaterThanOrEqual(0);
      const count = core.doubles(api.gm_geometry_info(owner), 8)[0];
      const base = api.gm_geometry_patches(owner);
      return Array.from({ length: count }, (_, i) => [
        ...core.integers(base + i * 96 + 8, 4),
      ]);
    };
    try {
      core.setTerrainSummaryObservation(true);
      terrain.set(grid);
      const cold = select(geometry);
      expect(cold).toBeGreaterThan(0);
      camera.update({ ...pose, bearing: 0.2 }, 800, 600);
      expect(select(geometry)).toBeLessThan(cold / 3);
      const first = patches(geometry);
      const raised = Float32Array.from(
        values,
        (height, i) => height + (i % 2) * 3000
      );
      terrain.set({ ...grid, revision: '2', values: raised });
      expect(select(geometry)).toBeGreaterThan(0);
      const updated = patches(geometry);
      const fresh = api.gm_geometry_create(0, 1);
      try {
        select(fresh);
        expect(updated).toEqual(patches(fresh));
        expect(updated).not.toEqual(first);
      } finally {
        api.gm_geometry_destroy(fresh);
      }
    } finally {
      core.setTerrainSummaryObservation(false);
      api.gm_geometry_destroy(geometry);
      camera.dispose();
      terrain.dispose();
    }
  }
);
