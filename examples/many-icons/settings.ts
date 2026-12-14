// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  IconMode,
  InterpolationEasing,
  InterpolationOptions,
} from 'globe-map';

export const initialSettings = {
  count: 1000,
  tile: 'raster',
  buildingHeights: false,
  method: 'batch',
  hz: 1,
  speed: 1,
  movement: 'random',
  interpolation: 'feedback',
  easing: 'linear',
  autoRotate: true,
  primaryRotation: 0,
  primaryAnchor: 'tail',
  rotateMode: 'feedback',
  rotateEase: 'cubic',
  opacity: 'show',
  opacityEase: 'ease',
  mode: 'surface' as IconMode,
  elongated: true,
  borders: false,
  visible: true,
  hover: false,
  tracking: 'off',
  companion: 'hidden',
  label: false,
  leader: false,
  origin: 'anchor' as 'anchor' | 'center',
  childMode: 'billboard' as IconMode,
  behind: false,
  bearingMode: 'feedback',
  distanceMode: 'feedback',
  bearingEase: 'linear',
  distanceEase: 'ease',
  childAnchor: 'center',
  childSpin: false,
  childRotation: 0,
  lod: false,
  sizing: 'meters',
  limited: false,
};
export type Settings = typeof initialSettings;
export const transition = (
  mode: string,
  easing: string,
  durationMs: number
): InterpolationOptions | null =>
  mode === 'off' || easing === 'off'
    ? null
    : {
        mode: mode === 'feedforward' ? 'feedforward' : 'feedback',
        durationMs,
        easing: { type: easing } as InterpolationEasing,
      };
