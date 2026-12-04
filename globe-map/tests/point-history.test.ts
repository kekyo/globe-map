// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointHistoryFactory } from '../src/point-history.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { PointHistoryRecord } from '../src/point-history-types.ts';

it.each(['scalar', 'simd'] as const)(
  'evaluates immutable %s history with typed IDs, original heights and independent snapshots',
  async (variant) => {
    const core = await createCore(variant),
      heights = createPointHeightContext(core, 'sphere');
    const factory = createPointHistoryFactory(core, heights);
    const records: PointHistoryRecord[] = [
      {
        kind: 'sample',
        id: 'a',
        utcTimeMs: 3000,
        endUtcTimeMs: null,
        segment: 'track',
        point: {
          id: 'a',
          lng: -170,
          lat: 0,
          z: 30,
          attributes: { label: 'later' },
          height: {
            value: 200,
            unit: 'feet',
            reference: 'source',
            placement: 'relative-to-terrain',
          },
        },
      },
      {
        kind: 'sample',
        id: 'a',
        utcTimeMs: 1000,
        endUtcTimeMs: null,
        segment: 'track',
        point: {
          id: 'a',
          lng: 170,
          lat: 0,
          z: 10,
          attributes: { label: 'earlier' },
          height: {
            value: 100,
            unit: 'feet',
            reference: 'source',
            placement: 'relative-to-terrain',
          },
        },
      },
      { kind: 'delete', id: 'a', utcTimeMs: 4000 },
      {
        kind: 'sample',
        id: 'a',
        utcTimeMs: 5000,
        endUtcTimeMs: null,
        segment: 'track',
        point: { id: 'a', lng: 15, lat: 20, z: 0, attributes: {} },
      },
      {
        kind: 'sample',
        id: 0,
        utcTimeMs: 0,
        endUtcTimeMs: null,
        segment: null,
        point: { id: 0, lng: 1, lat: 2, z: 3, attributes: { number: true } },
      },
      {
        kind: 'sample',
        id: '0',
        utcTimeMs: 0,
        endUtcTimeMs: null,
        segment: null,
        point: { id: '0', lng: 4, lat: 5, z: 6, attributes: { number: false } },
      },
      {
        kind: 'timeless',
        id: 'clockless',
        point: { id: 'clockless', lng: 7, lat: 8, z: 9, attributes: {} },
      },
    ];
    const history = factory.createPointHistory(records);
    try {
      expect(history.recordCount).toBe(7);
      expect(history.recordTimes).toEqual([0, 1000, 3000, 4000, 5000]);
      expect(history.range).toEqual({ startUtcTimeMs: 0, endUtcTimeMs: 5000 });
      expect(history.latestUtcTimeMs).toBe(5000);
      expect(history.hasId(0)).toBe(true);
      expect(history.hasId('missing')).toBe(false);
      const result = history.evaluate(2000, null, { maxGapMs: 2000 });
      expect(result.points.map((point) => point.id)).toEqual([
        'clockless',
        'a',
        0,
        '0',
      ]);
      expect(Math.abs(result.points[1].lng)).toBeCloseTo(180, 10);
      expect(result.points[1]).toMatchObject({
        lat: 0,
        z: 20,
        attributes: { label: 'earlier' },
        height: { value: 150, unit: 'feet', reference: 'source' },
      });
      expect(result.records[1]).toMatchObject({
        observedUtcTimeMs: 1000,
        lifetime: 1,
        interpolation: { startUtcTimeMs: 1000, endUtcTimeMs: 3000 },
      });
      expect(
        history.evaluate(4500, null).points.map((point) => point.id)
      ).not.toContain('a');
      expect(
        history.evaluate(5000, null).records.find((record) => record.id === 'a')
          ?.lifetime
      ).toBe(2);
      expect(
        history.evaluate(6000, null).points.map((point) => point.id)
      ).toEqual(['clockless']);
      (records[1] as { point: { lng: number } }).point.lng = 99;
      history.release();
      expect(result.points[1].attributes.label).toBe('earlier');
      expect(Math.abs(result.points[1].lng)).toBeCloseTo(180, 10);
      expect(Object.isFrozen(result.points[1])).toBe(true);
      expect(() => history.evaluate(2000, null)).toThrow(/disposed/i);
    } finally {
      history.release();
      factory.dispose();
      heights.dispose();
    }
  }
);

it('keeps an unpublished candidate valid after a rejected append and rejects overlapping validity at finish', async () => {
  const core = await createCore('scalar'),
    heights = createPointHeightContext(core, 'sphere');
  const factory = createPointHistoryFactory(core, heights),
    builder = factory.beginPointHistory();
  const record: PointHistoryRecord = {
    kind: 'sample',
    id: 'a',
    utcTimeMs: 1000,
    endUtcTimeMs: 3000,
    segment: null,
    point: { id: 'a', lng: 1, lat: 2, z: 3, attributes: { stable: true } },
  };
  try {
    builder.append([record]);
    expect(() =>
      builder.append([{ ...record, point: { ...record.point, lng: NaN } }])
    ).toThrow();
    const history = builder.finish();
    expect(history.recordCount).toBe(1);
    expect(history.evaluate(2000, null).points[0]).toMatchObject({
      lng: 1,
      attributes: { stable: true },
    });
    history.release();
    expect(() =>
      factory.createPointHistory([
        record,
        { ...record, utcTimeMs: 2000, endUtcTimeMs: 4000 },
      ])
    ).toThrow(/overlap|record/i);
  } finally {
    builder.release();
    factory.dispose();
    heights.dispose();
  }
});

it('constructs histories without changing map sources and releases map-owned candidates and histories on disposal', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'points', type: 'points' });
  source.add([{ id: 'existing', lng: 1, lat: 2, z: 3 }]);
  const input: PointHistoryRecord = {
    kind: 'timeless',
    id: 'history',
    point: { id: 'history', lng: 4, lat: 5, z: 6, attributes: {} },
  };
  try {
    const history = engine.createPointHistory([input]);
    const candidate = engine.beginPointHistory();
    candidate.append([input]);
    expect(source.getPointCount()).toBe(1);
    expect(source.getPoint('existing')).toMatchObject({ lng: 1, lat: 2, z: 3 });
    const detached = history.evaluate(0, null);
    engine.dispose();
    expect(() => history.evaluate(0, null)).toThrow(/disposed/i);
    expect(() => candidate.finish()).toThrow(/disposed/i);
    expect(detached.points[0]).toMatchObject({
      id: 'history',
      lng: 4,
      lat: 5,
      z: 6,
    });
    expect(core.getHistoryMemory()).toMatchObject({
      histories: 0,
      frames: 0,
      historyExclusiveBytes: 0,
      frameExclusiveBytes: 0,
      historyAttributeReferenceBytes: 0,
      frameAttributeReferenceBytes: 0,
    });
  } finally {
    engine.dispose();
  }
});

it('identifies an invalid original row across accepted input batches', async () => {
  const core = await createCore('scalar'),
    heights = createPointHeightContext(core, 'sphere');
  const factory = createPointHistoryFactory(core, heights),
    builder = factory.beginPointHistory();
  const record: PointHistoryRecord = {
    kind: 'sample',
    id: 'a',
    utcTimeMs: 1000,
    endUtcTimeMs: 3000,
    segment: null,
    point: { id: 'a', lng: 1, lat: 2, z: 3, attributes: {} },
  };
  try {
    builder.append([record]);
    let rejected: unknown;
    try {
      builder.append([{ ...record, point: { ...record.point, lat: 91 } }]);
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toMatchObject({ recordIndex: 1 });
    builder.append([{ ...record, utcTimeMs: 2000, endUtcTimeMs: 4000 }]);
    rejected = undefined;
    try {
      builder.finish();
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toMatchObject({ recordIndex: 1 });
  } finally {
    builder.release();
    factory.dispose();
    heights.dispose();
  }
});
