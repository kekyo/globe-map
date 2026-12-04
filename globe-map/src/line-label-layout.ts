// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { LineLabel } from './icon-types.ts';
import type { LngLat } from './types.ts';

type GeographicPath = Pick<LineLabel['path'], 'length' | 'at'>;

interface Projected {
  readonly x: number;
  readonly y: number;
  readonly inverseDepth: number;
}
interface Station extends Projected {
  readonly distance: number;
}

const interpolate = (a: Projected, b: Projected, t: number): Projected => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  inverseDepth: a.inverseDepth + (b.inverseDepth - a.inverseDepth) * t,
});

// Clip before measuring. A long line with both ends off screen can still
// provide a complete label, whereas a line passing behind the globe cannot.
const visibleInterval = (
  a: Projected,
  b: Projected,
  width: number,
  height: number
): [number, number] | null => {
  let start = 0,
    end = 1;
  for (const [v, delta, limit] of [
    [a.x, b.x - a.x, width],
    [a.y, b.y - a.y, height],
  ]) {
    if (delta === 0) {
      if (v < 0 || v > limit) return null;
    } else {
      const low = -v / delta,
        high = (limit - v) / delta;
      start = Math.max(start, Math.min(low, high));
      end = Math.min(end, Math.max(low, high));
    }
  }
  return start < end ? [start, end] : null;
};

/** Projects a geographic path, breaking it at viewport edges, occlusion and hairpins.
 * @param project Ground or shell projection. @param width CSS width. @param height CSS height.
 * @param path Ordered geographic vertices. @param focus Ground under the viewport center.
 * @returns Continuous visible runs with cumulative distances in CSS pixels. */
export const visibleLineRuns = (
  project: (at: LngLat) => Projected | null,
  width: number,
  height: number,
  path: GeographicPath,
  focus: LngLat | null
): Station[][] => {
  const runs: Station[][] = [];
  let run: Station[] = [];
  const finish = () => {
    if (run.length > 1) runs.push(run);
    run = [];
  };
  const append = (a: Projected, b: Projected) => {
    const deltaX = b.x - a.x,
      deltaY = b.y - a.y,
      length = Math.hypot(deltaX, deltaY);
    if (length < 0.0001) return;
    const last = run.at(-1);
    if (last && Math.hypot(a.x - last.x, a.y - last.y) > 0.001) finish();
    // A hairpin is two placement candidates. Bending text back over itself
    // produces overlapping glyphs and an unbounded corner miter.
    if (run.length > 1) {
      const previous = run[run.length - 2];
      const dx = a.x - previous.x,
        dy = a.y - previous.y;
      if (dx * deltaX + dy * deltaY < -0.5 * Math.hypot(dx, dy) * length)
        finish();
    }
    if (!run.length) run.push({ ...a, distance: 0 });
    run.push({ ...b, distance: run[run.length - 1].distance + length });
  };
  const trace = (
    a: LngLat,
    b: LngLat,
    p: Projected | null,
    q: Projected | null,
    depth: number
  ) => {
    const interval = p && q ? visibleInterval(p, q, width, height) : null;
    // Probe along long spans so intervening terrain and the horizon split
    // visible runs. The depth bound also terminates grazing visibility changes.
    const large = p && q && Math.hypot(p.x - q.x, p.y - q.y) > 16;
    if (depth < 20 && ((large && interval) || !p || !q)) {
      let middle = { lng: (a.lng + b.lng) / 2, lat: (a.lat + b.lat) / 2 };
      let m = project(middle);
      if (!depth && !p && !q && !m && focus) {
        // At street scale even the midpoint can lie beyond the horizon.
        // Probe the location on this short geographic segment nearest the view.
        const dx = b.lng - a.lng,
          dy = b.lat - a.lat;
        const east = ((focus.lng - a.lng + 900) % 360) - 180;
        const scale = Math.cos((focus.lat * Math.PI) / 180) ** 2;
        const t =
          (east * dx * scale + (focus.lat - a.lat) * dy) /
          (dx * dx * scale + dy * dy);
        if (t > 0 && t < 1) {
          middle = { lng: a.lng + t * dx, lat: a.lat + t * dy };
          m = project(middle);
        }
      }
      if (p || q || m) {
        trace(a, middle, p, m, depth + 1);
        trace(middle, b, m, q, depth + 1);
        return;
      }
    }
    if (p && q && interval) {
      append(interpolate(p, q, interval[0]), interpolate(p, q, interval[1]));
      if (interval[1] < 1) finish();
    } else finish();
  };

  let a = path.at(0)!,
    p = project(a);
  for (let i = 1; i < path.length; i++) {
    const origin = a,
      target = path.at(i)!;
    const dlng = ((target.lng - origin.lng + 540) % 360) - 180;
    const dlat = target.lat - origin.lat;
    const steps = Math.max(
      1,
      Math.ceil(Math.max(Math.abs(dlng), Math.abs(dlat)) / 2)
    );
    for (let step = 1; step <= steps; step++) {
      const b = {
        lng: origin.lng + (dlng * step) / steps,
        lat: origin.lat + (dlat * step) / steps,
      };
      const q = project(b);
      trace(a, b, p, q, 0);
      a = b;
      p = q;
    }
    a = target;
  }
  finish();
  return runs;
};

/** Gets the point and tangent at a projected distance on a continuous run.
 * @param run At least two stations. @param distance Distance from the first station.
 * @returns Projected center and tangent in screen coordinates. */
export const lineStation = (run: Station[], distance: number) => {
  const i = run.findIndex((v, i) => i > 0 && v.distance >= distance);
  const a = run[i - 1],
    b = run[i];
  return {
    ...interpolate(a, b, (distance - a.distance) / (b.distance - a.distance)),
    angle: Math.atan2(b.y - a.y, b.x - a.x),
  };
};

const pathMidpoint = (path: GeographicPath): LngLat => {
  const segments = Array.from({ length: path.length - 1 }, (_, i) => {
    const a = path.at(i)!,
      b = path.at(i + 1)!,
      dx = ((b.lng - a.lng + 540) % 360) - 180,
      dy = b.lat - a.lat;
    const length = Math.hypot(
      dx * Math.cos(((a.lat + b.lat) * Math.PI) / 360),
      dy
    );
    return { a, dx, dy, length };
  });
  let remaining = segments.reduce((sum, s) => sum + s.length, 0) / 2;
  for (const { a, dx, dy, length } of segments) {
    if (length && remaining <= length)
      return {
        lng: a.lng + (dx * remaining) / length,
        lat: a.lat + (dy * remaining) / length,
      };
    remaining -= length;
  }
  return path.at(0)!;
};

/** Returns a triangle strip in CSS x/y, inverse eye depth and local image u/v.
 * @param camera Ground projection and viewport. @param label Path and cartographic choices.
 * @param focus Ground point under the viewport center. @returns Readable strip, empty when it cannot fit. */
export const layoutLineLabel = (
  camera: Pick<Camera, 'projectLine' | 'viewport'>,
  label: Omit<LineLabel, 'path'> & { readonly path: GeographicPath },
  focus: LngLat | null
): number[] => {
  const { width, height } = camera.viewport();
  const fixed = label.placement === 'fixed';
  const anchor = fixed ? camera.projectLine(pathMidpoint(label.path)) : null;
  if (
    fixed &&
    (!anchor ||
      anchor.x < 0 ||
      anchor.x >= width ||
      anchor.y < 0 ||
      anchor.y >= height)
  )
    return [];
  const runs = visibleLineRuns(
    camera.projectLine,
    width,
    height,
    label.path,
    focus
  );
  let longest: Station[] = [],
    center = 0,
    best = Infinity;
  for (const run of runs) {
    const length = run.at(-1)!.distance;
    if (!anchor) {
      if (length > (longest.at(-1)?.distance ?? 0)) {
        longest = run;
        center = length / 2;
      }
      continue;
    }
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1],
        b = run[i],
        dx = b.x - a.x,
        dy = b.y - a.y,
        span = b.distance - a.distance;
      const t = Math.max(
        0,
        Math.min(
          1,
          ((anchor.x - a.x) * dx + (anchor.y - a.y) * dy) / (span * span)
        )
      );
      const error = Math.hypot(
        anchor.x - a.x - t * dx,
        anchor.y - a.y - t * dy
      );
      if (error < best) {
        best = error;
        longest = run;
        center = a.distance + t * span;
      }
    }
  }
  const length = longest.at(-1)?.distance ?? 0;
  if (
    center < label.width / 2 ||
    center + label.width / 2 > length ||
    (fixed && best > 1)
  )
    return [];
  if (label.rotation === 'viewport') {
    const p = anchor ?? lineStation(longest, center),
      strip: number[] = [];
    for (const u of [0, 1])
      for (const v of [0, 1])
        strip.push(
          p.x + (u - 0.5) * label.width,
          p.y + (v - 0.5) * label.height,
          p.inverseDepth,
          u,
          v
        );
    return strip;
  }
  const start = center - label.width / 2,
    end = start + label.width;
  if (end <= start) return [];
  const centerline: Station[] = [];
  for (let i = 1; i < longest.length; i++) {
    const a = longest[i - 1],
      b = longest[i];
    if (b.distance <= start || a.distance >= end) continue;
    const at = (s: number): Station => ({
      ...interpolate(a, b, (s - a.distance) / (b.distance - a.distance)),
      distance: s,
    });
    if (!centerline.length) centerline.push(at(start));
    centerline.push(at(Math.min(end, b.distance)));
  }
  const left = centerline[0],
    right = centerline[centerline.length - 1];
  const reverse = right.x < left.x || (right.x === left.x && right.y > left.y);
  if (reverse) centerline.reverse();

  const strip: number[] = [];
  let previousX = 0,
    previousY = 0;
  for (let i = 0; i < centerline.length; i++) {
    const point = centerline[i],
      next = centerline[i + 1];
    let normalX = previousX,
      normalY = previousY;
    if (next) {
      const dx = next.x - point.x,
        dy = next.y - point.y,
        size = Math.hypot(dx, dy);
      normalX = -dy / size;
      normalY = dx / size;
    }
    if (!i) {
      previousX = normalX;
      previousY = normalY;
    }
    const miter =
      label.height / 2 / (1 + normalX * previousX + normalY * previousY);
    const offsetX = (normalX + previousX) * miter,
      offsetY = (normalY + previousY) * miter;
    const u =
      (reverse ? end - point.distance : point.distance - start) / label.width;
    strip.push(
      point.x - offsetX,
      point.y - offsetY,
      point.inverseDepth,
      u,
      0,
      point.x + offsetX,
      point.y + offsetY,
      point.inverseDepth,
      u,
      1
    );
    previousX = normalX;
    previousY = normalY;
  }
  return strip;
};
