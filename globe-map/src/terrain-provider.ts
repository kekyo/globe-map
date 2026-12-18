// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { completeDisposal, releaseMethods } from './disposal.ts';
import type {
  HeightGridAcquisitionSettings,
  HeightGridModel,
  HeightGridPngEncoding,
  HeightGridTiles,
} from './height-grid-factory-types.ts';
import { createState } from './state.ts';
import { validateVerticalReference } from './terrain.ts';
import { createElevationAcquisitionIO } from './terrain-acquisition-io.ts';
import { decodeTerrainTile } from './terrain-tile-decoder.ts';
import type { TerrainTileRequest } from './terrain-types.ts';
import type { GlobeMap, StateObserver } from './types.ts';

/** View-driven acquisition of square XYZ elevation tiles. */
export interface TerrainProviderOptions extends HeightGridAcquisitionSettings {
  /** Identity of this terrain dataset. */
  readonly sourceId: string;
  /** Resolved datum of the raw samples. */
  readonly verticalReference: string;
  /** Inclusive lower bound of raw heights in metres, even outside loaded tiles. */
  readonly minimumMeters: number;
  /** Inclusive upper bound of raw heights in metres, even outside loaded tiles. */
  readonly maximumMeters: number;
  /** Original encoding, before datum conversion. */
  readonly encoding: HeightGridPngEncoding | 'gsi-txt';
  /** Required when the raw datum differs from the map's vertical reference. */
  readonly correction?: {
    /** Same-heap additive offsets in metres. The provider retains a separate lease. */
    readonly model: HeightGridModel;
    /** Target datum, which must match the map. */
    readonly toReference: string;
  };
  /** @param tile Requested address and geographic bounds. @param signal Aborted when obsolete.
   * @returns Encoded bytes or null for an unavailable tile. Reject for a retryable error. */
  readonly load: (
    tile: TerrainTileRequest,
    signal: AbortSignal
  ) => Promise<Uint8Array | null>;
}

/** Immutable status for the current view, including grid preparation. */
export interface TerrainProviderState {
  /** Whether requests or preparation remain pending. */
  readonly loading: boolean;
  /** Number of selected tiles with usable heights. */
  readonly ready: number;
  /** Number of unavailable or entirely masked tiles. */
  readonly noData: number;
  /** Number of failed tile loads or conversions. */
  readonly failed: number;
  /** Whether the native selection or memory budget limited demand. */
  readonly limited: boolean;
  /** Last acquisition or presentation error, or null. */
  readonly error: string | null;
  /** True after replacement, map disposal or explicit release. */
  readonly disposed: boolean;
}

/** Terrain acquisition belonging to one view. Replacing terrain closes the previous provider. */
export interface TerrainProvider extends Disposable {
  /** @returns The latest immutable loading status. */
  readonly getState: () => TerrainProviderState;
  /** @returns A status observer, including terminal notification. */
  readonly observeState: () => StateObserver<TerrainProviderState>;
  /** Retries a refused acquisition report, or refreshes selected tiles while retaining usable samples.
   * @throws Error after release. */
  readonly retry: () => void;
  /** Cancels acquisition and removes this provider's terrain if still selected. Idempotent. */
  readonly release: () => void;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Owns a view's active provider and checks for external replacement even when an observer throws. */
export const createTerrainController = () => {
  let active: ReturnType<typeof startProvider> | undefined;
  return {
    create: (
      map: GlobeMap,
      options: TerrainProviderOptions,
      schedule: () => void
    ): TerrainProvider => {
      const next = startProvider(map, options, schedule);
      // A notification may have selected another provider or disposed the map.
      if (next.current()) {
        active = next;
        next.refresh();
      } else next.close();
      return next.handle;
    },
    refresh: () => active?.refresh(),
    pending: () => active?.handle.getState().loading ?? false,
    replace: (operation: () => void) => {
      const before = active?.scene.getSnapshot();
      try {
        operation();
      } finally {
        if (
          active &&
          before !== active.scene.getSnapshot() &&
          !active.current()
        ) {
          const previous = active;
          active = undefined;
          previous.close();
        }
      }
    },
    dispose: () => {
      const previous = active;
      active = undefined;
      previous?.close();
    },
  };
};

const startProvider = (
  map: GlobeMap,
  options: TerrainProviderOptions,
  schedule: () => void
) => {
  const {
    sourceId,
    verticalReference,
    minimumMeters,
    maximumMeters,
    encoding,
    load,
    tilingScheme,
    sampleLocation,
    tileSize,
    minZoom,
    maxZoom,
    correction,
  } = options;
  const bounds = { ...options.bounds };
  const target = map.getTerrainState().verticalReference;
  validateVerticalReference(verticalReference);
  if (
    correction
      ? correction.toReference !== target || !correction.model
      : verticalReference !== target
  )
    throw new RangeError(
      'Terrain needs a correction into the map vertical reference.'
    );
  if (
    typeof load !== 'function' ||
    !['terrarium', 'terrain-rgb', 'gsi-png', 'gsi-txt'].includes(encoding)
  )
    throw new RangeError('Invalid terrain loader or encoding.');
  const factory = map.data.heightGrids;
  const inputModel = correction?.model ?? null;
  const base = {
    sourceId,
    verticalReference: target,
    ...factory.normalizationBounds(minimumMeters, maximumMeters, inputModel),
  };
  const scene = map.observeTerrain();
  const state = createState<TerrainProviderState>(
    Object.freeze({
      loading: true,
      ready: 0,
      noData: 0,
      failed: 0,
      limited: false,
      error: null,
      disposed: false,
    })
  );
  const owner = factory.createAcquisition({
    tilingScheme,
    sampleLocation,
    tileSize,
    minZoom,
    maxZoom,
    bounds,
  });
  let model: HeightGridModel | null;
  try {
    model = inputModel?.retain() ?? null;
  } catch (error) {
    owner.release();
    throw error;
  }
  let closed = false,
    preparing = false;
  let attempted = 0;
  let sceneRevision = -1,
    dataRevision = '';
  let previous: HeightGridTiles | null = null;
  let failure: string | null = null;
  const current = () => {
    const sceneState = scene.getSnapshot();
    return (
      !closed &&
      !sceneState.disposed &&
      sceneState.revision === sceneRevision &&
      sceneState.sourceId === sourceId &&
      sceneState.dataRevision === dataRevision
    );
  };
  const close = () => {
    if (closed) return;
    closed = true;
    completeDisposal([
      io.dispose,
      () => previous?.release(),
      () => model?.release(),
      () =>
        state.set(
          Object.freeze({
            ...state.observer.getSnapshot(),
            loading: false,
            disposed: true,
          })
        ),
      state.dispose,
    ]);
  };
  const apply = (tiles: HeightGridTiles | null) => {
    const next = scene.getSnapshot().revision + 1;
    const revision = 'terrain-provider/' + next;
    using terrain = map.data.registerTerrain(
      tiles
        ? { ...base, revision, retainPrevious: true, bounds, tiles }
        : {
            ...base,
            revision,
            retainPrevious: false,
            grids: [
              { id: 'coverage', level: 0, parentId: null, bounds, grid: null },
            ],
          }
    );
    // Reconciliation runs from setTerrain's finally, before its notification error
    // reaches us. A failed admission must leave the old revision owned.
    const priorRevision = sceneRevision,
      priorData = dataRevision;
    sceneRevision = next;
    dataRevision = revision;
    try {
      map.setTerrain(terrain);
    } catch (error) {
      if (!current()) {
        sceneRevision = priorRevision;
        dataRevision = priorData;
        throw error;
      }
      failure = message(error);
    }
    return current();
  };
  const report = () => {
    if (closed) return;
    const info = owner.info();
    const old = state.observer.getSnapshot();
    const next = {
      loading: !io.fault() && (info.loading > 0 || preparing),
      ready: info.ready,
      noData: info.noData,
      failed: info.failed,
      limited: info.limited,
      error: failure ?? io.error(info.lastErrorId),
      disposed: false,
    };
    if (
      (Object.keys(next) as (keyof TerrainProviderState)[]).every(
        (key) => old[key] === next[key]
      )
    )
      return;
    if (old.loading && !next.loading) schedule();
    try {
      state.set(Object.freeze(next));
    } catch (error) {
      // A status listener runs after admission. Keep the applied terrain and
      // report its exception without delivering the same notification again.
      failure = message(error);
      state.stage(
        Object.freeze({ ...state.observer.getSnapshot(), error: failure })
      );
    }
  };
  const prepare = async () => {
    let candidate: HeightGridTiles | null = null;
    try {
      if (!current()) return;
      const { tiles, generation } = owner.createTiles(previous);
      attempted = generation;
      candidate = tiles;
      let began = performance.now();
      while (!tiles.step(65536)) {
        if (performance.now() - began >= 5) {
          await new Promise<void>((done) => setTimeout(done, 0));
          if (!current() || generation !== owner.info().generation) return;
          began = performance.now();
        }
      }
      if (current() && generation === owner.info().generation && apply(tiles)) {
        const old = previous;
        previous = tiles;
        candidate = null;
        old?.release();
      }
    } catch (error) {
      failure = message(error);
    } finally {
      candidate?.release();
      preparing = false;
      changed();
    }
  };
  const changed = () => {
    if (closed) return;
    const info = owner.info();
    const fault = io.fault();
    if (fault) failure = message(fault.error);
    if (
      !fault &&
      !preparing &&
      info.selected &&
      info.generation !== attempted
    ) {
      // Coalesce completions, and retry only on a new generation after a failure.
      attempted = info.generation;
      preparing = true;
      queueMicrotask(async () => {
        await prepare();
      });
    }
    report();
  };
  const io = createElevationAcquisitionIO(
    owner,
    async (tile, signal) => {
      const bytes = await load(tile, signal);
      signal.throwIfAborted();
      if (bytes === null) return null;
      using raw = await decodeTerrainTile(
        factory,
        bytes,
        tileSize,
        encoding,
        signal
      );
      signal.throwIfAborted();
      using job = model
        ? factory.createGridNormalize(
            raw,
            {
              width: tileSize,
              height: tileSize,
              tilingScheme,
              sampleLocation,
              bounds: tile.bounds,
              halo: 0,
            },
            minimumMeters,
            maximumMeters,
            model
          )
        : factory.createNormalize(raw, minimumMeters, maximumMeters);
      let began = performance.now();
      while (!job.step(16384)) {
        if (performance.now() - began >= 5) {
          await new Promise<void>((done) => setTimeout(done, 0));
          signal.throwIfAborted();
          began = performance.now();
        }
      }
      return job.take();
    },
    changed
  );
  const refresh = (retry: boolean) => {
    if (!current() || (!retry && io.fault())) return;
    try {
      map.updateTerrainAcquisition(owner);
      io.sync();
    } catch (error) {
      failure = message(error);
    }
    changed();
  };
  const handle: TerrainProvider = {
    getState: state.observer.getSnapshot,
    observeState: () => state.observer,
    retry: () => {
      if (!current()) throw new Error('Terrain provider is disposed.');
      failure = null;
      // A rejected report still owns its decoded result. Do not obsolete the
      // native request and fetch it again while replaying that report.
      if (!io.fault()) owner.retry();
      refresh(true);
    },
    ...releaseMethods(() => {
      if (current()) map.setTerrain(null);
      else close();
    }),
  };
  try {
    apply(null);
  } catch (error) {
    close();
    throw error;
  }
  return { current, refresh: () => refresh(false), close, handle, scene };
};
