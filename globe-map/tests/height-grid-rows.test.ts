// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import {
  createHeightGridFactory,
  heightGridSamplesFromRows,
} from '../src/index.ts';
import { createTerrain } from '../src/terrain.ts';

it('samples north-to-south terrain rows with distinct missing and measured zero heights', async () => {
  const terrain = createTerrain(await createCore('scalar'), 'sphere');
  try {
    const rows = [
      [null, 0, 12],
      [5, 7, 9],
    ];
    const grid = heightGridSamplesFromRows(rows);
    rows[0].fill(50);
    terrain.set({
      sourceId: 'survey',
      id: 'hill',
      revision: '1',
      verticalReference: 'sphere',
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      unit: 'meters',
      bounds: { west: 0, north: 1, east: 2, south: 0 },
      ...grid,
    });
    expect(terrain.state.getSnapshot().validSamples).toBe(5);
    const samples = terrain.sample(Float64Array.of(0, 1, 2, 0, 1, 1, 1, 0));
    expect([...samples.statuses]).toEqual([2, 1, 1, 1]);
    expect([...samples.heights]).toEqual([0, 0, 12, 5]);
  } finally {
    terrain.dispose();
  }
});

it('rejects empty, ragged, nonnumeric and unrepresentable height grid rows', () => {
  for (const rows of [
    [],
    [[]],
    [[1], [2, 3]],
    [[NaN]],
    [[Infinity]],
    [[Number.MAX_VALUE]],
    [[undefined as unknown as number]],
    [['2' as unknown as number]],
  ])
    expect(() => heightGridSamplesFromRows(rows)).toThrow(RangeError);
  expect(() => heightGridSamplesFromRows([[0]], 1)).toThrow(RangeError);
});

it('accepts correction rows with a halo and permits a retry after a shape mismatch', async () => {
  const factory = await createHeightGridFactory();
  try {
    const builder = factory.createModel({
      width: 2,
      height: 1,
      halo: 1,
      sampleLocation: 'cell-centers',
      tilingScheme: 'equirectangular',
      bounds: { west: 0, north: 1, east: 2, south: 0 },
    });
    expect(() =>
      builder.writeRows([
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
        [10, 11, 12],
      ])
    ).toThrow(RangeError);
    const rows = [
      [1, 2, 3, 4],
      [5, -0, null, 8],
      [9, 10, 11, 12],
    ];
    const grid = heightGridSamplesFromRows(rows, 1);
    expect([grid.width, grid.height, grid.halo]).toEqual([2, 1, 1]);
    builder.writeRows(rows);
    rows[1].fill(42);
    expect(builder.step(12)).toBe(true);
    const model = builder.take();
    expect(model.info()).toMatchObject({
      validCount: 11,
      minimum: -0,
      maximum: 12,
    });
    expect(model.read().values[5]).toBe(-0);
    expect(model.read().validity[6]).toBe(0);
  } finally {
    factory.release();
  }
});
