// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap } from './types.ts';
import type { TimelineArea } from './point-timeline-types.ts';

type Tile = TimelineArea['tiles'][number];
const world: TimelineArea['tiles'] = [
  { z: 0, x: 0, y: 0 },
  { z: 0, x: 1, y: 0 },
];
const key = ({ z, x, y }: Tile) => z + '/' + x + '/' + y;
const ancestor = (tile: Tile, z: number) => {
  const scale = 2 ** (tile.z - z);
  return { z, x: Math.floor(tile.x / scale), y: Math.floor(tile.y / scale) };
};

/** Controls the ground footprint of a subscription. */
export interface TimelineTileOptions {
  /** Tile count budget, at least two. Defaults to 64. */
  readonly maxTiles?: number;
  /** Finest allowed equirectangular level from 0 through 22. Defaults to 16. */
  readonly maxZoom?: number;
}

/** Cover the current ground footprint with a one-tile margin, coarsening to meet a budget.
 * @param map The map whose current surface is visible.
 * @param options Upper bounds on spatial detail and number of addresses.
 * @returns Stable, deduplicated addresses, including both sides of the date line.
 * @remarks Include airborne subjects by ID or use global coverage if ground bounds are insufficient. */
export const getTimelineTiles = (
  map: Pick<GlobeMap, 'getSurfaceTileRequests'>,
  options: TimelineTileOptions = {}
): TimelineArea['tiles'] => {
  const { maxTiles = 64, maxZoom = 16 } = options;
  if (
    !Number.isSafeInteger(maxTiles) ||
    maxTiles < 2 ||
    !Number.isInteger(maxZoom) ||
    maxZoom < 0 ||
    maxZoom > 22
  )
    throw new RangeError('Invalid timeline tile limits.');
  // With no trustworthy footprint we can always fall back to the two root tiles.
  for (let z = maxZoom; z >= 0; z--) {
    const result = map.getSurfaceTileRequests({
      tilingScheme: 'equirectangular',
      tileSize: 256,
      minZoom: 0,
      maxZoom: z,
    });
    if (result.limited) continue;
    if (!result.tiles.length) break;
    const tiles = new Map<string, Tile>();
    for (const tile of result.tiles) {
      const base = ancestor(tile, Math.min(z, tile.z));
      const n = 2 ** base.z;
      for (let dy = -1; dy <= 1; dy++) {
        const y = base.y + dy;
        if (y < 0 || y >= n) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const item = { z: base.z, x: (base.x + dx + 2 * n) % (2 * n), y };
          tiles.set(key(item), item);
        }
      }
    }
    const visible = [...tiles.values()].filter((tile) => {
      for (let level = 0; level < tile.z; level++)
        if (tiles.has(key(ancestor(tile, level)))) return false;
      return true;
    });
    if (visible.length <= maxTiles)
      return visible.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  }
  return world.map((t) => ({ ...t }));
};

/** Validate user-supplied geographic scope before interrupting a request.
 * @param value Caller-owned scope. @returns Detached normalized area. */
export const copyArea = (value: TimelineArea): TimelineArea => {
  const tiles = value.tiles.map(({ z, x, y }) => {
    const n = 2 ** z;
    if (
      !Number.isInteger(z) ||
      z < 0 ||
      z > 22 ||
      !Number.isInteger(x) ||
      x < 0 ||
      x >= 2 * n ||
      !Number.isInteger(y) ||
      y < 0 ||
      y >= n
    )
      throw new RangeError('Invalid timeline tile.');
    return Object.freeze({ z, x, y });
  });
  if (
    value.trackedIds.some(
      (id) => typeof id !== 'string' && !Number.isSafeInteger(id)
    )
  )
    throw new RangeError('Invalid tracked ID.');
  return {
    tiles: Object.freeze(tiles),
    trackedIds: Object.freeze([...value.trackedIds]),
  };
};
