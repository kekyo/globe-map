// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtTileData } from './mvt-decoding.ts';
import type { VectorPath } from './vector-types.ts';

type Point = [number, number];

// Only buffered or crossing rings need clipping. The signed area of the clipped
// walk also works for concave rings whose intersection has several components.
const clippedArea = (xy: Float64Array, ring: VectorPath, extent: number) => {
  let points: Point[] = [];
  for (let i = ring.start; i < ring.start + ring.count; i++)
    points.push([xy[3 * i], xy[3 * i + 1]]);
  for (const axis of [0, 1])
    for (const edge of [0, extent]) {
      const next: Point[] = [];
      let a = points.at(-1);
      if (!a) return 0;
      for (const b of points) {
        const insideA = edge ? a[axis] <= edge : a[axis] >= edge;
        const insideB = edge ? b[axis] <= edge : b[axis] >= edge;
        if (insideA !== insideB) {
          const t = (edge - a[axis]) / (b[axis] - a[axis]);
          next.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        }
        if (insideB) next.push(b);
        a = b;
      }
      points = next;
    }
  let sum = 0,
    previous = points.at(-1);
  for (const point of points) {
    sum += previous![0] * point[1] - point[0] * previous![1];
    previous = point;
  }
  return Math.abs(sum) / 2;
};

const mix = (hash: number, word: number) =>
  Math.imul(hash ^ Math.round(word), 16777619);
const scramble = (word: number) => {
  let hash = Math.imul(word ^ (word >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
};
interface Estimates {
  readonly factors: Float64Array;
  readonly tints: Uint8Array;
}
const estimates = new WeakMap<MvtTileData, Estimates>();

/** Computes density and independent height/colour variations once in source-tile space.
 * @param tile Physical building layer, before overzoom. @param inferred Features with missing, visible roofs.
 * @returns Columns indexed by the original path ordinal. */
export const mvtBuildingEstimates = (
  tile: MvtTileData,
  inferred: readonly boolean[]
) => {
  const cached = estimates.get(tile);
  if (cached) return cached;
  const { coordinates: xy, paths, space, features } = tile.part.data;
  const { extent, z, x, y } = space!;
  const worldUnit = 2 ** (30 - z) / extent;
  const exteriors = new Uint32Array(features.length);
  for (const ring of paths)
    if (ring.kind === 'outer') exteriors[ring.feature]++;
  const factors = new Float64Array(paths.length),
    tints = new Uint8Array(paths.length);
  let covered = 0;
  for (let index = 0; index < paths.length; index++) {
    const ring = paths[index];
    if (ring.kind === 'line' || !ring.count) continue;
    const end = ring.start + ring.count;
    let px = xy[3 * (end - 1)],
      py = xy[3 * (end - 1) + 1];
    let left = px,
      right = px,
      top = py,
      bottom = py,
      twiceArea = 0;
    for (let i = ring.start; i < end; i++) {
      const u = xy[3 * i],
        v = xy[3 * i + 1];
      twiceArea += px * v - u * py;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
      px = u;
      py = v;
    }
    if (right <= 0 || bottom <= 0 || left >= extent || top >= extent) continue;
    const area =
      left < 0 || top < 0 || right > extent || bottom > extent
        ? clippedArea(xy, ring, extent)
        : Math.abs(twiceArea) / 2;
    covered += ring.kind === 'hole' ? -area : area;
    // Fragment identity and the neighbouring tile's coverage may both differ.
    if (
      ring.kind === 'hole' ||
      !inferred[ring.feature] ||
      left <= 0 ||
      top <= 0 ||
      right >= extent ||
      bottom >= extent
    )
      continue;
    const id = features[ring.feature].properties.osm_id;
    let hash = 2166136261;
    if (
      exteriors[ring.feature] === 1 &&
      (typeof id === 'number' ||
        typeof id === 'bigint' ||
        (typeof id === 'string' && id.length))
    ) {
      const key = String(id);
      for (let i = 0; i < key.length; i++) hash = mix(hash, key.charCodeAt(i));
    } else {
      // An MVT feature ID can be tile-local or shared by thousands of rings.
      // World coordinates, size and area survive ring rotation and winding.
      hash = mix(hash, (x * extent + (left + right) / 2) * worldUnit);
      hash = mix(hash, (y * extent + (top + bottom) / 2) * worldUnit);
      hash = mix(hash, (right - left) * worldUnit);
      hash = mix(hash, (bottom - top) * worldUnit);
      hash = mix(hash, Math.sqrt(area) * worldUnit);
    }
    factors[index] = 0.5 + scramble(hash ^ 0x51ed270b) / 0xffffffff;
    tints[index] = 1 + (scramble(hash ^ 0x68bc21eb) % 8);
  }
  const densityScale =
    1 + Math.max(0, Math.min(1, (covered / (extent * extent) - 0.1) / 0.3));
  for (let i = 0; i < factors.length; i++) factors[i] *= densityScale;
  const result = { factors, tints };
  estimates.set(tile, result);
  return result;
};
