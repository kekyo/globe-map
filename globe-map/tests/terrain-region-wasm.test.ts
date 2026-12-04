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
    `keeps the local flat terrain selection independent of %s in ${variant}`,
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
      const values = new Float32Array(17 * 17);
      const validity = new Uint8Array(values.length).fill(1);
      if (scenario === 'remote-spike') values[values.length - 1] = 1000;
      if (scenario === 'remote-missing') validity[validity.length - 1] = 0;
      const bounds = { west: 0, north: 1, east: 1, south: 0 };
      try {
        terrain.set({
          sourceId: 'local-terrain',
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
                sourceId: 'local-terrain',
                id: 'grid',
                revision: '1',
                verticalReference: 'sphere',
                unit: 'meters',
                tilingScheme: 'equirectangular',
                width: 17,
                height: 17,
                sampleLocation: 'nodes',
                halo: 0,
                bounds,
                values,
                validity,
              },
            },
          ],
        });
        // Longitude and latitude planes include the local flat point and the
        // remote corner, so excluding its error cannot change sampled data.
        const sampled = terrain.sample(new Float64Array([0.125, 1, 0.875, 0]));
        expect([...sampled.heights]).toEqual([
          0,
          scenario === 'remote-spike' ? 1000 : 0,
        ]);
        expect([...sampled.statuses]).toEqual([
          1,
          scenario === 'remote-missing' ? 2 : 1,
        ]);
        const selected = selectTiles(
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
        const edges = buildMeshEdges(
          selected.tiles,
          selected.gridZooms,
          'equirectangular',
          core
        );
        let vertices = 0,
          triangles = 0;
        try {
          for (const [index, tile] of selected.tiles.entries()) {
            const mesh = createTileMesh(
              tile,
              selected.gridZooms[index],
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
        console.info(
          JSON.stringify({
            variant,
            scenario,
            tiles: selected.tiles.length,
            vertices,
            triangles,
            geometryLimited: selected.geometryLimited,
            errorPixels: 0.075,
            sampledHeights: [...sampled.heights],
            sampledStatuses: [...sampled.statuses],
          })
        );
        expect.soft(vertices).toBeLessThanOrEqual(262144);
        expect.soft(triangles).toBeLessThanOrEqual(1048576);
        expect.soft(selected.tiles).toHaveLength(36);
        expect.soft(vertices).toBe(180);
        expect.soft(triangles).toBe(144);
        expect.soft(selected.geometryLimited).toBe(false);
      } finally {
        terrain.dispose();
        camera.dispose();
      }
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
