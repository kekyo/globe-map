// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { completeDisposal } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import { createPointSourceState } from './point-source.ts';
import type { Publication } from './publication.ts';
import type { PointView, PointObserver, PointField, PointId } from './types.ts';

type PointOwner = ReturnType<typeof createPointSourceState>;

/** Presents a dataset's original positions or a view's own selected historical observations.
 * @param core Dataset runtime. @param live Canonical source. @param heights This view's surface datum.
 * @param clock View animation clock. @param publication View notification scope.
 * @param changed Invalidates the view. @param rebind Updates native layer bindings after a change of source generation. */
export const createPointView = (
  core: CoordinateCore,
  live: PointOwner,
  heights: PointHeightContext,
  clock: number,
  publication: Publication,
  changed: (structural: boolean) => void,
  rebind: () => void
) => {
  const drawing = core.api.gm_points_view_create(live.store.nativePoints());
  if (!drawing) throw new Error('Point view allocation failed.');
  let current = live,
    closed = false;
  let completedPlaybackTransforms = 0;
  const active = () => {
    if (closed) throw new Error('Point view has been disposed.');
  };
  const sync = (owner: PointOwner) => {
    if (!core.api.gm_points_view_sync(drawing, owner.store.nativePoints()))
      throw new Error('Drawing positions could not be synchronized.');
  };
  const observers = new Set<{
    detach: () => void;
    attach: () => void;
    close: () => void;
  }>();
  const observe = (
    id: PointId,
    fields: readonly PointField[]
  ): PointObserver => {
    active();
    const selected = fields.includes('height') ? drawing : 0;
    let owner = current,
      target = owner.store.observe(id, fields, selected);
    const snapshot = () => {
      if (closed) return undefined;
      if (owner !== current) {
        owner = current;
        target = owner.store.observe(id, fields, selected);
      }
      return target.getSnapshot();
    };
    return {
      getSnapshot: snapshot,
      subscribe: (callback) => {
        active();
        let off: (() => void) | undefined,
          subscribed = true;
        let previous = snapshot();
        const notify = () => {
          const next = snapshot();
          if (subscribed && next !== previous) {
            previous = next;
            callback();
          }
        };
        const detach = () => {
          const release = off;
          off = undefined;
          release?.();
        };
        const binding = {
          detach,
          attach: () => {
            if (!subscribed || closed) return;
            const source = current;
            const observer = source.store.observe(
              id,
              fields,
              selected,
              (release) => {
                off = release;
              }
            );
            observer.subscribe(notify);
            // A sibling can already own the live snapshot, so subscribing may emit no initial notice.
            if (source === current) notify();
          },
          close: () => {
            detach();
            subscribed = false;
            callback();
          },
        };
        observers.add(binding);
        const unsubscribe = () => {
          subscribed = false;
          observers.delete(binding);
          detach();
        };
        try {
          binding.attach();
        } catch (error) {
          unsubscribe();
          throw error;
        }
        return unsubscribe;
      },
    };
  };
  const switchTo = (next: PointOwner) => {
    if (next === current) return;
    sync(next);
    for (const observer of observers) observer.detach();
    const old = current;
    current = next;
    rebind();
    if (old !== live) {
      completedPlaybackTransforms += old.store.statistics().coordinates;
      old.dispose();
    }
    changed(true);
    completeDisposal(
      Array.from(observers, (observer) => () => {
        if (!closed && current === next && observers.has(observer))
          observer.attach();
      })
    );
  };
  const playback = () => {
    active();
    if (current === live) {
      const local = createPointSourceState(
        { id: live.source.id, type: 'points' },
        core,
        changed,
        () => {},
        heights
      );
      try {
        local.store.bindClock(clock, publication);
        switchTo(local);
        active();
        if (current !== local)
          throw new Error('The point view changed during playback selection.');
      } catch (error) {
        if (current !== local) local.dispose();
        throw error;
      }
    }
    return current.display;
  };
  const view: Omit<PointView, 'createTimelineDisplay'> = {
    getPoint: (id) => {
      active();
      return current.store.get(id);
    },
    getPointState: (id, time) => {
      active();
      return current.store.getState(id, time);
    },
    getPointStates: (ids, time) => {
      active();
      return current.store.getStates(ids, time);
    },
    getPointCount: () => {
      active();
      return current.store.size();
    },
    getPointHeight: (id) => {
      active();
      return current.store.getHeights([id], drawing)[0];
    },
    getPointHeights: (ids) => {
      active();
      return current.store.getHeights(ids, drawing);
    },
    observePoint: observe,
    createHistoryDisplay: () => playback().createHistoryDisplay(),
    createLiveProjection: () => playback().createLiveProjection(),
    followSource: () => {
      active();
      switchTo(live);
    },
  };
  const store = {
    ...live.store,
    nativeOwner: () => current.store.nativeOwner(),
    nativePoints: () => drawing,
    encodeIds: (ids: readonly PointId[]) => current.store.encodeIds(ids),
    prepareHeightCapture: () => {
      sync(current);
      current.store.prepareHeightCapture();
    },
    resolveHeights: (surface: number, terrain: number) => {
      sync(current);
      return core.api.gm_points_resolve_heights(
        drawing,
        surface,
        terrain,
        heights.native()
      );
    },
  };
  return {
    view,
    store,
    statistics: () => ({
      pointCount: current.store.size(),
      transformedPoints:
        live.store.statistics().coordinates +
        completedPlaybackTransforms +
        (current === live ? 0 : current.store.statistics().coordinates),
    }),
    advance: (time: number) => {
      live.advance(time);
      if (current !== live) current.advance(time);
      sync(current);
    },
    capture: () => {
      live.capture();
      if (current !== live) current.capture();
    },
    notify: () => {
      live.notify();
      if (!closed && current !== live) current.notify();
    },
    moving: () => current.moving(),
    pending: () => current.pending(),
    dispose: () => {
      if (closed) return;
      closed = true;
      const bindings = [...observers];
      observers.clear();
      completeDisposal([
        ...bindings.map((binding) => binding.close),
        () => {
          if (current !== live) current.dispose();
        },
        () => core.api.gm_points_destroy(drawing),
      ]);
    },
  };
};
