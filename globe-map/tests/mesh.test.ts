// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { createCore } from '../src/core';
const core = await createCore('auto');
import { expect, it } from 'vitest';
import {
  buildMeshEdges,
  createTileMesh,
  tileLocation,
  tileKey,
} from './mesh-fixture.ts';
import { RADIUS } from '../src/camera';

it('maps XYZ tile corners to the equator, dateline and Mercator limit', () => {
  expect(tileLocation(0, 0.5, 'web-mercator', core)).toEqual({
    lng: -180,
    lat: 0,
  });
  expect(tileLocation(1, 0.5, 'web-mercator', core)).toEqual({
    lng: 180,
    lat: 0,
  });
  expect(tileLocation(0.5, 0, 'web-mercator', core).lat).toBeCloseTo(
    85.0511287798,
    8
  );
  expect(tileLocation(0.5, 1, 'web-mercator', core).lat).toBeCloseTo(
    -85.0511287798,
    8
  );
});

it('joins a coarse edge to the same spherical points as its finer neighbors', () => {
  const coarse = { z: 2, x: 1, y: 1 };
  const fine = [
    { z: 4, x: 8, y: 4 },
    { z: 4, x: 8, y: 5 },
    { z: 4, x: 8, y: 6 },
    { z: 4, x: 8, y: 7 },
  ];
  const edges = buildMeshEdges([coarse, ...fine], 2, 'web-mercator', core);
  const mesh = createTileMesh(
    coarse,
    2,
    edges.get(tileKey(coarse)),
    'web-mercator',
    core
  );
  const count = mesh.vertices.length / RASTER_PLANES;
  const right: number[] = [];
  for (let i = 0; i < count; i++)
    if (mesh.vertices[3 * count + i] === 1)
      right.push(mesh.vertices[4 * count + i]);
  expect(right.sort((a, b) => a - b)).toEqual([0, 0.25, 0.5, 0.75, 1]);
});

it('places the mesh on a sphere with independently addressable SoA attributes', () => {
  const mesh = createTileMesh(
    { z: 2, x: 3, y: 1 },
    7,
    undefined,
    'web-mercator',
    core
  );
  const count = mesh.vertices.length / RASTER_PLANES;
  for (let i = 0; i < count; i++) {
    const position = [0, 1, 2].map(
      (axis) => mesh.origin[axis] + mesh.vertices[axis * count + i]
    );
    expect(Math.hypot(...position)).toBeCloseTo(RADIUS, 0);
    expect(mesh.vertices[3 * count + i]).toBeGreaterThanOrEqual(0);
    expect(mesh.vertices[4 * count + i]).toBeLessThanOrEqual(1);
  }
  expect(Math.max(...mesh.indices)).toBeLessThan(count);
});

it('keeps sub-millimetre relative precision in a street-level tile', () => {
  const mesh = createTileMesh(
    { z: 19, x: 465595, y: 206425 },
    19,
    undefined,
    'web-mercator',
    core
  );
  const count = mesh.vertices.length / RASTER_PLANES;
  for (let i = 0; i < count; i++) {
    const position = [0, 1, 2].map(
      (axis) => mesh.origin[axis] + mesh.vertices[axis * count + i]
    );
    expect(Math.abs(Math.hypot(...position) - RADIUS)).toBeLessThan(0.00001);
  }
});

it.each(['scalar', 'simd'] as const)(
  'owns raster SoA in %s Wasm and refreshes views after heap growth',
  async (variant) => {
    const { createCore } = await import('../src/core');
    const core = await createCore(variant);
    const mesh = createTileMesh(
      { z: 19, x: 465595, y: 206425 },
      19,
      undefined,
      'web-mercator',
      core
    );
    expect(mesh.vertices.buffer).toBe(core.memory.buffer);
    expect(mesh.indices.buffer).toBe(core.memory.buffer);
    const before = [...mesh.vertices];
    const allocation = core.allocate(8 * 1024 * 1024);
    expect(mesh.vertices.buffer).toBe(core.memory.buffer);
    expect([...mesh.vertices]).toEqual(before);
    const count = mesh.vertices.length / RASTER_PLANES;
    for (let i = 0; i < count; i++) {
      const position = [0, 1, 2].map(
        (axis) => mesh.origin[axis] + mesh.vertices[axis * count + i]
      );
      expect(Math.abs(Math.hypot(...position) - RADIUS)).toBeLessThan(0.00001);
    }
    core.api.free(allocation);
    mesh.dispose();
  }
);

it('keeps scalar and SIMD tile selection and stitched geometry equivalent', async () => {
  const { createCamera } = await import('../src/camera');
  const { selectTiles } = await import('./selection-fixture.ts');
  const { defaultQuality } = await import('../src/quality');
  const scalar = await createCore('scalar');
  const simd = await createCore('simd');
  const source = {
    tilingScheme: 'web-mercator' as const,
    urlTemplate: '/{z}/{x}/{y}',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
  };
  for (const view of [
    { pitch: 0, lng: 179.999, lat: 0, z: 100, bearing: 45 },
    { pitch: 0, lng: 899.99, lat: 35, z: 12000000, bearing: 0 },
    { pitch: 0, lng: 0, lat: 89.9, z: 12000000, bearing: 90 },
  ]) {
    const outputs = [scalar, simd].map((core) => {
      const camera = createCamera(core, view, 800, 600, 45);
      const selection = selectTiles(
        camera,
        source,
        1,
        new Set(),
        defaultQuality
      );
      camera.dispose();
      const edges = buildMeshEdges(
        selection.tiles,
        selection.gridZoom,
        'web-mercator',
        core
      );
      const geometry = selection.tiles.map((tile) => {
        const mesh = createTileMesh(
          tile,
          selection.gridZoom,
          edges.get(tileKey(tile)),
          'web-mercator',
          core
        );
        const result = {
          origin: mesh.origin,
          vertices: [...mesh.vertices],
          indices: [...mesh.indices],
        };
        mesh.dispose();
        return result;
      });
      edges.dispose();
      return { selection, geometry };
    });
    expect(outputs[1]).toEqual(outputs[0]);
  }
});
