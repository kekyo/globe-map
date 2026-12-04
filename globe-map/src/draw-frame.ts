// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { GlobeLighting } from './types.ts';
import type { ExtrusionShadowMap } from './shadow-map.ts';

/** Borrowed common draw values, owned by one frame preparer. */
export interface DrawFrame {
  /** Directional depth texture borrowed until the scene has been presented. */
  readonly shadows?: ExtrusionShadowMap;
  /** Directional shading of extrusion faces in lit modes. Defaults to true. */
  readonly extrusionShading?: boolean;
  /** All surface passes in this frame share the vector coverage interpolation interface. */
  readonly vectorSurface?: boolean;
  /** Reads a fresh borrowed view of the float layout in native/draw-frame.h.
   * @param first First float index. @param count Number of floats.
   * @returns View valid until the heap grows, the frame changes or its owner is disposed. */
  readonly values: (first: number, count: number) => Float32Array;
}

/** Owns camera and lighting coefficients prepared after the scene's final clip update.
 * @param core Native heap. @returns Stable frame access, preparation and disposal. */
export const createDrawFrame = (core: CoordinateCore) => {
  const pointer = core.api.gm_draw_frame_create();
  if (!pointer) throw new Error('Draw frame allocation failed.');
  let disposed = false;
  let data = 0;
  const active = (): void => {
    if (disposed) throw new Error('Draw frame has been disposed.');
  };
  const frame: DrawFrame = {
    values: (first, count) => {
      active();
      if (!data) throw new Error('Draw frame has not been prepared.');
      if (
        !Number.isInteger(first) ||
        !Number.isInteger(count) ||
        first < 0 ||
        count < 0 ||
        first + count > 41
      )
        throw new RangeError('Draw frame range is invalid.');
      core.meter?.work('drawUniformBytes', count * 4);
      return core.floats(data + first * 4, count);
    },
  };
  return {
    frame,
    prepare: (camera: Camera, lighting: GlobeLighting): DrawFrame => {
      active();
      if (camera.core !== core)
        throw new Error('Camera belongs to another coordinate heap.');
      const fixed = lighting.mode === 'fixed';
      const status = core.api.gm_draw_frame_prepare(
        pointer,
        camera.pointer,
        lighting.mode === 'none' ? 0 : fixed ? 1 : 2,
        fixed ? lighting.directionToLight[0] : 0,
        fixed ? lighting.directionToLight[1] : 0,
        fixed ? lighting.directionToLight[2] : 0,
        lighting.mode === 'sunlight' ? lighting.utcTimeMs : 0,
        lighting.mode === 'none' ? 1 : lighting.ambient,
        lighting.mode === 'none' ? 0 : lighting.softness
      );
      if (status < 0)
        throw new Error(`Draw frame preparation failed (${status}).`);
      data = core.api.gm_draw_frame_data(pointer);
      return frame;
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      core.api.gm_draw_frame_destroy(pointer);
    },
  };
};
