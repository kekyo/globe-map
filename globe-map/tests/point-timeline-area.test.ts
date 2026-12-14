// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrainRequests } from '../src/terrain-requests.ts';
import { defaultQuality } from '../src/quality.ts';
import { getTimelineTiles } from '../src/index.ts';
import {
  createSubscriptions,
  covers,
} from '../../examples/timeline/server/subscriptions.ts';
import type { TimelineInterest } from '../src/index.ts';

it('wraps across the date line and covers both polar caps within a tile budget', () => {
  const map = {
    getSurfaceTileRequests: () => ({
      limited: false,
      tiles: [0, 15].map((y) => ({
        z: 4,
        x: 0,
        y,
        bounds: { west: -180, east: -168.75, north: 90, south: 78.75 },
      })),
    }),
  };
  for (const maxTiles of [2, 8, 64]) {
    const tiles = getTimelineTiles(map, { maxTiles });
    expect(tiles.length).toBeLessThanOrEqual(maxTiles);
    for (const lng of [-180, 179.99])
      for (const lat of [-90, 90])
        expect(covers({ tiles, trackedIds: [] }, { id: 1, lng, lat })).toBe(
          true
        );
  }
  expect(
    getTimelineTiles({
      getSurfaceTileRequests: () => ({ limited: true, tiles: [] }),
    })
  ).toHaveLength(2);
});
it('finds entry, exit, crossing, corrections, tracked IDs and filters remote movement before sending', () => {
  const subs = createSubscriptions();
  const interest: TimelineInterest = {
    tiles: [{ z: 5, x: 32, y: 15 }],
    time: { kind: 'range', startUtcTimeMs: 2, endUtcTimeMs: 3 },
    trackedIds: [],
  };
  subs.set(1, interest);
  subs.set(2, { ...interest, trackedIds: [42] });
  subs.set(3, { ...interest, time: { kind: 'latest' } });
  const match = (left: number, right: number, id = 5, start = 0) =>
    subs.match({
      latest: false,
      start,
      end: 10,
      paths: [
        [
          { lng: left, lat: 1, id },
          { lng: right, lat: 1, id },
        ],
      ],
    });
  expect(match(1, 10)).toEqual(new Set([1, 2]));
  expect(match(-10, 1)).toEqual(new Set([1, 2]));
  expect(match(-10, 10)).toEqual(new Set([1, 2]));
  expect(match(175, -175)).toEqual(new Set());
  expect(match(175, -175, 42)).toEqual(new Set([2]));
  expect(match(-10, 10, 5, 4)).toEqual(new Set());
  subs.set(1, null);
  expect(match(-10, 10)).toEqual(new Set([2]));
});
it.each(['scalar', 'simd'] as const)(
  'preserves visible ground points when rotating and tilting (%s)',
  async (variant) => {
    const core = await createCore(variant);
    const view = { lng: 136.88, lat: 35.17, z: 4000, bearing: 0, pitch: 0 };
    const camera = createCamera(core, view, 800, 600, 45);
    const surface = createTerrainRequests(core, 'surface');
    try {
      for (const pose of [
        view,
        { ...view, lng: 179.999, pitch: 60, bearing: 37 },
        { ...view, lat: 89.99, bearing: 180, z: 300000 },
        { ...view, z: 20000000 },
      ]) {
        camera.update(pose, 800, 600);
        for (const maxTiles of [8, 64]) {
          const tiles = getTimelineTiles(
            {
              getSurfaceTileRequests: (options) =>
                surface.select(camera, 0, options, 1, defaultQuality),
            },
            { maxTiles }
          );
          expect(tiles.length).toBeLessThanOrEqual(maxTiles);
          const area = { tiles, trackedIds: ['aircraft'] };
          expect(covers(area, { id: 'aircraft', lng: -60, lat: -50 })).toBe(
            true
          );
          if (pose === view)
            expect(covers(area, { id: 49, lng: -46.63, lat: -23.55 })).toBe(
              false
            );
          for (let x = 0; x <= 800; x += 25)
            for (let y = 0; y <= 600; y += 25) {
              const point = camera.unproject({ x, y });
              if (point) expect(covers(area, { id: 1, ...point })).toBe(true);
            }
        }
      }
    } finally {
      camera.dispose();
      surface.dispose();
    }
  }
);
