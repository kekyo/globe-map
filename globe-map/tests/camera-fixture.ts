// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCamera as createNativeCamera } from '../src/camera.ts';
import type { GlobeView, ViewLimits } from '../src/types.ts';
import type { CoordinateCore } from '../src/core.ts';
import { createViewState } from '../src/view-state.ts';

export { RADIUS } from '../src/camera.ts';

type Vector = readonly [number, number, number];
type CameraMetadata = {
  readonly view: GlobeView;
  readonly width: number;
  readonly height: number;
  readonly tan: number;
  readonly focal: number;
  readonly near: number;
  readonly far: number;
  readonly altitude: number;
  readonly setClip: (near: number, far: number) => void;
  readonly normal: Vector;
  readonly right: Vector;
  readonly up: Vector;
  readonly back: Vector;
  readonly eye: Vector;
};

/** Creates the production camera with explicit native metadata queries for low-level assertions.
 * @param args Production camera arguments. @returns The same owned camera with test-only getters.
 * @remarks Metadata is read when requested; this fixture does not rebuild a drawing snapshot. */
export const createCamera = (
  ...args: Parameters<typeof createNativeCamera>
) => {
  const camera = createNativeCamera(...args);
  const scalar = (offset: number): number =>
    camera.core.doubles(camera.pointer + offset * 8, 1)[0];
  const vector = (offset: number): Vector => {
    const values = camera.core.doubles(camera.pointer + offset * 8, 3);
    return [values[0], values[1], values[2]];
  };
  try {
    return Object.defineProperties(camera, {
      view: {
        get: (): GlobeView => {
          const values = camera.core.doubles(camera.pointer, 5);
          return {
            lng: values[0],
            lat: values[1],
            z: values[2],
            bearing: values[3],
            pitch: values[4],
          };
        },
      },
      width: { get: () => scalar(5) },
      height: { get: () => scalar(6) },
      tan: { get: () => scalar(7) },
      focal: { get: () => scalar(8) },
      near: { get: () => scalar(33) },
      far: { get: () => scalar(34) },
      /** Current native altitude in metres for low-level assertions. */
      altitude: { get: () => scalar(2) },
      /** Updates clipping without changing geographic placement.
       * @param near Positive finite near distance. @param far Finite distance greater than near.
       * @throws RangeError before mutation when the interval is invalid. */
      setClip: {
        value: (near: number, far: number): void => {
          if (!camera.core.api.gm_camera_set_clip(camera.pointer, near, far))
            throw new RangeError(
              'Clip distances must be finite, positive and ordered.'
            );
        },
      },
      normal: { get: () => vector(9) },
      right: { get: () => vector(12) },
      up: { get: () => vector(15) },
      back: { get: () => vector(18) },
      eye: { get: () => vector(24) },
    }) as typeof camera & CameraMetadata;
  } catch (error) {
    camera.dispose();
    throw error;
  }
};

/** Reads the real native view constraints after production initialization.
 * @param core Coordinate instance. @param initial Requested initial view.
 * @param limits Altitude constraints. @returns The initialized public view. */
export const readInitialView = (
  core: CoordinateCore,
  initial: GlobeView,
  limits: ViewLimits
): GlobeView => {
  const clock = core.api.gm_clock_create();
  let view: ReturnType<typeof createViewState> | undefined;
  try {
    view = createViewState(core, clock, initial, limits, 800, 600, 45);
    return view.getView();
  } finally {
    view?.dispose();
    core.api.gm_clock_destroy(clock);
  }
};
