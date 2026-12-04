// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import * as meshes from '../src/mesh.ts';
import { buildMeshEdges } from './mesh-fixture.ts';
import { TILING_EQUIRECTANGULAR } from '../src/layout.ts';

it.each(['scalar', 'simd'] as const)(
  'retains %s mesh data for native surface owners after the JS geometry is released',
  async (variant) => {
    const core = await createCore(variant);
    const tile = { z: 10, x: 1024, y: 512 };
    const pointer = core.api.gm_mesh_create(
      1,
      tile.z,
      tile.x,
      tile.y,
      12,
      0,
      0,
      0,
      0
    );
    expect(pointer).toBeGreaterThan(0);
    const mesh = meshes.retainTileMesh(core, pointer);
    mesh.dispose();
    expect(() => mesh.vertices).toThrow();
    expect(core.getMeshMemory().meshes).toBe(1);
    const uv = core.api.gm_mesh_uv(pointer, 1, 10, 1024, 512);
    try {
      expect(uv).toBeGreaterThan(0);
      expect([...core.floats(uv, 5)]).toEqual([0, 0.25, 0.5, 0.75, 1]);
    } finally {
      core.api.free(uv);
      core.api.gm_mesh_destroy(pointer);
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'picks every part of adjacent %s terrain grids without per-triangle sorting scratch',
  async (variant) => {
    const core = await createCore(variant);
    const tiles = [
      { z: 10, x: 1024, y: 512 },
      { z: 10, x: 1025, y: 512 },
    ];
    const levels = [13, 14];
    const edges = buildMeshEdges(tiles, levels, 'equirectangular', core);
    const pointers = tiles.map((tile, i) =>
      core.api.gm_mesh_create(
        TILING_EQUIRECTANGULAR,
        tile.z,
        tile.x,
        tile.y,
        levels[i],
        edges.get(meshes.tileKey(tile))!.pointer,
        i,
        100,
        0
      )
    );
    const surface = core.api.gm_surface_create();
    const input = core.allocate(8);
    try {
      core.setSurfaceObservation(true);
      const before = core.getSurfaceStatistics();
      core.integers(input, 2).set(pointers);
      expect(core.api.gm_surface_replace(surface, input, 2)).toBe(1);
      const width = 180 / 1024;
      for (let row = 0; row < 16; row++) {
        for (let col = 0; col <= 32; col++) {
          const hit = core.api.gm_surface_sample(
            surface,
            (width * col) / 16,
            (-width * (row + 0.5)) / 16
          );
          expect(hit).toBeGreaterThan(0);
          expect(Math.abs(core.doubles(hit, 7)[4] - 100)).toBeLessThan(0.3);
        }
      }
      expect(core.getSurfaceStatistics().buildScratchBytesRequested).toBe(
        before.buildScratchBytesRequested
      );
    } finally {
      core.api.free(input);
      core.api.gm_surface_destroy(surface);
      for (const mesh of pointers) core.api.gm_mesh_destroy(mesh);
      edges.dispose();
    }
  }
);
