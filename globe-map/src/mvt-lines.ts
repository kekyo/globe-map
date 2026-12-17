// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Adapted from Chronical Decade's mvt-lines and mvt-boundaries (Kouji Matsui, MIT).
import type { LngLat } from './types.ts';
import type {
  VectorData,
  VectorFeature,
  VectorPath,
  VectorTileSpace,
} from './vector-types.ts';
import type { MvtJoinedLine } from './mvt-types.ts';
type XY = readonly [number, number];
/** A connected portion of a named line in a tile, clipped to its unbuffered extent. */
interface MvtLinePiece {
  /** Source tile address. */ readonly tile: string;
  /** Original feature supplying this portion. */ readonly feature: VectorFeature;
  /** Original member, including its identity within a multipart feature. */ readonly path: VectorPath;
  /** Vertices in world Mercator coordinates, in traversal order. */ readonly points: readonly XY[];
}
/** Converts a world Mercator position into longitude and latitude.
 * @param point Fraction of the world measured from its north-west corner. @returns Geographic position. */
const mvtLngLat = ([x, y]: XY): LngLat => ({
  lng: (((x % 1) + 1) % 1) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI,
});
const world = (s: VectorTileSpace, x: number, y: number): XY => [
  (s.x + x / s.extent) / 2 ** s.z,
  (s.y + y / s.extent) / 2 ** s.z,
];
// Intersect the segment with all four tile edges before matching neighboring pieces.
const interval = (
  x: number,
  y: number,
  dx: number,
  dy: number,
  extent: number
): [number, number] | undefined => {
  let from = 0,
    to = 1;
  for (const [a, d] of [
    [x, dx],
    [y, dy],
  ]) {
    if (!d) {
      if (a < 0 || a > extent) return;
      continue;
    }
    const low = -a / d,
      high = (extent - a) / d;
    from = Math.max(from, Math.min(low, high));
    to = Math.min(to, Math.max(low, high));
  }
  if (from < to) return [from, to];
};
/** Joins original line features at unambiguous endpoints. A branch remains separate.
 * @param tiles Resident projected tiles. @param classify Shared identity of a continuous line, or undefined to omit it.
 * @returns Traversals in source order within each connected path; each piece retains its feature. */
const joinedMvtLines = (
  tiles: ReadonlyMap<string, VectorData>,
  classify: (
    feature: VectorFeature,
    path: VectorPath,
    zoom: number
  ) => string | undefined
) => {
  const groups = new Map<string, MvtLinePiece[]>();
  for (const [tile, data] of tiles) {
    const s = data.space!;
    for (const path of data.paths) {
      if (path.kind !== 'line') continue;
      const feature = data.features[path.feature],
        key = classify(feature, path, s.z);
      if (key === undefined) continue;
      let group = groups.get(key);
      if (!group) {
        group = [];
        groups.set(key, group);
      }
      let run: XY[] = [];
      const finish = () => {
        if (run.length > 1) group.push({ tile, feature, path, points: run });
        run = [];
      };
      for (let i = path.start + 1; i < path.start + path.count; i++) {
        const j = i * 3,
          x = data.coordinates[j - 3],
          y = data.coordinates[j - 2],
          dx = data.coordinates[j] - x,
          dy = data.coordinates[j + 1] - y;
        if (!dx && !dy) continue;
        const clipped = interval(x, y, dx, dy, s.extent);
        if (!clipped) {
          finish();
          continue;
        }
        const [a, b] = clipped;
        if (!run.length) run.push(world(s, x + a * dx, y + a * dy));
        run.push(world(s, x + b * dx, y + b * dy));
        if (b < 1) finish();
      }
      finish();
    }
  }
  const lines: { name: string; pieces: MvtLinePiece[] }[] = [];
  for (const [name, segments] of groups) {
    const nodes = new Map<string, number[]>(),
      visited = new Set<number>();
    // Snap only the endpoint key. Tile cuts are interpolated from quantized input;
    // positions in the rendered path keep their original precision.
    const key = (point: XY, seg: MvtLinePiece) => {
      const space = tiles.get(seg.tile)!.space!,
        precision = 2 ** space.z * space.extent;
      return [
        Math.round(((point[0] + 1) % 1) * precision) / precision,
        Math.round(point[1] * precision) / precision,
      ].join('/');
    };
    const ends = segments.map((s, i) =>
      [s.points[0], s.points[s.points.length - 1]].map((p, end) => {
        const id = key(p, s),
          list = nodes.get(id);
        if (list) list.push(2 * i + end);
        else nodes.set(id, [2 * i + end]);
        return id;
      })
    );
    const traverse = (start: number) => {
      const pieces: MvtLinePiece[] = [];
      let ref = start;
      while (!visited.has(ref >> 1)) {
        const i = ref >> 1,
          e = ref % 2,
          p = segments[i];
        visited.add(i);
        pieces.push(e ? { ...p, points: [...p.points].reverse() } : p);
        const adjacent = nodes.get(ends[i][1 - e])!;
        if (adjacent.length !== 2) break;
        ref = adjacent[0] === 2 * i + 1 - e ? adjacent[1] : adjacent[0];
      }
      if (pieces.length) lines.push({ name, pieces });
    };
    for (const [i, pair] of ends.entries()) {
      if (nodes.get(pair[0])!.length !== 2) traverse(2 * i);
      else if (nodes.get(pair[1])!.length !== 2) traverse(2 * i + 1);
    }
    for (let i = 0; i < segments.length; i++) traverse(2 * i);
  }
  return lines;
};

type Point = MvtLinePiece['points'][number];
const latitude = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y)));
// A straight segment in Mercator is a rhumb line. Its length is the meridional arc
// divided by the northward fraction of the projected segment (the horizontal limit is a parallel).
const lengthMetres = (a: Point, b: Point, precision: number) => {
  const dy = (b[1] - a[1]) / precision,
    dx = (b[0] - a[0]) / precision;
  if (Math.abs(dy) < 1e-12)
    return (
      2 *
      Math.PI *
      6378137 *
      Math.hypot(dx, dy) *
      Math.cos(latitude((a[1] + b[1]) / (2 * precision)))
    );
  return (
    6378137 *
    Math.abs(latitude(b[1] / precision) - latitude(a[1] / precision)) *
    Math.hypot(1, dx / dy)
  );
};

/** Clips buffered lines once and derives both label vertices and dash offsets from the same traversal.
 * @param tiles Decoded inputs in arbitrary arrival order. @param fields Attributes identifying a chain.
 * @returns New drawing parts and geographic lines retaining the source identities. */
export const connectMvtLines = (
  tiles: ReadonlyMap<string, VectorData>,
  fields: readonly string[]
) => {
  // A different tile completion order must not reverse a connected boundary's dash pattern.
  const ordered = new Map(
    [...tiles].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
  const lines = joinedMvtLines(ordered, (f, _, zoom) => {
    return JSON.stringify([
      zoom,
      ...fields.map((field) => {
        const value = Object.hasOwn(f.properties, field)
          ? f.properties[field]
          : null;
        return typeof value === 'bigint' ? ['integer', String(value)] : value;
      }),
    ]);
  });
  const joined: MvtJoinedLine[] = [];
  const parts = new Map<
    string,
    { paths: VectorPath[]; coords: number[]; flags: number[] }
  >();
  for (const key of ordered.keys())
    parts.set(key, { paths: [], coords: [], flags: [] });
  for (const { pieces } of lines) {
    const vertices = pieces.flatMap((piece, i) =>
      piece.points
        .slice(i ? 1 : 0)
        .map((point) => Object.freeze(mvtLngLat(point)))
    );
    joined.push(
      Object.freeze({
        featureIds: Object.freeze(pieces.map((piece) => piece.feature.id)),
        vertices: Object.freeze(vertices),
      })
    );
    let offset = 0;
    for (const [index, piece] of pieces.entries()) {
      const { tile } = piece,
        part = parts.get(tile)!,
        space = ordered.get(tile)!.space!;
      const precision = 2 ** space.z * space.extent;
      const points = piece.points.map(
        ([x, y]) => [x * precision, y * precision] as const
      );
      // Cancel projection round-off on integer vertices, preserving genuine tile cuts.
      const local = (n: number) =>
        Math.abs(n - Math.round(n)) < Number.EPSILON * precision * 2
          ? Math.round(n)
          : n;
      part.paths.push({
        ...piece.path,
        start: part.flags.length,
        count: points.length,
        distanceOffsetMeters: offset,
      });
      for (const [i, p] of points.entries()) {
        part.coords.push(
          local(p[0] - space.x * space.extent),
          local(p[1] - space.y * space.extent),
          NaN
        );
        // Suppress endpoint caps where the next tile continues the same line.
        part.flags.push(
          1 |
            (index > 0 && i === 0 ? 2 : 0) |
            (index + 1 < pieces.length && i === points.length - 2 ? 4 : 0)
        );
        if (i) offset += lengthMetres(points[i - 1], p, precision);
      }
    }
  }
  return {
    lines: Object.freeze(joined),
    parts: new Map<string, VectorData>(
      [...ordered].map(([key, data]) => {
        const part = parts.get(key)!;
        return [
          key,
          {
            ...data,
            paths: part.paths,
            coordinates: Float64Array.from(part.coords),
            edgeFlags: Uint8Array.from(part.flags),
          },
        ];
      })
    ),
  };
};
