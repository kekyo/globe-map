// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointAttribute, PointId, PointSnapshotInput } from './types.ts';
import {
  maximumVectorFeatures,
  maximumVectorVertices,
} from './vector-features.ts';
import type { VectorData, VectorFeature, VectorPath } from './vector-types.ts';

/** A detached, static vector revision with its companion icon points. */
export interface GeoJsonConversion {
  /** Original features, path addresses and packed geographic coordinates. */
  readonly data: VectorData;
  /** Points in document order. Each feature lists its own point IDs in this order. */
  readonly points: readonly PointSnapshotInput[];
  /** Source address for each entry of points, at the same index. */
  readonly pointComponents: readonly {
    /** Index in data.features. */
    readonly feature: number;
    /** Zero-based indices in nested GeometryCollections and MultiPoints. */
    readonly component: readonly number[];
  }[];
  /** Count of null or empty geometries and empty multipart members. */
  readonly ignored: number;
}

const object = (input: unknown): Record<string, unknown> => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('Expected a GeoJSON object.');
  return input as Record<string, unknown>;
};
const array = (input: unknown): unknown[] => {
  if (!Array.isArray(input)) throw new TypeError('Expected a GeoJSON array.');
  return input;
};
const position = (input: unknown) => {
  const value = array(input);
  if (
    (value.length !== 2 && value.length !== 3) ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1]) ||
    Math.abs(value[1] as number) > 90 ||
    (value.length === 3 && !Number.isFinite(value[2]))
  )
    throw new RangeError('Invalid GeoJSON position.');
  return value as [number, number, number?];
};
const scalar = (value: unknown): value is PointAttribute =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  Number.isFinite(value);

/** Converts a parsed GeoJSON object before any map or dataset is needed.
 * @param input Geometry, Feature or FeatureCollection. Leave the input unchanged until completion.
 * @param signal Optional cancellation signal, also checked inside long paths.
 * @returns Pass data and points together to VectorSource.replaceGeometry to publish atomically.
 * @throws TypeError or RangeError on malformed geometry, invalid positions or duplicate IDs.
 * @remarks Coordinates are longitude and latitude in degrees and optional height in metres.
 * Two-dimensional points follow the terrain. Numeric and string IDs are distinct.
 * Full properties stay with the feature. Scalar properties are also copied to points.
 * Final topology and memory checks take place when submitting to the source. */
export const convertGeoJson = async (
  input: unknown,
  signal?: AbortSignal
): Promise<GeoJsonConversion> => {
  signal?.throwIfAborted();
  const root = object(input);
  const rows =
    root.type === 'FeatureCollection'
      ? array(root.features)
      : [root.type === 'Feature' ? root : { type: 'Feature', geometry: root }];
  if (rows.length > maximumVectorFeatures)
    throw new RangeError('Too many GeoJSON features.');

  // Budget both document structure and coordinates, including a single large ring.
  let work = 0;
  const pause = async () => {
    await new Promise<void>((resume) => setTimeout(resume, 0));
    signal?.throwIfAborted();
  };
  const ids = new Set<PointId>();
  for (const input of rows) {
    if (++work % 4096 === 0) await pause();
    const row = object(input);
    if (row.type !== 'Feature')
      throw new TypeError('Expected a GeoJSON Feature.');
    if (!Object.hasOwn(row, 'id')) continue;
    const { id } = row;
    if (
      (typeof id !== 'string' &&
        !(typeof id === 'number' && Number.isFinite(id))) ||
      ids.has(id)
    )
      throw new RangeError('Invalid or duplicate GeoJSON feature ID.');
    ids.add(id);
  }
  let suffix = 0;
  const unique = (base: string) => {
    let id = base;
    while (ids.has(id)) id = base + '#' + ++suffix;
    ids.add(id);
    return id;
  };

  const features: VectorFeature[] = [],
    paths: VectorPath[] = [];
  const coordinates: number[] = [],
    points: PointSnapshotInput[] = [];
  const pointComponents: GeoJsonConversion['pointComponents'][number][] = [];
  let ignored = 0;
  for (const [feature, input] of rows.entries()) {
    if (++work % 4096 === 0) await pause();
    const row = object(input);
    const id = Object.hasOwn(row, 'id')
      ? (row.id as PointId)
      : unique('geojson:' + feature);
    const properties =
      row.properties == null ? {} : structuredClone(object(row.properties));
    const pointIds: PointId[] = [];
    let attributes: Record<string, PointAttribute> | undefined;
    if (row.geometry === null) {
      features.push({ id, properties });
      ignored++;
      continue;
    }

    // One cursor per open collection keeps traversal iterative. Only published
    // members need a copy of the nested address, even for large collections.
    const stack: { items: unknown[]; next: number }[] = [
      { items: [row.geometry], next: 0 },
    ];
    const address: number[] = [];
    const active = new Set<unknown[]>();
    while (stack.length) {
      if (++work % 4096 === 0) await pause();
      const cursor = stack[stack.length - 1];
      if (cursor.next === cursor.items.length) {
        active.delete(cursor.items);
        stack.pop();
        address.pop();
        continue;
      }
      if (stack.length > 1) address[stack.length - 2] = cursor.next;
      const item = object(cursor.items[cursor.next++]);
      const { type } = item;
      if (type === 'GeometryCollection') {
        const children = array(item.geometries);
        if (active.has(children))
          throw new TypeError('Cyclic GeometryCollection.');
        if (!children.length) ignored++;
        else {
          active.add(children);
          stack.push({ items: children, next: 0 });
        }
        continue;
      }
      const point = type === 'Point' || type === 'MultiPoint';
      const polygon = type === 'Polygon' || type === 'MultiPolygon';
      if (
        !point &&
        !polygon &&
        type !== 'LineString' &&
        type !== 'MultiLineString'
      )
        throw new TypeError('Unsupported GeoJSON geometry.');
      const values = array(item.coordinates);
      if (!values.length) {
        ignored++;
        continue;
      }
      const multi =
        type === 'MultiPoint' ||
        type === 'MultiLineString' ||
        type === 'MultiPolygon';
      for (const [index, member] of (multi ? values : [values]).entries()) {
        if (++work % 4096 === 0) await pause();
        const part = array(member);
        if (!part.length) {
          ignored++;
          continue;
        }
        const component = multi ? [...address, index] : [...address];
        if (point) {
          if (points.length >= 100_000)
            throw new RangeError('Too many GeoJSON points.');
          const [lng, lat, z] = position(part);
          const key = !component.length
            ? id
            : unique('geojson:' + JSON.stringify([id, pointIds.length]));
          attributes ??= Object.fromEntries(
            Object.entries(properties).filter(
              (pair): pair is [string, PointAttribute] => scalar(pair[1])
            )
          );
          points.push({
            id: key,
            lng,
            lat,
            z: z ?? 0,
            attributes,
            ...(z === undefined && {
              placement: { mode: 'clamp-to-terrain', heightPresent: false },
            }),
          });
          pointIds.push(key);
          pointComponents.push({ feature, component });
          continue;
        }
        for (const [ring, line] of (polygon ? part : [part]).entries()) {
          const positions = array(line);
          if (positions.length < (polygon ? 4 : 2))
            throw new RangeError('Too few GeoJSON positions.');
          const start = coordinates.length / 3;
          if (start + positions.length > maximumVectorVertices)
            throw new RangeError('Too many GeoJSON vertices.');
          for (const vertex of positions) {
            if (++work % 4096 === 0) await pause();
            const [lng, lat, z] = position(vertex);
            coordinates.push(lng, lat, z ?? NaN);
          }
          if (polygon) {
            const first = start * 3,
              last = coordinates.length - 3;
            if (
              coordinates[first] !== coordinates[last] ||
              coordinates[first + 1] !== coordinates[last + 1] ||
              !Object.is(coordinates[first + 2], coordinates[last + 2])
            )
              throw new RangeError('A GeoJSON polygon ring must be closed.');
          }
          paths.push({
            feature,
            component,
            kind: polygon ? (ring ? 'hole' : 'outer') : 'line',
            start,
            count: positions.length,
          });
        }
      }
    }
    features.push({ id, properties, ...(pointIds.length && { pointIds }) });
  }
  signal?.throwIfAborted();
  return {
    data: { features, paths, coordinates: new Float64Array(coordinates) },
    points,
    pointComponents,
    ignored,
  };
};
