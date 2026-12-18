// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtTileData } from './mvt-decoding.ts';
import type { VectorPath } from './vector-types.ts';

type Properties = Readonly<Record<string, unknown>>;
type Kind = 'point' | 'line' | 'polygon';
type Evaluate = (fields: Properties, geometry: Kind, zoom: number) => unknown;
type Predicate = (fields: Properties, geometry: Kind, zoom: number) => boolean;
const scalar = (v: unknown) =>
  v === null ||
  typeof v === 'string' ||
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v));
const invalid = (): never => {
  throw new TypeError('Invalid MVT feature expression.');
};

/** Compiles a detached, JSON-only predicate, rejecting invalid operators and arity before publication.
 * @param expression Boolean expression. @returns Test for one decoded feature at the display zoom. */
export const compileMvtFilter = (expression: unknown): Predicate => {
  let remaining = 4096;
  const parse = (node: unknown, depth: number, boolean = false): Evaluate => {
    if (depth > 32 || --remaining < 0) return invalid();
    if (scalar(node) && (!boolean || typeof node === 'boolean'))
      return () => node;
    if (!Array.isArray(node)) return invalid();
    const [op, ...args] = node;
    const arg = (i: number, truth = false) => parse(args[i], depth + 1, truth);
    if (!boolean) {
      if (
        op === 'get' &&
        args.length === 1 &&
        typeof args[0] === 'string' &&
        args[0]
      ) {
        const name = args[0];
        return (p) => (Object.hasOwn(p, name) ? p[name] : null);
      }
      if (op === 'geometry-type' && !args.length) return (_, kind) => kind;
      if (op === 'zoom' && !args.length) return (_, __, zoom) => zoom;
      if (op === 'literal' && args.length === 1 && scalar(args[0]))
        return () => args[0];
      if (op === 'coalesce' && args.length > 1) {
        const parts = args.map((_, i) => arg(i));
        return (p, k, z) => {
          for (const part of parts) {
            const v = part(p, k, z);
            if (v != null) return v;
          }
          return null;
        };
      }
    }
    if (op === '!' && args.length === 1) {
      const test = arg(0, true);
      return (p, k, z) => !test(p, k, z);
    }
    if ((op === 'all' || op === 'any') && args.length) {
      const parts = args.map((_, i) => arg(i, true));
      return op === 'all'
        ? (p, k, z) => parts.every((fn) => fn(p, k, z))
        : (p, k, z) => parts.some((fn) => fn(p, k, z));
    }
    if (args.length !== 2) return invalid();
    const left = arg(0);
    if (op === 'in') {
      const list = args[1];
      if (
        !Array.isArray(list) ||
        list.length !== 2 ||
        list[0] !== 'literal' ||
        !Array.isArray(list[1]) ||
        !list[1].every(scalar)
      )
        return invalid();
      const values = new Set<unknown>(list[1]);
      return (p, k, z) => values.has(left(p, k, z));
    }
    const right = arg(1);
    if (op === '==' || op === '!=')
      return (p, k, z) => (left(p, k, z) === right(p, k, z)) === (op === '==');
    if (!['>', '>=', '<', '<='].includes(op)) return invalid();
    for (const value of args)
      if (
        !Array.isArray(value) &&
        typeof value !== 'number' &&
        typeof value !== 'string'
      )
        return invalid();
    return (p, k, z) => {
      const a = left(p, k, z),
        b = right(p, k, z);
      if (!(
        (typeof a === 'number' && typeof b === 'number') ||
        (typeof a === 'string' && typeof b === 'string')
      ))
        return false;
      return op === '>'
        ? a > b
        : op === '>='
          ? a >= b
          : op === '<'
            ? a < b
            : a <= b;
    };
  };
  const fn = parse(expression, 0, true);
  return (p, k, z) => fn(p, k, z) === true;
};

/** Evaluates linear width stops, clamping outside the first and last zoom.
 * @param input Serializable interpolation. @param max Upper width limit. @returns Width at a display zoom. */
export const mvtWidth = (input: readonly unknown[], max: number) => {
  const [op, method, kind, ...parts] = input;
  if (
    op !== 'interpolate' ||
    !Array.isArray(method) ||
    method.length !== 1 ||
    method[0] !== 'linear' ||
    !Array.isArray(kind) ||
    kind.length !== 1 ||
    kind[0] !== 'zoom' ||
    parts.length < 4 ||
    parts.length % 2 ||
    !parts.every(Number.isFinite)
  )
    return invalid();
  const stops = parts as number[];
  for (let i = 0; i < stops.length; i += 2)
    if (
      stops[i + 1] <= 0 ||
      stops[i + 1] > max ||
      (i && stops[i] <= stops[i - 2])
    )
      return invalid();
  return (zoom: number) => {
    if (zoom <= stops[0]) return stops[1];
    for (let i = 2; i < stops.length; i += 2)
      if (zoom <= stops[i])
        return (
          stops[i - 1] +
          ((stops[i + 1] - stops[i - 1]) * (zoom - stops[i - 2])) /
            (stops[i] - stops[i - 2])
        );
    return stops[stops.length - 1];
  };
};

/** Selects complete features without mutating the shared tile.
 * @param tile Resident decoded layer. @param test Display predicate. @param zoom Display zoom.
 * @returns Dense paths, points and feature indices for a single display. */
export const filterMvtTile = (
  tile: MvtTileData,
  test: Predicate,
  zoom: number
): MvtTileData => {
  const { data, group } = tile.part;
  const { features: original, paths: input, coordinates } = data;
  const kinds = new Map(
    input.map((p) => [
      p.feature,
      p.kind === 'line' ? ('line' as const) : ('polygon' as const),
    ])
  );
  const remap = new Map<number, number>();
  const features = original.filter((f, i) => {
    if (!test(f.properties, kinds.get(i) ?? 'point', zoom)) return false;
    remap.set(i, remap.size);
    return true;
  });
  if (features.length === original.length) return tile;
  const ids = new Set(features.flatMap((f) => f.pointIds ?? []));
  const paths: VectorPath[] = [];
  let count = 0;
  for (const path of input) {
    const feature = remap.get(path.feature);
    if (feature !== undefined) {
      paths.push({ ...path, feature, start: count });
      count += path.count;
    }
  }
  const xy = new Float64Array(count * 3);
  const flags = data.edgeFlags && new Uint8Array(count);
  let dest = 0;
  for (const path of input)
    if (remap.has(path.feature)) {
      const end = path.start + path.count;
      xy.set(coordinates.subarray(path.start * 3, end * 3), dest * 3);
      if (flags) flags.set(data.edgeFlags!.subarray(path.start, end), dest);
      dest += path.count;
    }
  const packed: number[] = [],
    p = tile.tilePoints;
  for (let i = 0; i < p.length; i += 3) {
    const index = remap.get(p[i]);
    if (index !== undefined) packed.push(index, p[i + 1], p[i + 2]);
  }
  return {
    part: {
      group,
      data: { ...data, features, paths, coordinates: xy, edgeFlags: flags },
    },
    featureCount: features.length,
    points: tile.points.filter((p) => ids.has(p.id)),
    tilePoints: Float64Array.from(packed),
    originalIds: tile.originalIds,
  };
};
