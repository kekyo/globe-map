// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createGlobeData } from '../src/index.ts';

it('registers independent immutable geographic label paths before creating a view', async () => {
  const data = await createGlobeData();
  try {
    const vertices = [
      { lng: 181, lat: 25 },
      { lng: 183, lat: 26 },
    ];
    const path = data.createLineLabelPath(vertices);
    vertices[0].lat = 1;
    expect(path.at(0)).toEqual({ lng: -179, lat: 25 });
    expect(path.at(-1)).toEqual({ lng: -177, lat: 26 });
    expect(path.at(2)).toBeUndefined();
    expect(() =>
      data.createLineLabelPath([
        { lng: 0, lat: 91 },
        { lng: 0, lat: 0 },
      ])
    ).toThrow();
    path.release();
    expect(() => path.at(0)).toThrow();
  } finally {
    data.release();
  }
});

it('registers, updates and releases geographic data without a canvas', async () => {
  const data = await createGlobeData();
  const registrations: string[][] = [];
  data.on('sourceschange', () =>
    registrations.push(data.getSources().map((source) => source.id))
  );
  try {
    const roads = data.addSource({ type: 'vector', id: 'roads' });
    roads.replaceGeometry({
      features: [{ id: 1, properties: { name: 'Main Street' } }],
      paths: [{ feature: 0, kind: 'line', start: 0, count: 2 }],
      coordinates: new Float64Array([10, 20, 0, 11, 21, 0]),
    });
    expect(data.getSource('roads')).toBe(roads);
    expect(roads.getFeatureProperties(1)).toEqual({ name: 'Main Street' });
    expect(() => data.addSource({ type: 'points', id: 'roads' })).toThrow();
    expect(data.removeSource('roads')).toBe(true);
    expect(registrations).toEqual([['roads'], []]);
    expect(() => roads.getFeature(1)).toThrow();
  } finally {
    data.release();
  }
});
