// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type { InitialValue, ValueState, ValueUpdate } from './types';
import { writeValue, decodeValue } from './interpolation';
import * as L from './layout';

/** Owns a small native group used by display and camera properties.
 * @param core Shared heap. @param clock Map timeline. @param initial Immediate values and saved settings.
 * @param bounds Per-item effective limits. @param kinds Input clamping (bit zero) and angular mode (bit one).
 * @param initialPaths Zero ordinary, one shortest, two continuous. @returns Numeric commands, pure queries and lifecycle. */
export const createValueStore = (
  core: CoordinateCore,
  clock: number,
  initial: readonly InitialValue<number>[],
  bounds: readonly (readonly [number, number])[],
  kinds: readonly number[],
  initialPaths: readonly number[]
) => {
  let owner = core.api.gm_values_create(initial.length, clock);
  if (!owner) throw new Error('Numeric state allocation failed.');
  const frameResult = core.api.gm_values_result(owner);
  let moving = false;
  const active = (): void => {
    if (!owner) throw new Error('Numeric state has been disposed.');
  };
  const apply = (
    updates: readonly ValueUpdate<number>[],
    time: number,
    first: boolean,
    paths: readonly number[] | undefined
  ): void => {
    active();
    const pointer = core.api.gm_values_buffer(owner);
    const view = new DataView(core.memory.buffer);
    new Uint8Array(
      core.memory.buffer,
      pointer,
      initial.length * L.GROUP_ITEM_SIZE
    ).fill(0);
    for (let i = 0; i < initial.length; i++) {
      const at = pointer + i * L.GROUP_ITEM_SIZE;
      view.setFloat64(at, bounds[i][0], true);
      view.setFloat64(at + 8, bounds[i][1], true);
      writeValue(view, at + L.GROUP_ITEM, updates[i]);
      view.setUint32(at + L.GROUP_KIND, kinds[i], true);
      view.setUint32(at + L.GROUP_PATH, paths?.[i] ?? 0, true);
    }
    if (core.api.gm_values_apply(owner, time, first ? 1 : 0))
      throw new RangeError('Invalid numeric update or command time.');
    moving = !!core.api.gm_values_moving(owner);
  };
  const dispose = (): void => {
    if (owner) core.api.gm_values_destroy(owner);
    owner = 0;
    moving = false;
  };
  try {
    apply(initial, 0, true, initialPaths);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    nativeOwner: (): number => {
      active();
      return owner;
    },
    apply: (
      updates: readonly ValueUpdate<number>[],
      time: number,
      paths: readonly number[] | undefined
    ) => apply(updates, time, false, paths),
    attachCamera: (pointer: number): void => {
      active();
      core.api.gm_values_camera(owner, pointer);
    },
    path: (index: number): number => {
      active();
      return core.api.gm_values_path(owner, index);
    },
    gesture: (
      operation: number,
      a: number,
      b: number,
      x: number,
      y: number,
      toX: number,
      toY: number,
      time: number
    ): void => {
      active();
      if (
        core.api.gm_values_gesture(owner, operation, a, b, x, y, toX, toY, time)
      )
        throw new RangeError('Invalid camera gesture or command time.');
      moving = !!core.api.gm_values_moving(owner);
    },
    advance: (_time: number): boolean => {
      active();
      const flags = core.integers(frameResult, 1)[0];
      moving = !!(flags & 2);
      return !!(flags & 1);
    },
    /** Refreshes cached motion after a command applied by another native owner. */
    syncMoving: (): void => {
      active();
      moving = !!core.api.gm_values_moving(owner);
    },
    moving: () => moving,
    current: (): readonly number[] => {
      active();
      return [
        ...core.doubles(
          core.api.gm_values_read(owner, 0, 0, 0),
          initial.length
        ),
      ];
    },
    read: (time: number | undefined): readonly ValueState<number>[] => {
      active();
      const pointer = core.api.gm_values_read(
        owner,
        time ?? 0,
        time === undefined ? 0 : 1,
        1
      );
      if (!pointer) throw new RangeError('Invalid query time.');
      const view = new DataView(core.memory.buffer);
      return Object.freeze(
        initial.map((_, index) => {
          const value = decodeValue(view, pointer + index * L.VALUE_SIZE);
          if (value.configuration) {
            if (value.configuration.path)
              Object.freeze(value.configuration.path);
            if (value.configuration.easing)
              Object.freeze(value.configuration.easing);
            Object.freeze(value.configuration);
          }
          if (value.interpolation) Object.freeze(value.interpolation);
          return Object.freeze(value);
        })
      );
    },
    dispose,
  };
};
