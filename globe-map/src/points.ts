// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type {
  GlobePoint,
  PointId,
  PointInput,
  PointSnapshotInput,
  PointUpdate,
  PointState,
  PointSnapshot,
  PointField,
  PointObserver,
} from './types';
import { createPointTransport } from './point-transport';
import * as L from './layout';
import type { Publication } from './publication';
import {
  createPointHeightContext,
  type PointHeightContext,
} from './height-context.ts';
import type { PointHeightState } from './point-placement-types.ts';
import { createPointCoordinateBatch } from './point-coordinate-batch.ts';
import { createPointHistoryDisplay } from './point-history-display.ts';
import type { PointHistoryDisplay } from './point-history-types.ts';
import { createPointLiveProjection } from './point-live-projection.ts';
import type {
  PointLivePreparation,
  PointLiveProjection,
} from './point-live-projection-types.ts';
import type {
  PointCoordinateBatch,
  PointCoordinateBatchOptions,
} from './point-coordinate-types.ts';

const freezeHeight = (height: PointHeightState): PointHeightState => {
  Object.freeze(height.placement);
  if (height.position) Object.freeze(height.position);
  return Object.freeze(height);
};

/** @param core Coordinate heap.
 * @param context Borrowed scene correction owner; omission creates an owned sphere-reference context.
 * @returns Native feature owner and shared double coordinates.
 * @remarks A supplied context must outlive the store. Disposing the store releases only its own context. */
export const createPointStore = (
  core: CoordinateCore,
  context?: PointHeightContext
) => {
  const heightContext = context ?? createPointHeightContext(core, 'sphere');
  const owner = core.api.gm_state_create();
  if (!owner) {
    if (!context) heightContext.dispose();
    throw new Error('Point store allocation failed.');
  }
  const pointer = core.api.gm_state_points(owner);
  const transport = createPointTransport(core, owner, heightContext);
  const motions = new Set<number>();
  const coordinateBatches = new Set<() => void>();
  const historyDisplays = new Set<() => void>();
  const liveProjections = new Set<() => void>();
  let publication: Publication | undefined;
  let frameResult = 0;
  let disposed = false,
    moving = false,
    observing = false;
  const metrics = {
    records: 0,
    bytes: 0,
    snapshots: 0,
    notifications: 0,
    batches: 0,
  };
  const groups = new Map<
    string,
    {
      token: number;
      snapshot: PointSnapshot | undefined;
      listeners: Set<() => void>;
    }
  >();
  const tokens = new Map<number, string>();
  const pending = new Map<
    number,
    { snapshot: PointSnapshot | undefined; listeners: Set<() => void> }
  >();
  const capture = (): void => {
    if (disposed || !groups.size) return;
    const { bytes, records } = transport.drain();
    if (observing) {
      metrics.bytes += bytes;
      metrics.records += records.length;
      metrics.batches++;
    }
    for (const { token, snapshot } of records) {
      const key = tokens.get(token);
      const group = key === undefined ? undefined : groups.get(key);
      if (!group) continue;
      if (snapshot) {
        if (snapshot.current) Object.freeze(snapshot.current);
        if (snapshot.target) Object.freeze(snapshot.target);
        if (snapshot.attributes) Object.freeze(snapshot.attributes);
        if (snapshot.height) freezeHeight(snapshot.height);
        if (snapshot.interpolation) {
          const { attributes, ...coordinates } = snapshot.interpolation;
          for (const value of [
            ...Object.values(coordinates),
            ...Object.values(attributes),
          ]) {
            if (!value) continue;
            Object.freeze(value.current);
            Object.freeze(value.target);
            Object.freeze(value.resolvedTarget);
            if (value.configuration) {
              if (value.configuration.path)
                Object.freeze(value.configuration.path);
              Object.freeze(value.configuration.easing);
              Object.freeze(value.configuration);
            }
            if (value.interpolation) {
              Object.freeze(value.interpolation.from);
              Object.freeze(value.interpolation.to);
              Object.freeze(value.interpolation);
            }
            Object.freeze(value);
          }
          Object.freeze(attributes);
          Object.freeze(snapshot.interpolation);
        }
        Object.freeze(snapshot);
        if (observing) metrics.snapshots++;
      }
      group.snapshot = snapshot;
      pending.set(token, { snapshot, listeners: new Set(group.listeners) });
    }
  };
  let notifying = false;
  const deliver = (): void => {
    if (notifying) return;
    notifying = true;
    try {
      for (const [token, notice] of [...pending]) {
        if (disposed || (publication && !publication.current())) return;
        const key = tokens.get(token);
        const group = key === undefined ? undefined : groups.get(key);
        if (!group) {
          pending.delete(token);
          continue;
        }
        for (const listener of [...notice.listeners]) {
          if (publication && !publication.current()) return;
          if (pending.get(token) !== notice) break;
          if (disposed || groups.get(key!) !== group) break;
          notice.listeners.delete(listener);
          if (!group.listeners.has(listener)) continue;
          if (observing) metrics.notifications++;
          listener();
        }
        if (!notice.listeners.size && pending.get(token) === notice)
          pending.delete(token);
      }
    } finally {
      notifying = false;
    }
  };
  const notify = (): void => {
    if (publication) publication.publish(deliver);
    else deliver();
  };
  const publish = (): void => {
    capture();
    notify();
  };
  const active = (): void => {
    if (disposed) throw new Error('Point store has been disposed.');
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const listeners = [...groups.values()].flatMap((group) => [
      ...group.listeners,
    ]);
    groups.clear();
    tokens.clear();
    pending.clear();
    for (const motion of motions) core.api.gm_motion_destroy(motion);
    motions.clear();
    for (const release of coordinateBatches) release();
    for (const release of historyDisplays) release();
    for (const release of liveProjections) release();
    core.api.gm_state_destroy(owner);
    if (!context) heightContext.dispose();
    for (const listener of listeners) listener();
  };
  const apply = (
    op: number,
    points: readonly (
      PointInput | PointUpdate | PointSnapshotInput | { readonly id: PointId }
    )[],
    timestampMs: number
  ): void => {
    active();
    const count = points.length;
    const bytes =
      op === L.UPDATE
        ? transport.encodeUpdate(points, timestampMs, count)
        : transport.encode(op, points, timestampMs);
    const applyInput = (size: number) => {
      const run = () =>
        size
          ? core.api.gm_state_apply(owner, size)
          : core.api.gm_state_apply_longitudes(owner, count, timestampMs);
      return core.meter ? core.meter.stage('pointApply', run) : run();
    };
    let status = applyInput(bytes);
    if (status === 3)
      status = applyInput(
        transport.encodeCompactReplay(points, timestampMs, count)
      );
    if (status < 0)
      throw new RangeError('Invalid point command at index ' + (-status - 1));
    if (status === 2)
      throw new RangeError('Point generation capacity exceeded.');
    if (status > 0) {
      // Native admission reserves the whole batch before publishing a row.
      // Keep accepted points and dependent bindings available for a retry.
      throw new Error('Point allocation failed.');
    }
  };
  const getStates = (
    ids: readonly PointId[],
    timestampMs?: number
  ): (PointState | undefined)[] => {
    active();
    return transport.query(ids, timestampMs);
  };
  const getState = (
    id: PointId,
    timestampMs?: number
  ): PointState | undefined => getStates([id], timestampMs)[0];
  const evaluate = (timestampMs: number): void => {
    active();
    const result = core.api.gm_state_tick(owner, timestampMs);
    if (result === -1) throw new RangeError('Invalid frame time.');
    if (result === -2) {
      dispose();
      throw new Error('Point frame allocation failed; store disposed.');
    }
    moving = result > 0;
  };
  return {
    symbolEpoch: () => core.api.gm_state_symbol_epoch(owner),
    symbolId: (slot: number, epoch: number): PointId | undefined => {
      active();
      const pointer = core.api.gm_state_symbol_id(owner, slot, epoch);
      if (!pointer) return;
      const [value, at, length] = core.doubles(pointer, 3);
      return length < 0
        ? value
        : new TextDecoder('utf-8', { ignoreBOM: true }).decode(
            new Uint8Array(core.memory.buffer, at, length)
          );
    },
    nativeOwner: (): number => {
      active();
      return owner;
    },
    encodeIds: (ids: readonly PointId[]): number => {
      active();
      return transport.encode(
        L.QUERY,
        ids.map((id) => ({ id })),
        0
      );
    },
    bindClock: (clock: number, notifications: Publication): void => {
      active();
      if (!core.api.gm_state_bind_clock(owner, clock))
        throw new Error('Cannot bind a populated source clock.');
      publication = notifications;
      frameResult = core.api.gm_state_result(owner);
    },
    // The repeatable benchmark trajectory is separate from public time-based transitions.
    createMotion: (targets: readonly GlobePoint[], period: number) => {
      active();
      if (!Number.isInteger(period) || period < 2 || period > 0xffffffff)
        throw new RangeError('Invalid trajectory period.');
      let retired = false;
      const motion = targets.length
        ? core.api.gm_state_motion(
            owner,
            transport.encode(L.QUERY, targets, 0),
            period
          )
        : 0;
      if (targets.length && !motion)
        throw new RangeError(
          'Invalid trajectory targets or allocation failure.'
        );
      if (motion) motions.add(motion);
      return {
        step: (frame: number): void => {
          active();
          if (retired) throw new Error('Trajectory has been disposed.');
          if (!Number.isInteger(frame) || frame < 0 || frame > 0xffffffff)
            throw new RangeError('Invalid trajectory frame.');
          if (motion && !core.api.gm_motion_step(motion, frame)) {
            dispose();
            throw new Error('Trajectory update failed; store disposed.');
          }
        },
        dispose: (): void => {
          if (retired) return;
          retired = true;
          if (motions.delete(motion)) core.api.gm_motion_destroy(motion);
        },
      };
    },
    add: (points: readonly PointInput[]): void => apply(L.ADD, points, 0),
    replace: (points: readonly PointSnapshotInput[]): boolean => {
      apply(L.REPLACE, points, 0);
      moving = false;
      return core.api.gm_state_changes(owner) !== 0;
    },
    nativePoints: (): number => {
      active();
      return pointer;
    },
    updateMany: (points: readonly PointUpdate[], timestampMs?: number): void =>
      apply(L.UPDATE, points, timestampMs ?? performance.now()),
    createCoordinateBatch: (
      ids: readonly PointId[],
      options?: PointCoordinateBatchOptions
    ): PointCoordinateBatch => {
      active();
      const batch = core.api.gm_state_batch_create(
        owner,
        transport.encode(
          L.QUERY,
          ids.map((id) => ({ id })),
          0
        )
      );
      if (!batch)
        throw new RangeError(
          'Invalid coordinate identities or allocation failure.'
        );
      const binding = createPointCoordinateBatch(
        core,
        batch,
        ids.length,
        options,
        active,
        (release) => coordinateBatches.delete(release)
      );
      coordinateBatches.add(binding.release);
      return binding;
    },
    coordinatesChanged: (): boolean => core.api.gm_state_changes(owner) !== 0,
    createHistoryDisplay: (): PointHistoryDisplay => {
      active();
      const display = createPointHistoryDisplay(
        core,
        heightContext,
        owner,
        active,
        (release) => historyDisplays.delete(release)
      );
      historyDisplays.add(display.release);
      return Object.freeze<PointHistoryDisplay>({
        ...display,
        seek: (history, time, options) => {
          const result = display.seek(history, time, options);
          moving = false;
          return result;
        },
      });
    },
    createLiveProjection: (): PointLiveProjection => {
      active();
      const projection = createPointLiveProjection(
        core,
        heightContext,
        owner,
        active,
        (release) => liveProjections.delete(release)
      );
      liveProjections.add(projection.release);
      const wrap = (prepared: PointLivePreparation): PointLivePreparation =>
        Object.freeze<PointLivePreparation>({
          ...prepared,
          apply: (operation) => {
            const result = prepared.apply(operation);
            if (operation === 'replace' && result.changed) moving = false;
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
    remove: (ids: readonly PointId[]): void =>
      apply(
        L.REMOVE,
        ids.map((id) => ({ id })),
        0
      ),
    get: (id: PointId): GlobePoint | undefined => {
      const state = getState(id);
      return state && { id: state.id, ...state.current };
    },
    getState,
    getStates,
    /** Returns immutable drawing-height evaluations without changing original coordinate states.
     * @param ids Source identities. @returns Latest completed states, or undefined for absent IDs. */
    getHeights: (
      ids: readonly PointId[],
      drawing = 0
    ): (PointHeightState | undefined)[] => {
      active();
      return transport
        .queryHeights(ids, drawing)
        .map((height) => height && freezeHeight(height));
    },
    /** Resolves current original positions against the current rendered surface and correction table.
     * @param surface Borrowed native rendered surface, or zero when unavailable.
     * @param terrain Borrowed terrain for ground provenance, or zero for the reference surface.
     * @returns Number of changed drawing states; capture/notify publishes them at the frame boundary. */
    resolveHeights: (surface: number, terrain: number): number => {
      active();
      return core.api.gm_points_resolve_heights(
        pointer,
        surface,
        terrain,
        heightContext.native()
      );
    },
    /** Preallocates subscribed snapshots without changing raw or derived point state. */
    prepareHeightCapture: (): void => {
      active();
      if (groups.size) transport.prepareCapture();
    },
    advance: (timestampMs: number): void => {
      evaluate(timestampMs);
      publish();
    },
    evaluate,
    collect: (timestamp: number): void => {
      active();
      if (!frameResult) {
        evaluate(timestamp);
        return;
      }
      moving = !!(core.integers(frameResult, 1)[0] & 2);
    },
    publishMetadata: (operation: () => void): void => {
      if (publication) publication.publish(operation);
      else operation();
    },
    capture,
    notify,
    moving: (): boolean => moving,
    setObservationEnabled: (enabled: boolean): void => {
      observing = enabled;
    },
    observationStats: () => ({ ...metrics, subscriptions: groups.size }),
    observe: (
      id: PointId,
      fields: readonly PointField[],
      drawing = 0,
      registered: ((release: () => void) => void) | undefined = undefined
    ): PointObserver => {
      active();
      let mask = 0;
      for (const field of fields) {
        const value = {
          current: L.FIELD_CURRENT,
          target: L.FIELD_TARGET,
          attributes: L.FIELD_ATTRIBUTES,
          interpolation: L.FIELD_INTERPOLATION,
          height: L.FIELD_HEIGHT,
        }[field];
        if (typeof value !== 'number')
          throw new RangeError('Unknown point field.');
        mask |= value;
      }
      if (!mask) throw new RangeError('At least one point field is required.');
      const key = JSON.stringify([typeof id, id, mask, drawing]);
      return {
        getSnapshot: () => groups.get(key)?.snapshot,
        subscribe: (listener) => {
          active();
          let group = groups.get(key);
          if (!group) {
            const token = transport.subscribe(id, mask, drawing);
            group = { token, snapshot: undefined, listeners: new Set() };
            groups.set(key, group);
            tokens.set(token, key);
          }
          // Each call owns a distinct registration, even for the same callback.
          const callback = (): void => listener();
          group.listeners.add(callback);
          let closed = false;
          const off = (): void => {
            if (closed) return;
            closed = true;
            group!.listeners.delete(callback);
            if (!group!.listeners.size && groups.get(key) === group) {
              groups.delete(key);
              tokens.delete(group!.token);
              if (!disposed) core.api.gm_state_unsubscribe(owner, group!.token);
            }
          };
          try {
            // Detach the native token before a reentrant initial notice can close its drawing view.
            registered?.(off);
            publish();
          } catch (error) {
            off();
            throw error;
          }
          return off;
        },
      };
    },
    size: (): number => {
      active();
      return core.api.gm_state_count(owner);
    },
    statistics: () => {
      active();
      const data = core.doubles(core.api.gm_points_statistics(pointer), 2);
      return {
        coordinates: data[0],
        batches: data[1],
      };
    },
    dispose,
  };
};
