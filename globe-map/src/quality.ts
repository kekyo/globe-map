// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeQuality } from './types';

export const defaultQuality: GlobeQuality = {
  renderScale: 1,
  maxPixelRatio: null,
  textureFiltering: 'trilinear',
  shadowQuality: 'standard',
  anisotropy: 16,
  geometryErrorPixels: 0.075,
  tileResolutionScale: 1,
};

export const updateQuality = (
  current: GlobeQuality,
  patch: Partial<GlobeQuality>
): GlobeQuality => {
  const next = { ...current, ...patch };
  if (
    !Number.isFinite(next.renderScale) ||
    next.renderScale <= 0 ||
    (next.maxPixelRatio !== null &&
      (!Number.isFinite(next.maxPixelRatio) || next.maxPixelRatio <= 0)) ||
    !['linear', 'trilinear'].includes(next.textureFiltering) ||
    !['standard', 'high'].includes(next.shadowQuality) ||
    !Number.isFinite(next.anisotropy) ||
    next.anisotropy < 1 ||
    !Number.isFinite(next.geometryErrorPixels) ||
    next.geometryErrorPixels <= 0 ||
    !Number.isFinite(next.tileResolutionScale) ||
    next.tileResolutionScale <= 0
  )
    throw new RangeError('Invalid rendering quality.');
  return next;
};
