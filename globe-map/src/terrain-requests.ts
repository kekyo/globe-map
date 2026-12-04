// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { GlobeQuality } from './types.ts';
import type {
  TerrainTileSelection,
  TerrainTileSelectionOptions,
} from './terrain-types.ts';
import { createRequestSelection } from './request-selection.ts';
import type { CoordinateCore } from './core.ts';
import type {
  ElevationAcquisition,
  ElevationAcquisitionSettings,
  ElevationAcquisitionStatus,
} from './elevation-acquisition.ts';

/** Creates a bounded source-selection history independent of ground mesh topology.
 * @param core Shared native heap.
 * @returns An owned query using the active terrain's conservative bounds; zero terrain yields no demand. */
export const createTerrainRequests = (
  core: CoordinateCore,
  surface: 'surface' | 'terrain' = 'terrain'
) => {
  const requests = createRequestSelection(core);
  let id: number;
  try {
    id = requests.add();
  } catch (error) {
    requests.dispose();
    throw error;
  }
  let disposed = false,
    busy = false;
  const active = (): void => {
    if (disposed) throw new Error('Terrain requests have been disposed.');
  };
  const run = <T>(operation: () => T): T => {
    active();
    if (busy) throw new Error('Terrain requests are busy.');
    busy = true;
    try {
      return operation();
    } finally {
      busy = false;
      // The native selection pointer is borrowed through acquisition admission.
      if (disposed) requests.dispose();
    }
  };
  const select = (
    camera: Camera,
    terrain: number,
    options: TerrainTileSelectionOptions,
    dpr: number,
    quality: GlobeQuality
  ): TerrainTileSelection =>
    run(() => {
      if (
        !options ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        Object.keys(options).some(
          (key) =>
            ![
              'tilingScheme',
              'tileSize',
              'minZoom',
              'maxZoom',
              'bounds',
            ].includes(key)
        ) ||
        !['equirectangular', 'web-mercator'].includes(options.tilingScheme) ||
        ![options.tileSize, options.minZoom, options.maxZoom].every(
          Number.isInteger
        ) ||
        options.tileSize < 1 ||
        options.tileSize > 1024 ||
        options.minZoom < 0 ||
        options.maxZoom > 22 ||
        options.minZoom > options.maxZoom
      )
        throw new RangeError('Invalid terrain tile selection settings.');
      const bounds = options.bounds;
      if (
        bounds !== undefined &&
        (!bounds ||
          typeof bounds !== 'object' ||
          Array.isArray(bounds) ||
          Object.keys(bounds).some(
            (key) => !['west', 'north', 'east', 'south'].includes(key)
          ) ||
          ![bounds.west, bounds.north, bounds.east, bounds.south].every(
            Number.isFinite
          ) ||
          bounds.west < -180 ||
          bounds.west >= 180 ||
          bounds.east <= bounds.west ||
          bounds.east > bounds.west + 360 ||
          bounds.south < -90 ||
          bounds.north > 90 ||
          bounds.north <= bounds.south)
      )
        throw new RangeError('Invalid terrain tile selection bounds.');
      active();
      if (surface === 'surface' && bounds)
        throw new RangeError(
          'Surface selection uses the visible globe bounds.'
        );
      if (!terrain && surface === 'terrain')
        return Object.freeze({ tiles: Object.freeze([]), limited: false });
      requests.select(camera, options, dpr, quality, terrain, [
        {
          id,
          visible: true,
          mode: surface === 'surface' ? 3 : 2,
          heightMeters: 0,
        },
      ]);
      active();
      const result = requests.terrain(id);
      active();
      return result;
    });
  return {
    select,
    /** Updates an internal acquisition directly from this owner's native selection.
     * @param camera Same-heap view. @param terrain Live terrain or zero for empty demand.
     * @param settings Validated fixed acquisition settings. @param dpr Pixel ratio.
     * @param quality Validated selection quality. @param acquisition Borrowed target.
     * @param check Checks map and acquisition liveness immediately before admission.
     * @returns Native status without JS demand rows or automatic IO commands.
     * @remarks Source disposal after admission cannot undo the accepted target update.
     * Deferred request destruction finishes after the native consumer returns. */
    update: (
      camera: Camera,
      terrain: number,
      settings: ElevationAcquisitionSettings,
      dpr: number,
      quality: GlobeQuality,
      acquisition: ElevationAcquisition,
      check: () => void
    ): ElevationAcquisitionStatus =>
      run(() => {
        check();
        if (!terrain) return acquisition.clear();
        const { tilingScheme, tileSize, minZoom, maxZoom, bounds } = settings;
        requests.select(
          camera,
          { tilingScheme, tileSize, minZoom, maxZoom, bounds },
          dpr,
          quality,
          terrain,
          [{ id, visible: true, mode: 2, heightMeters: 0 }]
        );
        active();
        check();
        return acquisition.updateRequests(requests.pointer, id);
      }),
    /** Closes immediately; release waits for the synchronous native consumer. */
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      if (!busy) requests.dispose();
    },
  };
};
