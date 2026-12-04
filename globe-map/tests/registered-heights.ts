// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap, TerrainInput } from '../src/index.ts';

/** Selects a one-use terrain snapshot in a rendering fixture and releases its registration. */
export const setFixtureTerrain = (
  map: GlobeMap,
  ground: TerrainInput
): void => {
  const terrain = ground === null ? null : map.data.registerTerrain(ground);
  try {
    map.setTerrain(terrain);
  } finally {
    terrain?.release();
  }
};
