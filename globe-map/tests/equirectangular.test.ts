// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera, RADIUS } from '../src/camera';
import {
  tileLocation,
  buildMeshEdges,
  createTileMesh,
  tileKey,
} from './mesh-fixture.ts';
import { selectTiles } from './selection-fixture.ts';
import { defaultQuality } from '../src/quality';
import { validateSource } from '../src/tile-store';
import { createTileStore } from './image-store-fixture.ts';
import { createLayerEngine } from '../src/layer-engine';

const source = {
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 2,
};

it.each(['scalar', 'simd'] as const)(
  'covers both equirectangular roots, poles and periodic longitude with precise %s geometry',
  async (variant) => {
    const core = await createCore(variant);
    for (const [u, v, lng, lat] of [
      [0, 0, -180, 90],
      [1, 1, 180, -90],
      [0.5, 0.5, 0, 0],
    ])
      expect(tileLocation(u, v, 'equirectangular', core)).toEqual({ lng, lat });
    const outputs = [];
    for (const view of [
      { pitch: 0, lng: 0, lat: 0, z: 50000000, bearing: 0 },
      { pitch: 0, lng: 180, lat: 0, z: 12000000, bearing: 0 },
      { pitch: 0, lng: 540, lat: 0, z: 12000000, bearing: 0 },
      { pitch: 0, lng: 0, lat: 85, z: 12000000, bearing: 70 },
      { pitch: 0, lng: 0, lat: -85, z: 12000000, bearing: 70 },
      { pitch: 0, lng: 139.7, lat: 35.7, z: 100, bearing: 0 },
    ]) {
      const camera = createCamera(core, view, 800, 600, 45);
      const selected = selectTiles(
        camera,
        source,
        1,
        new Set(),
        defaultQuality
      );
      outputs.push(selected);
      const roots = new Set(
        selected.tiles.map((tile) => Math.floor(tile.x / 2 ** tile.z))
      );
      if (view.lng === 0) expect([...roots].sort()).toEqual([0, 1]);
      expect(selected.tiles.length).toBeLessThanOrEqual(256);
      if (view.z === 100)
        expect(
          Math.max(...selected.tiles.map((tile) => tile.z))
        ).toBeGreaterThan(2);
      const edges = buildMeshEdges(
        selected.tiles,
        selected.gridZoom,
        'equirectangular',
        core
      );
      let north = false,
        south = false;
      try {
        for (const tile of selected.tiles) {
          expect(tile.x).toBeGreaterThanOrEqual(0);
          expect(tile.x).toBeLessThan(2 ** (tile.z + 1));
          expect(tile.y).toBeLessThan(2 ** tile.z);
          const mesh = createTileMesh(
              tile,
              selected.gridZoom,
              edges.get(tileKey(tile)),
              'equirectangular',
              core
            ),
            vertices = mesh.vertices,
            n = vertices.length / RASTER_PLANES;
          try {
            for (let i = 0; i < n; i++) {
              const s = vertices[n * 3 + i],
                t = vertices[n * 4 + i],
                lng = ((tile.x + s) / 2 ** (tile.z + 1)) * 360 - 180,
                lat = 90 - ((tile.y + t) / 2 ** tile.z) * 180;
              const rad = Math.PI / 180,
                expected = [
                  Math.cos(lat * rad) * Math.cos(lng * rad),
                  Math.cos(lat * rad) * Math.sin(lng * rad),
                  Math.sin(lat * rad),
                ];
              north ||= lat === 90;
              south ||= lat === -90;
              for (let c = 0; c < 3; c++) {
                expect(vertices[(5 + c) * n + i]).toBeCloseTo(expected[c], 6);
                expect(
                  Math.abs(
                    mesh.origin[c] + vertices[c * n + i] - expected[c] * RADIUS
                  )
                ).toBeLessThan(view.z === 100 ? 0.001 : 0.6);
              }
            }
          } finally {
            mesh.dispose();
          }
        }
      } finally {
        edges.dispose();
        camera.dispose();
      }
      if (view.lat > 80) expect(north).toBe(true);
      if (view.lat < -80) expect(south).toBe(true);
    }
    expect(outputs[2]).toEqual(outputs[1]);
  }
);

it('requires a known immutable source scheme and a cache capable of retaining both roots', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    for (const tilingScheme of [undefined, 'unknown', null]) {
      expect(() =>
        engine.addSource({
          ...source,
          tilingScheme,
          id: 'invalid',
          type: 'raster-xyz',
        } as never)
      ).toThrow(RangeError);
      expect(engine.getSources()).toEqual([]);
    }
    expect(() =>
      engine.addSource({
        ...source,
        id: 'too-small',
        type: 'raster-xyz',
        maxCachedTiles: 1,
      })
    ).toThrow(RangeError);
    const input = { ...source, id: 'valid', type: 'raster-xyz' as const };
    const registered = engine.addSource(input);
    expect(registered.tilingScheme).toBe('equirectangular');
    expect(Object.isFrozen(registered)).toBe(true);
    expect(() =>
      validateSource({ ...source, tilingScheme: undefined } as never)
    ).toThrow(RangeError);
  } finally {
    engine.dispose();
  }
});

it('stitches unequal equirectangular levels across both the root meridian and the periodic dateline', async () => {
  const core = await createCore('scalar');
  for (const dateline of [false, true]) {
    const coarse = { z: 1, x: dateline ? 0 : 1, y: 0 },
      fine = [0, 1, 2, 3].map((y) => ({ z: 3, x: dateline ? 15 : 8, y }));
    const edges = buildMeshEdges([coarse, ...fine], 1, 'equirectangular', core);
    const mesh = createTileMesh(
      coarse,
      1,
      edges.get(tileKey(coarse)),
      'equirectangular',
      core
    );
    try {
      const n = mesh.vertices.length / RASTER_PLANES,
        coordinates = [];
      for (let i = 0; i < n; i++)
        if (mesh.vertices[3 * n + i] === (dateline ? 0 : 1))
          coordinates.push(mesh.vertices[4 * n + i]);
      expect(coordinates.sort((a, b) => a - b)).toEqual([
        0, 0.25, 0.5, 0.75, 1,
      ]);
    } finally {
      mesh.dispose();
      edges.dispose();
    }
  }
});

it('retains two fallback roots under a two-tile cache budget and never requests imagery above level two', async () => {
  const loaded: string[] = [],
    closed: string[] = [];
  let finish: () => void = () => {};
  const store = createTileStore(
    source,
    { maxConcurrentRequests: 2, maxCachedTiles: 2 },
    () => {
      if (!store.pending()) finish();
    },
    () => {},
    async (tile) => {
      const key = tileKey(tile);
      loaded.push(key);
      return {
        width: 256,
        height: 256,
        close: () => closed.push(key),
      } as ImageBitmap;
    }
  );
  const visible = [
    { z: 14, x: 16383, y: 8192 },
    { z: 14, x: 16384, y: 8192 },
  ];
  await new Promise<void>((resolve) => {
    finish = resolve;
    store.update(visible);
  });
  expect(loaded.sort()).toEqual(['0/0/0', '0/1/0']);
  expect(store.tiles(visible).map((tile) => tile.imageTile)).toEqual([
    { z: 0, x: 0, y: 0 },
    { z: 0, x: 1, y: 0 },
  ]);
  expect(store.state().dataCount).toBe(2);
  store.dispose();
  expect(closed.sort()).toEqual(loaded);
});
