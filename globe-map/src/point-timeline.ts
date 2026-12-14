// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { completeDisposal, releaseMethods } from './disposal.ts';
import type { PointView } from './types.ts';
import type {
  PointHistoryDisplay,
  PointHistorySeekOptions,
  PointHistorySeekResult,
} from './point-history-types.ts';
import type {
  PointLiveProjection,
  PointLivePreparation,
} from './point-live-projection-types.ts';
import type {
  TimelineArea,
  PointTimelineRequest,
  PointTimelineProvider,
  PointTimelineState,
  PointTimelineDisplay,
} from './point-timeline-types.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type { RecordTimeFactory } from './record-time-types.ts';
import { pointLiveHandle } from './point-live-handle.ts';
import { pointHistoryHandle } from './point-history.ts';
import { pointLiveHistoryTimeOwner } from './point-live-history.ts';
import { copyArea } from './point-timeline-area.ts';
import { nativeTimeline } from './point-timeline-native.ts';
import { validateProvider, snapshotRows } from './point-timeline-source.ts';

type Playback = Pick<
  PointView,
  'createHistoryDisplay' | 'createLiveProjection'
>;
const bind = (
  core: CoordinateCore,
  heights: PointHeightContext,
  provider: PointTimelineProvider,
  view: Playback,
  options: PointHistorySeekOptions
): PointTimelineDisplay => {
  let closed = false;
  let state: PointTimelineState = Object.freeze({
    status: 'empty',
    count: 0,
    expiredCount: 0,
    changed: false,
    requestedTime: null,
    displayedTime: null,
    pinned: false,
    stale: false,
  });
  let finite: PointHistoryDisplay | undefined,
    live: PointLiveProjection | undefined;
  let selected: PointTimelineDisplay['getSelected'] = () => undefined;
  const indexListeners = new Set<() => void>();
  const listeners = new Set<(state: PointTimelineState) => void>();
  let current: PointTimelineRequest | undefined;
  let controller = new AbortController();
  let pending = false;
  let dirty = false;
  let area: TimelineArea = {
    tiles: [
      { z: 0, x: 0, y: 0 },
      { z: 0, x: 1, y: 0 },
    ],
    trackedIds: [],
  };
  const active = () => {
    if (closed) throw new Error('Timeline display is closed.');
  };
  const notify = () => {
    const value = state;
    for (const listener of listeners)
      if (!closed && value === state) listener(value);
    return state;
  };
  const valid = (request: PointTimelineRequest) => {
    if (closed || current !== request || !pending)
      throw new Error('Obsolete timeline request.');
  };
  const commit = (
    request: PointTimelineRequest,
    time: number | null,
    result: Omit<PointHistorySeekResult, 'status'> & {
      status: PointTimelineState['status'];
    },
    read: typeof selected
  ) => {
    valid(request);
    pending = false;
    selected = read;
    state = Object.freeze({
      status: result.status,
      count: result.count,
      expiredCount: result.expiredCount,
      changed: result.changed,
      requestedTime: request.time,
      displayedTime: time,
      pinned: false,
      stale: false,
    });
    notify();
  };
  const project = (
    request: PointTimelineRequest,
    prepared: PointLivePreparation,
    info: {
      status: PointTimelineState['status'];
      utcTimeMs: number | null;
      expiredCount: number;
    }
  ) => {
    try {
      const result = prepared.apply('replace');
      valid(request);
      prepared.commitSelected();
      commit(
        request,
        info.utcTimeMs,
        { ...result, status: info.status, expiredCount: info.expiredCount },
        live!.getSelected
      );
    } finally {
      prepared.release();
    }
  };
  const projectionOptions = {
    snapshot: true,
    interpolation: {},
    ...(options.heightPolicy ? { heightPolicy: options.heightPolicy } : {}),
  };
  const renderer = provider.createDisplay({
    snapshot: (request, input) => {
      valid(request);
      const rows = snapshotRows(request, input);
      const projection = (live ??= view.createLiveProjection());
      const prepared = projection.prepare(rows.changes, projectionOptions);
      try {
        const result = prepared.apply('replace');
        // Raw arrays cannot use commitSelected. Publish the parallel detail
        // index only once the entire drawing snapshot has been accepted.
        commit(
          request,
          input.utcTimeMs,
          {
            ...result,
            status: input.status,
            expiredCount: input.expiredCount ?? 0,
          },
          rows.read
        );
      } finally {
        prepared.release();
      }
    },
    history: (request, history, time) => {
      valid(request);
      pointHistoryHandle(core, heights, history);
      if (request.time !== null && request.time !== time)
        throw new RangeError('Incorrect selection time.');
      const display = (finite ??= view.createHistoryDisplay());
      const result = display.seek(history, time, options);
      commit(request, time, result, display.getSelected);
    },
    latest: (request, selection) => {
      valid(request);
      if (
        request.time !== null ||
        !pointLiveHandle(selection, core, heights, 'selection').full
      )
        throw new RangeError('Expected full latest selection.');
      const projection = (live ??= view.createLiveProjection());
      project(
        request,
        projection.prepareSelection(selection, projectionOptions),
        selection.getState()
      );
    },
    evaluation: (request, evaluation) => {
      valid(request);
      if (
        !pointLiveHandle(evaluation, core, heights, 'evaluation').full ||
        request.time !== evaluation.getState().utcTimeMs
      )
        throw new RangeError('Incorrect historical selection.');
      const projection = (live ??= view.createLiveProjection());
      project(
        request,
        projection.prepareEvaluation(evaluation, projectionOptions),
        evaluation.getState()
      );
    },
  });
  const settle = async (request: PointTimelineRequest, work: Promise<void>) => {
    try {
      await work;
      if (current === request && pending)
        throw new Error('Provider did not publish a result.');
    } catch (error) {
      if (closed || current !== request || !pending) return;
      pending = false;
      state = Object.freeze({
        ...state,
        status: 'error',
        error: error instanceof Error ? error : new Error(String(error)),
        changed: false,
      });
      notify();
    } finally {
      if (!closed && current === request && dirty) refresh();
    }
  };
  const select = (time: number | null) => {
    active();
    if (
      time !== null &&
      (!Number.isInteger(time) || Math.abs(time) > 8640000000000000)
    )
      throw new RangeError('Invalid timeline time.');
    const request: PointTimelineRequest = {
      time,
      options,
      interest: {
        ...area,
        time:
          time === null
            ? { kind: 'latest' }
            : { kind: 'range', startUtcTimeMs: time, endUtcTimeMs: time },
      },
    };
    const previous = pending ? controller : undefined;
    current = request;
    if (previous) {
      controller = new AbortController();
      pending = false;
      previous.abort();
      if (current !== request || closed) return state;
    }
    dirty = false;
    pending = true;
    let work;
    try {
      work = renderer.render(request, controller.signal);
      if (!work && pending && current === request)
        throw new Error('Provider did not publish a result.');
    } catch (error) {
      if (current === request) pending = false;
      throw error;
    }
    if (work) {
      if (!closed && current === request && pending) {
        state = Object.freeze({
          ...state,
          requestedTime: time,
          status: 'pending',
          changed: false,
          pinned: false,
          stale: false,
          error: undefined,
        });
      }
      void settle(request, work);
      if (!closed && current === request && pending) notify();
    }
    return state;
  };
  const refresh = () => {
    active();
    if (state.pinned) {
      state = Object.freeze({ ...state, changed: false, stale: true });
      return notify();
    }
    return select(current?.time ?? null);
  };
  const off = renderer.subscribe(() => {
    if (!current || closed) return;
    if (pending) dirty = true;
    else refresh();
  });
  const subscribeIndex = (listener: () => void) => {
    active();
    const offIndex = renderer.subscribeIndex!(() => {
      if (!closed) listener();
    });
    const remove = () => {
      if (indexListeners.delete(remove)) offIndex();
    };
    indexListeners.add(remove);
    return remove;
  };
  return {
    ...(renderer.subscribeIndex ? { subscribeIndex } : {}),
    getRange: () => {
      active();
      return renderer.getRange();
    },
    getLatestTime: () => {
      active();
      return renderer.getLatestTime();
    },
    getAdjacentRecordTime: (time, direction) => {
      active();
      if (
        !Number.isFinite(time) ||
        Math.abs(time) > 8640000000000000 ||
        !['previous', 'next'].includes(direction)
      )
        throw new RangeError('Invalid timeline search.');
      return renderer.getAdjacentRecordTime(time, direction);
    },
    seek: select,
    followLatest: () => select(null),
    refresh: () => {
      active();
      renderer.invalidate?.();
      return refresh();
    },
    getCacheStats: () =>
      renderer.getCacheStats?.() ?? {
        reads: 0,
        hits: 0,
        bytes: 0,
        heapBytes: core.memory.buffer.byteLength,
        window: null,
      },
    setInterest: (value) => {
      active();
      const next = copyArea(value);
      if (JSON.stringify(area) === JSON.stringify(next)) return state;
      area = next;
      return current ? refresh() : state;
    },
    getSelected: (id) => {
      active();
      return selected(id);
    },
    getState: () => state,
    subscribe: (listener) => {
      active();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pin: () => {
      active();
      if (pending)
        throw new Error('Wait for a confirmed selection before pinning.');
      state = Object.freeze({ ...state, pinned: true });
      notify();
    },
    unpin: () => {
      active();
      return select(state.requestedTime);
    },
    ...releaseMethods(() => {
      if (closed) return;
      closed = true;
      listeners.clear();
      completeDisposal([
        () => controller.abort(),
        off,
        ...indexListeners,
        renderer.release,
        () => finite?.release(),
        () => live?.release(),
      ]);
    }),
  };
};

/** Bind a single provider to the view. History ownership remains with the caller.
 * @param core Destination runtime. @param heights Shared height registry.
 * @param times Native time lookup. @param view Borrowed drawing operations.
 * @returns View operations and a finalizer for source removal. */
export const timelineView = (
  core: CoordinateCore,
  heights: PointHeightContext,
  times: RecordTimeFactory,
  view: Omit<PointView, 'createTimelineDisplay'>
) => {
  let display: PointTimelineDisplay | undefined,
    disposed = false;
  const close = () => {
    const previous = display;
    display = undefined;
    previous?.release();
  };
  const createTimelineDisplay: PointView['createTimelineDisplay'] = (
    input,
    options = {}
  ) => {
    if (disposed) throw new Error('Point view is closed.');
    if ('createDisplay' in input) validateProvider(input, times);
    else if ('selectLatest' in input)
      pointLiveHistoryTimeOwner(core, heights, input);
    else pointHistoryHandle(core, heights, input);
    close();
    display = bind(
      core,
      heights,
      'createDisplay' in input ? input : nativeTimeline(input, times),
      view,
      options
    );
    return display;
  };
  return {
    view: {
      ...view,
      createTimelineDisplay,
      createLiveProjection: () => {
        close();
        return view.createLiveProjection();
      },
      createHistoryDisplay: () => {
        close();
        return view.createHistoryDisplay();
      },
      followSource: () => {
        close();
        view.followSource();
      },
    },
    dispose: () => {
      disposed = true;
      close();
    },
  };
};
