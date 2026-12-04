// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { decodeRecordedTerrain } from './manual/mvt-terrain.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import { createTerrain } from '../src/terrain.ts';

it('places the recorded Tokyo terrain under the entire station pan, independently of Nagoya', async () => {
  using factory = await createHeightGridFactory();
  const scope = attachHeightGridFactory(factory, undefined, undefined);
  const terrain = createTerrain(scope.core, 'sphere');
  try {
    const bytes = await readFile(
      new URL(
        '../../examples/osm/data/terrarium/8-226-101.png',
        import.meta.url
      )
    );
    const grid = await decodeRecordedTerrain(
      'terrarium-ready',
      factory,
      bytes,
      'tokyo'
    );
    try {
      terrain.set(grid);
    } finally {
      grid.data.release();
    }
    const { statuses } = terrain.sample(
      new Float64Array([139.7671, 139.7881, 136.8815, 35.677, 35.677, 35.167])
    );
    expect(statuses[0]).toBe(1);
    expect(statuses[1]).toBe(1);
    expect(statuses[2]).not.toBe(1);
  } finally {
    terrain.dispose();
    scope.dispose();
  }
});

it('samples signed geoid heights on both sides of the date line, at the poles and in Nagoya', async () => {
  using factory = await createHeightGridFactory();
  const scope = attachHeightGridFactory(factory, undefined, undefined);
  const terrain = createTerrain(scope.core, 'sphere');
  try {
    const grid = await decodeRecordedTerrain(
      'geoid-ready',
      factory,
      await readFile(
        new URL('./fixtures/elevation/egm96-1deg.json', import.meta.url)
      )
    );
    try {
      terrain.set(grid);
    } finally {
      grid.data.release();
    }
    // At full-degree nodes the independent controls come directly from NGA's 15′ grid.
    const locations = [
      -180, 180, -179.99999, 179.99999, 95, -65, 0, 137, 136.8815, 0, 0, 0, 0,
      90, -90, 0, 35, 35.167,
    ];
    const { heights } = terrain.sample(new Float64Array(locations));
    const expected = [
      21.15, 21.15, 21.15, 21.15, 13.61, -29.53, 17.16, 37.49, 37.72,
    ];
    for (const [i, value] of expected.entries())
      expect(heights[i]).toBeCloseTo(value, 1);
  } finally {
    terrain.dispose();
    scope.dispose();
  }
});
