// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  GlobeData,
  GlobeMap,
  GlobeView,
  HeightGridSamples,
  HeightGridTiles,
  TerrainTileRequest,
} from 'globe-map';
import { decodeTerrarium, terrariumTile } from './terrarium.ts';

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
const geometry = {
  width: 256,
  height: 256,
  tilingScheme: 'web-mercator',
  sampleLocation: 'cell-centers',
} as const;
const coverage = terrariumTile(0, 0, 0).bounds;
const keyOf = ({ z, x, y }: TerrainTileRequest) => [z, x, y].join('/');
const localUrl = (key: string) =>
  files['./data/terrarium/' + key.replaceAll('/', '-') + '.png'];
const remote = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';

/** Streams the visible terrain into one map; a selected preset gets its local tiles first.
 * @param data Dataset owning the height heap. @param map View on that dataset.
 * @param status Receives loading and recoverable failure messages.
 * @returns Controls for selecting a preset and stopping all downloads and updates. */
export const createMountainTerrain = (
  data: GlobeData,
  map: GlobeMap,
  status: (message: string) => void
) => {
  let pins: readonly TerrainTileRequest[] = [];
  let wanted = new Map<string, TerrainTileRequest>();
  const cached = new Map<
    string,
    TerrainTileRequest & { samples: HeightGridSamples }
  >();
  const pending = new Map<string, AbortController>();
  const unavailable = new Map<string, boolean>(); // true for a failed request, false for NoData.
  let previous: HeightGridTiles | null = null;
  let closed = false,
    workers = 0,
    demandFrame = 0,
    drawFrame = 0,
    preparing = false,
    revision = 0,
    displayFailed = false;

  const report = () => {
    if (closed) return;
    const loading =
      preparing ||
      drawFrame ||
      [...wanted.keys()].some((k) => !cached.has(k) && !unavailable.has(k));
    const error = displayFailed || [...unavailable.values()].includes(true);
    status(
      error
        ? 'Some terrain could not be loaded. Turn terrain off and on to retry.'
        : loading
          ? 'Loading terrain…'
          : ''
    );
  };
  const publish = () => {
    if (closed || preparing || drawFrame) return;
    drawFrame = requestAnimationFrame(async () => {
      drawFrame = 0;
      const version = revision;
      let candidate: HeightGridTiles | null = null;
      preparing = true;
      try {
        candidate = data.heightGrids.createTiles(
          geometry,
          [...cached.values()],
          previous
        );
        let began = performance.now();
        while (!candidate.step(65536)) {
          if (performance.now() - began >= 5) {
            await new Promise<void>((done) => setTimeout(done, 0));
            if (closed) return;
            began = performance.now();
          }
        }
        using terrain = data.registerTerrain({
          sourceId: 'mapzen-terrarium',
          revision: String(version),
          verticalReference: 'sphere',
          minimumMeters: -12000,
          maximumMeters: 10000,
          retainPrevious: false,
          bounds: coverage,
          tiles: candidate,
        });
        map.setTerrain(terrain);
        previous?.release();
        previous = candidate;
        candidate = null;
        displayFailed = false;
      } catch {
        displayFailed = true;
      } finally {
        candidate?.release();
        preparing = false;
        if (revision !== version) publish();
        report();
      }
    });
  };
  const load = async () => {
    workers++;
    try {
      while (!closed) {
        const next = [...wanted].find(
          ([k]) => !cached.has(k) && !pending.has(k) && !unavailable.has(k)
        );
        if (!next) break;
        const [key, tile] = next;
        const controller = new AbortController();
        const { signal } = controller;
        pending.set(key, controller);
        try {
          const response = await fetch(localUrl(key) ?? remote + key + '.png', {
            signal,
            credentials: 'omit',
          });
          signal.throwIfAborted();
          if (!response.ok || response.status === 204) {
            unavailable.set(
              key,
              response.status !== 404 && response.status !== 204
            );
            await response.body?.cancel();
            continue;
          }
          using samples = await decodeTerrarium(
            data.heightGrids,
            new Uint8Array(await response.arrayBuffer()),
            signal
          );
          signal.throwIfAborted();
          // Shared edges must compare exactly across zooms. Use the same projection
          // for preset and requested tiles; JS and Wasm can round a latitude differently.
          cached.set(key, {
            ...terrariumTile(tile.z, tile.x, tile.y),
            samples: samples.retain(),
          });
          // Keep recent terrain visible on a pan while bounding decoded and halo storage.
          if (cached.size > 64) {
            const oldest = [...cached.keys()].find((k) => !wanted.has(k))!;
            cached.get(oldest)!.samples.release();
            cached.delete(oldest);
          }
          revision++;
          publish();
        } catch {
          if (!signal.aborted) unavailable.set(key, true);
        } finally {
          pending.delete(key);
          report();
        }
      }
    } finally {
      workers--;
    }
  };
  const setDemand = (tiles: readonly TerrainTileRequest[]) => {
    wanted = new Map(tiles.map((tile) => [keyOf(tile), tile]));
    for (const [key, controller] of pending)
      if (!wanted.has(key)) controller.abort();
    for (const key of unavailable.keys())
      if (!wanted.has(key)) unavailable.delete(key);
  };
  const refresh = () => {
    if (closed || demandFrame) return;
    demandFrame = requestAnimationFrame(async () => {
      demandFrame = 0;
      // The current camera can be on another continent while flying towards its target.
      const covers = (lng: number, lat: number) => {
        const longitude = ((((lng + 180) % 360) + 360) % 360) - 180;
        return pins.some(
          ({ bounds: b }) =>
            longitude >= b.west &&
            longitude <= b.east &&
            lat >= b.south &&
            lat <= b.north
        );
      };
      const target = map.getViewInterpolationState();
      if (!covers(target.lng.target, target.lat.target)) pins = [];
      const view = map.getView();
      let tiles: readonly TerrainTileRequest[] = [];
      if (!pins.length || covers(view.lng, view.lat)) {
        // Lower the resolution until the complete visible footprint fits the native tile set.
        let maxZoom = 8;
        do {
          tiles = map.getSurfaceTileRequests({
            tilingScheme: 'web-mercator',
            tileSize: 256,
            minZoom: 0,
            maxZoom,
          }).tiles;
          maxZoom--;
        } while (tiles.length > 48 && maxZoom >= 0);
      }
      setDemand([...pins, ...tiles]);
      report();
      await Promise.all(Array.from({ length: 2 - workers }, load));
    });
  };
  const offView = map.on('viewchange', refresh),
    offIdle = map.on('idle', refresh);
  refresh();
  return {
    prioritize: (tiles: readonly TerrainTileRequest[]) => {
      pins = tiles;
      setDemand(pins);
      refresh();
    },
    release: () => {
      closed = true;
      offView();
      offIdle();
      cancelAnimationFrame(demandFrame);
      cancelAnimationFrame(drawFrame);
      for (const controller of pending.values()) controller.abort();
      for (const tile of cached.values()) tile.samples.release();
      cached.clear();
      previous?.release();
    },
  };
};
