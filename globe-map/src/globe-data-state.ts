// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import { completeDisposal } from './disposal.ts';
import { createGlobeHeightData } from './globe-heights.ts';
import { createPointHeightContext } from './height-context.ts';
import { createIconCatalog } from './icon-images.ts';
import { createLayerIds } from './layer-ids.ts';
import { createLineLabelPaths } from './line-label-path.ts';
import { createMvtSourceState } from './mvt-source.ts';
import { createPointHistoryFactory } from './point-history.ts';
import { createPointLiveHistoryFactory } from './point-live-history.ts';
import { createPointSourceState } from './point-source.ts';
import { createPublication } from './publication.ts';
import { createRasterSourceData } from './raster-source.ts';
import { createRecordTimeFactory } from './record-time-query.ts';
import { adaptTimeline } from './point-timeline-source.ts';
import type {
  PointTimelineSource,
  PointTimelineProviderOptions,
} from './point-timeline-types.ts';
import type { AddSource, GlobeSource, SourceOptions } from './types.ts';

/** A registered dataset resource. Each view borrows its public identity. */
export type DataSourceEntry =
  | {
      readonly kind: 'points';
      readonly state: ReturnType<typeof createPointSourceState>;
    }
  | {
      readonly kind: 'raster';
      readonly state: ReturnType<typeof createRasterSourceData>;
    }
  | {
      readonly kind: 'mvt';
      readonly state: ReturnType<typeof createMvtSourceState>;
    };

/** A view's registrations in a dataset. Removing an entry must first pass every view's usage check. */
export interface DataViewBinding {
  /** Attach an existing dataset source. */
  readonly add: (entry: DataSourceEntry) => void;
  /** Detach a source which is no longer referenced by a layer. */
  readonly remove: (source: GlobeSource) => void;
  /** Reports a display reference in this view. */
  readonly uses: (source: GlobeSource) => boolean;
  /** Invalidate this view after a committed source edit. */
  readonly changed: (selection: boolean, structural: boolean) => void;
  /** Recompute visible credits after source configuration changes. */
  readonly credits: () => void;
  /** Report an asynchronous source error. */
  readonly failed: (error: Error) => void;
}

/** Creates the native owners shared by views. No DOM or GPU resource is needed.
 * @param core Dataset heap. @param reference Initial height reference.
 * @returns Sources and their explicitly managed view bindings. */
export const createGlobeDataState = (
  core: CoordinateCore,
  reference: string
) => {
  const cleanup: (() => void)[] = [];
  const ids = createLayerIds(core);
  cleanup.push(ids.dispose);
  try {
    const clock = core.api.gm_clock_create();
    if (!clock) throw new Error('Dataset clock allocation failed.');
    cleanup.push(() => core.api.gm_clock_destroy(clock));
    const publication = createPublication(core, clock);
    cleanup.push(publication.dispose);
    const groundData = createGlobeHeightData(core);
    cleanup.push(groundData.dispose);
    const heights = createPointHeightContext(core, reference);
    cleanup.push(heights.dispose);
    const histories = createPointHistoryFactory(core, heights);
    cleanup.push(histories.dispose);
    const liveHistories = createPointLiveHistoryFactory(core, heights);
    cleanup.push(liveHistories.dispose);
    const recordTimes = createRecordTimeFactory(core, heights);
    cleanup.push(recordTimes.dispose);
    let lastTick = -1,
      lastPublication = -1;
    const tick = (time: number) => {
      if (!Number.isFinite(time) || time < 0)
        throw new RangeError('Invalid frame time.');
      if (time <= lastTick && publication.revision() === lastPublication)
        return lastTick;
      const result = core.api.gm_scene_tick(clock, time);
      if (result < 0) throw new Error('Dataset clock evaluation failed.');
      lastTick = result;
      lastPublication = publication.revision();
      return result;
    };
    const createTimeline = (reference: string) => {
      const localClock = core.api.gm_clock_create();
      if (!localClock) throw new Error('View clock allocation failed.');
      try {
        const localHeights = createPointHeightContext(
          core,
          reference,
          heights.registry
        );
        const local = createPublication(core, localClock);
        return {
          clock: localClock,
          heights: localHeights,
          publication: {
            ...local,
            publish: (op: () => void) =>
              publication.publish(() => local.publish(op)),
            current: () => local.current() && publication.current(),
          },
          dispose: () => {
            local.dispose();
            localHeights.dispose();
            core.api.gm_clock_destroy(localClock);
          },
        };
      } catch (error) {
        core.api.gm_clock_destroy(localClock);
        throw error;
      }
    };
    const views = new Set<DataViewBinding>();
    const entries = new Map<number, DataSourceEntry>();
    const listeners = new Set<() => void>();
    let disposed = false;
    const active = (): void => {
      if (disposed) throw new Error('Globe data has been disposed.');
    };
    const changed = (selection: boolean, structural: boolean): void => {
      publication.invalidate(structural);
      for (const view of views) view.changed(selection, structural);
    };
    const failed = (error: Error): void => {
      for (const view of views) view.failed(error);
    };
    const notify = (): void => {
      for (const listener of listeners) listener();
    };
    const creditsChanged = (): void => {
      for (const view of views) view.credits();
      notify();
    };
    const images = createIconCatalog(
      () => changed(false, false),
      core.meter,
      core
    );
    cleanup.push(images.dispose);
    const paths = createLineLabelPaths(core);
    cleanup.push(paths.dispose);
    const remove = (id: string): boolean => {
      active();
      const token = ids.get(id);
      const entry = entries.get(token);
      if (!entry) return false;
      const source = entry.state.source;
      for (const view of views)
        if (view.uses(source))
          throw new RangeError('Source is still referenced by a layer.');
      ids.remove(id);
      entries.delete(token);
      completeDisposal([
        ...Array.from(views, (view) => () => view.remove(source)),
        entry.state.dispose,
        () => changed(true, true),
        notify,
      ]);
      return true;
    };
    const addSource = ((options: SourceOptions): GlobeSource => {
      active();
      const token = ids.add(options.id);
      let entry: DataSourceEntry | undefined;
      const attached: DataViewBinding[] = [];
      const removed = (): void => {
        if (entry && entries.get(token) === entry)
          remove(entry.state.source.id);
      };
      try {
        switch (options.type) {
          case 'points':
          case 'vector': {
            const state = createPointSourceState(
              options,
              core,
              (structural) => changed(false, structural),
              removed,
              heights
            );
            entry = { kind: 'points', state };
            state.store.bindClock(clock, publication);
            break;
          }
          case 'raster-xyz':
            entry = {
              kind: 'raster',
              state: createRasterSourceData(
                options,
                core,
                (selection) => changed(selection, false),
                failed,
                removed,
                creditsChanged
              ),
            };
            break;
          case 'mvt-xyz':
            entry = {
              kind: 'mvt',
              state: createMvtSourceState(
                options,
                core,
                (selection) => changed(selection, false),
                failed,
                removed,
                creditsChanged
              ),
            };
            break;
          default:
            throw new RangeError('Unknown source type.');
        }
        entries.set(token, entry);
        for (const view of views) {
          view.add(entry);
          attached.push(view);
        }
      } catch (error) {
        entries.delete(token);
        ids.remove(options.id);
        const candidate = entry;
        if (candidate)
          completeDisposal([
            ...attached.map(
              (view) => () => view.remove(candidate.state.source)
            ),
            candidate.state.dispose,
          ]);
        throw error;
      }
      changed(true, true);
      notify();
      return entry.state.source;
    }) as AddSource;
    return {
      isDisposed: () => disposed,
      groundData,
      createTimeline,
      createPointTimelineProvider: (
        source: PointTimelineSource,
        options: PointTimelineProviderOptions = {}
      ) => {
        active();
        return adaptTimeline(
          recordTimes,
          source,
          options,
          core,
          heights,
          histories
        );
      },
      tick,
      clock,
      publication,
      heights,
      histories,
      liveHistories,
      recordTimes,
      images,
      paths,
      addSource,
      getSource: (id: string): GlobeSource | undefined => {
        active();
        return entries.get(ids.get(id))?.state.source;
      },
      getSources: (): readonly GlobeSource[] => {
        active();
        return Array.from(entries.values(), (entry) => entry.state.source);
      },
      removeSource: remove,
      subscribe: (listener: () => void): (() => void) => {
        active();
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      attach: (view: DataViewBinding): (() => void) => {
        active();
        for (const entry of entries.values()) view.add(entry);
        views.add(view);
        return () => {
          views.delete(view);
        };
      },
      dispose: (): void => {
        if (disposed) return;
        // A native live-history close can reject. The owner remains usable for a retry.
        liveHistories.dispose();
        disposed = true;
        const releases = Array.from(
          entries.values(),
          (entry) => entry.state.dispose
        );
        // Terminal observers can dispose a sibling while its release is still queued.
        entries.clear();
        completeDisposal([
          ...releases,
          () => listeners.clear(),
          () => views.clear(),
          ...cleanup.slice().reverse(),
        ]);
      },
    };
  } catch (error) {
    completeDisposal(cleanup.reverse());
    throw error;
  }
};

/** Dataset state borrowed by the rendering engine. */
export type GlobeDataState = ReturnType<typeof createGlobeDataState>;
