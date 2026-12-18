// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { geometryLimit } from './core.ts';
import type {
  VectorData,
  VectorFeature,
  VectorFeatureGeometry,
  VectorFeatureInput,
  VectorPath,
  VectorPosition,
} from './vector-types.ts';

/** Maximum feature table size accepted in a single vector part. */
export const maximumVectorFeatures = 100_000;
/** Maximum number of path vertices in a single vector part, including closures. */
export const maximumVectorVertices = 250_000;

/** Packs named geographic shapes for the vector store's normal admission checks.
 * @param input Complete ordered features of one part.
 * @returns The corresponding feature table, path ranges and packed coordinates. */
export const packVectorFeatures = (
  input: readonly VectorFeatureInput[]
): VectorData => {
  if (!Array.isArray(input) || input.length > maximumVectorFeatures)
    throw new RangeError('Invalid vector feature list.');
  const features: VectorFeature[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  const appendPath = (
    kind: VectorPath['kind'],
    vertices: readonly VectorPosition[]
  ) => {
    if (!Array.isArray(vertices) || vertices.length < (kind === 'line' ? 2 : 3))
      throw new RangeError('Too few vertices in vector path.');
    const start = coordinates.length / 3;
    // Bound temporary packing storage by the native per-part vertex limit.
    if (start + vertices.length > maximumVectorVertices)
      throw new RangeError('Vector vertex budget exceeded.', {
        cause: geometryLimit,
      });
    for (const { lng, lat, z } of vertices) {
      if (
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        (z !== undefined && !Number.isFinite(z))
      )
        throw new RangeError(
          'Vector positions require finite geographic coordinates.'
        );
      coordinates.push(lng, lat, z ?? NaN);
    }
    const first = start * 3;
    const last = coordinates.length - 3;
    if (
      kind !== 'line' &&
      (coordinates[first] !== coordinates[last] ||
        coordinates[first + 1] !== coordinates[last + 1])
    ) {
      coordinates.push(
        coordinates[first],
        coordinates[first + 1],
        coordinates[first + 2]
      );
    }
    paths.push({
      feature: features.length,
      kind,
      start,
      count: coordinates.length / 3 - start,
    });
  };
  for (const { id, properties = {}, pointIds, geometry } of input) {
    const shapes: readonly VectorFeatureGeometry[] = Array.isArray(geometry)
      ? geometry
      : [geometry];
    for (const shape of shapes) {
      if (shape.type === 'line') appendPath('line', shape.vertices);
      else if (shape.type === 'polygon') {
        const { outer, holes = [] } = shape;
        if (!Array.isArray(holes))
          throw new RangeError('Expected an array of polygon holes.');
        appendPath('outer', outer);
        for (const hole of holes) appendPath('hole', hole);
      } else throw new RangeError('Unknown vector geometry type.');
    }
    features.push({ id, properties, pointIds });
  }
  return { features, paths, coordinates: Float64Array.from(coordinates) };
};
