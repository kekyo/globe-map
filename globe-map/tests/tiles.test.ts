// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { createCore } from '../src/core';
const core = await createCore('auto');
import { defaultQuality } from '../src/quality';
import { expect, it } from 'vitest';
import { buildMeshEdges, createTileMesh, tileKey } from './mesh-fixture.ts';
import { createCamera, RADIUS } from '../src/camera';
import { selectTiles } from './selection-fixture.ts';
import { createTileStore } from './image-store-fixture.ts';
import type { TileId } from './mesh-fixture.ts';

const source = {
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 19,
};
const view = { pitch: 0, lng: 139.7, lat: 35.7, z: 10000, bearing: 0 };

it('selects greater detail for lower altitude and larger drawing buffers', () => {
  const choose = (z: number, height: number, dpr: number) =>
    selectTiles(
      createCamera(core, { ...view, z }, height * 1.5, height, 45),
      source,
      dpr,
      new Set(),
      defaultQuality
    );
  const zoom = (selection: ReturnType<typeof selectTiles>) =>
    Math.max(...selection.tiles.map((t) => t.z));
  expect(zoom(choose(5000, 600, 1))).toBe(zoom(choose(10000, 600, 1)) + 1);
  expect(zoom(choose(10000, 1200, 1))).toBe(zoom(choose(10000, 600, 1)) + 1);
  expect(zoom(choose(10000, 600, 2))).toBe(zoom(choose(10000, 600, 1)) + 1);
});

it('keeps the whole globe when the viewport corners are all space', () => {
  const camera = createCamera(core, { ...view, z: 50_000_000 }, 800, 600, 45);
  const selection = selectTiles(camera, source, 1, new Set(), defaultQuality);
  expect(selection.tiles.length).toBeGreaterThan(0);
  expect(selection.tiles.length).toBeLessThan(200);
});

it('bounds geometry allocation at minimum altitude and low source zoom', () => {
  for (const lat of [0, 35.7, 80, 85, 89.9, -89.9])
    for (const z of [100, 10000, 12000000]) {
      const result = selectTiles(
        createCamera(core, { ...view, lat, z }, 1200, 800, 45),
        { ...source, maxZoom: 2 },
        2,
        new Set(),
        defaultQuality
      );
      expect(result.tiles.length).toBeLessThanOrEqual(256);
      for (const tile of result.tiles)
        expect(result.gridZoom - tile.z).toBeLessThanOrEqual(5);
    }
});

it('keeps detail stable at a zoom boundary and uses multiple levels across the sphere', () => {
  const camera = createCamera(core, { ...view, z: 12000000 }, 1600, 1000, 45);
  const first = selectTiles(camera, source, 1, new Set(), defaultQuality);
  expect(new Set(first.tiles.map((tile) => tile.z)).size).toBeGreaterThan(1);
  const next = selectTiles(
    createCamera(core, { ...view, z: 12000001 }, 1600, 1000, 45),
    source,
    1,
    first.splits,
    defaultQuality
  );
  expect(next.tiles).toEqual(first.tiles);
});

it('evicts decoded images within the budget and reports a failure only once per visible request', async () => {
  let alive = 0;
  let peak = 0;
  let errors = 0;
  let attempts = 0;
  const store = createTileStore(
    source,
    { maxConcurrentRequests: 1, maxCachedTiles: 3 },
    () => {},
    () => {
      errors++;
    },
    async (tile) => {
      attempts++;
      if (tile.x === 3) throw new Error('Unavailable');
      alive++;
      peak = Math.max(peak, alive);
      return {
        width: 256,
        height: 256,
        close: () => {
          alive--;
        },
      } as ImageBitmap;
    }
  );
  for (const x of [0, 1, 2, 3]) {
    store.update([{ z: 2, x, y: 1 }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(store.pending()).toBe(false);
    expect(alive).toBeLessThanOrEqual(3);
  }
  const before = attempts;
  store.update([{ z: 2, x: 3, y: 1 }]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(attempts).toBe(before);
  expect(errors).toBe(1);
  expect(peak).toBeLessThanOrEqual(4); // One newly decoded image before LRU eviction.
  store.dispose();
  expect(alive).toBe(0);
});

it('culls the far side, wraps tile addresses, and covers visible polar imagery', () => {
  const choose = (lng: number, lat: number, z: number) =>
    selectTiles(
      createCamera(core, { ...view, lng, lat, z }, 800, 600, 45),
      source,
      1,
      new Set(),
      defaultQuality
    );
  const a = choose(179.9, 0, 100000);
  const b = choose(899.9, 0, 100000);
  expect(a.tiles).toEqual(b.tiles);
  for (const tile of a.tiles) {
    expect(tile.x).toBeGreaterThanOrEqual(0);
    expect(tile.x).toBeLessThan(2 ** tile.z);
    expect(tile.z).toBeGreaterThan(3);
  }
  expect(choose(0, 89.9, 12000000).tiles.length).toBeGreaterThan(0);
  expect(choose(0, 89.9, 100).tiles.length).toBe(0);
});

it('limits requests, deduplicates, cancels obsolete work, and keeps ancestor fallback', async () => {
  const pending: {
    tile: TileId;
    signal: AbortSignal;
    finish: (image: ImageBitmap) => void;
  }[] = [];
  let closed = 0;
  const image = (): ImageBitmap =>
    ({
      width: 256,
      height: 256,
      close: () => {
        closed++;
      },
    }) as ImageBitmap;
  const store = createTileStore(
    source,
    { maxConcurrentRequests: 2, maxCachedTiles: 3 },
    () => {},
    () => {},
    async (tile, signal) =>
      await new Promise((resolve) =>
        pending.push({ tile, signal, finish: resolve })
      )
  );
  const tiles = [
    { z: 2, x: 3, y: 1 },
    { z: 2, x: 2, y: 1 },
  ];
  store.update(tiles);
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(pending).toHaveLength(2);
  store.update(tiles);
  expect(pending).toHaveLength(2);
  pending[0].finish(image());
  await new Promise<void>((resolve) => setImmediate(resolve));
  const fallback = store.tiles(tiles);
  expect(fallback).toHaveLength(2);
  expect(fallback[0].imageTile.z).toBe(0);
  store.update([{ z: 2, x: 0, y: 3 }]);
  expect(pending.some((request) => request.signal.aborted)).toBe(true);
  store.dispose();
  for (const request of pending.slice(1)) request.finish(image());
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(closed).toBe(pending.length);
  expect(store.pending()).toBe(false);
});

it('controls image density independently of spherical mesh accuracy', () => {
  // At this altitude, imagery boundaries are coarser than the geometry grid.
  const camera = createCamera(core, { ...view, z: 12000000 }, 1200, 800, 45);
  const normal = selectTiles(camera, source, 1, new Set(), {
    geometryErrorPixels: 0.3,
    tileResolutionScale: 1,
  });
  const detailed = selectTiles(camera, source, 1, new Set(), {
    geometryErrorPixels: 0.3,
    tileResolutionScale: 2,
  });
  expect(Math.max(...detailed.tiles.map((tile) => tile.z))).toBe(
    Math.max(...normal.tiles.map((tile) => tile.z)) + 1
  );
  expect(detailed.gridZoom).toBe(normal.gridZoom);
  const smooth = selectTiles(camera, source, 1, new Set(), {
    geometryErrorPixels: 0.075,
    tileResolutionScale: 1,
  });
  const tile = normal.tiles[0];
  const coarseMesh = createTileMesh(
    tile,
    normal.gridZoom,
    undefined,
    'web-mercator',
    core
  );
  const smoothMesh = createTileMesh(
    tile,
    smooth.gridZoom,
    undefined,
    'web-mercator',
    core
  );
  const error = (mesh: ReturnType<typeof createTileMesh>): number => {
    const count = mesh.vertices.length / RASTER_PLANES;
    let maximum = 0;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = mesh.indices[i];
      const b = mesh.indices[i + 1];
      const midpoint = [0, 1, 2].map(
        (axis) =>
          mesh.origin[axis] +
          (mesh.vertices[axis * count + a] + mesh.vertices[axis * count + b]) /
            2
      );
      maximum = Math.max(maximum, RADIUS - Math.hypot(...midpoint));
    }
    return maximum;
  };
  expect(error(smoothMesh)).toBeLessThan(error(coarseMesh) / 2);
});

it('bounds mesh allocation even when the requested error cannot fit the tile budget', () => {
  for (const lat of [0, 80, 89.9])
    for (const z of [100, 12000000]) {
      const selection = selectTiles(
        createCamera(core, { ...view, lat, z }, 4096, 2160, 45),
        { ...source, maxZoom: 2 },
        4,
        new Set(),
        { geometryErrorPixels: 1e-200, tileResolutionScale: 1e200 }
      );
      expect(selection.geometryLimited).toBe(selection.tiles.length > 0);
      expect(selection.tiles.length).toBeLessThanOrEqual(256);
      expect(Number.isFinite(selection.gridZoom)).toBe(true);
      for (const tile of selection.tiles)
        expect(selection.gridZoom - tile.z).toBeLessThanOrEqual(5);
      const edges = buildMeshEdges(
        selection.tiles,
        selection.gridZoom,
        'web-mercator',
        core
      );
      let vertices = 0;
      for (const tile of selection.tiles) {
        const mesh = createTileMesh(
          tile,
          selection.gridZoom,
          edges.get(tileKey(tile)),
          'web-mercator',
          core
        );
        vertices += mesh.vertices.length / RASTER_PLANES;
        expect(mesh.vertices.every(Number.isFinite)).toBe(true);
      }
      expect(vertices).toBeLessThanOrEqual(600000);
    }
});

it('keeps request and image budgets while switching quality and using ancestor imagery', async () => {
  let active = 0;
  let peakActive = 0;
  let images = 0;
  let peakImages = 0;
  const requested: TileId[] = [];
  const limitedSource = { ...source, maxZoom: 2 };
  const store = createTileStore(
    limitedSource,
    { maxConcurrentRequests: 2, maxCachedTiles: 8 },
    () => {},
    (error) => {
      throw error;
    },
    async (tile) => {
      requested.push(tile);
      active++;
      peakActive = Math.max(peakActive, active);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      active--;
      images++;
      peakImages = Math.max(peakImages, images);
      return {
        width: 256,
        height: 256,
        close: () => {
          images--;
        },
      } as ImageBitmap;
    }
  );
  try {
    for (const scale of [0.25, 4, 0.5, 2]) {
      const selection = selectTiles(
        createCamera(core, { ...view, z: 12000000 }, 1200, 800, 45),
        limitedSource,
        2,
        new Set(),
        {
          geometryErrorPixels: 0.3 / scale,
          tileResolutionScale: scale,
        }
      );
      store.update(selection.tiles);
      while (store.pending())
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(store.tiles(selection.tiles)).toHaveLength(selection.tiles.length);
      expect(images).toBeLessThanOrEqual(8);
    }
    expect(peakActive).toBeLessThanOrEqual(2);
    expect(peakImages).toBeLessThanOrEqual(10); // At most two decoded responses before eviction.
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((tile) => tile.z <= 2)).toBe(true);
  } finally {
    store.dispose();
  }
  expect(images).toBe(0);
});

it('keeps nearby imagery for every visible patch when a 4K view exceeds the decoded image budget', async () => {
  const closerCamera = createCamera(core, { ...view, z: 900 }, 3840, 2124, 45);
  const closer = selectTiles(
    closerCamera,
    source,
    1,
    new Set(),
    defaultQuality
  );
  const camera = createCamera(core, { ...view, z: 1200 }, 3840, 2124, 45);
  const selection = selectTiles(
    camera,
    source,
    1,
    closer.splits,
    defaultQuality
  );
  closerCamera.dispose();
  const limits = { maxConcurrentRequests: 6, maxCachedTiles: 192 };
  expect(selection.tiles.length).toBeGreaterThan(limits.maxCachedTiles);
  let alive = 0;
  const store = createTileStore(
    source,
    limits,
    () => {},
    (error) => {
      throw error;
    },
    async () => {
      alive++;
      return {
        width: 256,
        height: 256,
        close: () => {
          alive--;
        },
      } as ImageBitmap;
    }
  );
  try {
    store.update(selection.tiles);
    while (store.pending())
      await new Promise<void>((resolve) => setImmediate(resolve));
    const rendered = store.tiles(selection.tiles);
    expect(rendered).toHaveLength(selection.tiles.length);
    expect(alive).toBeLessThanOrEqual(limits.maxCachedTiles);
    const missing = rendered.filter(
      (raster) => raster.tile.z - raster.imageTile.z > 1
    );
    expect(
      missing.map((raster) => ({ tile: raster.tile, image: raster.imageTile })),
      'Detailed coverage must not fall back to a world-scale pixel when only one coarser level fits the budget'
    ).toEqual([]);
  } finally {
    store.dispose();
    camera.dispose();
  }
  expect(alive).toBe(0);
});

it('retains displayed imagery until its budgeted replacement has loaded', async () => {
  const original = [
    { z: 6, x: 40, y: 20 },
    { z: 6, x: 41, y: 20 },
    { z: 6, x: 42, y: 20 },
  ];
  let hold = false;
  const pending: (() => void)[] = [];
  const frames: number[][] = [];
  let alive = 0;
  const store = createTileStore(
    source,
    { maxConcurrentRequests: 1, maxCachedTiles: 4 },
    () => {
      if (hold)
        frames.push(store.tiles(original).map((raster) => raster.imageTile.z));
    },
    (error) => {
      throw error;
    },
    async () => {
      if (hold) await new Promise<void>((resolve) => pending.push(resolve));
      alive++;
      return {
        width: 256,
        height: 256,
        close: () => {
          alive--;
        },
      } as ImageBitmap;
    }
  );
  try {
    store.update(original);
    while (store.pending())
      await new Promise<void>((resolve) => setImmediate(resolve));
    expect(store.tiles(original).map((raster) => raster.imageTile.z)).toEqual([
      6, 6, 6,
    ]);
    hold = true;
    store.update([{ z: 6, x: 43, y: 20 }, ...original]);
    while (store.pending()) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      pending.shift()?.();
    }
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).toHaveLength(original.length);
      expect(
        Math.min(...frame),
        'A previously displayed region lost its nearby imagery while another response completed'
      ).toBeGreaterThanOrEqual(5);
    }
    expect(alive).toBeLessThanOrEqual(4);
  } finally {
    store.dispose();
  }
  expect(alive).toBe(0);
});
