// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Load the surface and caption painters together before publishing the first bitmap.
export { drawMvtTile, pickMvtFootprint } from './mvt-cartography.ts';
export { createMvtLabelDisplay } from './mvt-label-display.ts';

import { decodeMvtLayer, type MvtAddress } from './mvt-decoding.ts';
import type { MvtResult } from './mvt-pool.ts';
import type { MvtFallbackHeightMode } from './mvt-types.ts';
import {
  pickMvtFootprint,
  restoreMvtFootprints,
  type MvtPaintedFeature,
} from './mvt-cartography.ts';
export { restoreMvtCaptions } from './mvt-cartography.ts';

// Isolate the response object from the closure that lives through the fade.
const buildingSources = (
  result: MvtResult,
  blocks: ReadonlyMap<string, Uint8Array>
) =>
  Array.from(result.footprints!, ([name, indices]) => ({
    name,
    indices,
    layer: result.layers.get(name)!,
    block: blocks.get(name)!.slice(),
  }));

/** Keep only building columns and their block after a worker paint. A fading
 * image can outlive its resident Wasm geometry. Reopen ring descriptors lazily.
 * @param result Transferred layers and exterior indices. @param blocks Original physical blocks.
 * @param view Display address. @param size Texture size. @param fallback Base roof height.
 * @param mode Fallback rule. @returns A picker independent of the reader and image lease. */
export const createMvtWorkerPicker = (
  result: MvtResult,
  blocks: ReadonlyMap<string, Uint8Array>,
  view: MvtAddress,
  size: number,
  fallback: number,
  mode: MvtFallbackHeightMode
) => {
  const sources = buildingSources(result, blocks);
  let painted: MvtPaintedFeature[] | undefined;
  return (ctx: CanvasRenderingContext2D, x: number, y: number) => {
    painted ??= sources.flatMap(({ layer, block, name, indices }) => {
      const data =
        'points' in layer
          ? layer
          : decodeMvtLayer(block, layer.part.data.space, name, {
              coordinates: layer.part.data.coordinates,
              tilePoints: layer.tilePoints,
            });
      return restoreMvtFootprints(data, indices, view, size, fallback, mode);
    });
    return pickMvtFootprint(painted, ctx, x, y);
  };
};
