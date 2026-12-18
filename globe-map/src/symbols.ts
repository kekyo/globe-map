// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { ScreenPoint } from './types.ts';
import type { VectorId } from './vector-types.ts';

/** Optional placement shared by one view's icons, path labels and automatic MVT labels. */
export interface SymbolLayout {
  /** Displays with the same nonempty name compete for space. */
  readonly group: string;
  /** Larger values win. Equal priorities favor the upper display. */
  readonly priority?: number;
  /** A selected identity takes precedence within its group. Omit to restore normal order. */
  readonly preferredId?: VectorId;
}
/** A symbol in the last presented frame. */
export interface SymbolHit {
  /** Display identifier. */
  readonly layerId: string;
  /** Point, line label or MVT feature identity. */
  readonly id: VectorId;
  /** Kind of geometry used for hit testing. */
  readonly kind: 'icon' | 'line-label' | 'mvt';
  /** Physical layer for MVT-derived symbols. */
  readonly sourceLayer?: string;
  /** MVT identity accepted by getMvtFeatures().getFeature(). */
  readonly featureId?: VectorId;
}
type Candidate = {
  id: VectorId;
  corners: readonly ScreenPoint[];
  layout: SymbolLayout;
};
const cross = (a: ScreenPoint, b: ScreenPoint, p: ScreenPoint) =>
  (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
/** @param strip Screen vertices in triangle-strip order. @param p Canvas CSS coordinates.
 * @returns Whether any non-degenerate triangle contains the position. */
export const insideSymbol = (strip: readonly ScreenPoint[], p: ScreenPoint) => {
  for (let i = 2; i < strip.length; i++) {
    const a = strip[i - 2],
      b = strip[i - 1],
      c = strip[i],
      d = cross(a, b, c);
    if (
      d !== 0 &&
      cross(a, b, p) * d >= 0 &&
      cross(b, c, p) * d >= 0 &&
      cross(c, a, p) * d >= 0
    )
      return true;
  }
  return false;
};
/** @typeParam T Candidate with layout and screen strip.
 * @param items Candidates in drawing order. @returns Candidates to omit from drawing and picking. */
export const placeSymbols = <T extends Candidate>(items: readonly T[]) => {
  const hidden = new Set<T>();
  const groups = new Map<string, Map<string, T[]>>();
  const bounds = new Map<T, { l: number; r: number; t: number; b: number }>();
  const preferred = (c: T) => Number(c.id === c.layout.preferredId);
  for (const c of [...items]
    .reverse()
    .sort(
      (a, b) =>
        preferred(b) - preferred(a) ||
        (b.layout.priority ?? 0) - (a.layout.priority ?? 0)
    )) {
    let grid = groups.get(c.layout.group);
    if (!grid) groups.set(c.layout.group, (grid = new Map()));
    let l = Infinity,
      r = -Infinity,
      t = Infinity,
      b = -Infinity;
    for (const p of c.corners) {
      l = Math.min(l, p.x);
      r = Math.max(r, p.x);
      t = Math.min(t, p.y);
      b = Math.max(b, p.y);
    }
    if (![l, r, t, b].every(Number.isFinite) || l >= r || t >= b) {
      hidden.add(c);
      continue;
    }
    bounds.set(c, { l, r, t, b });
    const cells: T[][] = [];
    // Bounding the grid also bounds work for oversized symbols crossing the near plane.
    const cell = (v: number) =>
      Math.max(-64, Math.min(256, Math.floor(v / 64)));
    for (let y = cell(t); y <= cell(b); y++)
      for (let x = cell(l); x <= cell(r); x++) {
        const key = x + '/' + y;
        let entries = grid.get(key);
        if (!entries) grid.set(key, (entries = []));
        cells.push(entries);
      }
    if (
      cells.some((entries) =>
        entries.some((other) => {
          const box = bounds.get(other)!;
          return box.l < r && box.r > l && box.t < b && box.b > t;
        })
      )
    )
      hidden.add(c);
    else for (const entries of cells) entries.push(c);
  }
  return hidden;
};

// Keep the part of a tilted surface icon that crosses the near plane. Clipping
// before dividing by w also handles vertices behind the camera.
const surfaceSymbol = (
  vertices: Float32Array,
  width: number,
  height: number,
  sphere: Float32Array | undefined
) => {
  let polygon = [0, 1, 3, 2].map((i) =>
    Array.from(vertices.subarray(i * 4, i * 4 + 4))
  );
  for (const sign of [-1, 1]) {
    const next: number[][] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i],
        b = polygon[(i + 1) % polygon.length];
      const da = a[3] + sign * a[2],
        db = b[3] + sign * b[2];
      if (da >= 0) next.push(a);
      if (da < 0 !== db < 0) {
        const t = da / (da - db);
        next.push(a.map((n, j) => n + t * (b[j] - n)));
      }
    }
    polygon = next;
  }
  const points = polygon
    .filter((v) => v[3] > 0)
    .map(([x, y, , w]) => ({
      x: (width * (1 + x / w)) / 2,
      y: (height * (1 - y / w)) / 2,
      inverse: 1 / w,
    }));
  return {
    points,
    contains: (p: ScreenPoint) => {
      for (let i = 2; i < points.length; i++) {
        const a = points[0],
          b = points[i - 1],
          c = points[i],
          area = cross(a, b, c);
        if (!area) continue;
        const u = cross(b, c, p) / area,
          v = cross(c, a, p) / area,
          w = cross(a, b, p) / area;
        if (u < 0 || v < 0 || w < 0) continue;
        if (!sphere) return true;
        // Match the sphere test in icon-renderer, including the contact tolerance.
        const [tx, ty, , , , altitude, cx, cy, cz] = sphere;
        const x = ((2 * p.x) / width - 1) * tx,
          y = (1 - (2 * p.y) / height) * ty;
        const dot = cx * x + cy * y - cz,
          k = altitude * (2 * 6378137 + altitude);
        const d = dot * dot - (1 + x * x + y * y) * k;
        if (dot <= 0 || d < 0) return true;
        const depth = k / (dot + Math.sqrt(d));
        return (
          1 / (a.inverse * u + b.inverse * v + c.inverse * w) <=
          depth + Math.max(0.001, depth * 0.000001)
        );
      }
      return false;
    },
  };
};

type Probe = (point: ScreenPoint) => SymbolHit | undefined;
type Register = Candidate & { reject: () => void };
/** Captures the exact screen strips and draw order of one view.
 * @param draw Common view uniforms for the presented frame. @returns Frame-local placement and hit queries. */
export const createSymbolFrame = (
  draw: import('./draw-frame.ts').DrawFrame
) => {
  const [width, height] = draw.values(27, 2);
  let sphere: Float32Array | undefined;
  const items: Register[] = [];
  const icons: Probe[] = [],
    labels: Probe[] = [];
  const hidden = new Set<object>();
  const blocked = new Map<string, Set<number>>();
  return {
    hidden,
    blocked,
    label: (
      item: object,
      hit: SymbolHit,
      corners: readonly ScreenPoint[],
      layout: SymbolLayout | undefined,
      occluded: (p: ScreenPoint) => boolean
    ) => {
      if (layout)
        items.push({
          id: hit.id,
          corners,
          layout,
          reject: () => hidden.add(item),
        });
      labels.push((p) =>
        !hidden.has(item) && insideSymbol(corners, p) && !occluded(p)
          ? hit
          : undefined
      );
    },
    icons: (
      layerId: string,
      sourceLayer: string | undefined,
      frame: import('./icon-geometry.ts').IconFrame,
      points: ReturnType<typeof import('./points.ts').createPointStore>,
      layout: SymbolLayout | undefined,
      alpha: number
    ) => {
      if (!frame.indexCount) return;
      const epoch = points.symbolEpoch();
      const invisible = new Set<number>();
      if (layout) blocked.set(layerId, invisible);
      const surfaces = new Map<number, ReturnType<typeof surfaceSymbol>>();
      // The next preparation may grow the heap or recycle a slot. Copy only the visible
      // order and its homogeneous positions. Resolve IDs lazily on pointer input.
      const length = frame.indexCount / 6;
      const order = new Uint32Array(length),
        xy = new Float32Array(length * 8);
      const corners = (i: number) =>
        surfaces.get(i)?.points ??
        [0, 2, 4, 6].map((n) => ({ x: xy[i * 8 + n], y: xy[i * 8 + n + 1] }));
      for (let i = 0; i < length; i++) {
        const slot = frame.indices[i * 6] >>> 2;
        order[i] = slot;
        const tint = frame.paint[slot * 40 + 7];
        if (
          (tint < 0 ? alpha : tint) === 0 ||
          frame.paint[slot * 40 + 9] === 0
        ) {
          invisible.add(slot);
          continue;
        }
        const testSphere = frame.paint[slot * 40 + 8] > 0.5;
        for (let j = 0; j < 4; j++) {
          const at = slot * 16 + j * 4,
            w = frame.corners[at + 3];
          if (testSphere || w < Math.abs(frame.corners[at + 2]) || w <= 0) {
            const surface = surfaceSymbol(
              frame.corners.subarray(slot * 16, slot * 16 + 16),
              width,
              height,
              testSphere ? (sphere ??= draw.values(18, 9).slice()) : undefined
            );
            surfaces.set(i, surface);
            break;
          }
          xy[8 * i + j * 2] = ((1 + frame.corners[at] / w) * width) / 2;
          xy[8 * i + j * 2 + 1] =
            ((1 - frame.corners[at + 1] / w) * height) / 2;
        }
        if (layout && !invisible.has(slot)) {
          const id = points.symbolId(slot, epoch);
          if (id !== undefined)
            items.push({
              id,
              corners: corners(i),
              layout,
              reject: () => invisible.add(slot),
            });
        }
      }
      icons.push((p) => {
        for (let i = length - 1; i >= 0; i--) {
          if (invisible.has(order[i])) continue;
          const surface = surfaces.get(i);
          if (surface) {
            if (!surface.contains(p)) continue;
          } else {
            const k = i * 8;
            if (
              p.x < Math.min(xy[k], xy[k + 2], xy[k + 4], xy[k + 6]) ||
              p.x > Math.max(xy[k], xy[k + 2], xy[k + 4], xy[k + 6])
            )
              continue;
            if (!insideSymbol(corners(i), p)) continue;
          }
          const slot = order[i];
          const id = points.symbolId(slot, epoch);
          if (id !== undefined)
            return {
              kind: 'icon',
              layerId,
              id,
              ...(sourceLayer && typeof id === 'string'
                ? { sourceLayer, featureId: id.slice(0, id.lastIndexOf('/')) }
                : {}),
            };
        }
      });
    },
    finish: () => {
      for (const item of placeSymbols(items)) item.reject();
    },
    pick: (p: ScreenPoint) => {
      if (!(p.x >= 0 && p.y >= 0 && p.x < width && p.y < height)) return;
      for (const probes of [labels, icons])
        for (let i = probes.length - 1; i >= 0; i--) {
          const hit = probes[i](p);
          if (hit) return { ...hit };
        }
    },
  };
};
