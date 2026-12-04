// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Contracts for the independently preserved legacy comparison fixture.
import { expect, it } from 'vitest';
import { decodeLegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const grid = () => ({
  format: 'chronical-elevation-grid',
  version: 1,
  verticalReference: 'unknown',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 179, north: 1, east: 181, south: -1 },
  values: [0, -1.25, null, 6000],
});
const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

it('keeps local zero, negative height, missing data and unresolved datum distinct', async () => {
  const result = await decodeLegacyElevationGrid(bytes(grid()), undefined);
  expect(result).toMatchObject({
    verticalReference: 'unknown',
    unit: 'meters',
    sampleLocation: 'nodes',
    halo: 0,
    bounds: grid().bounds,
  });
  expect([...result.values]).toEqual([0, -1.25, 0, 6000]);
  expect([...result.validity]).toEqual([1, 1, 0, 1]);
  expect(result).not.toHaveProperty('sourceId');
  expect(result).not.toHaveProperty('format');
});

it('supports cell centers and one-cell halo without extending geographic coverage', async () => {
  const input = {
    ...grid(),
    sampleLocation: 'cell-centers',
    width: 1,
    height: 1,
    halo: 1,
    values: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  };
  const result = await decodeLegacyElevationGrid(bytes(input), undefined);
  expect(result.values).toHaveLength(9);
  expect(result.width).toBe(1);
  expect(result.bounds).toEqual(input.bounds);
});

it('rejects malformed or oversized local grids before producing a decoded grid', async () => {
  const good = grid();
  const invalid = [
    { ...good, sourceId: 'runtime' },
    { ...good, format: 'other' },
    { ...good, version: 2 },
    { ...good, unit: 'feet' },
    { ...good, verticalReference: '' },
    { ...good, width: 1 },
    { ...good, height: 1.5 },
    { ...good, halo: 2 },
    { ...good, values: [1, 2] },
    { ...good, values: [true, 0, 0, 0] },
    { ...good, values: [-6378137, 0, 0, 0] },
    { ...good, values: [1e40, 0, 0, 0] },
    { ...good, width: 1048577 },
    { ...good, bounds: { ...good.bounds, east: 540 } },
    { ...good, bounds: { ...good.bounds, north: 91 } },
    {
      ...good,
      tilingScheme: 'web-mercator',
      bounds: { west: 0, east: 1, north: 89, south: 88 },
    },
  ];
  for (const input of invalid)
    await expect(
      decodeLegacyElevationGrid(bytes(input), undefined)
    ).rejects.toThrow();
  await expect(
    decodeLegacyElevationGrid(new Uint8Array(16 * 1024 * 1024 + 1), undefined)
  ).rejects.toThrow(/size|16 MiB/i);
  await expect(
    decodeLegacyElevationGrid(new Uint8Array([0xff]), undefined)
  ).rejects.toThrow();
});

it('honors cancellation before and during local conversion', async () => {
  const abort = new AbortController();
  abort.abort();
  await expect(
    decodeLegacyElevationGrid(bytes(grid()), abort.signal)
  ).rejects.toMatchObject({ name: 'AbortError' });
  const current = new AbortController(),
    pending = decodeLegacyElevationGrid(
      bytes({
        ...grid(),
        width: 256,
        height: 256,
        values: new Array(65536).fill(1),
      }),
      current.signal
    );
  current.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('rejects nonnumeric local heights consistently before object coercion', async () => {
  for (const value of [true, '1', {}, [], { toString: 0 }, [{ toString: 0 }]]) {
    await expect(
      decodeLegacyElevationGrid(
        bytes({ ...grid(), values: [value, 0, 0, 0] }),
        undefined
      )
    ).rejects.toThrow(RangeError);
  }
});
