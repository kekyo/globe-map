// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from './camera.ts';
import { globePosition } from './extrusion-mesh.ts';
import type { ScreenPoint, SurfaceLocation } from './types.ts';

/** Reconstructs the world-space ray from the last presented camera frame. */
export const frameRay = (frame: Float32Array, point: ScreenPoint) => {
  if (!(
    point.x >= 0 &&
    point.x < frame[27] &&
    point.y >= 0 &&
    point.y < frame[28]
  ))
    return;
  const x = ((2 * point.x) / frame[27] - 1) * frame[18];
  const y = (1 - (2 * point.y) / frame[28]) * frame[19];
  const length = Math.hypot(x, y, 1);
  const eye = [0, 1, 2].map((i) => frame[35 + i] + frame[38 + i]);
  const ray = eye.map(
    (_, i) => (x * frame[9 + i] + y * frame[12 + i] - frame[15 + i]) / length
  );
  return { eye, ray };
};

/** Picks a constant-height spherical placement through a visible screen pixel. */
export const pickShell = (
  frame: Float32Array,
  point: ScreenPoint,
  height: number,
  ground: SurfaceLocation | null
) => {
  const sight = frameRay(frame, point);
  if (!sight) return;
  const { eye, ray } = sight;
  const radius = RADIUS + height;
  const along = -eye.reduce((sum, e, i) => sum + e * ray[i], 0);
  const closest = eye.map((e, i) => e + along * ray[i]);
  const square = radius * radius - closest.reduce((sum, e) => sum + e * e, 0);
  if (square < 0) return;
  const offset = Math.sqrt(square);
  const distance = along >= offset ? along - offset : along + offset;
  if (distance < 0) return;
  if (ground) {
    const surface = globePosition(ground.lng, ground.lat, ground.z);
    if (distance > Math.hypot(...surface.map((p, i) => p - eye[i])) + 0.01)
      return;
  }
  const [x, y, z] = eye.map((e, i) => e + distance * ray[i]);
  return {
    lng: (Math.atan2(y, x) * 180) / Math.PI,
    lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
  };
};
