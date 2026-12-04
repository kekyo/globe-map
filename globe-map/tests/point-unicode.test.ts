// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';

const gl = { isContextLost: () => true } as WebGL2RenderingContext;
const id = '\ufeffpoint',
  segment = '\ufeffsegment';
const point = {
  id,
  lng: 1,
  lat: 2,
  z: 3,
  attributes: { ['\ufeffkey']: '\ufeffvalue' },
};

it.each(['scalar', 'simd'] as const)(
  'preserves leading U+FEFF in %s source IDs and direct point values',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({ id: '\ufeffsource', type: 'points' });
      source.add([point]);
      expect(source.getPoint(id)).toEqual({ id, lng: 1, lat: 2, z: 3 });
      expect(source.getPointState(id)?.attributes).toEqual(point.attributes);
      expect(source.getPoint('point')).toBeUndefined();
      expect(() => source.add([{ ...point, id: '\ud800' }])).toThrow(
        /Unicode/i
      );
      source.remove([id]);
      expect(source.getPointCount()).toBe(0);
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves leading U+FEFF through %s history evaluation, selection and drawing',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    const source = engine.addSource({ id: 'history', type: 'points' });
    try {
      const history = engine.createPointHistory([
        {
          kind: 'sample',
          id,
          utcTimeMs: 1000,
          endUtcTimeMs: null,
          segment,
          point,
        },
      ]);
      expect(history.hasId(id)).toBe(true);
      expect(history.hasId('point')).toBe(false);
      const selected = history.evaluate(1000, null);
      expect(selected.points).toEqual([point]);
      expect(selected.records[0]).toMatchObject({ id });
      const display = engine.getPointView(source).createHistoryDisplay();
      display.seek(history, 1000);
      expect(display.getSelected(id)).toMatchObject({ point, record: { id } });
      expect(source.getPoint(id)).toEqual({ id, lng: 1, lat: 2, z: 3 });
      expect(source.getPointState(id)?.attributes).toEqual(point.attributes);
      expect(() => display.getSelected('\ud800')).toThrow(/Unicode/i);
      history.release();
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves leading U+FEFF through %s live projection and removal',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    const source = engine.addSource({ id: 'live', type: 'points' });
    try {
      const projection = engine.getPointView(source).createLiveProjection();
      const initial = projection.prepare(
        [{ id, point, record: { lifetime: 1, segment } }],
        { interpolation: {}, timestampMs: 0, snapshot: true }
      );
      initial.apply('replace');
      initial.release();
      expect(source.getPoint(id)).toEqual({ id, lng: 1, lat: 2, z: 3 });
      expect(source.getPointState(id)?.attributes).toEqual(point.attributes);
      const removal = projection.prepare([{ id, point: null, record: null }], {
        interpolation: {},
        timestampMs: 0,
      });
      removal.apply('remove');
      removal.release();
      expect(source.getPointCount()).toBe(0);
    } finally {
      engine.dispose();
    }
  }
);
