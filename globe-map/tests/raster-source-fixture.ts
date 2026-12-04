// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from '../src/core.ts';
import type { RasterDisplaySource } from '../src/raster-source.ts';
import { readImageTiles } from './image-store-fixture.ts';

/** Explicitly decodes the imagery chosen for one production source display.
 * @param core Owning heap. @param display Live source registration.
 * @returns Test-only image rows; production drawing consumes the same owners directly. */
export const readRasterDisplayTiles = (
  core: CoordinateCore,
  display: RasterDisplaySource
) => {
  const source = display.packetSource();
  const status = core.api.gm_images_resolve_display(
    source.images,
    source.requests,
    source.display
  );
  if (status < 0) throw new Error(`Image fixture resolve failed (${status}).`);
  return readImageTiles(core, source.images, source.image);
};
