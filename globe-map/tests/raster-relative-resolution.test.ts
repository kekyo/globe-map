// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { defaultQuality } from '../src/quality.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { createTerrain } from '../src/terrain.ts';
import { createImageStoreFixture } from './image-store-fixture.ts';
import { readRasterDisplayTiles } from './raster-source-fixture.ts';
import { selectTiles } from './selection-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  'preserves nearby %s imagery within the default budget at a shallow viewing angle',
  async (variant) => {
    const core = await createCore(variant);
    const source = {
      tilingScheme: 'web-mercator' as const,
      urlTemplate: '/relative-resolution/{z}/{x}/{y}.png',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 19,
    };
    const view = { lng: 138.295, lat: 35.9055, z: 500, bearing: 0, pitch: 59 };
    const camera = createCamera(core, view, 1508, 810, 45);
    let alive = 0;
    const store = createImageStoreFixture(
      core,
      source,
      { maxConcurrentRequests: 6, maxCachedTiles: 192 },
      () => {},
      (error) => {
        throw error;
      },
      async () => {
        ++alive;
        return {
          width: 256,
          height: 256,
          close: () => {
            --alive;
          },
        } as ImageBitmap;
      }
    );
    try {
      let splits = new Set<string>();
      for (const next of [view, { ...view, lng: 138.296, z: 450 }, view]) {
        camera.update(next, 1508, 810);
        const selected = selectTiles(camera, source, 1, splits, defaultQuality);
        splits = selected.splits;
        expect(selected.tiles.length).toBeGreaterThan(192);
        store.update(selected.tiles);
        // The immediate loader and its complete microtask chain settle before
        // the next event-loop turn; no elapsed-time loading assumption is needed.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(store.pending()).toBe(false);
        const rendered = store.tiles(selected.tiles);
        expect(rendered).toHaveLength(selected.tiles.length);
        expect(alive).toBeLessThanOrEqual(192);
        for (const row of rendered)
          expect(
            row.imageTile.z,
            JSON.stringify(row.tile)
          ).toBeGreaterThanOrEqual(row.tile.z - 1);

        const point = camera.unproject({ x: 754, y: 780 })!;
        const u = (point.lng + 180) / 360;
        const v =
          (1 - Math.asinh(Math.tan((point.lat * Math.PI) / 180)) / Math.PI) / 2;
        const near = rendered.find(
          ({ tile }) =>
            Math.floor(u * 2 ** tile.z) === tile.x &&
            Math.floor(v * 2 ** tile.z) === tile.y
        );
        expect(near?.imageTile.z).toBeGreaterThanOrEqual(17);
      }
    } finally {
      store.dispose();
      camera.dispose();
    }
    expect(alive).toBe(0);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
  }
);

it.each([
  ['scalar', 256],
  ['simd', 256],
  ['scalar', 2048],
  ['simd', 2048],
] as const)(
  'resolves detailed %s imagery (%i px tiles) on both sides of partial terrain after zooming back out',
  async (variant, tileSize) => {
    const core = await createCore(variant);
    const terrain = createTerrain(core, 'sphere');
    const overview = { lng: 138.8, lat: 38, z: 900000, pitch: 0, bearing: 0 };
    const width = 2274,
      height = 1593;
    const camera = createCamera(core, overview, width, height, 45);
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
    } as unknown as WebGL2RenderingContext;
    const owner = createRasterSourceState(
      {
        id: 'map',
        type: 'raster-xyz',
        tilingScheme: 'web-mercator',
        urlTemplate: '/imagery/{z}/{x}/{y}.png',
        tileSize,
        minZoom: 0,
        maxZoom: 19,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const display = owner.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    try {
      vi.stubGlobal('fetch', async () => new Response('image'));
      vi.stubGlobal('createImageBitmap', async () => ({
        width: tileSize,
        height: tileSize,
        close: () => {},
      }));
      // A single resident DEM tile ends just north of Aomori and west of Osaka.
      const latitude = (v: number) =>
        (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;
      terrain.set({
        sourceId: 'partial',
        id: '5/28/12',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'web-mercator',
        width: 4,
        height: 4,
        sampleLocation: 'cell-centers',
        halo: 0,
        bounds: {
          west: 135,
          east: 146.25,
          north: latitude(12 / 32),
          south: latitude(13 / 32),
        },
        values: new Float32Array(16).fill(1200),
        validity: new Uint8Array(16).fill(1),
      });
      for (const lng of [140.75, 135.1]) {
        for (const view of [
          { ...overview, z: 100000 },
          { ...overview, lng, z: 100000 },
          overview,
        ]) {
          camera.update(view, width, height);
          owner.select(camera, 1, defaultQuality, terrain.native());
          owner.prepare(camera);
          await new Promise<void>((done) => setImmediate(done));
        }
        expect(owner.source.getState()).toMatchObject({
          loading: false,
          error: undefined,
        });
        const drawn = readRasterDisplayTiles(core, display);
        for (const [lng, lat] of [
          [140.75, 40.8],
          [140.7, 41.15],
          [135.1, 35.4],
          [134.85, 35.45],
          [138.8, 38],
        ]) {
          const u = (lng + 180) / 360;
          const v =
            (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
          const row = drawn.find(
            ({ tile }) =>
              Math.floor(u * 2 ** tile.z) === tile.x &&
              Math.floor(v * 2 ** tile.z) === tile.y
          );
          expect(row, `imagery at ${lng}, ${lat}`).toBeDefined();
          const z = row!.imageTile.z;
          const start = camera.project({ lng, lat })!;
          const end = camera.project({
            lng: lng + 360 / (2 ** z * tileSize),
            lat,
          })!;
          const pixelsPerTexel = Math.hypot(end.x - start.x, end.y - start.y);
          expect(
            pixelsPerTexel,
            `z${z} imagery at ${lng}, ${lat}`
          ).toBeLessThanOrEqual(2);
        }
      }
    } finally {
      owner.dispose();
      camera.dispose();
      terrain.dispose();
      vi.unstubAllGlobals();
    }
  }
);
