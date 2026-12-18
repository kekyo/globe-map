// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { ScreenPoint } from './types.ts';
import type { VectorId } from './vector-types.ts';
import type { SymbolLayout, SymbolHit } from './icon-types.ts';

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
    contains: (p: ScreenPoint, terrainDepth: number) => {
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
        const depthAtPoint =
          1 / (a.inverse * u + b.inverse * v + c.inverse * w);
        if (!sphere)
          return (
            depthAtPoint <=
            terrainDepth + Math.max(0.001, terrainDepth * 0.000001)
          );
        // Match the sphere test in icon-renderer, including the contact tolerance.
        const [tx, ty, , , , altitude, cx, cy, cz] = sphere;
        const x = ((2 * p.x) / width - 1) * tx,
          y = (1 - (2 * p.y) / height) * ty;
        const dot = cx * x + cy * y - cz,
          k = altitude * (2 * 6378137 + altitude);
        const d = dot * dot - (1 + x * x + y * y) * k;
        if (dot <= 0 || d < 0) return true;
        const depth = k / (dot + Math.sqrt(d));
        return depthAtPoint <= depth + Math.max(0.001, depth * 0.000001);
      }
      return false;
    },
  };
};

type Probe = (
  point: ScreenPoint,
  terrainDepth: number
) => SymbolHit | undefined;
type Register = Candidate & { reject: () => void };
/** Captures the exact screen strips and draw order of one view.
 * @param draw Common view uniforms for the presented frame.
 * @param terrainCamera Projection bound to the displayed terrain, when active.
 * @returns Frame-local placement and hit queries. */
export const createSymbolFrame = (
  draw: import('./draw-frame.ts').DrawFrame,
  terrainCamera: import('./camera.ts').Camera | undefined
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
      readFrame: () => import('./icon-geometry.ts').IconFrame,
      points: ReturnType<typeof import('./points.ts').createPointStore>,
      layout: SymbolLayout | undefined,
      alpha: number
    ) => {
      const frame = readFrame();
      if (!frame.indexCount) return;
      const epoch = points.symbolEpoch();
      // Preserve the draw order from this preparation, including shared icon buffers.
      // Only a collision group needs to examine all positions on every frame.
      const invisible = layout ? new Set<number>() : undefined;
      const camera = (sphere ??= draw.values(18, 9).slice());
      const quad = () => Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
      const project = (
        view: typeof frame,
        slot: number,
        corners: ReturnType<typeof quad>
      ) => {
        const tint = view.paint[slot * 40 + 7];
        if ((tint < 0 ? alpha : tint) === 0 || view.paint[slot * 40 + 9] === 0)
          return;
        const testSphere = view.paint[slot * 40 + 8] > 0.5;
        for (let j = 0; j < 4; j++) {
          const at = slot * 16 + j * 4,
            w = view.corners[at + 3];
          if (testSphere || w < Math.abs(view.corners[at + 2]) || w <= 0)
            return surfaceSymbol(
              view.corners.subarray(slot * 16, slot * 16 + 16),
              width,
              height,
              testSphere ? camera : undefined
            );
          corners[j].x = ((1 + view.corners[at] / w) * width) / 2;
          corners[j].y = ((1 - view.corners[at + 1] / w) * height) / 2;
        }
        return corners;
      };
      if (layout && invisible) {
        blocked.set(layerId, invisible);
        for (let i = 0; i < frame.indexCount; i += 6) {
          const slot = frame.indices[i] >>> 2;
          const projected = project(frame, slot, quad());
          if (!projected) continue;
          const id = points.symbolId(slot, epoch);
          if (id !== undefined)
            items.push({
              id,
              corners: Array.isArray(projected) ? projected : projected.points,
              layout,
              reject: () => invisible.add(slot),
            });
        }
      }
      icons.push((p, terrainDepth) => {
        // A heap growth detaches typed arrays without changing the prepared geometry.
        // Rebind them on demand and never read a replacement frame or a recycled ID.
        const view = frame.indices.byteLength ? frame : readFrame();
        if (view.preparation !== frame.preparation) return;
        const corners = quad();
        for (let i = view.indexCount - 6; i >= 0; i -= 6) {
          const slot = view.indices[i] >>> 2;
          if (invisible?.has(slot)) continue;
          const projected = project(view, slot, corners);
          if (!projected) continue;
          if (Array.isArray(projected)) {
            if (!insideSymbol(projected, p)) continue;
            // Interpolate reciprocal depth only at covered pixels. A raised marker
            // can be in front of the terrain at one edge and behind it at the other.
            if (
              Number.isFinite(terrainDepth) &&
              !surfaceSymbol(
                view.corners.subarray(slot * 16, slot * 16 + 16),
                width,
                height,
                undefined
              ).contains(p, terrainDepth)
            )
              continue;
          } else if (!projected.contains(p, terrainDepth)) continue;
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
      // Use the displayed mesh. A sample at the anchor misses intervening slopes.
      const ground = icons.length ? terrainCamera?.unproject(p) : undefined;
      const terrainDepth =
        1 / ((ground && terrainCamera?.projectLine(ground)?.inverseDepth) ?? 0);
      for (const probes of [labels, icons])
        for (let i = probes.length - 1; i >= 0; i--) {
          const hit = probes[i](p, terrainDepth);
          if (hit) return { ...hit };
        }
    },
  };
};
