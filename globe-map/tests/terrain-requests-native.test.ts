// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrain } from '../src/terrain.ts';

it.each(['scalar', 'simd'] as const)(
  'selects %s DEM requests from source resolution without following unknown terrain geometry down to its finest grid',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 1000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
    terrain.set({
      sourceId: 'world',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: -12000,
      maximumMeters: 10000,
      retainPrevious: false,
      grids: [
        {
          id: 'coverage',
          parentId: null,
          level: 0,
          bounds: { west: -180, north: 90, east: 180, south: -90 },
          grid: null,
        },
      ],
    });
    camera.setClip(0.1, 15000000);
    let result = 0;
    try {
      result = core.api.gm_select(
        camera.pointer,
        0,
        256,
        0,
        6,
        1,
        1,
        1,
        0,
        0,
        0,
        terrain.native(),
        2,
        0
      );
      expect(result).not.toBe(0);
      const data = core.integers(result, 4 + 256 * 3);
      expect(data[0]).toBeGreaterThan(0);
      expect(data[0]).toBeLessThan(100);
      for (let i = 0; i < data[0]; i++)
        expect(data[4 + i * 3]).toBeLessThanOrEqual(6);
    } finally {
      core.api.free(result);
      camera.dispose();
      terrain.dispose();
    }
  }
);

it('keeps an unloaded high mountain candidate in DEM request selection above the reference horizon', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere'),
    camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 },
      800,
      600,
      45
    );
  terrain.set({
    sourceId: 'peak',
    revision: '1',
    verticalReference: 'sphere',
    minimumMeters: 0,
    maximumMeters: 100000,
    retainPrevious: false,
    grids: [
      {
        id: 'peak',
        parentId: null,
        level: 0,
        bounds: { west: -1, east: 1, north: 10, south: 8 },
        grid: null,
      },
    ],
  });
  camera.setClip(0.1, 15000000);
  let result = 0;
  try {
    result = core.api.gm_select(
      camera.pointer,
      1,
      256,
      0,
      6,
      1,
      1,
      1,
      0,
      0,
      0,
      terrain.native(),
      2,
      0
    );
    expect(result).not.toBe(0);
    const data = core.integers(result, 4 + 256 * 3);
    const tiles = Array.from({ length: data[0] }, (_, i) => ({
      z: data[4 + i * 3],
      x: data[5 + i * 3],
      y: data[6 + i * 3],
    }));
    expect(
      tiles.some((t) => {
        const n = 2 ** t.z;
        return (
          (t.x / n) * 180 - 180 <= 0 &&
          ((t.x + 1) / n) * 180 - 180 >= 0 &&
          90 - (t.y / n) * 180 >= 9 &&
          90 - ((t.y + 1) / n) * 180 <= 9
        );
      })
    ).toBe(true);
  } finally {
    core.api.free(result);
    camera.dispose();
    terrain.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'keeps %s HTTP demand stable when measurements arrive inside unchanged guaranteed bounds',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: -122.447, lat: 37.753, z: 20000, bearing: 0, pitch: 0 },
        1024,
        768,
        45
      );
    const bounds = { west: -180, north: 90, east: 180, south: -90 };
    const select = () => {
      const result = core.api.gm_select(
        camera.pointer,
        0,
        256,
        0,
        15,
        1,
        1,
        1,
        0,
        0,
        0,
        terrain.native(),
        2,
        0
      );
      try {
        const data = core.integers(result, 4 + 256 * 3);
        return Array.from(data.slice(0, 4 + data[0] * 3));
      } finally {
        core.api.free(result);
      }
    };
    const replace = (grid: import('globe-map').HeightGrid | null) =>
      terrain.set({
        sourceId: 'world',
        revision: grid ? 'ready' : 'pending',
        verticalReference: 'sphere',
        minimumMeters: -12000,
        maximumMeters: 10000,
        retainPrevious: false,
        grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid }],
      });
    try {
      camera.setClip(0.1, 15000000);
      replace(null);
      const pending = select();
      replace({
        sourceId: 'world',
        id: 'coverage',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        width: 3,
        height: 3,
        sampleLocation: 'nodes',
        halo: 0,
        bounds,
        values: new Float32Array(9).fill(100),
        validity: new Uint8Array(9).fill(1),
      });
      expect(select()).toEqual(pending);
      replace(null);
      expect(select()).toEqual(pending);
    } finally {
      camera.dispose();
      terrain.dispose();
    }
  }
);
