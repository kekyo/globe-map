// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { HeightGrid, TerrainTileRequest } from 'globe-map';

/** One normalized JS interior used by the independent pre-cutover halo oracle. */
export interface JavaScriptHaloTile {
  /** Geographic XYZ identity and original bounds. */
  readonly tile: TerrainTileRequest;
  /** Null denotes an absent tile; a present all-zero mask is acquired NoData. */
  readonly grid: HeightGrid | null;
}

/** Reproduces the pre-cutover application's halo arithmetic without native calls.
 * @param record Centre tile. @param records Available same-source tile interiors.
 * @param revision Revision assigned to the resulting JS grid.
 * @returns A separate halo grid, the original nodes grid, or null.
 * @remarks Kept from elevation-source.ts at 110f60b. This deliberately independent
 * reference covers direction fallback, wrapping and copy order, not HTTP or
 * acquisition scheduling; those remain source integration-test responsibilities. */
export const javaScriptNeighborHalo = (
  record: JavaScriptHaloTile,
  records: ReadonlyMap<string, JavaScriptHaloTile>,
  revision: string
): HeightGrid | null => {
  // Assemble a two-sample border from normalized same-zoom neighbors. One sample
  // supports bilinear heights; the second lets the lighting gradient use the same
  // central difference on both sides. Cached interiors remain halo-free; the old
  // source kept these arrays only through setTerrain's copy.
  // Missing neighbors use the closest available edge, while an acquired NoData
  // sample keeps its mask and must never turn into a measured zero.
  const grid = record.grid;
  if (!grid || grid.sampleLocation !== 'cell-centers') return grid;
  const { width, height } = grid,
    halo = 2,
    stride = width + 2 * halo;
  const values = new Float32Array(stride * (height + 2 * halo));
  const validity = new Uint8Array(values.length);
  for (let y = 0; y < height; y++) {
    values.set(
      grid.values.subarray(y * width, (y + 1) * width),
      (y + halo) * stride + halo
    );
    validity.set(
      grid.validity.subarray(y * width, (y + 1) * width),
      (y + halo) * stride + halo
    );
  }
  const rows = 2 ** record.tile.z,
    columns = rows * (grid.tilingScheme === 'equirectangular' ? 2 : 1);
  const neighbors = new Map<
    string,
    { grid: HeightGrid; dx: number; dy: number }
  >();
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const y = record.tile.y + dy;
      if (y < 0 || y >= rows) continue;
      const x = (record.tile.x + dx + columns) % columns;
      const neighbor = records.get(`${record.tile.z}/${x}/${y}`)?.grid;
      if (neighbor) neighbors.set(`${dx}/${dy}`, { grid: neighbor, dx, dy });
    }
  const border = (x: number, y: number): void => {
    const dx = x < 0 ? -1 : x >= width ? 1 : 0;
    const dy = y < 0 ? -1 : y >= height ? 1 : 0;
    // At a pole, retain the horizontal neighbor while clamping only latitude.
    const source =
      neighbors.get(`${dx}/${dy}`) ??
      neighbors.get(`${dx}/0`) ??
      neighbors.get(`0/${dy}`) ??
      neighbors.get('0/0')!;
    const sx =
      source.dx < 0
        ? width + x
        : source.dx > 0
          ? x - width
          : Math.max(0, Math.min(width - 1, x));
    const sy =
      source.dy < 0
        ? height + y
        : source.dy > 0
          ? y - height
          : Math.max(0, Math.min(height - 1, y));
    const from = sy * width + sx,
      to = (y + halo) * stride + x + halo;
    values[to] = source.grid.values[from];
    validity[to] = source.grid.validity[from];
  };
  for (let x = -halo; x < width + halo; x++) {
    for (let edge = 0; edge < halo; edge++) {
      border(x, -halo + edge);
      border(x, height + edge);
    }
  }
  for (let y = 0; y < height; y++) {
    for (let edge = 0; edge < halo; edge++) {
      border(-halo + edge, y);
      border(width + edge, y);
    }
  }
  return { ...grid, halo, revision, values, validity };
};
