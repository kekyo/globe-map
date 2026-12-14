// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

export const station = { lng: 136.88515351281148, lat: 35.170400346340735 };
export const interval = 1000;
export const dayStart = -86400000;
export const startEnd = 60000;
export const firstUpdate = 10000,
  lateTime = 5000;

// Both writers start with the same observations around the late sample.
export const scheduledTime = (time: number, direction: 'previous' | 'next') => {
  const next = direction === 'next';
  const candidate = next
    ? (Math.floor(time / interval) + 1) * interval
    : (Math.ceil(time / interval) - 1) * interval;
  return candidate > 0 && candidate < firstUpdate
    ? next
      ? firstUpdate
      : 0
    : candidate;
};

export const cities = [
  { lng: 139.76, lat: 35.68 },
  { lng: -46.63, lat: -23.55 },
  { lng: -0.12, lat: 51.5 },
  { lng: 179.999, lat: 0 },
  { lng: 0, lat: 89.98 },
  { lng: -179.999, lat: 0 },
];
export const flightId = 48 + cities.length;
// Evaluate an absolute observation time so seeking never changes the route.
export const positions = (time: number) =>
  Array.from({ length: flightId + 2 }, (_, id) => {
    const phase = (time / 1000) * (0.35 + (id % 5) / 16) + id * 1.7;
    const city = cities[id - 48];
    const common = {
      id,
      attributes: {},
      observedUtcTimeMs: time,
      segment: 'route',
    };
    if (city) return { ...common, ...city, z: 0 };
    if (id === flightId)
      return {
        ...common,
        lng: 155 + time / 1000,
        lat: 36 + 8 * Math.sin(phase / 8),
        z: 11000,
      };
    if (id > flightId)
      return {
        ...common,
        lng: station.lng + 0.2 * Math.sin(time / 4000),
        lat: station.lat,
        z: 0,
      };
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
