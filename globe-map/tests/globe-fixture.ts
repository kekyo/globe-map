// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeDataRuntime } from '../src/globe-data.ts';
import { createObservedGlobeData } from '../src/benchmark.ts';
import { releaseMethods } from '../src/disposal.ts';
import type { GlobeHooks } from '../src/globe.ts';
import type { FrameMeasurement } from '../src/measurement.ts';
import type { GlobeDataOptions, GlobeOptions } from '../src/types.ts';

/** Runs a single-view fixture with native diagnostics and releases its dataset at teardown. */
export const createTestGlobe = async (
  canvas: HTMLCanvasElement,
  options: GlobeOptions & GlobeDataOptions,
  hooks: GlobeHooks | undefined
) => {
  const runtime = await createGlobeDataRuntime(options, hooks?.meter);
  try {
    const globe = runtime.open(canvas, options, hooks);
    const close = globe.map.release;
    Object.assign(
      globe.map,
      releaseMethods(() => {
        close();
        runtime.data.release();
      })
    );
    return globe;
  } catch (error) {
    runtime.data.release();
    throw error;
  }
};

/** Runs the benchmark package's view factory on an independently owned test dataset. */
export const createObservedTestView = async (
  canvas: HTMLCanvasElement,
  options: GlobeOptions & GlobeDataOptions,
  onFrame: (frame: FrameMeasurement | undefined) => void,
  beforeFrame: () => void
) => {
  const data = await createObservedGlobeData(options);
  try {
    const observed = data.createObservedView(
      canvas,
      options,
      onFrame,
      beforeFrame
    );
    const close = observed.map.release;
    Object.assign(
      observed.map,
      releaseMethods(() => {
        close();
        data.release();
      })
    );
    return observed;
  } catch (error) {
    data.release();
    throw error;
  }
};
