// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrain } from '../src/terrain.ts';
import { createTerrainRequests } from '../src/terrain-requests.ts';
import { defaultQuality } from '../src/quality.ts';

it.each(['scalar', 'simd'] as const)(
  'limits %s demand to a single supplied high-zoom Fuji tile before spending the request budget',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 138.7274, lat: 35.3606, z: 4000, bearing: 0, pitch: 0 },
        1024,
        768,
        45
      );
    const latitude = (v: number) =>
      (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;
    const bounds = {
      west: (14505 / 16384) * 360 - 180,
      east: (14506 / 16384) * 360 - 180,
      north: latitude(6469 / 16384),
      south: latitude(6470 / 16384),
    };
    terrain.set({
      sourceId: 'fuji',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: -12000,
      maximumMeters: 10000,
      retainPrevious: false,
      grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
    });
    const requests = createTerrainRequests(core);
    try {
      const selection = requests.select(
        camera,
        terrain.native(),
        {
          tilingScheme: 'web-mercator',
          tileSize: 256,
          minZoom: 14,
          maxZoom: 14,
          bounds,
        },
        1,
        defaultQuality
      );
      expect(selection.limited).toBe(false);
      expect(selection.tiles.map(({ z, x, y }) => ({ z, x, y }))).toEqual([
        { z: 14, x: 14505, y: 6469 },
      ]);
    } finally {
      requests.dispose();
      camera.dispose();
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'restricts %s dateline coverage across both canonical roots and ignores offscreen source bounds',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 179.99, lat: 0, z: 1000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
    const bounds = { west: 179.9, east: 180.1, north: 1, south: 0.1 };
    terrain.set({
      sourceId: 'crossing',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: 0,
      maximumMeters: 10000,
      retainPrevious: false,
      grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
    });
    const requests = createTerrainRequests(core),
      select = requests.select;
    try {
      for (const tilingScheme of ['web-mercator', 'equirectangular'] as const) {
        const options = {
          tilingScheme,
          tileSize: 256,
          minZoom: 4,
          maxZoom: 4,
          bounds,
        };
        const selected = select(
          camera,
          terrain.native(),
          options,
          1,
          defaultQuality
        );
        expect(selected.limited).toBe(false);
        expect(
          selected.tiles.map((tile) => tile.x).sort((a, b) => a - b)
        ).toEqual([0, tilingScheme === 'web-mercator' ? 15 : 31]);
        expect(
          select(
            camera,
            terrain.native(),
            { ...options, bounds: { west: -1, east: 1, north: 1, south: -1 } },
            1,
            defaultQuality
          )
        ).toEqual({ tiles: [], limited: false });
        expect(
          select(camera, terrain.native(), options, 1, defaultQuality)
        ).toEqual(selected);
      }
    } finally {
      requests.dispose();
      camera.dispose();
      terrain.dispose();
    }
  }
);

it('returns bounded immutable DEM requests in source coordinates without changing camera or terrain', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere'),
    camera = createCamera(
      core,
      { lng: 179.99, lat: 84, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
  const requests = createTerrainRequests(core),
    select = requests.select,
    options = {
      tilingScheme: 'web-mercator' as const,
      tileSize: 256,
      minZoom: 0,
      maxZoom: 6,
    };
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
  try {
    const before = terrain.state.getSnapshot(),
      view = camera.view;
    const selection = select(
      camera,
      terrain.native(),
      options,
      1,
      defaultQuality
    );
    expect(selection.tiles.length).toBeGreaterThan(0);
    expect(selection.tiles.length).toBeLessThanOrEqual(256);
    expect(Object.isFrozen(selection)).toBe(true);
    expect(Object.isFrozen(selection.tiles)).toBe(true);
    for (const tile of selection.tiles) {
      expect(Object.isFrozen(tile)).toBe(true);
      expect(Object.isFrozen(tile.bounds)).toBe(true);
      expect(tile.z).toBeLessThanOrEqual(6);
      expect(tile.x).toBeLessThan(2 ** tile.z);
      expect(tile.y).toBeLessThan(2 ** tile.z);
      expect(tile.bounds.west).toBeLessThan(tile.bounds.east);
      expect(tile.bounds.north).toBeLessThanOrEqual(85.051129);
      expect(tile.bounds.south).toBeGreaterThanOrEqual(-85.051129);
    }
    expect(terrain.state.getSnapshot()).toBe(before);
    expect(camera.view).toEqual(view);
    expect(() =>
      select(
        camera,
        terrain.native(),
        { ...options, minZoom: 7 },
        1,
        defaultQuality
      )
    ).toThrow();
    expect(() =>
      select(
        camera,
        terrain.native(),
        { ...options, tileSize: Infinity },
        1,
        defaultQuality
      )
    ).toThrow();
    expect(() =>
      select(
        camera,
        terrain.native(),
        { ...options, extra: 1 } as typeof options,
        1,
        defaultQuality
      )
    ).toThrow();
    expect(
      select(camera, 0, { ...options, maxZoom: 2 }, 1, defaultQuality)
    ).toEqual({ tiles: [], limited: false });
    expect(
      select(camera, terrain.native(), options, 1, defaultQuality).tiles
    ).toEqual(selection.tiles);
  } finally {
    requests.dispose();
    camera.dispose();
    terrain.dispose();
  }
});
