// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createMeter } from '../src/measurement.ts';
import type {
  PointHistoryRecord,
  PointHistorySeekOptions,
} from '../src/point-history-types.ts';
import { validatePointHeight, type PointSnapshotInput } from 'globe-map';
import type {
  PointHistoryHeightPolicy,
  PointHistoryPoint,
} from '../src/point-history-types.ts';

// Independent drawing-policy reference from Chronical Decade at 546b6ee.
/** Initial common policy keeps source semantics and places missing heights at scene zero. */
const defaultPointHeightSettings: PointHistoryHeightPolicy['settings'] =
  Object.freeze({
    placement: 'source',
    unit: 'source',
    reference: null,
    correctionId: null,
    missing: 'zero',
  });

/** Converts original height to native metre input and effective placement settings.
 * @param point Original evaluated observation. @param policy Explicit source policy, if owned by PointInput.
 * @returns Renderer commands without the original height object or metadata.
 * @remarks A drawing-only caller with neither policy nor height retains its legacy z.
 * Owned PointInput paths always supply a policy, so absent provenance follows the
 * explicit missing-height rule rather than being inferred from the drawing z. */
const pointDrawingInput = (
  point: PointHistoryPoint,
  policy: PointHistoryHeightPolicy | undefined
): PointSnapshotInput => {
  const coordinates = {
    id: point.id,
    lng: point.lng,
    lat: point.lat,
    ...(point.attributes === undefined ? {} : { attributes: point.attributes }),
  };
  if (policy === undefined && point.height === undefined)
    return { ...coordinates, z: point.z };
  const height =
    point.height === undefined ? undefined : validatePointHeight(point.height);
  const settings = policy?.settings ?? defaultPointHeightSettings;
  const mode =
    settings.placement === 'source'
      ? (height?.placement ?? 'absolute')
      : settings.placement;
  if (
    (mode === 'absolute' && policy?.absoluteZero) ||
    (mode === 'relative-to-terrain' && policy?.relativeZero) ||
    (mode !== 'clamp-to-terrain' &&
      height?.value == null &&
      settings.missing === 'zero')
  )
    return {
      ...coordinates,
      z: 0,
      placement: {
        mode: 'absolute',
        reference: null,
        correctionId: null,
        heightPresent: true,
      },
    };
  const present = height?.value != null;
  const unit =
    settings.unit === 'source' ? (height?.unit ?? 'meters') : settings.unit;
  return {
    ...coordinates,
    z: present ? height!.value! * (unit === 'feet' ? 0.3048 : 1) : 0,
    placement: {
      mode: present || mode === 'clamp-to-terrain' ? mode : 'clamp-to-terrain',
      reference: settings.reference ?? height?.reference ?? 'unknown',
      correctionId:
        mode === 'absolute' && present ? settings.correctionId : null,
      heightPresent: present,
    },
  };
};

const gl = { isContextLost: () => true } as WebGL2RenderingContext;

it.each(['scalar', 'simd'] as const)(
  'seeks %s histories directly into independent sources and reads only requested selections',
  async (variant) => {
    const meter = createMeter(() => performance.now());
    meter.enabled = true;
    const core = await createCore(variant, meter),
      draw = vi.fn();
    const engine = createLayerEngine(
      core,
      gl,
      draw,
      () => {},
      () => {}
    );
    const source = engine.addSource({ id: 'a', type: 'points' });
    const other = engine.addSource({ id: 'b', type: 'points' });
    const records: PointHistoryRecord[] = Array.from(
      { length: 1000 },
      (_, id) => ({
        kind: 'sample',
        id,
        utcTimeMs: 1000,
        endUtcTimeMs: 3000,
        segment: null,
        point: {
          id,
          lng: id / 10,
          lat: 10,
          z: id,
          attributes: { name: String(id) },
        },
      })
    );
    const history = engine.createPointHistory(records);
    const display = engine.getPointView(source).createHistoryDisplay(),
      second = engine.getPointView(other).createHistoryDisplay();
    let unsubscribe = () => {};
    try {
      source.add([{ id: 'old', lng: 0, lat: 0, z: 0 }]);
      const observed: unknown[] = [];
      unsubscribe = source.observeState().subscribe(() =>
        observed.push({
          count: source.getPointCount(),
          selected: display.getSelected(20)?.point,
        })
      );
      const { value, measurement } = meter.measureInput(() =>
        display.seek(history, 1000)
      );
      expect(value).toEqual({
        status: 'ready',
        count: 1000,
        expiredCount: 0,
        changed: true,
      });
      // Only the observer's one explicit detail request crosses the numeric readback boundary.
      expect(measurement!.work.historyOutputPoints).toBe(1);
      expect(measurement!.operations.gm_history_frame_read).toBeUndefined();
      expect(measurement!.operations.gm_state_apply).toBeUndefined();
      expect(observed).toEqual([
        {
          count: 1000,
          selected:
            records[20].kind === 'sample' ? records[20].point : undefined,
        },
      ]);
      expect(source.getPoint('old')).toBeUndefined();
      expect(source.getPoint(20)).toMatchObject({ lng: 2, lat: 10, z: 20 });
      expect(other.getPointCount()).toBe(0);
      const generation = source.getPointState(20)!.generation;
      draw.mockClear();
      const repeated = meter.measureInput(() => display.seek(history, 2000));
      expect(repeated.value.changed).toBe(false);
      expect(repeated.measurement!.work.historyOutputPoints).toBeUndefined();
      expect(draw).not.toHaveBeenCalled();
      expect(source.getPointState(20)!.generation).toBe(generation);
      second.seek(history, 1000);
      const snapshot = display.getSelected(20)!;
      history.release();
      expect(display.getSelected(20)).toEqual(snapshot);
      expect(core.getHistoryMemory()).toMatchObject({
        histories: 0,
        frames: 2,
      });
      display.release();
      expect(source.getPointCount()).toBe(1000);
      expect(() => display.getSelected(20)).toThrow(/disposed/i);
      other.release();
      expect(core.getHistoryMemory().frames).toBe(0);
      expect(snapshot.point.attributes).toEqual({ name: '20' });
      expect(Object.isFrozen(snapshot.point.attributes)).toBe(true);
    } finally {
      unsubscribe();
      engine.dispose();
    }
  }
);

it('preserves the last display when settings or history ownership are rejected and resets recorded lifetimes', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
  const foreign = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'a', type: 'points' }),
    display = engine.getPointView(source).createHistoryDisplay();
  const sample = {
    kind: 'sample',
    id: 'a',
    utcTimeMs: 0,
    endUtcTimeMs: null,
    segment: null,
    point: { id: 'a', lng: 1, lat: 2, z: 3, attributes: { stable: true } },
  } as const;
  const history = engine.createPointHistory([
    sample,
    { kind: 'delete', id: 'a', utcTimeMs: 1000 },
    { ...sample, utcTimeMs: 2000 },
  ]);
  const alien = foreign.createPointHistory([sample]);
  try {
    display.seek(history, 0);
    const previous = source.getPointState('a'),
      selected = display.getSelected('a');
    for (const options of [
      { maxAgeMs: -1 },
      { interpolation: { maxGapMs: NaN } },
      { resetGeneration: 'yes' },
      {
        heightPolicy: {
          settings: { placement: 'bad' },
          absoluteZero: false,
          relativeZero: false,
        },
      },
    ]) {
      expect(() =>
        display.seek(history, 2000, options as PointHistorySeekOptions)
      ).toThrow();
      expect(source.getPointState('a')).toEqual(previous);
      expect(display.getSelected('a')).toEqual(selected);
    }
    expect(() => display.seek(alien, 0)).toThrow(/different/i);
    expect(() => display.seek(history, 0.5)).toThrow();
    expect(source.getPointState('a')).toEqual(previous);
    display.seek(history, 2000);
    expect(source.getPointState('a')!.generation).toBeGreaterThan(
      previous!.generation
    );
    const generation = source.getPointState('a')!.generation;
    display.seek(history, 2000, { resetGeneration: true });
    expect(source.getPointState('a')!.generation).toBeGreaterThan(generation);
    expect(display.seek(history, 1000)).toMatchObject({ count: 0 });
    expect(display.getSelected('a')).toBeUndefined();
    source.release();
    expect(() => display.seek(history, 0)).toThrow(/disposed/i);
  } finally {
    engine.dispose();
    foreign.dispose();
  }
});

it('publishes the latest of several reentrant seeks and never transfers UTC into the render clock', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const trigger = engine.addSource({ id: 'trigger', type: 'points' });
  const source = engine.addSource({ id: 'data', type: 'points' }),
    display = engine.getPointView(source).createHistoryDisplay();
  const history = engine.createPointHistory(
    [0, 1, 2].map((index) => ({
      kind: 'sample',
      id: 'a',
      utcTimeMs: 1_700_000_000_000 + index * 1000,
      endUtcTimeMs: null,
      segment: null,
      point: { id: 'a', lng: index, lat: 0, z: 0, attributes: { index } },
    }))
  );
  try {
    trigger.add([{ id: 'trigger', lng: 0, lat: 0, z: 0 }]);
    display.seek(history, 1_700_000_000_000);
    let enabled = false;
    trigger.observePoint('trigger', ['current']).subscribe(() => {
      if (!enabled) return;
      enabled = false;
      source.update({ id: 'a', lng: 99 }, 50000);
      display.seek(history, 1_700_000_001_000);
      display.seek(history, 1_700_000_002_000);
    });
    const observer = source.observePoint('a', ['current', 'attributes']);
    const notices: unknown[] = [];
    observer.subscribe(() => notices.push(observer.getSnapshot()));
    notices.length = 0;
    trigger.update({ id: 'trigger', z: 1 }, 0);
    enabled = true;
    engine.advance(50000);
    expect(notices).toEqual([]);
    expect(source.getPoint('a')!.lng).toBe(2);
    engine.advance(50001);
    expect(notices).toHaveLength(1);
    expect(display.getSelected('a')!.record.observedUtcTimeMs).toBe(
      1_700_000_002_000
    );
    source.update({ id: 'a', lng: 3 }, 50002);
    engine.advance(50002);
    expect(source.getPoint('a')!.lng).toBe(3);
  } finally {
    engine.dispose();
  }
});

it('preserves original height provenance while matching explicit drawing policies for absent, missing and measured heights', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const actual = engine.addSource({ id: 'actual', type: 'points' });
  const expected = engine.addSource({ id: 'expected', type: 'points' });
  const display = engine.getPointView(actual).createHistoryDisplay();
  const points: PointHistoryPoint[] = [
    { id: 'legacy', lng: 1, lat: 2, z: 37, attributes: {} },
    ...(
      ['absolute', 'clamp-to-terrain', 'relative-to-terrain'] as const
    ).flatMap((placement) =>
      [null, 0, 150].map((value) => ({
        id: `${placement}:${value}`,
        lng: 1,
        lat: 2,
        z: 37,
        attributes: {},
        height: {
          value,
          unit: 'feet' as const,
          reference: 'source',
          placement,
        },
      }))
    ),
  ];
  const history = engine.createPointHistory(
    points.map((point) => ({ kind: 'timeless', id: point.id, point }))
  );
  const policies: (PointHistoryHeightPolicy | undefined)[] = [
    undefined,
    {
      settings: defaultPointHeightSettings,
      absoluteZero: false,
      relativeZero: false,
    },
    {
      settings: { ...defaultPointHeightSettings, missing: 'clamp-to-terrain' },
      absoluteZero: false,
      relativeZero: false,
    },
    {
      settings: defaultPointHeightSettings,
      absoluteZero: true,
      relativeZero: true,
    },
    {
      settings: {
        ...defaultPointHeightSettings,
        placement: 'absolute',
        unit: 'meters',
        reference: 'unknown',
        correctionId: 'correction',
      },
      absoluteZero: false,
      relativeZero: false,
    },
    {
      settings: {
        ...defaultPointHeightSettings,
        placement: 'relative-to-terrain',
        unit: 'meters',
        reference: 'other',
      },
      absoluteZero: false,
      relativeZero: false,
    },
    {
      settings: {
        ...defaultPointHeightSettings,
        placement: 'clamp-to-terrain',
      },
      absoluteZero: false,
      relativeZero: false,
    },
  ];
  try {
    for (const policy of policies) {
      display.seek(
        history,
        0,
        policy === undefined ? {} : { heightPolicy: policy }
      );
      expected.replace(points.map((point) => pointDrawingInput(point, policy)));
      for (const point of points) {
        expect(actual.getPoint(point.id)).toEqual(expected.getPoint(point.id));
        expect(
          engine.getPointView(actual).getPointHeight(point.id)?.placement
        ).toEqual(
          engine.getPointView(expected).getPointHeight(point.id)?.placement
        );
        expect(display.getSelected(point.id)?.point).toEqual(point);
      }
    }
  } finally {
    engine.dispose();
  }
});

it('counts the displayed points for each view and preserves cumulative work when leaving playback', async () => {
  const core = await createCore('scalar'),
    data = createGlobeDataState(core, 'sphere');
  const open = () =>
    createLayerEngine(
      core,
      { isContextLost: () => true } as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {},
      'sphere',
      data
    );
  const a = open(),
    b = open();
  try {
    const source = data.addSource({ id: 'fleet', type: 'points' });
    source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    const history = data.histories.createPointHistory(
      [2, 3].map((id) => ({
        kind: 'sample' as const,
        id,
        utcTimeMs: 0,
        endUtcTimeMs: null,
        segment: null,
        point: { id, lng: 0, lat: 0, z: 0, attributes: {} },
      }))
    );
    const view = a.getPointView(source);
    view.createHistoryDisplay().seek(history, 0);
    expect(a.statistics().pointCount).toBe(2);
    expect(b.statistics().pointCount).toBe(1);
    const work = a.statistics().transformedPoints;
    expect(work).toBeGreaterThan(b.statistics().transformedPoints);
    view.followSource();
    expect(a.statistics()).toEqual({ pointCount: 1, transformedPoints: work });
  } finally {
    a.dispose();
    b.dispose();
    data.dispose();
  }
});
