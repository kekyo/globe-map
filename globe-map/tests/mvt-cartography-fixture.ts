// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { drawMvtTile } from '../src/mvt-cartography.ts';
import type { MvtAddress, MvtTileData } from '../src/mvt-decoding.ts';
import { mvtTheme } from '../src/mvt-theme.ts';
import type { MvtTheme } from '../src/mvt-types.ts';
import type { VectorPath } from '../src/vector-types.ts';

interface MapShape {
  readonly kind: 'outer' | 'line';
  readonly properties: Record<string, unknown>;
  readonly points: [number, number][];
  readonly holes?: [number, number][][];
}

/** Paints small, known geometries and samples the resulting opaque tile.
 * @param layers Features in source order. @param theme Public theme selection.
 * @param z Source zoom. @param view Display tile, or the source tile itself.
 * @returns A pixel sampler in display coordinates. */
export const paintTestTile = async (
  layers: Record<string, MapShape[]>,
  theme: MvtTheme,
  z: number,
  view: MvtAddress = { z, x: 0, y: 0 },
  mode: 'flat' | 'extruded' = 'flat'
) => {
  const size = 128;
  const tiles = new Map<string, MvtTileData>();
  for (const [group, shapes] of Object.entries(layers)) {
    const coordinates: number[] = [],
      paths: VectorPath[] = [];
    for (const [feature, shape] of shapes.entries()) {
      paths.push({
        feature,
        kind: shape.kind,
        start: coordinates.length / 3,
        count: shape.points.length,
      });
      for (const [x, y] of shape.points) coordinates.push(x, y, 0);
      for (const hole of shape.holes ?? []) {
        paths.push({
          feature,
          kind: 'hole',
          start: coordinates.length / 3,
          count: hole.length,
        });
        for (const [x, y] of hole) coordinates.push(x, y, 0);
      }
    }
    tiles.set(group, {
      part: {
        group,
        data: {
          space: { z, x: 0, y: 0, extent: size, projection: 'web-mercator' },
          features: shapes.map(({ properties }, id) => ({ id, properties })),
          paths,
          coordinates: new Float64Array(coordinates),
        },
      },
      tilePoints: new Float64Array(),
      points: [],
      featureCount: shapes.length,
      originalIds: new Map(),
    });
  }
  const { image } = await drawMvtTile(
    tiles,
    mvtTheme(theme),
    view,
    size,
    0,
    mode
  );
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  image.close();
  const { data } = ctx.getImageData(0, 0, size, size);
  return (x: number, y: number) => {
    const offset = (y * size + x) * 4;
    return (
      '#' +
      Array.from(data.subarray(offset, offset + 3), (v) =>
        v.toString(16).padStart(2, '0')
      ).join('')
    );
  };
};
