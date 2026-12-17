// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { decodeGeoid } from './mvt-geoid.ts';
import { decodeTerrainTile } from '../../src/terrain-tile-decoder.ts';
import { terrariumTile } from '../../../examples/osm/terrarium.ts';
import type {
  GlobeMap,
  HeightGridFactory,
  SharedHeightGrid,
} from '../../src/index.ts';

/** Fixed terrain conditions for the recorded station camera paths. */
export type MvtTerrainCondition =
  'sphere' | 'geoid-ready' | 'geoid-arrival' | 'terrarium-ready';

/** Returns the camera datum heights for the five pan positions at 420 m above ground.
 * @param condition Chooses the pinned height grid. @param station Station on the eastbound route.
 * @remarks Independent bilinear samples at the five camera positions in each city.
 * EGM96 uses degree nodes; the Terrarium tile uses Web Mercator pixel centres. */
export const stationAltitudes = (
  condition: MvtTerrainCondition,
  station: 'station' | 'tokyo'
) => {
  const ground =
    condition === 'sphere'
      ? [0, 0, 0, 0, 0]
      : condition === 'terrarium-ready'
        ? station === 'tokyo'
          ? [17.831, 22.286, 17.261, 15.014, 0.451]
          : [6.165, 20.315, 10.711, 19.6, 20.966]
        : [37.723, 37.73, 37.737, 37.744, 37.751];
  return ground.map((h) => 420 + h);
};

/** Decodes already recorded bytes in the measured dataset's own height heap.
 * @param condition Selects the format of the fixed input.
 * @param factory Height-data factory for this trial.
 * @param bytes Original tile or bundled JSON bytes in browser memory. @param station Station covered by the recording.
 * @returns The grid, with one descriptor to release after registration. */
export const decodeRecordedTerrain = async (
  condition: Exclude<MvtTerrainCondition, 'sphere'>,
  factory: HeightGridFactory,
  bytes: Uint8Array,
  station: 'station' | 'tokyo' = 'station'
): Promise<SharedHeightGrid> => {
  if (condition !== 'terrarium-ready') return await decodeGeoid(factory, bytes);
  using samples = await decodeTerrainTile(
    factory,
    bytes,
    256,
    'terrarium',
    new AbortController().signal
  );
  return {
    sourceId: 'mapzen-terrarium',
    id: station === 'tokyo' ? '8/227/100' : '8/225/101',
    revision: station === 'tokyo' ? 'cc818ca1' : '374e7f1a',
    verticalReference: 'sphere',
    unit: 'meters',
    data: factory.createGrid(samples, {
      width: 256,
      height: 256,
      tilingScheme: 'web-mercator',
      sampleLocation: 'cell-centers',
      halo: 0,
      bounds: (station === 'tokyo'
        ? terrariumTile(8, 227, 100)
        : terrariumTile(8, 225, 101)
      ).bounds,
    }),
  };
};

/** Checks the rendered station and its building picks after a recorded camera round trip.
 * @param map Settled station map. @param gl Map context. @param altitudes Datum heights at the pan positions.
 * @param wait Installs a map listener before changing the camera.
 * @returns Surface heights, pick counts and changed pixel counts for the video trial. */
export const inspectRecordedMotion = async (
  map: GlobeMap,
  gl: WebGL2RenderingContext,
  altitudes: number[],
  wait: (event: 'render' | 'idle', action: () => void) => Promise<void>
) => {
  const layer = map.getLayer('base');
  if (layer?.type !== 'mvt') throw new Error('Expected a station basemap.');
  const original = map.getView();
  const read = async () => {
    const pixels = new Uint8Array(64 * 64 * 4);
    const off = map.on('render', () =>
      gl.readPixels(
        (gl.drawingBufferWidth - 64) >> 1,
        (gl.drawingBufferHeight - 64) >> 1,
        64,
        64,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      )
    );
    try {
      await wait('render', () => map.resize());
    } finally {
      off();
    }
    const picks: string[] = [],
      ground: number[] = [];
    for (const y of [210, 300, 390])
      for (const x of [240, 320, 400, 480, 560]) {
        const hit = layer.pickBuilding({ x, y });
        picks.push(hit ? String(hit.footprintId) : '');
        const at = map.pickSurface({ x, y });
        if (!at) throw new Error('Missing ground in the central station view.');
        ground.push(at.z);
      }
    return { pixels, picks, ground };
  };
  const before = await read();
  const changed = (pixels: Uint8Array) => {
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (
        [0, 1, 2].some(
          (c) => Math.abs(pixels[i + c] - before.pixels[i + c]) > 8
        )
      )
        count++;
    return count;
  };
  const changedPixels: number[] = [];
  for (const view of [
    { lng: original.lng + 0.00525, z: altitudes[1] },
    { bearing: original.bearing + 1.5 },
    { z: altitudes[1] + 20 },
    original,
  ]) {
    await wait('idle', () => map.setView(view));
    const sample = await read();
    changedPixels.push(changed(sample.pixels));
    if (
      view === original &&
      sample.picks.some((id, i) => id !== before.picks[i])
    )
      throw new Error('Building identity changed after the camera round trip.');
  }
  const hits = before.picks.filter(Boolean).length;
  if (!hits || !changedPixels[0] || changedPixels.at(-1)! > 41)
    throw new Error(
      'Unexpected station round trip: ' +
        JSON.stringify({ hits, changedPixels })
    );
  return {
    hits,
    footprints: before.picks,
    ground: before.ground,
    changedPixels,
  };
};
