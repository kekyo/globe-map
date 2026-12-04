// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createVectorCollection } from './vector-collection.ts';
import type { VectorSource, VectorSourceOptions } from './vector-types.ts';
import type { PointId, PointSourceAccess } from './types.ts';
import type { CoordinateCore } from './core';
import { createPointStore } from './points';
import { createState, copyAttributions } from './state';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type { PointSource, PointSourceOptions, SourceState } from './types';
import type { PointHeightContext } from './height-context.ts';
import type { PointCoordinateBatch } from './point-coordinate-types.ts';
import type { PointHistoryDisplay } from './point-history-types.ts';
import type {
  PointLivePreparation,
  PointLiveProjection,
} from './point-live-projection-types.ts';

/** @param options Source identity. @param core Coordinate heap.
 * @param changed Requests a frame. @param removed Removes this instance.
 * @param heights Borrowed scene height interpretation, or a privately owned sphere context.
 * @returns Shared feature coordinates and connections. */
export const createPointSourceState = (
  options: PointSourceOptions | VectorSourceOptions,
  core: CoordinateCore,
  changed: (structural: boolean) => void,
  removed: () => void,
  heights?: PointHeightContext
) => {
  const attributions = copyAttributions(options.attributions);
  const store = createPointStore(core, heights);
  const geometry =
    options.type === 'vector' ? createVectorCollection(core) : undefined;
  const state = createState<SourceState>(
    Object.freeze({
      loading: false,
      dataCount: 0,
      error: undefined,
      disposed: false,
    })
  );
  const publish = (): void => {
    const previous = state.observer.getSnapshot(),
      count = store.size();
    const revision = geometry?.state().revision;
    if (previous.dataCount !== count || previous.geometryRevision !== revision)
      state.set(
        Object.freeze({
          ...previous,
          dataCount: count,
          ...(revision === undefined ? {} : { geometryRevision: revision }),
        })
      );
  };
  let disposed = false;
  const connections = new Set<() => void>();
  const display = {
    createHistoryDisplay: () => {
      const display = store.createHistoryDisplay();
      return Object.freeze<PointHistoryDisplay>({
        ...display,
        seek: (history, time, options) => {
          const result = display.seek(history, time, options);
          if (result.changed) {
            changed(true);
            store.publishMetadata(publish);
          }
          return result;
        },
      });
    },
    createLiveProjection: () => {
      const projection = store.createLiveProjection();
      const wrap = (prepared: PointLivePreparation): PointLivePreparation =>
        Object.freeze<PointLivePreparation>({
          ...prepared,
          apply: (operation) => {
            const result = prepared.apply(operation);
            if (result.changed) {
              changed(operation !== 'update');
              if (operation !== 'update') store.publishMetadata(publish);
            }
            return result;
          },
        });
      return Object.freeze<PointLiveProjection>({
        ...projection,
        prepare: (changes, options) =>
          wrap(projection.prepare(changes, options)),
        prepareSelection: (selection, options) =>
          wrap(projection.prepareSelection(selection, options)),
        prepareEvaluation: (evaluation, options) =>
          wrap(projection.prepareEvaluation(evaluation, options)),
      });
    },
    getPointHeight: (id: PointId) => store.getHeights([id])[0],
    getPointHeights: store.getHeights,
  };
  const vectorAccess = (
    collection: NonNullable<typeof geometry>
  ): Omit<VectorSource, keyof PointSourceAccess> => {
    const replaceParts: VectorSource['replaceGeometryParts'] = (
      parts,
      points
    ) => {
      collection.replace(parts, () => {
        if (points !== undefined) store.replace(points);
      });
      changed(true);
      store.publishMetadata(publish);
    };
    return {
      type: 'vector',
      replaceFeatures: (features, points) =>
        replaceParts([{ group: '', features }], points),
      replaceGeometry: (data, points) =>
        replaceParts([{ group: '', data }], points),
      replaceGeometryParts: replaceParts,
      getGeometryState: collection.state,
      getFeatureProperties: collection.properties,
      getFeature: collection.feature,
      getFeatureIds: collection.ids,
    };
  };
  const source = Object.freeze<PointSource>({
    id: options.id,
    ...(geometry ? vectorAccess(geometry) : { type: 'points' as const }),
    attributions,
    getState: state.observer.getSnapshot,
    observeState: () => state.observer,
    add: (points) => {
      store.add(points);
      changed(true);
      store.publishMetadata(publish);
    },
    replace: (points) => {
      if (!store.replace(points)) return;
      // Complete snapshots invalidate an in-progress publication, even when
      // only values changed, so later listeners cannot receive its old state.
      changed(true);
      store.publishMetadata(publish);
    },
    update: (point, timestampMs) => {
      store.updateMany([point], timestampMs);
      changed(false);
    },
    updateMany: (points, timestampMs) => {
      store.updateMany(points, timestampMs);
      changed(false);
    },
    createCoordinateBatch: (ids, options) => {
      const batch = store.createCoordinateBatch(ids, options);
      return Object.freeze<PointCoordinateBatch>({
        ...batch,
        update: (columns, timestampMs) => {
          const accepted = batch.update(columns, timestampMs);
          if (accepted && store.coordinatesChanged()) changed(false);
          return accepted;
        },
      });
    },
    remove: (ids) => {
      store.remove(ids);
      changed(true);
      store.publishMetadata(publish);
    },
    getPoint: store.get,
    getPointState: store.getState,
    getPointStates: store.getStates,
    getPointCount: store.size,
    observePoint: (id, fields) => {
      if ((fields as readonly string[]).includes('height'))
        throw new RangeError('Observe displayed heights on the point view.');
      return store.observe(id, fields);
    },
    connect: (setup) => {
      if (disposed) throw new Error('Point source has been disposed.');
      let alive = true;
      let cleanup: (() => void) | undefined;
      const disconnect = (): void => {
        if (!alive) return;
        alive = false;
        connections.delete(disconnect);
        const previous = cleanup;
        cleanup = undefined;
        previous?.();
      };
      connections.add(disconnect);
      try {
        cleanup = setup({
          add: (points) => {
            if (!alive) return false;
            source.add(points);
            return true;
          },
          replace: (points) => {
            if (!alive) return false;
            source.replace(points);
            return true;
          },
          updateMany: (points, timestampMs) => {
            if (!alive) return false;
            source.updateMany(points, timestampMs);
            return true;
          },
          remove: (ids) => {
            if (!alive) return false;
            source.remove(ids);
            return true;
          },
        });
        if (typeof cleanup !== 'function')
          throw new TypeError('Connection setup must return cleanup.');
        // Setup can synchronously dispose the owner before returning its cleanup.
        if (!alive) {
          cleanup();
          cleanup = undefined;
        }
      } catch (error) {
        disconnect();
        throw error;
      }
      return disconnect;
    },
    ...releaseMethods(() => {
      if (!disposed) removed();
    }),
  });
  return {
    source,
    display,
    store,
    geometry,
    statistics: () => ({
      pointCount: store.size(),
      transformedPoints: store.statistics().coordinates,
    }),
    select: (): void => {},
    resetSplits: (): void => {},
    advance: store.collect,
    capture: store.capture,
    notify: store.notify,
    prepare: (): void => {},
    moving: store.moving,
    suspend: (): void => {},
    isLimited: (): boolean => false,
    pending: store.moving,
    lose: (): void => {},
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      state.stage(
        Object.freeze({
          ...state.observer.getSnapshot(),
          dataCount: 0,
          disposed: true,
        })
      );
      // Connection cleanup may destroy the map. The store releases its native
      // projections and clock membership first; all callbacks already see the
      // terminal metadata, but source observers run after the connections close.
      completeDisposal([
        () => geometry?.dispose(),
        store.dispose,
        ...connections,
        () => state.notify(() => true),
        state.dispose,
      ]);
    },
  };
};
