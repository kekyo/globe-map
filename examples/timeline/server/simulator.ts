// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

export const station = { lng: 136.88515351281148, lat: 35.170400346340735 };
export const interval = 1000;
export const startEnd = 60000;

// Evaluate an absolute observation time so seeking never changes the route.
export const positions = (time: number) =>
  Array.from({ length: 48 }, (_, id) => {
    const phase = (time / 1000) * (0.35 + (id % 5) / 16) + id * 1.7;
    return {
      id,
      lng: station.lng + 0.012 * Math.sin(phase),
      lat: station.lat + 0.009 * Math.cos(phase * 0.7),
      z: 0,
      attributes: {},
      observedUtcTimeMs: time,
      segment: 'route',
    };
  });
