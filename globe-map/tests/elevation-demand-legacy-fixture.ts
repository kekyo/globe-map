// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Independent wanted-set oracle copied from chronical-decade/src/elevation-source.ts
 * at f324860. Types and the enclosing refresh adapter are independent; key,
 * tileBounds, intersects, operation order and existing algorithm comments remain.
 * No product, native or observation helpers are imported. */

/** Geographic bounds in degrees, allowing east beyond the dateline. */
export interface LegacyDemandBounds {
  /** Western longitude. */
  west: number;
  /** Northern latitude. */
  north: number;
  /** Eastern longitude. */
  east: number;
  /** Southern latitude. */
  south: number;
}
/** Immutable source fields used by legacy wanted preparation. */
export interface LegacyDemandSettings {
  /** Tile projection. */
  tilingScheme: 'web-mercator' | 'equirectangular';
  /** Sample registration. */
  sampleLocation: 'nodes' | 'cell-centers';
  /** Interior square edge size. */
  tileSize: number;
  /** Minimum provider zoom. */
  minZoom: number;
  /** Maximum provider zoom. */
  maxZoom: number;
}
/** Selected or prepared tile metadata. */
export interface LegacyDemandTile {
  /** Zoom. */
  z: number;
  /** Canonical column. */
  x: number;
  /** Canonical row. */
  y: number;
  /** Geographic coverage. */
  bounds: LegacyDemandBounds;
}
const maximumGrids = 64,
  maximumGridBytes = 24 * 1024 * 1024;
const key = (tile: Pick<LegacyDemandTile, 'z' | 'x' | 'y'>): string =>
  `${tile.z}/${tile.x}/${tile.y}`;
const tileBounds = (
  z: number,
  x: number,
  y: number,
  scheme: LegacyDemandSettings['tilingScheme']
): LegacyDemandBounds => {
  const rows = 2 ** z,
    columns = rows * (scheme === 'equirectangular' ? 2 : 1);
  const latitude = (v: number) =>
    scheme === 'equirectangular'
      ? 90 - 180 * v
      : (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;
  return {
    west: (x / columns) * 360 - 180,
    east: ((x + 1) / columns) * 360 - 180,
    north: latitude(y / rows),
    south: latitude((y + 1) / rows),
  };
};
const intersects = (a: LegacyDemandBounds, b: LegacyDemandBounds): boolean => {
  if (a.north <= b.south || a.south >= b.north) return false;
  for (const turn of [-360, 0, 360])
    if (a.west + turn < b.east && a.east + turn > b.west) return true;
  return false;
};

/** Preserve the old bounds calculation for independent fixture inputs.
 * @param z Zoom. @param x Column. @param y Row. @param scheme Projection.
 * @returns Recomputed geographic bounds. */
export const legacyElevationTileBounds = tileBounds;

/** Run only the frozen pure wanted-set portion of refresh.
 * @param source Provider settings. @param bounds Declared source coverage.
 * @param selection Ordered selected leaves and upstream capacity flag.
 * @returns Ordered wanted rows, row budget, limit flag and final common zoom cap. */
export const legacyElevationDemand = (
  source: LegacyDemandSettings,
  bounds: LegacyDemandBounds,
  selection: { tiles: readonly LegacyDemandTile[]; limited: boolean }
) => {
  const input = { bounds };
  const budget = Math.min(
    maximumGrids,
    Math.floor(
      maximumGridBytes /
        ((source.tileSize +
          (source.sampleLocation === 'cell-centers' ? 4 : 0)) **
          2 *
          5)
    )
  );
  let wanted = new Map<string, LegacyDemandTile>();
  let limited = selection.limited;
  const leaves = selection.tiles.filter((tile) =>
    intersects(tile.bounds, input.bounds)
  );
  // Reduce the whole requested region before applying the cache budget. Taking
  // the first N leaves instead favors large peripheral tiles over small refined
  // tiles in the center and leaves a rectangular hole backed only by the root.
  let maximumZoom = Math.max(source.minZoom, ...leaves.map((tile) => tile.z));
  for (;;) {
    const candidate = new Map<string, LegacyDemandTile>();
    for (const tile of leaves) {
      const leafZoom = Math.min(tile.z, maximumZoom);
      // Sparse parent chains keep the finest available leaf even for large
      // source tiles; every entry still has a coarse fallback ancestor.
      const levels = [
        ...new Set([
          source.minZoom,
          Math.max(source.minZoom, leafZoom - 1),
          leafZoom,
        ]),
      ];
      for (const z of levels) {
        const factor = 2 ** (tile.z - z),
          x = Math.floor(tile.x / factor),
          y = Math.floor(tile.y / factor);
        const item = {
          z,
          x,
          y,
          bounds: tileBounds(z, x, y, source.tilingScheme),
        };
        candidate.set(key(item), item);
      }
    }
    if (candidate.size <= budget) {
      wanted = candidate;
      break;
    }
    limited = true;
    if (maximumZoom === source.minZoom) {
      // The provider offers no coarser data. Preserve an explicit limited state
      // rather than requesting unsupported zooms or exceeding the byte budget.
      wanted = new Map([...candidate].slice(0, budget));
      break;
    }
    maximumZoom--;
  }
  return { tiles: [...wanted.values()], budget, limited, maximumZoom };
};
