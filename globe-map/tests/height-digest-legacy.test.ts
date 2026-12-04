// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Contract for the independently preserved legacy digest comparison fixture.
import { expect, it } from 'vitest';
import { decodeLegacyElevationGrid } from './elevation-json-legacy-fixture.ts';
import { legacyHeightGridDigest } from './height-digest-legacy-fixture.ts';
const document = {
  format: 'chronical-elevation-grid',
  version: 1,
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 0, east: 1, north: 1, south: 0 },
  values: [1, 2, 3, 4],
};
it('uses sample, mask and geographic metadata in a deterministic model content version', async () => {
  const grid = await decodeLegacyElevationGrid(
    new TextEncoder().encode(JSON.stringify(document)),
    undefined
  );
  const digest = await legacyHeightGridDigest(grid);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(
    await legacyHeightGridDigest({
      ...grid,
      values: grid.values.slice(),
      validity: grid.validity.slice(),
    })
  ).toBe(digest);
  expect(
    await legacyHeightGridDigest({ ...grid, verticalReference: 'other' })
  ).not.toBe(digest);
  expect(
    await legacyHeightGridDigest({
      ...grid,
      values: new Float32Array([2, 2, 3, 4]),
    })
  ).not.toBe(digest);
  expect(
    await legacyHeightGridDigest({
      ...grid,
      validity: new Uint8Array([0, 1, 1, 1]),
    })
  ).not.toBe(digest);
});
