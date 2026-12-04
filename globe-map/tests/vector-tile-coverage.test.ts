// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import {
  createRasterGeometry,
  createRasterGeometrySharing,
} from '../src/raster-geometry.ts';
import { createTerrain } from '../src/terrain.ts';
import { defaultQuality } from '../src/quality.ts';
import { createVectorCollection } from '../src/vector-collection.ts';
import { createVectorDisplay } from '../src/vector-display.ts';
import { vectorPaint } from '../src/vector-paint.ts';
import { readVectorFixture } from './vector-fixture.ts';
import type { VectorTileSpace } from '../src/vector-types.ts';

/** @param tile Recorded sample. @returns A top-down camera framing its center and shorelines. */
const recordedTileView = (tile: Pick<VectorTileSpace, 'z' | 'x' | 'y'>) => {
  const n = 2 ** tile.z;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / n)));
  return {
    lng: ((tile.x + 0.5) * 360) / n - 180,
    lat: (lat * 180) / Math.PI,
    z: (1.6 * 2 * Math.PI * 6378137 * Math.cos(lat)) / n,
    bearing: 0,
    pitch: 0,
  };
};

it('retains visible Tokyo road packets while avoiding work for ground outside their source tile', async () => {
  const tile = { z: 14, x: 14552, y: 6451 };
  const [roads] = await readVectorFixture('14-14552-6451-transportation');
  const core = await createCore('simd');
  const camera = createCamera(core, recordedTileView(tile), 960, 720, 45);
  const terrain = createTerrain(core, 'sphere');
  let uploads = 0;
  const gl = {
    createTexture: () => ({}),
    deleteTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texStorage2D: () => {
      uploads++;
    },
    texSubImage2D: () => {},
  } as unknown as WebGL2RenderingContext;
  const sharing = createRasterGeometrySharing(gl, core);
  const ground = createRasterGeometry(gl, 0, terrain, true, undefined);
  const collection = createVectorCollection(core);
  const paint = vectorPaint('line', { lines: 'lines', width: 3 });
  const display = createVectorDisplay(
    core,
    gl,
    collection,
    'line',
    () => paint,
    () => ({ mode: 'terrain' }),
    terrain,
    sharing
  );
  const queries = () => core.doubles(core.api.gm_vector_observe(0), 5)[3];
  const prepare = (clipToTile: boolean) => {
    collection.replace(
      [{ group: 'roads', data: { ...roads, clipToTile } }],
      () => {}
    );
    const oldQueries = queries(),
      oldUploads = uploads;
    display.prepare(camera, ground);
    return { queries: queries() - oldQueries, uploads: uploads - oldUploads };
  };
  try {
    ground.select(camera, 1, defaultQuality);
    ground.prepare(camera);
    const complete = prepare(false),
      clipped = prepare(true);
    expect(clipped.uploads).toBeGreaterThan(0);
    expect(clipped.queries).toBeLessThan(complete.queries);
    expect(clipped.uploads).toBeLessThan(complete.uploads);
  } finally {
    display.dispose();
    collection.dispose();
    ground.dispose();
    sharing.dispose();
    terrain.dispose();
    camera.dispose();
  }
});
