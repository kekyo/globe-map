// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';

it.each(['scalar', 'simd'] as const)(
  'evaluates and retargets an extrusion height scale on the shared %s clock',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ type: 'vector', id: 'footprints' });
      const layer = engine.addLayer({
        id: 'towers',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top' },
      });
      expect(layer.getState().extrusionScale).toBe(1);
      layer.setExtrusionScale(
        { value: 0, interpolation: { mode: 'feedback', durationMs: 1000 } },
        100
      );
      expect(layer.getInterpolationState(600).extrusionScale?.current).toBe(
        0.5
      );
      expect(layer.getState().extrusionScale).toBe(1);
      engine.advance(600);
      expect(layer.getState().extrusionScale).toBe(0.5);
      layer.setExtrusionScale(1, 600);
      expect(layer.getInterpolationState(1100).extrusionScale?.current).toBe(
        0.75
      );
      engine.advance(1600);
      expect(layer.getState().extrusionScale).toBe(1);
      expect(engine.moving()).toBe(false);
      expect(() => layer.setExtrusionScale(-1, 1700)).toThrow();
      expect(layer.getInterpolationState().extrusionScale?.target).toBe(1);
      const flat = engine.addLayer({ id: 'park', type: 'fill', source });
      expect(flat.getState().extrusionScale).toBeUndefined();
      expect(() => flat.setExtrusionScale(0, 1800)).toThrow();
      const doubled = engine.addLayer({
        id: 'double',
        type: 'fill',
        source,
        extrusion: { heightProperty: 'top', scale: 2 },
      });
      expect(doubled.getState().extrusionScale).toBe(2);
      doubled.setExtrusionScale(
        { value: 3, interpolation: { mode: 'feedforward', durationMs: 1000 } },
        2000
      );
      expect(doubled.getInterpolationState(2500).extrusionScale).toMatchObject({
        current: 3,
        target: 3,
        resolvedTarget: 4,
      });
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares a resident line between displays and rejects incomplete replacements (%s)',
  async (variant) => {
    const core = await createCore(variant);
    const engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ type: 'vector', id: 'roads' });
      const coordinates = new Float64Array([179, 1, NaN, -179, 2, 0]);
      const shape = {
        features: [{ id: 17, properties: { name: 'crossing' } }],
        paths: [{ feature: 0, kind: 'line' as const, start: 0, count: 2 }],
        coordinates,
      };
      source.replaceGeometry(shape);
      const a = engine.addLayer({ type: 'line', id: 'first', source });
      const b = engine.addLayer({ type: 'line', id: 'second', source });
      coordinates.fill(0);
      expect(source.getFeature(17)).toMatchObject({
        id: 17,
        properties: { name: 'crossing' },
        paths: [
          {
            kind: 'line',
            coordinates: [
              [179, 1],
              [-179, 2, 0],
            ],
          },
        ],
      });
      expect(source.getFeature('17')).toBeUndefined();
      expect(() =>
        source.replaceGeometry({
          ...shape,
          coordinates: new Float64Array([1, 100, 0, 2, 2, 0]),
        })
      ).toThrow();
      expect(source.getGeometryState()).toMatchObject({
        featureCount: 1,
        vertexCount: 2,
      });
      expect(a.source).toBe(b.source);
      expect(() => source.release()).toThrow();
      a.release();
      b.release();
      source.release();
      expect(() => source.getFeature(17)).toThrow();
    } finally {
      engine.dispose();
    }
  }
);

it('publishes geometry-only changes and supports bounded discovery of typed IDs for detail lookup', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({ type: 'vector', id: 'owners' });
    let seen = 0;
    source.observeState().subscribe(() => {
      seen++;
    });
    const features = [
      { id: 9, properties: {} },
      { id: '9', properties: {} },
      { id: 9007199254740993n, properties: { n: 9007199254740993n } },
    ];
    source.replaceGeometry({
      features,
      paths: [],
      coordinates: new Float64Array(),
    });
    expect(seen).toBe(1);
    expect(source.getFeatureIds(1, 2)).toEqual(['9', 9007199254740993n]);
    expect(source.getFeature(9007199254740993n)?.properties.n).toBe(
      9007199254740993n
    );
    expect(() => source.getFeatureIds(0, 1001)).toThrow();
  } finally {
    engine.dispose();
  }
});

it('publishes a paint update with the same layer observer used for visibility and placement', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({ type: 'vector', id: 'route' });
    const layer = engine.addLayer({ type: 'line', source, id: 'stroke' });
    let calls = 0;
    layer.observeState().subscribe(() => {
      calls++;
    });
    layer.setPaint({ width: 7 });
    expect(calls).toBe(1);
    expect(layer.getState()).toMatchObject({ paint: { width: 7 } });
    layer.setPaint({ width: 7 });
    expect(calls).toBe(1);
  } finally {
    engine.dispose();
  }
});
