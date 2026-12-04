// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { tileKey } from './mesh';
import type { TileId } from './mesh';
import type { RasterRequestContext, TileSource } from './types';

export interface RasterTile {
  readonly tile: TileId;
  readonly imageTile: TileId;
  readonly image: ImageBitmap;
}
export interface CacheLimits {
  readonly maxConcurrentRequests: number;
  readonly maxCachedTiles: number;
}
type TileLoader = (tile: TileId, signal: AbortSignal) => Promise<ImageBitmap>;

export const validateSource = (source: TileSource): void => {
  if (
    !['web-mercator', 'equirectangular'].includes(source.tilingScheme) ||
    typeof source.urlTemplate !== 'string' ||
    !['{z}', '{x}', '{y}'].every((part) => source.urlTemplate.includes(part)) ||
    !Number.isInteger(source.tileSize) ||
    source.tileSize < 1 ||
    !Number.isInteger(source.minZoom) ||
    !Number.isInteger(source.maxZoom) ||
    source.minZoom < 0 ||
    source.maxZoom > 22 ||
    source.minZoom > source.maxZoom
  ) {
    throw new RangeError('Invalid XYZ raster source.');
  }
};

/** @param context Request identity to validate and detach.
 * @param source Fixed coordinate and image settings.
 * @returns Frozen validated context, or null when requests are disabled. */
export const copyRasterContext = (
  context: RasterRequestContext | null,
  source: TileSource
): RasterRequestContext | null => {
  if (context === null) return null;
  if (
    typeof context !== 'object' ||
    typeof context.urlTemplate !== 'string' ||
    typeof context.cacheKey !== 'string' ||
    Object.keys(context).some(
      (key) => key !== 'urlTemplate' && key !== 'cacheKey'
    )
  )
    throw new TypeError('Invalid raster request context.');
  const result = Object.freeze({
    urlTemplate: context.urlTemplate,
    cacheKey: context.cacheKey,
  });
  validateSource({ ...source, urlTemplate: result.urlTemplate });
  return result;
};

/** @param source Fixed coordinate settings and the context's URL template.
 * @param cache HTTP cache policy, defaulting to normal browser caching.
 * @returns Abortable loader that validates decoded image dimensions. */
export const loadTile =
  (source: TileSource, cache: RequestCache = 'default'): TileLoader =>
  async (tile, signal) => {
    const key = tileKey(tile);
    const url = source.urlTemplate
      .replaceAll('{z}', String(tile.z))
      .replaceAll('{x}', String(tile.x))
      .replaceAll('{y}', String(tile.y));
    // Browser defaults preserve HTTP caching, CORS checks and the Referer header.
    // Explicit reload bypasses cache lookup and updates it with the response:
    // https://fetch.spec.whatwg.org/#concept-request-cache-mode
    let response: Response;
    try {
      response = await fetch(url, { signal, cache });
    } catch (cause) {
      throw new Error(`Tile ${key}: fetch failed (network or CORS)`, { cause });
    }
    if (!response.ok) throw new Error(`Tile ${key}: HTTP ${response.status}`);
    let image: ImageBitmap;
    try {
      // Raster shaders illuminate straight RGB and blend alpha once. Bitmap
      // decoding must not premultiply it; WebGL unpack flags do not change ImageBitmap data.
      image = await createImageBitmap(await response.blob(), {
        premultiplyAlpha: 'none',
      });
    } catch (cause) {
      throw new Error(`Tile ${key}: image decode failed`, { cause });
    }
    if (image.width !== source.tileSize || image.height !== source.tileSize) {
      image.close();
      throw new Error(
        `Tile ${key}: expected ${source.tileSize}×${source.tileSize} pixels`
      );
    }
    return image;
  };
