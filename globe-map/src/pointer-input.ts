// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { ScreenPoint } from './types.ts';
import type { CoordinateCore } from './core.ts';
import type { CanvasBox } from './canvas-box.ts';

/** A native pointer controller borrowing the map's numeric camera owner. */
export interface PointerInput {
  /** @returns Whether the map and input have survived observer callbacks. */
  readonly alive: () => boolean;
  /** Whether this input measures release velocity. */
  readonly inertia: boolean;
  /** @returns The handler clock advanced to the latest accepted map time. */
  readonly now: () => number;
  /** Copies current DOM input without computing canvas coordinates.
   * @param clientX Client x. @param clientY Client y.
   * @param box CSS content and border dimensions. @param rect Transformed border rectangle. */
  readonly write: (
    clientX: number,
    clientY: number,
    box: CanvasBox,
    rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>
  ) => void;
  /** @returns The current input position in canvas-local CSS pixels. */
  readonly point: () => ScreenPoint;
  /** Completes a two-contact measurement after write.
   * @param clientX Second client x. @param clientY Second client y. */
  readonly writeSecond: (clientX: number, clientY: number) => void;
  /** Begins a two-contact gesture at the measured positions.
   * @param settings Enabled gestures and the rotation guard in degrees. */
  readonly beginPair: (settings: {
    zoom: boolean;
    rotate: boolean;
    pitch: boolean;
    rotationThreshold: number;
  }) => void;
  /** Starts a drag using the most recent input.
   * @param mode Pan 0, pitch 1, rotation 2. @param stamp Optional device timestamp. */
  readonly begin: (mode: 0 | 1 | 2, stamp?: number) => void;
  /** Applies one drag movement.
   * @param time Monotonic command time. @param stamp Optional device timestamp. @returns Whether a gesture was accepted. */
  readonly move: (time: number, stamp?: number) => boolean;
  /** @param stamp Pointer-up timestamp. @param time Command time. @returns Whether release started motion. */
  readonly end: (stamp: number, time: number) => boolean;
  /** @param time Command time. @returns Whether release motion was interrupted. */
  readonly stop: (time: number) => boolean;
  /** Applies wheel input, using the last position only for anchored zoom.
   * @param delta Vertical wheel delta. @param deltaMode DOM wheel unit mode.
   * @param altitudeOnly Whether only altitude changes. @param height CSS content height.
   * @param time Monotonic command time. @returns Whether a gesture was accepted. */
  readonly wheel: (
    delta: number,
    deltaMode: number,
    altitudeOnly: boolean,
    height: number,
    time: number
  ) => boolean;
  /** Cancels the current drag; harmless after disposal. */
  readonly cancel: () => void;
  /** Releases this owner without destroying the borrowed values; idempotent. */
  readonly dispose: () => void;
}

/** Creates a fixed-size native input owner.
 * @param core Shared WASM instance.
 * @param values Borrowed camera numeric owner in this core; must outlive this controller.
 * @param inertia Whether to record device samples for release motion.
 * @returns Input and lifetime operations. @throws Error on allocation or binding failure. */
export const createPointerInput = (
  core: CoordinateCore,
  values: number,
  inertia = false
): PointerInput => {
  let owner = core.api.gm_controls_create(values);
  if (!owner)
    throw new Error('Pointer control allocation or camera binding failed.');
  let pointer: number;
  try {
    pointer = core.api.gm_controls_input(owner);
  } catch (error) {
    core.api.gm_controls_destroy(owner);
    throw error;
  }
  const active = (): void => {
    if (!owner) throw new Error('Pointer input has been disposed.');
  };
  const accepted = (status: number): boolean => {
    if (status < 0)
      throw new RangeError('Invalid pointer input or command time.');
    return status !== 0;
  };
  return {
    inertia,
    alive: () => !!owner,
    now: () =>
      owner
        ? core.api.gm_values_input_time(values, performance.now())
        : performance.now(),
    write: (clientX, clientY, box, rect) => {
      active();
      // The owner stays at a fixed offset, but memory growth invalidates views.
      const input = core.doubles(pointer, 12);
      input[0] = clientX;
      input[1] = clientY;
      input[2] = rect.left;
      input[3] = rect.top;
      input[4] = rect.width;
      input[5] = rect.height;
      input[6] = box.outerWidth;
      input[7] = box.outerHeight;
      input[8] = box.left;
      input[9] = box.top;
      input[10] = box.width;
      input[11] = box.height;
    },
    point: () => {
      active();
      const offset = core.api.gm_controls_point(owner);
      if (!offset) throw new RangeError('Invalid tap position.');
      const point = core.doubles(offset, 2);
      return { x: point[0], y: point[1] };
    },
    writeSecond: (clientX, clientY) => {
      active();
      const input = core.doubles(pointer, 14);
      input[12] = clientX;
      input[13] = clientY;
    },
    beginPair: ({ zoom, rotate, pitch, rotationThreshold }) => {
      active();
      if (
        core.api.gm_controls_begin_pair(
          owner,
          Number(zoom),
          Number(rotate),
          Number(pitch),
          rotationThreshold
        )
      )
        throw new RangeError('Invalid touch positions.');
    },
    begin: (mode, stamp) => {
      active();
      if (core.api.gm_controls_begin(owner, mode))
        throw new RangeError('Invalid pointer drag origin.');
      if (inertia && stamp !== undefined)
        core.api.gm_controls_sample(owner, stamp);
    },
    move: (time, stamp) => {
      active();
      const changed = accepted(core.api.gm_controls_move(owner, time));
      if (inertia && stamp !== undefined)
        core.api.gm_controls_sample(owner, stamp);
      return changed;
    },
    end: (stamp, time) =>
      !!owner && accepted(core.api.gm_controls_end(owner, stamp, time)),
    stop: (time) =>
      !!owner && accepted(core.api.gm_values_stop_fling(values, time)),
    wheel: (delta, deltaMode, altitudeOnly, height, time) => {
      active();
      core.doubles(pointer, 12)[11] = height;
      return accepted(
        core.api.gm_controls_wheel(
          owner,
          delta,
          deltaMode,
          Number(altitudeOnly),
          time
        )
      );
    },
    cancel: () => {
      if (owner) core.api.gm_controls_cancel(owner);
    },
    dispose: () => {
      const previous = owner;
      owner = 0;
      if (previous) core.api.gm_controls_destroy(previous);
    },
  };
};
