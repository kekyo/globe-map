// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import { createDrawFrame } from './draw-frame.ts';
import type { DrawFrame } from './draw-frame.ts';
import type { CoordinateCore } from './core';
import type { GlobeLighting } from './types';
import { createState } from './state';

/** Copies and validates a complete illumination setting.
 * @param input Public setting. @returns Immutable snapshot, independent of the caller's array. */
export const validateLighting = (input: GlobeLighting): GlobeLighting => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Invalid lighting setting.');
  if (input.mode === 'none' && Object.keys(input).length === 1)
    return Object.freeze({ mode: 'none' });
  if (
    (input.mode !== 'fixed' && input.mode !== 'sunlight') ||
    Object.keys(input).some(
      (key) =>
        ![
          'mode',
          input.mode === 'fixed' ? 'directionToLight' : 'utcTimeMs',
          'ambient',
          'softness',
          'extrusionShading',
          'shadowStrength',
        ].includes(key)
    )
  )
    throw new RangeError('Invalid lighting mode or field.');
  const { ambient, softness } = input;
  if (
    'extrusionShading' in input &&
    typeof input.extrusionShading !== 'boolean'
  )
    throw new RangeError('Extrusion shading must be a boolean.');
  if (
    'shadowStrength' in input &&
    (typeof input.shadowStrength !== 'number' ||
      !Number.isFinite(input.shadowStrength) ||
      input.shadowStrength < 0 ||
      input.shadowStrength > 1)
  )
    throw new RangeError('Shadow strength must be in [0,1].');
  const extrusion = {
    ...('extrusionShading' in input && {
      extrusionShading: input.extrusionShading,
    }),
    ...('shadowStrength' in input && { shadowStrength: input.shadowStrength }),
  };
  if (
    ![ambient, softness].every(
      (value) =>
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= 1
    )
  )
    throw new RangeError('Lighting requires ambient/softness in [0,1].');
  if (input.mode === 'sunlight') {
    if (
      typeof input.utcTimeMs !== 'number' ||
      !Number.isFinite(input.utcTimeMs) ||
      Math.abs(input.utcTimeMs) > 8640000000000000
    )
      throw new RangeError(
        'Sunlight requires a finite UTC timestamp in the ECMAScript Date range.'
      );
    return Object.freeze({
      mode: 'sunlight',
      utcTimeMs: input.utcTimeMs,
      ambient,
      softness,
      ...extrusion,
    });
  }
  const direction = input.directionToLight;
  if (
    !Array.isArray(direction) ||
    direction.length !== 3 ||
    ![0, 1, 2].every(
      (index) =>
        typeof direction[index] === 'number' &&
        Number.isFinite(direction[index])
    ) ||
    Math.max(...direction.map(Math.abs)) === 0
  )
    throw new RangeError(
      'Lighting requires a nonzero finite direction and ambient/softness in [0,1].'
    );
  return Object.freeze({
    mode: 'fixed',
    ambient,
    softness,
    ...extrusion,
    directionToLight: Object.freeze([
      direction[0],
      direction[1],
      direction[2],
    ] as const),
  });
};

/** Common camera and illumination coefficients shared by every draw pass. */
export type LightingFrame = DrawFrame & { readonly shadowStrength?: number };

/** Owns lighting settings and one native draw frame; has no animation timer.
 * @param core Native heap. @param initial Complete initial setting.
 * @returns Setting publication, frame evaluation and explicit disposal. */
export const createLighting = (
  core: CoordinateCore,
  initial: GlobeLighting
) => {
  const state = createState(validateLighting(initial));
  const draw = createDrawFrame(core);
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Lighting has been disposed.');
  };
  const set = (input: GlobeLighting): boolean => {
    active();
    const next = validateLighting(input),
      before = state.observer.getSnapshot();
    if (
      next.mode === before.mode &&
      (next.mode === 'none' ||
        (before.mode !== 'none' &&
          next.ambient === before.ambient &&
          next.softness === before.softness &&
          next.extrusionShading === before.extrusionShading &&
          next.shadowStrength === before.shadowStrength &&
          ((next.mode === 'sunlight' &&
            before.mode === 'sunlight' &&
            next.utcTimeMs === before.utcTimeMs) ||
            (next.mode === 'fixed' &&
              before.mode === 'fixed' &&
              next.directionToLight.every(
                (value, i) => value === before.directionToLight[i]
              )))))
    )
      return false;
    state.stage(next);
    return true;
  };
  return {
    observer: state.observer,
    notify: state.notify,
    set,
    setSunlightTime: (utcTimeMs: number): boolean => {
      active();
      const before = state.observer.getSnapshot();
      if (before.mode !== 'sunlight')
        throw new RangeError('Sunlight time requires sunlight mode.');
      return set({ ...before, utcTimeMs });
    },
    evaluate: (camera: Camera): LightingFrame => {
      active();
      const setting = state.observer.getSnapshot();
      const frame = draw.prepare(camera, setting);
      return setting.mode !== 'none' &&
        (setting.extrusionShading === false || setting.shadowStrength)
        ? {
            ...frame,
            extrusionShading: setting.extrusionShading,
            shadowStrength: setting.shadowStrength,
          }
        : frame;
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      draw.dispose();
      state.dispose();
    },
  };
};
