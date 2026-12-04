// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type { GlobeStars } from './types';
import { createState } from './state';

/** Initial distant-star settings shared by every map. */
export const defaultStars: GlobeStars = Object.freeze({
  enabled: true,
  brightness: 1,
  seed: 1,
  count: 1000,
  maxDiameter: 3.5,
});

/** @param input Complete setting. @returns Validated immutable copy. */
export const validateStars = (input: GlobeStars): GlobeStars => {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) =>
        !['enabled', 'brightness', 'seed', 'count', 'maxDiameter'].includes(key)
    ) ||
    typeof input.enabled !== 'boolean' ||
    typeof input.brightness !== 'number' ||
    !Number.isFinite(input.brightness) ||
    input.brightness < 0 ||
    input.brightness > 1 ||
    !Number.isInteger(input.seed) ||
    input.seed < 0 ||
    input.seed > 0xffffffff ||
    !Number.isInteger(input.count) ||
    input.count < 0 ||
    input.count > 10000 ||
    typeof input.maxDiameter !== 'number' ||
    !Number.isFinite(input.maxDiameter) ||
    input.maxDiameter < 0.5 ||
    input.maxDiameter > 32
  )
    throw new RangeError(
      'Stars require a boolean enabled, brightness in [0,1], uint32 seed, integer count in [0,10000] and maxDiameter in [0.5,32] CSS pixels.'
    );
  return Object.freeze({
    enabled: input.enabled,
    brightness: input.brightness,
    seed: input.seed,
    count: input.count,
    maxDiameter: input.maxDiameter,
  });
};

/** Owns lazily generated native stars across GPU context lifetimes.
 * @param core Native heap. @param initial Complete settings.
 * @returns Stable settings, borrowed star data, and explicit disposal. */
export const createStars = (core: CoordinateCore, initial: GlobeStars) => {
  const state = createState(validateStars(initial));
  let pointer = 0,
    version = 0;
  let generated: GlobeStars | undefined;
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Stars have been disposed.');
  };
  return {
    observer: state.observer,
    notify: state.notify,
    set: (input: GlobeStars): boolean => {
      active();
      const next = validateStars(input),
        before = state.observer.getSnapshot();
      if (
        next.enabled === before.enabled &&
        next.brightness === before.brightness &&
        next.seed === before.seed &&
        next.count === before.count &&
        next.maxDiameter === before.maxDiameter
      )
        return false;
      state.stage(next);
      return true;
    },
    data: (): { version: number; values: Float32Array } | undefined => {
      active();
      const setting = state.observer.getSnapshot();
      if (!setting.enabled || !setting.brightness || !setting.count) return;
      if (
        !generated ||
        generated.seed !== setting.seed ||
        generated.count !== setting.count
      ) {
        const next = core.allocate(setting.count * 20);
        core.api.gm_stars_generate(setting.seed, setting.count, next);
        if (pointer) core.api.free(pointer);
        pointer = next;
        generated = setting;
        version++;
      }
      // Refresh the view after possible heap growth by another map subsystem.
      return { version, values: core.floats(pointer, setting.count * 5) };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      if (pointer) core.api.free(pointer);
      pointer = 0;
      state.dispose();
    },
  };
};
