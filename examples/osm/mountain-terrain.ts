// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap, GlobeView, TerrainTileRequest } from 'globe-map';
import { terrariumTile } from './terrarium.ts';

const pitch = 90 - 30; // Pitch is measured from nadir, and the views look 30° below horizontal.

/** Camera looking towards each summit and the local tiles covering its surroundings. */
export const mountains = [
  {
    id: 'fuji',
    name: 'Mount Fuji',
    view: { lng: 138.7275, lat: 35.254, z: 7000, bearing: 0, pitch },
    tiles: [terrariumTile(8, 226, 100), terrariumTile(8, 226, 101)],
  },
  {
    id: 'kilimanjaro',
    name: 'Kilimanjaro',
    view: { lng: 37.352, lat: -3.233, z: 10400, bearing: 6, pitch },
    tiles: [terrariumTile(8, 154, 130)],
  },
  {
    id: 'matterhorn',
    name: 'Matterhorn',
    view: { lng: 7.718, lat: 46.001, z: 5250, bearing: 239, pitch },
    tiles: [terrariumTile(8, 133, 90), terrariumTile(8, 133, 91)],
  },
  {
    id: 'aconcagua',
    name: 'Aconcagua',
    view: { lng: -69.975, lat: -32.8, z: 11800, bearing: 349, pitch },
    tiles: [terrariumTile(8, 78, 152)],
  },
] satisfies {
  id: string;
  name: string;
  view: GlobeView;
  tiles: TerrainTileRequest[];
}[];

const files = import.meta.glob<string>('./data/terrarium/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});
const coverage = terrariumTile(0, 0, 0).bounds;
const keyOf = ({ z, x, y }: TerrainTileRequest) => [z, x, y].join('/');
const localUrl = (key: string) =>
  files['./data/terrarium/' + key.replaceAll('/', '-') + '.png'];
const remote = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';

const readTile = async (url: string, signal: AbortSignal) => {
  const response = await fetch(url, { signal, credentials: 'omit' });
  if (!response.ok || response.status === 204) {
    await response.body?.cancel();
    if (response.status === 204 || response.status === 404) return null;
    throw new Error('Elevation HTTP ' + response.status);
  }
  return new Uint8Array(await response.arrayBuffer());
};

/** Streams the visible terrain into one map; a selected preset gets its local tiles first.
 * @param map View on the dataset.
 * @param status Receives loading and recoverable failure messages.
 * @returns Controls for selecting a preset and stopping all downloads and updates. */
export const createMountainTerrain = (
  map: GlobeMap,
  status: (message: string) => void
) => {
  // The current camera can be on another continent while flying towards its target.
  // Prefetch only the one or two local PNGs at the selected destination.
  let preset = new AbortController();
  const priority = new Map<string, Promise<Uint8Array | null>>();
  // Preserve summit detail near the ground even when a low-angle view
  // extends beyond the tile budget. Allow overview tiles at higher altitudes.
  const minimum = () =>
    map.getViewInterpolationState().z.target <= 20000 ? 8 : 0;
  const open = (minZoom: number) =>
    map.createTerrainProvider({
      sourceId: 'mapzen-terrarium',
      verticalReference: 'sphere',
      encoding: 'terrarium',
      minimumMeters: -12000,
      maximumMeters: 10000,
      tileSize: 256,
      tilingScheme: 'web-mercator',
      sampleLocation: 'cell-centers',
      minZoom,
      maxZoom: 8,
      bounds: coverage,
      load: async (tile, signal) => {
        const key = keyOf(tile);
        const bytes = await priority.get(key);
        signal.throwIfAborted();
        if (bytes) return bytes;
        return await readTile(localUrl(key) ?? remote + key + '.png', signal);
      },
    });
  let minZoom = minimum();
  let provider = open(minZoom);
  const report = () => {
    const { loading, error, disposed } = provider.getState();
    if (disposed) {
      stopView();
      preset.abort();
      priority.clear();
      return;
    }
    status(
      error !== null
        ? 'Some terrain could not be loaded. Turn terrain off and on to retry.'
        : loading
          ? 'Loading terrain…'
          : ''
    );
  };
  let stopState = provider.observeState().subscribe(report);
  const stopView = map.on('viewchange', () => {
    const next = minimum();
    if (next === minZoom) return;
    minZoom = next;
    stopState();
    provider = open(next);
    stopState = provider.observeState().subscribe(report);
    report();
  });
  report();
  return {
    prioritize: (tiles: readonly TerrainTileRequest[]) => {
      preset.abort();
      preset = new AbortController();
      priority.clear();
      for (const tile of tiles) {
        const key = keyOf(tile);
        const url = localUrl(key);
        if (!url) continue;
        const prefetch = async () => {
          try {
            return await readTile(url, preset.signal);
          } catch {
            // A demand for this tile will retry the local read and report any failure.
            return null;
          }
        };
        priority.set(key, prefetch());
      }
    },
    release: () => provider.release(),
  };
};
