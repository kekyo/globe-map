// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { decodeTerrainTile } from '../src/terrain-tile-decoder.ts';
import { terrariumTile } from '../../examples/osm/terrarium.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import { createTerrain } from '../src/terrain.ts';

it.each([
  ['Mount Fuji', 138.7275, 35.36083, 3704, 501],
  ['Kilimanjaro', 37.35333, -3.07583, 5784, 1890],
  ['Matterhorn', 7.65861, 45.97639, 3798, 2245],
  ['Aconcagua', -70.01083, -32.6532, 6677, 4237],
] as const)(
  'renders terrain in metres at the summit and 15 km south of %s',
  async (_, lng, lat, summit, south) => {
    using factory = await createHeightGridFactory();
    const scope = attachHeightGridFactory(factory, undefined, undefined);
    const ground = createTerrain(scope.core, 'sphere');
    try {
      for (const [latitude, expected] of [
        [lat, summit],
        [lat - 15 / 111.32, south],
      ]) {
        const x = Math.floor(((lng + 180) / 360) * 256);
        const y = Math.floor(
          (1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) * 128
        );
        const tile = terrariumTile(8, x, y);
        const bytes = await readFile(
          `../examples/osm/data/terrarium/8-${x}-${y}.png`
        );
        using samples = await decodeTerrainTile(
          factory,
          bytes,
          256,
          'terrarium',
          new AbortController().signal
        );
        using data = factory.createGrid(samples, {
          width: 256,
          height: 256,
          tilingScheme: 'web-mercator',
          sampleLocation: 'cell-centers',
          halo: 0,
          bounds: tile.bounds,
        });
        ground.set({
          sourceId: 'terrain-tiles',
          id: 'tile',
          revision: '1',
          verticalReference: 'sphere',
          unit: 'meters',
          data,
        });
        const result = ground.sample(Float64Array.of(lng, latitude));
        expect([...result.statuses]).toEqual([1]);
        expect(Math.round(result.heights[0])).toBe(expected);
      }
    } finally {
      ground.dispose();
      scope.dispose();
    }
  }
);
