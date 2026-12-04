// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrain } from '../src/terrain.ts';
import { selectTiles } from './selection-fixture.ts';
import { buildMeshEdges, createTileMesh, tileKey } from './mesh-fixture.ts';
import { defaultQuality } from '../src/quality.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';

const source = {
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 19,
};
const covers = (
  tile: { z: number; x: number; y: number },
  lng: number,
  lat: number
) => {
  const size = 2 ** tile.z;
  return (
    (tile.x / size) * 180 - 180 <= lng &&
    ((tile.x + 1) / size) * 180 - 180 >= lng &&
    90 - (tile.y / size) * 180 >= lat &&
    90 - ((tile.y + 1) / size) * 180 <= lat
  );
};

it.each(['scalar', 'simd'] as const)(
  'keeps %s elevated and unknown terrain candidates above the reference horizon',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 },
      800,
      600,
      45
    );
    const bounds = { west: -1, north: 10, east: 1, south: 8 };
    const grid: HeightGrid = {
      sourceId: 'test',
      id: 'peak',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds,
      values: new Float32Array(4).fill(100000),
      validity: new Uint8Array(4).fill(1),
    };
    const set: TerrainGridSet = {
      sourceId: 'test',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: -1500,
      maximumMeters: 100000,
      retainPrevious: false,
      grids: [{ id: 'peak', parentId: null, level: 0, bounds, grid }],
    };
    camera.setClip(0.1, 15000000);
    try {
      expect(
        selectTiles(camera, source, 1, new Set(), defaultQuality).tiles.some(
          (tile) => covers(tile, 0, 9)
        )
      ).toBe(false);
      for (const data of [
        set,
        { ...set, grids: [{ ...set.grids[0], grid: null }] },
      ]) {
        terrain.set(data);
        const selected = selectTiles(
          camera,
          source,
          1,
          new Set(),
          defaultQuality,
          0,
          terrain.native(),
          true
        );
        expect(selected.tiles.some((tile) => covers(tile, 0, 9))).toBe(true);
        expect(selected.tiles.length).toBeLessThanOrEqual(256);
        expect(selected.gridZooms).toHaveLength(selected.tiles.length);
        expect(selected.gridZooms.every(Number.isInteger)).toBe(true);
      }
    } finally {
      terrain.dispose();
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'stitches %s different patch grid resolutions with identical shared terrain heights and normals',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      size = 180 / 1024;
    terrain.set({
      sourceId: 'test',
      id: 'slope',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: 0, north: 0, east: 2 * size, south: -size },
      values: new Float32Array([-1000, 3000, -1000, 3000]),
      validity: new Uint8Array([1, 1, 1, 1]),
    });
    const tiles = [
        { z: 10, x: 1024, y: 512 },
        { z: 10, x: 1025, y: 512 },
      ],
      levels = [10, 13];
    const edges = buildMeshEdges(tiles, levels, 'equirectangular', core);
    const meshes = tiles.map((tile, index) =>
      createTileMesh(
        tile,
        levels[index],
        edges.get(tileKey(tile)),
        'equirectangular',
        core,
        0,
        terrain.native()
      )
    );
    try {
      const boundary = meshes.map((mesh, index) => {
        const count = mesh.vertices.length / RASTER_PLANES;
        return Array.from({ length: count }, (_, i) => i)
          .filter((i) => mesh.vertices[count * 3 + i] === 1 - index)
          .sort(
            (a, b) =>
              mesh.vertices[count * 4 + a] - mesh.vertices[count * 4 + b]
          )
          .map((i) => ({
            v: mesh.vertices[count * 4 + i],
            position: [0, 1, 2].map(
              (axis) => mesh.origin[axis] + mesh.vertices[axis * count + i]
            ),
            normal: [5, 6, 7].map((axis) => mesh.vertices[axis * count + i]),
          }));
      });
      expect(boundary[0]).toHaveLength(9);
      expect(boundary[1]).toHaveLength(9);
      for (let i = 0; i < 9; i++) {
        expect(boundary[0][i].v).toBe(boundary[1][i].v);
        expect(boundary[0][i].normal).toEqual(boundary[1][i].normal);
        for (let axis = 0; axis < 3; axis++)
          expect(
            Math.abs(
              boundary[0][i].position[axis] - boundary[1][i].position[axis]
            )
          ).toBeLessThan(0.001);
      }
    } finally {
      for (const mesh of meshes) mesh.dispose();
      edges.dispose();
      terrain.dispose();
    }
  }
);

it('bounds edge and mesh allocations before generating excessive geometry', async () => {
  const core = await createCore('scalar'),
    tile = { z: 10, x: 1024, y: 512 };
  expect(() =>
    buildMeshEdges([tile, tile], [10], 'equirectangular', core)
  ).toThrow();
  expect(() => {
    const mesh = createTileMesh(tile, 19, undefined, 'equirectangular', core);
    mesh.dispose();
  }).toThrow();
});

it.each(['scalar', 'simd'] as const)(
  'bounds %s stitched terrain vertices and varies detail across a pitched view',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    terrain.set({
      sourceId: 'test',
      id: 'world',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: -180, north: 90, east: 180, south: -90 },
      values: new Float32Array(4),
      validity: new Uint8Array(4).fill(1),
    });
    const camera = createCamera(
      core,
      { lng: 10, lat: 10, z: 1000000, bearing: 0, pitch: 59 },
      800,
      600,
      45
    );
    camera.setClip(0.1, 15000000);
    const selected = selectTiles(
      camera,
      source,
      1,
      new Set(),
      defaultQuality,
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
    try {
      expect(new Set(selected.gridZooms).size).toBeGreaterThan(1);
      let vertices = 0,
        triangles = 0;
      for (let i = 0; i < selected.tiles.length; i++) {
        const tile = selected.tiles[i],
          mesh = createTileMesh(
            tile,
            selected.gridZooms[i],
            edges.get(tileKey(tile)),
            'equirectangular',
            core,
            0,
            terrain.native()
          );
        vertices += mesh.vertices.length / RASTER_PLANES;
        triangles += mesh.indices.length / 3;
        mesh.dispose();
      }
      expect(vertices).toBeLessThanOrEqual(262144);
      expect(triangles).toBeLessThanOrEqual(1048576);
    } finally {
      edges.dispose();
      camera.dispose();
      terrain.dispose();
    }
  }
);

it('reports geometry limits when the finest dyadic grid still cannot meet the requested error', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere');
  terrain.set({
    sourceId: 'test',
    id: 'world',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -180, north: 90, east: 180, south: -90 },
    values: new Float32Array(4),
    validity: new Uint8Array(4).fill(1),
  });
  const camera = createCamera(
    core,
    { lng: 0.0001, lat: 0.0001, z: 0.1, bearing: 0, pitch: 0 },
    1,
    1,
    2
  );
  camera.setClip(0.001, 15000000);
  try {
    const selected = selectTiles(
      camera,
      source,
      1,
      new Set(),
      { ...defaultQuality, geometryErrorPixels: 1e-20 },
      0,
      terrain.native(),
      true
    );
    expect(selected.tiles.length).toBeGreaterThan(0);
    expect(selected.geometryLimited).toBe(true);
  } finally {
    camera.dispose();
    terrain.dispose();
  }
});
