// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  convertGeoJson,
  createGlobeData,
  type VectorFeatureInput,
} from '../src/index.ts';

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

it.each(['scalar', 'simd'] as const)(
  'converts a GeoJSON collection before opening the %s dataset and keeps every member address',
  async (wasm) => {
    const properties = { name: 'station', nested: { platform: [1, 2] } };
    const { data, points, pointComponents, ignored } = await convertGeoJson({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: null },
        {
          type: 'Feature',
          id: 7,
          properties,
          geometry: {
            type: 'GeometryCollection',
            geometries: [
              {
                type: 'MultiPoint',
                coordinates: [
                  [1, 1],
                  [2, 2, 0],
                ],
              },
              {
                type: 'GeometryCollection',
                geometries: [
                  {
                    type: 'MultiLineString',
                    coordinates: [
                      [
                        [170, 0],
                        [-178, 4, 0],
                      ],
                      [
                        [0, 1],
                        [1, 1],
                      ],
                    ],
                  },
                  {
                    type: 'MultiPolygon',
                    coordinates: [
                      [
                        [
                          [0, 0],
                          [4, 0],
                          [4, 4],
                          [0, 4],
                          [0, 0],
                        ],
                        [
                          [1, 1],
                          [1, 2],
                          [2, 2],
                          [2, 1],
                          [1, 1],
                        ],
                      ],
                      [
                        [
                          [6, 0],
                          [8, 0],
                          [8, 2],
                          [6, 0],
                        ],
                      ],
                    ],
                  },
                ],
              },
              { type: 'Point', coordinates: [] },
            ],
          },
        },
        {
          type: 'Feature',
          id: '7',
          properties: null,
          geometry: { type: 'Point', coordinates: [0, 0, 3] },
        },
        {
          type: 'Feature',
          id: 'geojson:0',
          geometry: { type: 'GeometryCollection', geometries: [] },
        },
        {
          type: 'Feature',
          id: 'geojson:[7,0]',
          geometry: { type: 'MultiLineString', coordinates: [] },
        },
      ],
    });
    properties.nested.platform[0] = 99;
    expect(ignored).toBe(4);
    expect(data.features[0].id).not.toBe('geojson:0');
    expect(points[0].id).not.toBe('geojson:[7,0]');
    expect(points).toMatchObject([
      {
        lng: 1,
        lat: 1,
        z: 0,
        placement: { mode: 'clamp-to-terrain', heightPresent: false },
        attributes: { name: 'station' },
      },
      { lng: 2, lat: 2, z: 0 },
      { id: '7', lng: 0, lat: 0, z: 3 },
    ]);
    expect(pointComponents).toEqual([
      { feature: 1, component: [0, 0] },
      { feature: 1, component: [0, 1] },
      { feature: 2, component: [] },
    ]);
    expect([...data.coordinates.slice(0, 6)]).toEqual([
      170,
      0,
      NaN,
      -178,
      4,
      0,
    ]);
    using globe = await createGlobeData({ wasm });
    using source = globe.addSource({ id: 'district', type: 'vector' });
    source.replaceGeometry(data, points);
    expect(source.getFeature(7)).toMatchObject({
      pointIds: [points[0].id, points[1].id],
      properties: { name: 'station', nested: { platform: [1, 2] } },
      paths: [
        { kind: 'line', component: [1, 0, 0] },
        { kind: 'line', component: [1, 0, 1] },
        { kind: 'outer', component: [1, 1, 0] },
        { kind: 'hole', component: [1, 1, 0] },
        { kind: 'outer', component: [1, 1, 1] },
      ],
    });
    expect(source.getFeature('7')).toMatchObject({
      properties: {},
      pointIds: ['7'],
      paths: [],
    });
    expect(source.getPoint('7')).toMatchObject({ lng: 0, lat: 0, z: 3 });
  }
);

it('preserves the displayed GeoJSON paths and points after cancellation, bad coordinates or duplicate IDs', async () => {
  using globe = await createGlobeData();
  using source = globe.addSource({ id: 'district', type: 'vector' });
  const apply = async (value: unknown, signal: AbortSignal | undefined) => {
    const { data, points } = await convertGeoJson(value, signal);
    source.replaceGeometry(data, points);
  };
  const point = { type: 'Point', coordinates: [10, 20] };
  await apply(
    {
      type: 'Feature',
      id: 1,
      geometry: {
        type: 'GeometryCollection',
        geometries: [
          point,
          {
            type: 'LineString',
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
      },
    },
    undefined
  );
  const original = source.getFeature(1);
  const id = original!.pointIds![0];
  for (const bad of [
    { type: 'Point', coordinates: [20, 91] },
    { type: 'Point', coordinates: [1, 0, NaN] },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1, '2'],
      ],
    },
    {
      type: 'Polygon',
      coordinates: [
        [
          [1, 1],
          [2, 1],
          [2, 2],
          [1, 2],
        ],
      ],
    },
    { type: 'FeatureCollection', features: [point] },
    {
      type: 'FeatureCollection',
      features: Array(2).fill({ type: 'Feature', id: 'stop', geometry: point }),
    },
  ])
    await expect(apply(bad, undefined)).rejects.toThrow();
  const controller = new AbortController();
  const conversion = apply(
    {
      type: 'LineString',
      coordinates: Array.from({ length: 100_000 }, (_, i) => [i / 1000, 0]),
    },
    controller.signal
  );
  setTimeout(() => controller.abort(), 0);
  await expect(conversion).rejects.toMatchObject({ name: 'AbortError' });
  await expect(convertGeoJson(point, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(source.getGeometryState().revision).toBe(1);
  expect(source.getFeature(1)).toEqual(original);
  expect(source.getPoint(id)).toMatchObject({ lng: 10, lat: 20 });
  expect((await convertGeoJson(point)).points).toMatchObject([
    { lng: 10, lat: 20 },
  ]);
});
