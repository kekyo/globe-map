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

type Probe = (point: ScreenPoint) => SymbolHit | undefined;
type Register = Candidate & { reject: () => void };
/** Captures the exact screen strips and draw order of one view.
 * @param width CSS width. @param height CSS height. @returns Frame-local placement and hit queries. */
export const createSymbolFrame = (width: number, height: number) => {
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
      blocked.set(layerId, invisible);
      // The next preparation may grow the heap or recycle a slot. Copy only the visible
      // order and its homogeneous positions. Resolve IDs lazily on pointer input.
      const length = frame.indexCount / 6;
      const order = new Uint32Array(length),
        xy = new Float32Array(length * 8);
      const corners = (i: number) =>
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
        for (let j = 0; j < 4; j++) {
          const at = slot * 16 + j * 4,
            w = frame.corners[at + 3];
          if (w <= 0) {
            invisible.add(slot);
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
          const k = i * 8;
          if (
            p.x < Math.min(xy[k], xy[k + 2], xy[k + 4], xy[k + 6]) ||
            p.x > Math.max(xy[k], xy[k + 2], xy[k + 4], xy[k + 6])
          )
            continue;
          const slot = order[i];
          if (invisible.has(slot) || !insideSymbol(corners(i), p)) continue;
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
