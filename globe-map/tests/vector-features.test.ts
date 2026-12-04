// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createGlobeData, type VectorFeatureInput } from '../src/index.ts';

it('replaces geographic features with their own lines, polygon rings and attributes', async () => {
  const data = await createGlobeData();
  try {
    const source = data.addSource({ type: 'vector', id: 'district' });
    const outer = [
      { lng: 1, lat: 2 },
      { lng: 9, lat: 2 },
      { lng: 9, lat: 8 },
      { lng: 1, lat: 8 },
    ];
    const hole = [
      { lng: 2, lat: 3 },
      { lng: 3, lat: 3 },
      { lng: 2, lat: 4 },
      { lng: 2, lat: 3 },
    ];
    const properties = { height: 120 };
    const road = {
      type: 'line' as const,
      vertices: [
        { lng: 179, lat: 6, z: 0 },
        { lng: 181, lat: 7, z: -3 },
      ],
    };
    source.replaceFeatures([
      {
        id: 7n,
        properties,
        geometry: [{ type: 'polygon', outer, holes: [hole] }, road],
      },
      { id: '7', geometry: road },
      { id: 7, geometry: [] },
    ]);
    outer[0].lat = 50;
    properties.height = 30;
    expect(source.getFeatureIds(0, 3)).toEqual([7n, '7', 7]);
    expect(source.getGeometryState()).toEqual({
      revision: 1,
      featureCount: 3,
      pathCount: 4,
      vertexCount: 13,
    });
    expect(source.getFeature(7n)).toMatchObject({
      properties: { height: 120 },
      paths: [
        {
          kind: 'outer',
          coordinates: [
            [1, 2],
            [9, 2],
            [9, 8],
            [1, 8],
            [1, 2],
          ],
        },
        {
          kind: 'hole',
          coordinates: [
            [2, 3],
            [3, 3],
            [2, 4],
            [2, 3],
          ],
        },
        {
          kind: 'line',
          coordinates: [
            [179, 6, 0],
            [181, 7, -3],
          ],
        },
      ],
    });
    expect(source.getFeature(7)).toEqual({ id: 7, properties: {}, paths: [] });
    source.replaceFeatures([]);
    expect(source.getGeometryState()).toEqual({
      revision: 2,
      featureCount: 0,
      pathCount: 0,
      vertexCount: 0,
    });
  } finally {
    data.release();
  }
});

it('publishes geographic features and companion points together and preserves both on failure', async () => {
  const data = await createGlobeData();
  try {
    const source = data.addSource({ type: 'vector', id: 'stops' });
    const feature = { id: 'stop', pointIds: [1], geometry: [] };
    const point = { id: 1, lng: 20, lat: 30, z: 0 };
    const revisions: (number | undefined)[][] = [];
    source.observeState().subscribe(() => {
      const state = source.getState();
      revisions.push([state.geometryRevision, state.dataCount]);
    });
    source.replaceFeatures([feature], [point]);
    expect(source.getFeature('stop')?.pointIds).toEqual([1]);
    expect(() => source.replaceFeatures([], [point, point])).toThrow();
    expect(() => source.replaceFeatures([feature, feature], [])).toThrow();
    for (const vertex of [
      { lng: 1, lat: 91 },
      { lng: Infinity, lat: 0 },
      { lng: 1, lat: 0, z: NaN },
      { lng: '2' as unknown as number, lat: 0 },
    ]) {
      expect(() =>
        source.replaceFeatures(
          [
            {
              id: 'bad',
              geometry: { type: 'line', vertices: [point, vertex] },
            },
          ],
          []
        )
      ).toThrow();
    }
    expect(revisions).toEqual([[1, 1]]);
    expect(source.getFeatureIds(0, 10)).toEqual(['stop']);
    expect(source.getPoint(1)).toEqual(point);
    source.replaceFeatures([]);
    expect(source.getPoint(1)).toEqual(point);
    source.replaceFeatures([], []);
    expect(revisions).toEqual([
      [1, 1],
      [2, 1],
      [3, 0],
    ]);
  } finally {
    data.release();
  }
});

it('mixes geographic and packed parts, reuses unchanged parts and rejects conflicting IDs', async () => {
  const data = await createGlobeData();
  try {
    const source = data.addSource({ type: 'vector', id: 'districts' });
    const vertices = [
      { lng: 1, lat: 2 },
      { lng: 3, lat: 4 },
    ];
    const features: VectorFeatureInput[] = [
      { id: 'road', geometry: { type: 'line', vertices } },
    ];
    const roads = { group: 'roads', features };
    const other = {
      group: 'parks',
      data: {
        features: [{ id: 'park', properties: {} }],
        paths: [],
        coordinates: new Float64Array(),
      },
    };
    source.replaceGeometryParts([roads, other]);
    vertices[0].lat = 5;
    source.replaceGeometryParts([other, roads]);
    expect(source.getFeatureIds(0, 2)).toEqual(['park', 'road']);
    expect(source.getFeature('road')?.paths[0].coordinates[0]).toEqual([1, 2]);
    expect(() => source.replaceGeometryParts([roads, { ...roads }])).toThrow();
    expect(source.getGeometryState().revision).toBe(2);
    source.replaceGeometryParts([{ ...roads }]);
    expect(source.getFeature('road')?.paths[0].coordinates[0]).toEqual([1, 5]);
    expect(source.getFeature('park')).toBeUndefined();
  } finally {
    data.release();
  }
});
