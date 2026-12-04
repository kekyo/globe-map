// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

export const station = { lng: 136.88515351281148, lat: 35.170400346340735 };
const hash = (id: number, channel: number) => {
  let n = Math.imul(id + 1771, 0x45d9f3b) ^ Math.imul(channel + 1, 0x9e3779b1);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

const excursion = 0.0025;
const span = 0.028;
const height = span * 0.68;

// Unfold the straight path through mirrored copies of the common rectangle.
// Sampling an absolute time also accounts for multiple bounces after a long pause.
const reflect = (offset: number, extent: number) => {
  const cycle = extent * 2;
  const phase = ((offset % cycle) + cycle) % cycle;
  return phase <= extent ? phase : cycle - phase;
};

export const createFleet = (count: number) => {
  const ids = Array.from({ length: count }, (_, i) => i);
  const lng = new Float64Array(count),
    lat = new Float64Array(count);
  const origins = ids.map((id) => ({
    x: (id ? hash(id, 0) : 0.5) * span,
    y: (id ? hash(id, 1) : 0.5) * height,
    vx: 0.07 + hash(id, 2) * 0.27,
    vy: id ? 0.05 + hash(id, 3) * 0.18 : 0,
    signX: id && hash(id, 5) < 0.5 ? -1 : 1,
    signY: hash(id, 6) < 0.5 ? -1 : 1,
    phase: id ? hash(id, 4) * 4 : 1,
  }));
  // Include recent input and extrapolated positions when picking between ticks.
  // A path switch or delayed input can move a target across the whole map.
  let lastTime = 0,
    lastMode = '',
    lastStep = 0,
    margin = 0;
  const sample = (seconds: number, mode: string) => {
    const step =
      lastMode !== mode
        ? span + excursion * 2
        : mode === 'linear'
          ? excursion * 3
          : Math.min(span, Math.abs(seconds - lastTime) * 0.34 * excursion);
    margin = 3 * (step + lastStep);
    lastStep = step;
    lastTime = seconds;
    lastMode = mode;
    for (let i = 0; i < count; i++) {
      const p = origins[i];
      let x: number, y: number;
      if (mode === 'linear') {
        const progress = ((seconds * p.vx + p.phase) % 2) - 1;
        x = p.x + progress * excursion;
        y = p.y + progress * (p.vy / p.vx) * 0.45 * excursion;
      } else {
        x = reflect(p.x + seconds * p.vx * excursion * p.signX, span);
        y = reflect(p.y + seconds * p.vy * excursion * p.signY, height);
      }
      lng[i] = station.lng + (x - span / 2);
      lat[i] = station.lat + (y - height / 2);
    }
  };
  const heading = (id: number) => {
    const p = origins[id];
    let dx = p.vx,
      dy = p.vy * 0.45;
    if (lastMode === 'random') {
      const outgoing = (start: number, velocity: number, extent: number) => {
        const segment = (start + lastTime * velocity * excursion) / extent;
        // At an exact wall use the segment entered by the outgoing velocity.
        const index =
          velocity < 0 ? Math.ceil(segment) - 1 : Math.floor(segment);
        return index % 2 ? -velocity : velocity;
      };
      dx = outgoing(p.x, p.vx * p.signX, span);
      dy = outgoing(p.y, p.vy * p.signY, height);
    }
    return (
      (Math.atan2(dx * Math.cos((lat[id] * Math.PI) / 180), dy) * 180) / Math.PI
    );
  };
  const nearby = (west: number, south: number, east: number, north: number) => {
    const found: number[] = [];
    // Scan the current columns only on pointer input. An index of spawn points
    // would miss features once they reach the other side of the common area.
    for (let i = 0; i < count; i++)
      if (
        lng[i] >= west - margin &&
        lng[i] <= east + margin &&
        lat[i] >= south - margin &&
        lat[i] <= north + margin
      )
        found.push(i);
    return found;
  };
  return { ids, lng, lat, sample, nearby, heading };
};
