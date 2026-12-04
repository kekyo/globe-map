// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoreFacade, createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import type { PointLivePreparation } from '../src/point-live-projection-types.ts';
import type {
  PointLiveSelection,
  PointLiveStorePoint,
} from '../src/point-live-store-types.ts';
import type { PointLiveEvaluation } from '../src/point-live-evaluation-types.ts';

const gl = { isContextLost: () => true } as WebGL2RenderingContext;
const options = { interpolation: {}, timestampMs: 100 } as const;
const point = (id: string | number, lng: number): PointLiveStorePoint => ({
  id,
  lng,
  lat: 0,
  z: 10,
  observedUtcTimeMs: null,
  attributes: { label: String(id), count: 2 },
});
const apply = (prepared: PointLivePreparation): void => {
  prepared.apply('remove');
  prepared.apply('add');
  prepared.apply('update');
};

describe.each(['scalar', 'simd'] as const)(
  '%s native live projection input',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let engine: ReturnType<typeof createLayerEngine>;
    let changed: () => void;
    beforeEach(async () => {
      const native = await createCore(variant);
      core = Object.assign(createCoreFacade(native, undefined), {
        api: { ...native.api },
      });
      changed = () => {};
      engine = createLayerEngine(
        core,
        gl,
        () => changed(),
        () => {},
        () => {}
      );
    });
    afterEach(() => {
      changed = () => {};
      engine.dispose();
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
      ).toEqual(Array(5).fill(0));
    });

    it('publishes native selections without readback and confirms explicit selected values after notifications', () => {
      const history = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      history.accept({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        points: [point(1, 1), point('1', 2)],
      });
      const selected = history.selectLatest(null, false, false);
      const read = vi.spyOn(selected, 'read').mockImplementation(() => {
        throw new Error('unexpected readback');
      });
      const beforeOutput = core.doubles(
        core.api.gm_live_store_observe(1),
        8
      )[7];
      const prepared = projection.prepareSelection(selected, options);
      expect(() => prepared.commitSelected()).toThrow();
      selected.release();
      history.release();
      let notices = 0;
      changed = () => {
        ++notices;
        expect(projection.getSelected(1)).toBeUndefined();
      };
      apply(prepared);
      changed = () => {};
      expect(notices).toBeGreaterThan(0);
      expect(projection.getSelected(1)).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
      expect(core.doubles(core.api.gm_live_store_observe(1), 8)[7]).toBe(
        beforeOutput
      );
      prepared.commitSelected();
      const query = core.api.gm_live_projection_query;
      const outputCounts: number[] = [];
      vi.spyOn(core.api, 'gm_live_projection_query').mockImplementation(
        (...args) => {
          const output = query(...args);
          outputCounts.push(core.integers(output, 2)[0]);
          return output;
        }
      );
      expect(projection.getSelected(1)).toMatchObject({
        point: { id: 1, lng: 1, attributes: { label: '1', count: 2 } },
        record: { interpolation: null },
      });
      expect(projection.getSelected('1')).toMatchObject({
        point: { id: '1', lng: 2 },
      });
      expect(projection.getSelected('missing')).toBeUndefined();
      expect(outputCounts).toEqual([1, 1, 0]);
      expect(() => prepared.commitSelected()).toThrow();
      prepared.release();
    });

    it('uses complete evaluation membership and preserves evaluated height and interpolation provenance', () => {
      const history = engine.createPointLiveHistory(
        { clock: 'event' },
        engine.createPointLiveHistoryBudget(1000000)
      );
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      const height = {
        value: 10,
        unit: 'feet' as const,
        reference: 'local-datum',
        placement: 'absolute' as const,
      };
      history.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [{ ...point('a', 0), height }],
      });
      history.accept({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        points: [{ ...point('a', 10), height: { ...height, value: 20 } }],
      });
      const result = history.selectAt(5, null, undefined, { maxGapMs: 20 });
      vi.spyOn(result, 'read').mockImplementation(() => {
        throw new Error('unexpected readback');
      });
      const output = core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4];
      const prepared = projection.prepareEvaluation(result, {
        ...options,
        snapshot: true,
      });
      result.release();
      history.release();
      prepared.apply('replace');
      prepared.commitSelected();
      prepared.release();
      expect(core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4]).toBe(
        output
      );
      const selected = projection.getSelected('a')!;
      expect(selected.point.lng).toBeCloseTo(5);
      expect(selected.point.height).toEqual({ ...height, value: 15 });
      expect(selected.record.interpolation).toEqual({
        startUtcTimeMs: 0,
        endUtcTimeMs: 10,
      });
      expect(source.getPointState('a')!.target.z).toBeCloseTo(15 * 0.3048);
    });

    it('preserves signed zeros, typed identities, scalar attribute order and original height through explicit queries', () => {
      const history = engine.createPointLiveHistory(
        { clock: 'event' },
        engine.createPointLiveHistoryBudget(1000000)
      );
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      const attributes = {
        second: -0,
        ['__proto__']: 'own scalar',
        first: 1,
        absent: null,
        truth: false,
        text: '\ufeff\0猫',
      };
      const original: PointLiveStorePoint = {
        id: -0,
        lng: -0,
        lat: -0,
        z: -0,
        observedUtcTimeMs: -0,
        segment: -0,
        attributes,
        height: {
          value: -0,
          unit: 'feet',
          reference: 'datum\ufeff\0\ud800',
          placement: 'absolute',
        },
        metadata: {
          kind: 'sample',
          interpolation: 'application',
          timeBasis: 'source',
          endInclusive: false,
          issuedUtcTimeMs: -0,
        },
      };
      history.accept({
        receivedUtcTimeMs: -0,
        eventUtcTimeMs: -0,
        points: [original, point('0', 4), point('\ufeff\0猫', 5)],
      });
      const latest = history.selectLatest(null, false, false);
      const input = projection.prepareSelection(latest, options);
      apply(input);
      input.commitSelected();
      input.release();
      latest.release();
      const raw = projection.getSelected(0)!;
      expect(raw.point.id).toBe(-0);
      expect(raw.record.id).toBe(-0);
      for (const value of [
        raw.point.lng,
        raw.point.lat,
        raw.point.z,
        raw.point.height!.value,
        raw.point.attributes.second,
        raw.record.observedUtcTimeMs,
        raw.record.ageBasisUtcTimeMs,
        raw.record.segment,
        raw.record.metadata!.issuedUtcTimeMs,
      ])
        expect(value).toBe(-0);
      expect(raw.point.height).toEqual(original.height);
      expect(Object.keys(raw.point.attributes)).toEqual(
        Object.keys(attributes)
      );
      expect(Object.hasOwn(raw.point.attributes, '__proto__')).toBe(true);
      expect(raw.point.attributes.__proto__).toBe('own scalar');
      expect(projection.getSelected('0')!.point.lng).toBe(4);
      expect(projection.getSelected('\ufeff\0猫')!.point.lng).toBe(5);
      const evaluated = history.selectAt(0, null);
      const expected = evaluated
        .read()
        .find((row) => typeof row.point.id === 'number')!;
      expect(expected.point.id).toBe(0);
      expect(expected.point.attributes.second).toBe(0);
      const normalized = projection.prepareEvaluation(evaluated, {
        ...options,
        snapshot: true,
      });
      evaluated.release();
      history.release();
      normalized.apply('replace');
      normalized.commitSelected();
      normalized.release();
      const actual = projection.getSelected(-0)!;
      expect(actual).toEqual(expected);
      expect(actual.point.attributes.second).toBe(0);
      expect(Object.keys(actual.point.attributes)).toEqual(
        Object.keys(attributes)
      );
    });

    it('rejects a real 200,000-row evaluation without truncation, changing the old selection or superseding prepared work', () => {
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      const small = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      small.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point('old', 1)],
      });
      const initial = small.selectLatest(null, false, false);
      const first = projection.prepareSelection(initial, options);
      apply(first);
      first.commitSelected();
      first.release();
      initial.release();
      small.accept({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 1,
        points: [point('old', 2)],
      });
      const update = small.selectLatest(null, false, false);
      const pending = projection.prepareSelection(update, options);
      update.release();
      small.release();

      const limit = 512 * 1024 * 1024;
      const history = engine.createPointLiveHistory(
        { clock: 'event', maxBytes: limit, retentionMs: 1000 },
        engine.createPointLiveHistoryBudget(limit)
      );
      const timed = Array.from(
        { length: 100000 },
        (_, id): PointLiveStorePoint => ({
          id,
          lng: id % 180,
          lat: 0,
          z: 0,
          observedUtcTimeMs: 0,
          attributes: { group: 'timed' },
        })
      );
      history.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: timed,
      });
      history.accept({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 100,
        points: timed.map((value) => ({
          ...value,
          id: (value.id as number) + 100000,
          attributes: { group: 'timeless' },
          metadata: {
            kind: 'sample' as const,
            interpolation: 'step' as const,
            timeBasis: 'timeless' as const,
            endInclusive: false,
            issuedUtcTimeMs: null,
          },
        })),
      });
      const oversized = history.selectAt(0, null);
      expect(oversized.getState().count).toBe(200000);
      expect(oversized.read(0, 1)).toHaveLength(1);
      expect(oversized.read(199999, 1)).toHaveLength(1);
      const output = core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4];
      for (const snapshot of [false, true]) {
        expect(() =>
          projection.prepareEvaluation(oversized, { ...options, snapshot })
        ).toThrow(/capacity|limit/);
        expect(source.getPointCount()).toBe(1);
        expect(source.getPoint('old')!.lng).toBe(1);
        expect(projection.getSelected('old')!.point.lng).toBe(1);
      }
      expect(core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4]).toBe(
        output
      );
      expect(oversized.getState().count).toBe(200000);
      expect(oversized.read(199999, 1)).toHaveLength(1);
      apply(pending);
      pending.commitSelected();
      pending.release();
      expect(projection.getSelected('old')!.point.lng).toBe(2);
      oversized.release();
      history.release();
    }, 180000);

    it('distinguishes reset membership from sparse changes and preserves three publication phases', () => {
      const history = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      history.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point('a', 0), point('b', 1)],
      });
      const initial = history.selectLatest(null, true, false);
      expect(initial.getState().reset).toBe(true);
      const first = projection.prepareSelection(initial, {
        ...options,
        snapshot: true,
      });
      first.apply('replace');
      first.commitSelected();
      first.release();
      initial.release();
      history.acceptBatch({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        operations: [
          { kind: 'delete', id: 'b' },
          { kind: 'sample', point: point('c', 3) },
          { kind: 'sample', point: point('a', 20) },
        ],
      });
      const changes = history.selectLatest(null, true, false);
      expect(changes.getState().reset).toBe(false);
      expect(() =>
        projection.prepareSelection(changes, { ...options, snapshot: true })
      ).toThrow(/complete/);
      const next = projection.prepareSelection(changes, {
        ...options,
        interpolation: { lng: { mode: 'feedback', durationMs: 1000 } },
      });
      const counts: number[] = [];
      const off = source
        .observeState()
        .subscribe(() => counts.push(source.getPointCount()));
      counts.length = 0;
      try {
        expect(next.apply('remove')).toEqual({ count: 1, changed: true });
        expect(next.apply('add')).toEqual({ count: 1, changed: true });
        expect(next.apply('update')).toEqual({ count: 1, changed: true });
        expect(counts).toEqual([1, 2]);
        expect(projection.getSelected('b')).toBeDefined();
        expect(projection.getSelected('c')).toBeUndefined();
        expect(source.getPointState('a')).toMatchObject({
          current: { lng: 0 },
          target: { lng: 20 },
        });
        next.commitSelected();
        expect(projection.getSelected('a')!.point.lng).toBe(20);
        expect(projection.getSelected('b')).toBeUndefined();
        expect(projection.getSelected('c')!.point.lng).toBe(3);
      } finally {
        off();
        next.release();
        changes.release();
      }
      history.accept({
        receivedUtcTimeMs: 20,
        eventUtcTimeMs: 20,
        points: [point('c', 30)],
      });
      const full = history.selectLatest(null, false, false);
      const complete = projection.prepareSelection(full, {
        ...options,
        interpolation: { lng: { mode: 'feedback', durationMs: 1000 } },
      });
      apply(complete);
      complete.commitSelected();
      complete.release();
      full.release();
      expect(source.getPointCount()).toBe(1);
      expect(projection.getSelected('a')).toBeUndefined();
      expect(source.getPointState('c')).toMatchObject({
        current: { lng: 3 },
        target: { lng: 30 },
      });
    });

    it('rejects foreign, copied, wrong-kind and disposed results before superseding accepted raw work', async () => {
      const history = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      history.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point('a', 1)],
      });
      const selected = history.selectLatest(null, false, false),
        evaluation = history.selectAt(0, null);
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      const raw = projection.prepare(
        [
          {
            id: 'raw',
            point: point('raw', 2),
            record: { lifetime: 1, segment: null },
          },
        ],
        { ...options, snapshot: true }
      );
      expect(() =>
        projection.prepareSelection({ ...selected }, options)
      ).toThrow(/native/);
      expect(() =>
        projection.prepareEvaluation({ ...evaluation }, options)
      ).toThrow(/native/);
      expect(() =>
        projection.prepareSelection(
          evaluation as unknown as PointLiveSelection,
          options
        )
      ).toThrow(/selection/);
      expect(() =>
        projection.prepareEvaluation(
          selected as unknown as PointLiveEvaluation,
          options
        )
      ).toThrow(/evaluation/);
      const otherCore = await createCore(variant);
      const otherEngine = createLayerEngine(
        otherCore,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const otherContext = createPointHeightContext(core, 'sphere');
      const otherFactory = createPointLiveHistoryFactory(core, otherContext);
      try {
        const foreign = otherEngine.createPointLiveHistory(
          {},
          otherEngine.createPointLiveHistoryBudget(100000)
        );
        expect(() =>
          projection.prepareSelection(
            foreign.selectLatest(null, false, false),
            options
          )
        ).toThrow(/different core/);
        expect(() =>
          projection.prepareEvaluation(foreign.selectAt(0, null), options)
        ).toThrow(/different core/);
        const sameCore = otherFactory.createPointLiveHistory(
          {},
          otherFactory.createPointLiveHistoryBudget(100000)
        );
        expect(() =>
          projection.prepareSelection(
            sameCore.selectLatest(null, false, false),
            options
          )
        ).toThrow(/height context/);
        expect(() =>
          projection.prepareEvaluation(sameCore.selectAt(0, null), options)
        ).toThrow(/height context/);
      } finally {
        otherEngine.dispose();
        otherFactory.dispose();
        otherContext.dispose();
      }
      selected.release();
      evaluation.release();
      expect(() => projection.prepareSelection(selected, options)).toThrow(
        /disposed/
      );
      expect(() => projection.prepareEvaluation(evaluation, options)).toThrow(
        /disposed/
      );
      expect(raw.apply('replace')).toEqual({ changed: true, count: 1 });
      expect(() => raw.commitSelected()).toThrow(/Raw/);
      raw.release();
      expect(source.getPoint('raw')!.lng).toBe(2);
      for (const id of [NaN, Infinity, {}, '\ud800'])
        expect(() => projection.getSelected(id as string | number)).toThrow();
    });

    it('accepts retained-pin metadata aliases and releases them independently of the source selection', () => {
      const history = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      history.accept({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        points: [point('pin', 7)],
      });
      const pin = history.pin(10, null)!;
      history.configureLimits({
        retentionMs: 1000,
        maxBytes: pin.getState().managedBytes,
      });
      const retained = history.pinned()!;
      expect(retained.getState().onlyPinned).toBe(true);
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      const prepared = projection.prepareEvaluation(retained, options);
      retained.release();
      pin.release();
      history.release();
      apply(prepared);
      prepared.commitSelected();
      prepared.release();
      expect(projection.getSelected('pin')!.point.lng).toBe(7);
    });

    it('checks result and destination lifetimes after reading caller options', () => {
      const history = engine.createPointLiveHistory(
        {},
        engine.createPointLiveHistoryBudget(1000000)
      );
      const selection = history.selectLatest(null, false, false);
      const source = engine.addSource({ id: 'points', type: 'points' });
      const projection = engine.getPointView(source).createLiveProjection();
      expect(() =>
        projection.prepareSelection(selection, {
          get interpolation() {
            selection.release();
            return {};
          },
        })
      ).toThrow(/disposed/);
      const evaluation = history.selectAt(0, null);
      expect(() =>
        projection.prepareEvaluation(evaluation, {
          get interpolation() {
            projection.release();
            return {};
          },
        })
      ).toThrow(/disposed/);
    });

    it.each(['throw', 'prepare', 'dispose'] as const)(
      'keeps the preceding confirmed selection during a final notification that calls %s',
      (action) => {
        const history = engine.createPointLiveHistory(
          {},
          engine.createPointLiveHistoryBudget(1000000)
        );
        const source = engine.addSource({ id: 'points', type: 'points' });
        const projection = engine.getPointView(source).createLiveProjection();
        history.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 1)],
        });
        const selected = history.selectLatest(null, false, false);
        const initial = projection.prepareSelection(selected, options);
        apply(initial);
        initial.commitSelected();
        initial.release();
        selected.release();
        history.accept({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 10,
          points: [point('a', 2)],
        });
        const input = history.selectLatest(null, false, false);
        const next = projection.prepareSelection(input, options);
        next.apply('remove');
        next.apply('add');
        const failure = new Error('publication failed');
        let replacement: PointLivePreparation | undefined;
        changed = () => {
          changed = () => {};
          expect(projection.getSelected('a')!.point.lng).toBe(1);
          if (action === 'throw') throw failure;
          if (action === 'prepare')
            replacement = projection.prepareSelection(input, options);
          else source.release();
        };
        if (action === 'throw')
          expect(() => next.apply('update')).toThrow(failure);
        else next.apply('update');
        changed = () => {};
        if (action === 'dispose') {
          expect(() => next.commitSelected()).toThrow(/disposed/);
          expect(() => projection.getSelected('a')).toThrow(/disposed/);
        } else {
          expect(projection.getSelected('a')!.point.lng).toBe(1);
          if (action === 'prepare')
            expect(() => next.commitSelected()).toThrow(/superseded/);
          replacement ??= projection.prepareSelection(input, options);
          apply(replacement);
          replacement.commitSelected();
          replacement.release();
          expect(projection.getSelected('a')!.point.lng).toBe(2);
        }
        next.release();
        input.release();
      }
    );
  }
);
