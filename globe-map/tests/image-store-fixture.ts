// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCore } from '../src/core.ts';
import type { CoordinateCore } from '../src/core.ts';
import { createImageStore } from '../src/image-store.ts';
import type { ImageLoader } from '../src/image-store.ts';
import type { CacheLimits } from '../src/tile-store.ts';
import type { TileSource } from '../src/types.ts';
import type { TileId } from '../src/mesh.ts';

/** One explicitly decoded image row used by low-level raster tests. */
export interface ResolvedImage {
  /** Drawn footprint within a requested tile. */
  readonly tile: TileId;
  /** Cached image address, possibly an ancestor. */
  readonly imageTile: TileId;
  /** Source-local native resource ID. */
  readonly imageId: number;
  /** Borrowed decoded browser image. */
  readonly image: ImageBitmap;
}

/** Reads the last native resolution without reconstructing image planning in JavaScript.
 * @param core Owning heap. @param owner Native image owner.
 * @param image Resolves an accepted resource ID. @returns Detached row values with borrowed images. */
export const readImageTiles = (
  core: CoordinateCore,
  owner: number,
  image: (id: number) => ImageBitmap
): readonly ResolvedImage[] => {
  const count = core.api.gm_images_tile_count(owner);
  const data = core.integers(core.api.gm_images_tiles(owner), count * 8);
  const result: ResolvedImage[] = [];
  for (let i = 0; i < count; i++) {
    const offset = i * 8;
    const imageId = data[offset + 4];
    result.push({
      tile: { z: data[offset + 1], x: data[offset + 2], y: data[offset + 3] },
      imageTile: {
        z: data[offset + 5],
        x: data[offset + 6],
        y: data[offset + 7],
      },
      imageId,
      image: image(imageId),
    });
  }
  core.meter?.work('rasterImageOutputBytes', count * 32 + 4);
  return result;
};

/** Supplies arbitrary tile demand only for low-level image behavior tests.
 * @param core Test heap. @param source Image definition. @param limits Image budgets.
 * @param changed Frame callback. @param failed Error callback. @param loader Bitmap fixture.
 * @returns The real resource adapter with native arbitrary-tile input and resolution. */
export const createImageStoreFixture = (
  core: CoordinateCore,
  source: TileSource,
  limits: CacheLimits,
  changed: () => void,
  failed: (error: Error) => void,
  loader: ImageLoader
) => {
  const store = createImageStore(
    core,
    source,
    { ...limits, retainedTiles: limits.maxCachedTiles },
    changed,
    failed,
    loader
  );
  const input = (tiles: readonly TileId[]): number => {
    if (!tiles.length) return 0;
    const pointer = core.api.gm_images_reserve(
      store.pointer,
      tiles.length * 12
    );
    if (!pointer) throw new Error('Image test input allocation failed.');
    const rows = core.integers(pointer, tiles.length * 3);
    for (let i = 0; i < tiles.length; i++) {
      rows[i * 3] = tiles[i].z;
      rows[i * 3 + 1] = tiles[i].x;
      rows[i * 3 + 2] = tiles[i].y;
    }
    return pointer;
  };
  return {
    ...store,
    update: (tiles: readonly TileId[]): void => {
      const pointer = input(tiles);
      const status = core.api.gm_images_update_tiles(
        store.pointer,
        pointer,
        tiles.length
      );
      if (status < 0)
        throw new Error(`Image fixture update failed (${status}).`);
      store.synchronize();
    },
    tiles: (tiles: readonly TileId[]) => {
      const pointer = input(tiles);
      const status = core.api.gm_images_resolve_tiles(
        store.pointer,
        pointer,
        tiles.length
      );
      if (status < 0)
        throw new Error(`Image fixture resolve failed (${status}).`);
      return readImageTiles(core, store.pointer, store.image);
    },
  };
};

const shared = await createCore('auto');
/** Retains the existing low-level image-test call shape on an independent native heap.
 * @param source Tile source. @param limits Budgets. @param changed Frame callback.
 * @param failed Error callback. @param loader Bitmap fixture. @returns Real native-backed store. */
export const createTileStore = (
  source: TileSource,
  limits: CacheLimits,
  changed: () => void,
  failed: (error: Error) => void,
  loader: ImageLoader
) => createImageStoreFixture(shared, source, limits, changed, failed, loader);
