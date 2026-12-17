// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { connectMvtLines } from './mvt-lines.ts';
import { compileMvtFilter, filterMvtTile } from './mvt-filter.ts';
import { releaseMethods } from './disposal.ts';
import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';
import { mvtConfiguration, readMvtMetadata } from './mvt-metadata.ts';
import type { MvtMetadata } from './mvt-metadata.ts';
import { followMvtTiles } from './mvt-requests.ts';
import {
  mvtFeature,
  type MvtBasemapDemand,
  type MvtTileReader,
  type MvtResidentTile,
} from './mvt-resident.ts';
import { createMvtCache, fetchMvtBytes } from './mvt-transfer.ts';
import type {
  MvtSource,
  MvtSourceOptions,
  MvtViewFeatures,
} from './mvt-types.ts';
import { copyAttributions, createState } from './state.ts';
import { createTerrainRequests } from './terrain-requests.ts';
import type { GlobeQuality, SourceState } from './types.ts';
import type { VectorSource } from './vector-types.ts';
import { createMvtPaintCache } from './mvt-painted-tile.ts';
import { createMvtBudget, createMvtQueue } from './mvt-queue.ts';
import { createMvtPool, resolveMvtWorkerCount } from './mvt-pool.ts';
import TileWorker from './mvt-worker.ts?worker&inline';
import { storeMvtTileGeometry } from './mvt-geometry.ts';

interface Channel {
  readonly name: string;
  readonly zoom: (value: number) => void;
  readonly target: VectorSource;
  readonly visible: () => boolean;
  readonly follow: ReturnType<typeof followMvtTiles>;
  tiles: ReadonlyMap<string, MvtTileData>;
  error?: Error;
}
interface ViewDemand {
  readonly channels: Map<string, Channel>;
  readonly basemaps: Set<MvtBasemapDemand>;
}

// Different themes and named layers can consume the same physical tile.
const visitResident = (
  views: Iterable<ViewDemand>,
  visit: (
    name: string,
    tile: Pick<MvtResidentTile, 'key' | 'decode'>,
    count: number
  ) => void
) => {
  const counted = new Map<string, Set<string>>();
  const accept = (
    name: string,
    tile: Pick<MvtResidentTile, 'key' | 'decode'>,
    count: number
  ) => {
    let names = counted.get(tile.key);
    if (!names) counted.set(tile.key, (names = new Set()));
    if (names.has(name)) return;
    names.add(name);
    visit(name, tile, count);
  };
  for (const view of views) {
    for (const channel of view.channels.values()) {
      for (const [key, data] of channel.tiles)
        accept(channel.name, { key, decode: () => data }, data.featureCount);
    }
    for (const display of view.basemaps) {
      if (!display.visible()) continue;
      for (const tile of display.resident())
        for (const [name, count] of tile.counts) accept(name, tile, count);
    }
  }
};

const featureQueries = (
  views: Iterable<ViewDemand>,
  active: () => void
): MvtViewFeatures => ({
  getFeatureIds: (name, offset, limit) => {
    active();
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      limit > 1000
    )
      throw new RangeError('Invalid feature page.');
    const ids: ReturnType<VectorSource['getFeatureIds']>[number][] = [];
    visitResident(views, (layer, tile, count) => {
      if (layer !== name || ids.length === limit) return;
      if (offset >= count) {
        offset -= count;
        return;
      }
      for (const feature of tile
        .decode(name)
        .part.data.features.slice(offset, offset + limit - ids.length))
        ids.push(feature.id);
      offset = 0;
    });
    return ids;
  },
  getFeature: (name, id) => {
    active();
    if (typeof id !== 'string') return;
    const key = id.slice(0, id.lastIndexOf('/'));
    let result: ReturnType<MvtViewFeatures['getFeature']>;
    visitResident(views, (layer, tile) => {
      if (name === layer && tile.key === key)
        result = mvtFeature(tile.decode(name), id);
    });
    return result;
  },
});
const demanded = (view: ViewDemand) =>
  [...view.channels.values(), ...view.basemaps].some((display) =>
    display.visible()
  );

/** Owns visible XYZ demand, transport and frame publication for one tileset.
 * @param options Public source settings. @param core Map coordinate heap. @param changed Schedules selection or painting.
 * @param failed Reports a recoverable map error. @param remove Removes this registered source.
 * @param creditsChanged Publishes discovered source credits to its views.
 * @returns Public handle and display lifecycle operations. */
export const createMvtSourceState = (
  options: MvtSourceOptions,
  core: CoordinateCore,
  changed: (select: boolean) => void,
  failed: (error: Error) => void,
  remove: () => void,
  creditsChanged: () => void
) => {
  const configuration = mvtConfiguration(options);
  const workerCount = resolveMvtWorkerCount(
    options.workerCount,
    globalThis.navigator?.hardwareConcurrency
  );
  const fallbackAttributions = copyAttributions(options.attributions);
  const state = createState<SourceState>(
    Object.freeze({
      loading: false,
      dataCount: 0,
      error: undefined,
      disposed: false,
    })
  );
  const bytes = createMvtCache(
    async (url, signal) => (await fetchMvtBytes(url, signal, 'MVT')).bytes,
    6,
    64,
    32 * 1024 * 1024
  );
  const indices = new WeakMap<Uint8Array, ReadonlyMap<string, Uint8Array>>();
  const decoded = new WeakMap<
    Uint8Array,
    Map<
      string,
      {
        geometry: ReturnType<typeof storeMvtTileGeometry>;
        users: number;
      }
    >
  >();
  const budget = createMvtBudget(
    () => performance.now(),
    (resume) => requestAnimationFrame(() => setTimeout(resume, 0))
  );
  const pool = createMvtPool(
    workerCount,
    () => new TileWorker({ name: 'MVT' })
  );
  const paint = createMvtPaintCache(
    core,
    budget.checkpoint,
    workerCount ? pool.run : undefined
  );
  const admit = createMvtQueue();
  const views = new Set<ViewDemand>();
  let metadata: MvtMetadata | undefined =
    typeof configuration === 'string' ? undefined : configuration;
  let metadataRequest: AbortController | undefined,
    metadataError: Error | undefined;
  let disposed = false,
    selecting = 0;
  const active = () => {
    if (disposed) throw new Error('MVT source has been disposed.');
  };
  const publishState = () => {
    if (disposed || selecting) return;
    let loading = !!metadataRequest,
      dataCount = 0,
      error = metadataError;
    for (const view of views) {
      for (const channel of view.channels.values()) {
        loading ||= channel.follow.pending();
        error ??= channel.error ?? channel.follow.error();
      }
      for (const display of view.basemaps) {
        if (!display.visible()) continue;
        const snapshot = display.state();
        loading ||= snapshot.loading;
        if (!error && snapshot.error) error = new Error(snapshot.error.message);
      }
    }
    visitResident(views, (_name, _tile, count) => {
      dataCount += count;
    });
    const previous = state.observer.getSnapshot();
    if (
      loading === previous.loading &&
      dataCount === previous.dataCount &&
      previous.error?.message === error?.message
    )
      return;
    state.set(
      Object.freeze({
        loading,
        dataCount,
        error:
          error &&
          Object.freeze({ sourceId: options.id, message: error.message }),
        disposed,
      })
    );
    return !disposed;
  };
  const refresh = () => {
    if (publishState()) changed(false);
  };
  const report = (error: Error) =>
    failed(Object.assign(error, { sourceId: options.id }));
  const discover = async (address: string, job: AbortController) => {
    try {
      const info = await readMvtMetadata(address, job.signal);
      if (metadataRequest !== job) return;
      metadata = info;
      metadataRequest = undefined;
      // Keep loading true until the next selection admits the first tile demand.
      changed(true);
      if (!disposed && info.attributions) creditsChanged();
    } catch (error) {
      if (metadataRequest !== job) return;
      const failure = error instanceof Error ? error : new Error(String(error));
      metadataRequest = undefined;
      metadataError = failure;
      refresh();
      if (!disposed && metadataError === failure) report(failure);
    }
  };
  const cancelMetadata = () => {
    const old = metadataRequest;
    metadataRequest = undefined;
    old?.abort();
    metadataError = undefined;
  };
  const readTile = async (
    tile: MvtAddress,
    signal: AbortSignal
  ): Promise<MvtTileReader> => {
    const url = metadata!.urlTemplate.replace(
      /\{([zxy])\}/g,
      (_, k: keyof MvtAddress) => String(tile[k])
    );
    const wire = await bytes.read(url, signal);
    signal.throwIfAborted();
    const decoder = await import('./mvt-decoding.ts');
    signal.throwIfAborted();
    let index = indices.get(wire);
    if (!index) {
      index = decoder.indexMvtTile(wire);
      indices.set(wire, index);
    }
    const address = [tile.z, tile.x, tile.y].join('/');
    const leases = new Map<
      string,
      { data: MvtTileData; release: () => void }
    >();
    let closed = false;
    return {
      wire,
      blocks: index,
      address: tile,
      names: index.keys(),
      decode: (name, prepared) => {
        if (closed) throw new Error('MVT reader has been disposed.');
        const lease = leases.get(name);
        if (lease) return lease.data;
        const block = index.get(name);
        const wireLayer = block ?? wire;
        const key = block ? address : JSON.stringify([address, name]);
        let byAddress = decoded.get(wireLayer);
        if (!byAddress) decoded.set(wireLayer, (byAddress = new Map()));
        let entry = byAddress.get(key);
        if (!entry) {
          const geometry = storeMvtTileGeometry(
            core,
            prepared ?? decoder.decodeMvtLayer(block, tile, name),
            block
              ? {
                  block,
                  decode: decoder.decodeMvtLayer,
                  indexPoints: decoder.indexMvtPointFeatures,
                }
              : undefined
          );
          byAddress.set(key, (entry = { geometry, users: 0 }));
        }
        entry.users++;
        leases.set(name, {
          data: entry.geometry.data,
          release: () => {
            if (--entry.users === 0) {
              byAddress.delete(key);
              entry.geometry.dispose();
            }
          },
        });
        return entry.geometry.data;
      },
      dispose: () => {
        if (closed) return;
        closed = true;
        for (const held of leases.values()) held.release();
        leases.clear();
      },
    };
  };
  const source: MvtSource = Object.freeze<MvtSource>({
    id: options.id,
    type: 'mvt-xyz',
    get attributions() {
      return metadata?.attributions ?? fallbackAttributions;
    },
    getState: state.observer.getSnapshot,
    observeState: () => state.observer,
    ...featureQueries(views, active),
    retry: () => {
      active();
      bytes.clear();
      metadataError = undefined;
      for (const view of views) {
        for (const channel of view.channels.values()) channel.follow.retry();
        for (const display of view.basemaps)
          if (display.visible()) display.retry();
      }
      changed(true);
    },
    ...releaseMethods(() => {
      if (!disposed) remove();
    }),
  });
  const stopUnusedMetadata = () => {
    if (![...views].some(demanded)) cancelMetadata();
  };
  const attach = (
    invalidate: (select: boolean) => void,
    failedView: (error: Error) => void
  ) => {
    active();
    const channels = new Map<string, Channel>(),
      basemaps = new Set<MvtBasemapDemand>();
    const view = { channels, basemaps };
    views.add(view);
    const frames = new Set<() => void>();
    let selection: ReturnType<typeof createTerrainRequests> | undefined,
      closed = false;
    const checkView = () => {
      active();
      if (closed) throw new Error('MVT view has been disposed.');
    };
    const reportView = (error: Error) =>
      failedView(Object.assign(error, { sourceId: options.id }));
    const limitVisibility = () => {
      let visible = [...basemaps].some((display) => display.visible());
      for (const channel of channels.values()) {
        if (channel.visible()) visible = true;
        else {
          channel.error = undefined;
          channel.follow.update([]);
        }
      }
      if (!visible) stopUnusedMetadata();
      refresh();
      return visible;
    };
    return {
      features: featureQueries([view], checkView),
      readTile,
      admit,
      paint,
      refresh,
      publishResident: publishState,
      attachBasemap: (display: MvtBasemapDemand) => {
        basemaps.add(display);
        invalidate(true);
        return () => {
          basemaps.delete(display);
          limitVisibility();
        };
      },
      bind: (
        id: string,
        name: string,
        type: 'line' | 'icons' | 'fill',
        by: readonly string[] | undefined,
        initial: ReturnType<typeof compileMvtFilter> | undefined,
        target: VectorSource,
        visible: () => boolean
      ) => {
        const read = async (tile: MvtAddress, signal: AbortSignal) => {
          const reader = await readTile(tile, signal);
          try {
            return { data: reader.decode(name), dispose: reader.dispose };
          } catch (error) {
            reader.dispose();
            throw error;
          }
        };
        let filter = initial,
          zoom = 0;
        let selected: MvtTileData[] = [];
        let lines: ReturnType<typeof connectMvtLines>['lines'] = Object.freeze(
          []
        );
        let cache = new WeakMap<MvtTileData, MvtTileData>();
        const publish = (tiles: ReadonlyMap<string, MvtTileData>) => {
          const values: MvtTileData[] = [];
          for (const tile of tiles.values()) {
            if (!tile.featureCount) continue;
            let value = tile;
            if (filter) {
              value = cache.get(tile) ?? filterMvtTile(tile, filter, zoom);
              cache.set(tile, value);
            }
            if (value.featureCount) values.push(value);
          }
          const joined =
            by &&
            connectMvtLines(
              new Map(
                values.map((v) => {
                  const { x, y, z } = v.part.data.space!;
                  return [[z, x, y].join('/'), v.part.data] as const;
                })
              ),
              by
            );
          target.replaceGeometryParts(
            joined
              ? [...joined.parts.values()].map((data) => ({
                  group: name,
                  data,
                }))
              : values.map((v) => v.part),
            values.flatMap((v) => v.points)
          );
          selected = values;
          if (joined) lines = joined.lines;
        };
        const follow = followMvtTiles(
          read,
          (tiles) => {
            publish(tiles);
            const channel = channels.get(id);
            if (channel?.target === target) {
              channel.tiles = tiles;
              // Newly resident parts may need their own constant-height display surface.
              invalidate(true);
            }
          },
          (callback) => {
            frames.add(callback);
            invalidate(false);
          },
          refresh,
          reportView
        );
        const channel: Channel = {
          name,
          target,
          visible,
          follow,
          tiles: new Map(),
          zoom: (value) => {
            if (zoom === value) return;
            zoom = value;
            if (filter) {
              cache = new WeakMap();
              publish(channel.tiles);
            }
          },
        };
        channels.set(id, channel);
        const activeDisplay = () => {
          checkView();
          if (channels.get(id) !== channel)
            throw new Error('MVT display has been disposed.');
        };
        return {
          setFeatureFilter: (value: readonly unknown[] | null) => {
            activeDisplay();
            filter = value === null ? undefined : compileMvtFilter(value);
            cache = new WeakMap();
            publish(channel.tiles);
            invalidate(true);
          },
          getJoinedLines: () => {
            activeDisplay();
            return visible() ? lines : [];
          },
          getDisplayedFeatureIds: () => {
            activeDisplay();
            if (!visible()) return [];
            return selected.flatMap((tile) => {
              const { features, paths } = tile.part.data;
              const indices = new Set(
                paths
                  .filter(
                    (p) => p.kind === (type === 'fill' ? 'outer' : 'line')
                  )
                  .map((p) => p.feature)
              );
              return features
                .filter((f, i) =>
                  type === 'icons' ? f.pointIds?.length : indices.has(i)
                )
                .map((f) => f.id);
            });
          },
        };
      },
      unbind: (name: string) => {
        const channel = channels.get(name);
        channels.delete(name);
        channel?.follow.dispose();
        limitVisibility();
      },
      limitVisibility,
      select: (
        camera: Camera,
        dpr: number,
        quality: GlobeQuality,
        terrain: number
      ) => {
        if (closed || disposed) return;
        const failures: Error[] = [];
        selecting++;
        try {
          if (!limitVisibility()) return;
          budget.moved();
          if (!metadata) {
            if (
              !metadataRequest &&
              !metadataError &&
              typeof configuration === 'string'
            ) {
              const job = new AbortController();
              metadataRequest = job;
              void discover(configuration, job);
            }
            return;
          }
          for (const display of basemaps)
            if (display.visible()) display.configure(metadata);
          if (!channels.size) return;
          selection ??= createTerrainRequests(core, 'surface');
          const tiles = selection.select(
            camera,
            terrain,
            {
              tilingScheme: 'web-mercator',
              tileSize: 512,
              minZoom: metadata.minZoom,
              maxZoom: Math.max(22, metadata.maxZoom),
            },
            dpr,
            quality
          ).tiles;
          const displayZoom = tiles.reduce(
            (max, tile) => Math.max(max, tile.z),
            0
          );
          for (const channel of channels.values()) {
            const name = channel.name;
            if (closed || disposed || !channel.visible()) continue;
            const range = metadata.layers?.get(name);
            if (metadata.layers && !range) {
              if (!channel.error) {
                channel.error = new Error('Unavailable MVT layer: ' + name);
                failures.push(channel.error);
              }
            } else {
              channel.zoom(displayZoom);
              const maxZoom = range?.maxZoom ?? metadata.maxZoom;
              channel.follow.update(
                tiles
                  .filter((t) => !range || t.z >= range.minZoom)
                  .map((t) => {
                    if (t.z <= maxZoom) return t;
                    const scale = 2 ** (t.z - maxZoom);
                    return {
                      z: maxZoom,
                      x: Math.floor(t.x / scale),
                      y: Math.floor(t.y / scale),
                    };
                  })
              );
            }
          }
        } finally {
          selecting--;
          refresh();
        }
        for (const failure of failures)
          if (!closed && !disposed) reportView(failure);
      },
      flush: () => {
        const batch = [...frames];
        frames.clear();
        for (const callback of batch) if (!closed && !disposed) callback();
      },
      pending: () =>
        frames.size > 0 ||
        (!!metadataRequest && demanded(view)) ||
        [...channels.values()].some((channel) => channel.follow.pending()) ||
        [...basemaps].some(
          (display) => display.visible() && display.state().loading
        ),
      dispose: () => {
        if (closed) return;
        closed = true;
        views.delete(view);
        for (const channel of channels.values()) channel.follow.dispose();
        channels.clear();
        basemaps.clear();
        frames.clear();
        selection?.dispose();
        stopUnusedMetadata();
        refresh();
      },
    };
  };
  return {
    source,
    attach,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelMetadata();
      pool.dispose();
      bytes.clear();
      state.set(
        Object.freeze({
          loading: false,
          dataCount: 0,
          error: undefined,
          disposed: true,
        })
      );
      state.dispose();
    },
  };
};

/** A single view's MVT selection, inspection and publication. */
export type MvtViewController = ReturnType<
  ReturnType<typeof createMvtSourceState>['attach']
>;
