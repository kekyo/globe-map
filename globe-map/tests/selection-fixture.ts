// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from '../src/camera.ts';
import type { Camera } from '../src/camera.ts';
import { tileKey } from '../src/mesh.ts';
import type { TileId } from '../src/mesh.ts';
import type { GlobeQuality, TileSource } from '../src/types.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import { TILING_WEB_MERCATOR, TILING_EQUIRECTANGULAR } from '../src/layout.ts';

/** Low-level selection fixture for validating the native algorithm independently of resident owners.
 * @param camera Current camera. @param source Raster resolution bounds.
 * @param dpr Buffer-to-CSS ratio. @param previousSplits Prior topology for hysteresis.
 * @param quality Geometry error and imagery density.
 * @param heightMeters Constant height above the drawing sphere, defaulting to zero.
 * @param terrain Borrowed terrain handle supplying conservative occlusion bounds.
 * @param terrainSurface True selects terrain geometry; requests selects its source density without mesh refinement.
 * @param bounds Optional geographic coverage for requests; excluded tiles consume no request budget.
 * @returns Tile metadata; no vertex data crosses into JavaScript arrays. */
export const selectTiles = (
  camera: Camera,
  source: TileSource,
  dpr: number,
  previousSplits: ReadonlySet<string>,
  quality: Pick<GlobeQuality, 'geometryErrorPixels' | 'tileResolutionScale'>,
  heightMeters = 0,
  terrain = 0,
  terrainSurface: boolean | 'requests' = false,
  bounds?: HeightGrid['bounds']
) => {
  if (
    !Number.isFinite(heightMeters) ||
    RADIUS + heightMeters <= 0 ||
    RADIUS + heightMeters > 3.4028234663852886e38 / 2
  )
    throw new RangeError(
      'Raster height must keep the radius positive and representable.'
    );
  const core = camera.core;
  const previousBytes = Math.max(16, previousSplits.size * 12);
  const boundsOffset = Math.ceil(previousBytes / 8) * 8;
  const previous = core.allocate(boundsOffset + (bounds ? 32 : 0));
  let pointer = 0;
  try {
    const addresses = core.integers(previous, previousSplits.size * 3);
    let cursor = 0;
    for (const key of previousSplits) {
      const parts = key.split('/');
      for (const part of parts) addresses[cursor++] = Number(part);
    }
    const boundsPointer = bounds ? previous + boundsOffset : 0;
    if (bounds)
      core
        .doubles(boundsPointer, 4)
        .set([bounds.west, bounds.north, bounds.east, bounds.south]);
    pointer = core.api.gm_select(
      camera.pointer,
      source.tilingScheme === 'equirectangular'
        ? TILING_EQUIRECTANGULAR
        : TILING_WEB_MERCATOR,
      source.tileSize,
      source.minZoom,
      source.maxZoom,
      dpr,
      quality.geometryErrorPixels,
      quality.tileResolutionScale,
      previous,
      previousSplits.size,
      heightMeters,
      terrain,
      terrainSurface === 'requests' ? 2 : Number(terrainSurface),
      boundsPointer
    );
    if (!pointer) throw new Error('Tile selection allocation failed.');
    const gridOffset = 4 + (256 + 5632) * 3;
    const data = core.integers(pointer, gridOffset + 256);
    const tiles: TileId[] = [];
    for (let i = 0; i < data[0]; i++)
      tiles.push({
        z: data[4 + i * 3],
        x: data[5 + i * 3],
        y: data[6 + i * 3],
      });
    const splits = new Set<string>();
    for (let i = 0; i < data[3]; i++) {
      const offset = 4 + 256 * 3 + i * 3;
      splits.add(
        tileKey({ z: data[offset], x: data[offset + 1], y: data[offset + 2] })
      );
    }
    const gridZooms = Array.from(
      data.subarray(gridOffset, gridOffset + data[0])
    );
    core.meter?.work('tileObjects', data[0] + data[3]);
    core.meter?.work('tileOutputScalars', 4 * data[0] + 3 * data[3]);
    core.meter?.work(
      'tileInputBytes',
      previousSplits.size * 12 + (bounds ? 32 : 0)
    );
    return {
      tiles,
      gridZoom: data[1],
      gridZooms,
      geometryLimited: !!data[2],
      splits,
    };
  } finally {
    core.api.free(previous);
    core.api.free(pointer);
  }
};
