// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods, completeDisposal } from './disposal.ts';
import { createGlobeView, type GlobeHooks } from './globe.ts';
import { createGlobeDataState } from './globe-data-state.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from './height-grid-factory.ts';
import type { Meter } from './measurement.ts';
import type { GlobeData, GlobeDataOptions, GlobeOptions } from './types.ts';

/** Creates the dataset and the internal view entry used by diagnostics.
 * @param options Heap selection. @param meter Optional dataset instrumentation.
 * @returns The public data owner and instrumented view construction. */
export const createGlobeDataRuntime = async (
  options: GlobeDataOptions,
  meter: Meter | undefined
) => {
  const external = options.heightGridFactory;
  const root =
    external ?? (await createHeightGridFactory({ wasm: options.wasm }));
  const lease = attachHeightGridFactory(root, options.wasm, meter);
  const releaseHeap = (): void =>
    completeDisposal([
      lease.dispose,
      () => {
        if (!external) root.release();
      },
    ]);
  let state: ReturnType<typeof createGlobeDataState>;
  try {
    state = createGlobeDataState(lease.core, 'sphere');
  } catch (error) {
    releaseHeap();
    throw error;
  }
  let views = 0,
    closing = false,
    disposed = false;
  const finish = (): void => {
    if (disposed || !closing || views) return;
    try {
      state.dispose();
    } finally {
      if (state.isDisposed()) {
        disposed = true;
        releaseHeap();
      }
    }
  };
  const open = (
    canvas: HTMLCanvasElement,
    options: GlobeOptions,
    hooks: GlobeHooks | undefined
  ) => {
    if (closing || disposed)
      throw new Error('Globe data is closed to new views.');
    views++;
    let live = true;
    const release = (): void => {
      if (!live) return;
      live = false;
      views--;
      finish();
    };
    try {
      return createGlobeView(
        canvas,
        options,
        hooks,
        lease.core,
        state,
        data,
        release
      );
    } catch (error) {
      release();
      throw error;
    }
  };
  const data: GlobeData = {
    heightGrids: lease.factory,
    createPointTimelineProvider: state.createPointTimelineProvider,
    registerTerrain: state.groundData.registerTerrain,
    registerHeightCorrection: state.groundData.registerHeightCorrection,
    createPointHistory: state.histories.createPointHistory,
    beginPointHistory: state.histories.beginPointHistory,
    createPointLiveHistory: state.liveHistories.createPointLiveHistory,
    createPointLiveHistoryBudget:
      state.liveHistories.createPointLiveHistoryBudget,
    createRecordTimeSchedule: state.recordTimes.createRecordTimeSchedule,
    createRecordTimeQuery: state.recordTimes.createRecordTimeQuery,
    addIcon: state.images.add,
    createLineLabelPath: state.paths.create,
    addSource: state.addSource,
    removeSource: state.removeSource,
    getSource: state.getSource,
    getSources: state.getSources,
    on: (event, listener) => {
      if (event !== 'sourceschange')
        throw new RangeError('Unknown dataset event.');
      return state.subscribe(() => listener(undefined));
    },
    createGlobeMap: async (canvas, options) =>
      open(canvas, options, undefined).map,
    ...releaseMethods(() => {
      closing = true;
      try {
        finish();
      } catch (error) {
        if (!disposed) closing = false;
        throw error;
      }
    }),
  };
  return { data, open };
};
