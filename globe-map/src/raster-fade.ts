// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { tileKey, type TileId } from './mesh.ts';

/** Geographic footprint of a source-local texture. */
export interface TileImage extends TileId {
  /** Identifier in the current image cache. */
  readonly id: number;
}

interface Blend {
  readonly from: TileImage | undefined;
  readonly to: TileImage;
  readonly start: number;
}
interface Region extends Blend {
  readonly tile: TileId;
}

/** Disjoint geographic regions and their current and pending texture references. */
export interface RasterFade {
  readonly cells: Map<string, Region>;
  readonly leaves: Map<string, Region[]>;
  readonly images: Set<number>;
  /** First display times for the images drawn in this layout, without any GPU ownership. */
  readonly revealed: ReadonlyMap<number, number>;
  readonly nextEnd: number;
}

/** Looks up the imagery visible for picking at a point in a committed display.
 * @param desired Selected leaves and their latest resolved images.
 * @param fade Active geographic transitions for those leaves.
 * @param u Normalized horizontal tile coordinate.
 * @param v Normalized vertical tile coordinate.
 * @param time Time of the displayed frame in milliseconds.
 * @returns The contributing image for picking, or undefined for unsampled ground. */
export const presentedRasterImage = (
  desired: ReadonlyMap<string, { tile: TileId; image: TileImage }>,
  fade: RasterFade | undefined,
  u: number,
  v: number,
  time: number
): TileImage | undefined => {
  const contains = (tile: TileId) => {
    const size = 2 ** tile.z;
    return Math.floor(u * size) === tile.x && Math.floor(v * size) === tile.y;
  };
  for (const [key, leaf] of desired) {
    if (!contains(leaf.tile)) continue;
    const region = fade?.leaves.get(key)?.find((entry) => contains(entry.tile));
    if (!region) return leaf.image;
    // A newly resolved image can still be queued behind an earlier fade.
    return time <= region.start ? region.from : region.to;
  }
};

const parent = ({ z, x, y }: TileId): TileId => ({
  z: z - 1,
  x: Math.floor(x / 2),
  y: Math.floor(y / 2),
});

/** Matches new display leaves to the imagery previously drawn over the same ground.
 * @param previous Last committed layout. @param desired Latest selected leaves and resolved images.
 * @param now Current scene time. @param duration Fade length in milliseconds.
 * @param firstShown Prior reveal times for decoded images from the same source.
 * @param coverNewGround Immediately cover newly visible ground on an established basemap.
 * @returns A candidate layout with the earliest time at which old references can retire. */
export const planRasterFade = (
  previous: RasterFade | undefined,
  desired: ReadonlyMap<string, { tile: TileId; image: TileImage }>,
  now: number,
  duration: number,
  firstShown: ReadonlyMap<number, number> | undefined = previous?.revealed,
  coverNewGround = false
): RasterFade => {
  const old = previous?.cells;
  const branches = new Set<string>();
  for (const region of old?.values() ?? []) {
    let tile = region.tile;
    while (tile.z > 0) {
      tile = parent(tile);
      const key = tileKey(tile);
      if (branches.has(key)) break;
      branches.add(key);
    }
  }
  const cells = new Map<string, Region>(),
    leaves = new Map<string, Region[]>(),
    images = new Set<number>(),
    revealed = new Map<number, number>();
  let nextEnd = Infinity;
  for (const [key, { tile, image }] of desired) {
    let ancestor = tile,
      prior = old?.get(key);
    while (!prior && ancestor.z > 0) {
      ancestor = parent(ancestor);
      prior = old?.get(tileKey(ancestor));
    }
    const visit = (area: TileId, before: Region | undefined): Region[] => {
      const address = tileKey(area);
      if (!before && branches.has(address)) {
        const children: Region[] = [];
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const child = {
              z: area.z + 1,
              x: area.x * 2 + dx,
              y: area.y * 2 + dy,
            };
            children.push(...visit(child, old?.get(tileKey(child))));
          }
        const first = children[0];
        if (
          children.every(
            (c) =>
              c.from?.id === first.from?.id &&
              c.to.id === first.to.id &&
              c.start === first.start
          )
        )
          return [{ ...first, tile: area }];
        return children;
      }
      if (before && now < before.start + duration)
        return [{ ...before, tile: area }];
      let start = -Infinity;
      // A replacement still blends with the image under it. A new strip along
      // a moving viewport has no previous region to blend with.
      if (
        duration &&
        before?.to.id !== image.id &&
        (before || !coverNewGround)
      ) {
        const arrival = before ? now : (firstShown?.get(image.id) ?? now);
        if (now < arrival + duration) start = arrival;
      }
      return [
        {
          tile: area,
          from: Number.isFinite(start) ? before?.to : undefined,
          to: image,
          start,
        },
      ];
    };
    const regions = visit(tile, prior);
    leaves.set(key, regions);
    images.add(image.id);
    for (const region of regions) {
      cells.set(tileKey(region.tile), region);
      if (region.from) {
        images.add(region.from.id);
        revealed.set(region.from.id, -Infinity);
      }
      images.add(region.to.id);
      // Adjacent display leaves can sample the same ancestor. Showing more of its
      // footprint or recreating its GPU texture does not make the image arrive again.
      const earliest = revealed.get(region.to.id) ?? Infinity;
      revealed.set(region.to.id, Math.min(earliest, region.start));
      if (Number.isFinite(region.start))
        nextEnd = Math.min(nextEnd, region.start + duration);
    }
  }
  return { cells, leaves, images, revealed, nextEnd };
};
