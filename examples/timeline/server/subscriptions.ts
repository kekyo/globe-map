// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  TimelineInterest,
  TimelineArea,
  PointId,
  LngLat,
} from 'globe-map';

type Position = LngLat & { id: PointId };
type Tile = TimelineArea['tiles'][number];

export const bounds = ({ z, x, y }: Tile) => {
  const span = 180 / 2 ** z;
  return {
    west: x * span - 180,
    east: (x + 1) * span - 180,
    north: 90 - y * span,
    south: 90 - (y + 1) * span,
  };
};
const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
export const covers = (area: TimelineArea, p: Position) => {
  const lng = wrap(p.lng);
  return (
    area.trackedIds.includes(p.id) ||
    area.tiles.some((tile) => {
      const r = bounds(tile);
      return (
        lng >= r.west && lng <= r.east && p.lat >= r.south && p.lat <= r.north
      );
    })
  );
};

// The simulator interpolates latitude and the shortest longitude linearly.
// A segment's enclosing rectangle can over-notify, but never excludes a crossing.
export const intersects = (area: TimelineArea, a: Position, b: Position) => {
  if (area.trackedIds.includes(a.id)) return true;
  const from = wrap(a.lng),
    to = from + wrap(b.lng - a.lng);
  const west = Math.min(from, to),
    east = Math.max(from, to);
  return area.tiles.some((tile) => {
    const r = bounds(tile);
    return (
      r.south <= Math.max(a.lat, b.lat) &&
      r.north >= Math.min(a.lat, b.lat) &&
      [0, 360, -360].some(
        (offset) => r.east >= west + offset && r.west <= east + offset
      )
    );
  });
};
interface Node {
  tile: Tile;
  recipients: Set<number>;
  children: Map<number, Node>;
}
const node = (tile: Tile): Node => ({
  tile,
  recipients: new Set(),
  children: new Map(),
});
interface Change {
  latest: boolean;
  start: number;
  end: number;
  paths: readonly (readonly Position[])[];
}
export const createSubscriptions = () => {
  const scopes = new Map<number, TimelineInterest>();
  const roots = [node({ z: 0, x: 0, y: 0 }), node({ z: 0, x: 1, y: 0 })];
  const tracked = new Map<PointId, Set<number>>();
  const update = (id: number, tile: Tile, add: boolean) => {
    const visit = (current: Node) => {
      const { x, y, z } = current.tile;
      if (z === tile.z) {
        if (add) current.recipients.add(id);
        else current.recipients.delete(id);
        return;
      }
      const shift = tile.z - z - 1;
      const col = (tile.x >> shift) & 1,
        row = (tile.y >> shift) & 1;
      const key = col + row * 2;
      const child =
        current.children.get(key) ??
        node({ x: x * 2 + col, y: y * 2 + row, z: z + 1 });
      visit(child);
      if (child.recipients.size || child.children.size)
        current.children.set(key, child);
      else current.children.delete(key);
    };
    visit(roots[tile.x >> tile.z]);
  };
  const set = (id: number, interest: TimelineInterest | null) => {
    const old = scopes.get(id);
    const same = (a: Tile, b: Tile) =>
      a.x === b.x && a.y === b.y && a.z === b.z;
    for (const t of old?.tiles ?? [])
      if (!interest?.tiles.some((n) => same(t, n))) update(id, t, false);
    for (const t of interest?.tiles ?? [])
      if (!old?.tiles.some((n) => same(t, n))) update(id, t, true);
    for (const p of old?.trackedIds ?? []) {
      const ids = tracked.get(p);
      ids?.delete(id);
      if (!ids?.size) tracked.delete(p);
    }
    for (const p of interest?.trackedIds ?? []) {
      const ids = tracked.get(p) ?? new Set<number>();
      ids.add(id);
      tracked.set(p, ids);
    }
    if (interest) scopes.set(id, interest);
    else scopes.delete(id);
  };
  const match = (change: Change) => {
    const ids = new Set<number>();
    const collect = (id: number) => {
      const { time } = scopes.get(id)!;
      if (
        time.kind === 'latest'
          ? change.latest
          : time.startUtcTimeMs <= change.end &&
            time.endUtcTimeMs >= change.start
      )
        ids.add(id);
    };
    for (const path of change.paths) {
      for (let i = 0; i < path.length; i++) {
        const a = path[Math.max(i - 1, 0)],
          b = path[i];
        tracked.get(b.id)?.forEach(collect);
        const from = wrap(a.lng),
          to = from + wrap(b.lng - a.lng);
        const west = Math.min(from, to),
          east = Math.max(from, to);
        const visit = (branch: Node) => {
          const r = bounds(branch.tile);
          if (
            r.south > Math.max(a.lat, b.lat) ||
            r.north < Math.min(a.lat, b.lat)
          )
            return;
          if (
            ![0, 360, -360].some(
              (offset) => r.east >= west + offset && r.west <= east + offset
            )
          )
            return;
          branch.recipients.forEach(collect);
          branch.children.forEach(visit);
        };
        roots.forEach(visit);
      }
    }
    return ids;
  };
  return {
    get: (id: number) => scopes.get(id),
    set,
    match,
    get size() {
      return scopes.size;
    },
  };
};
