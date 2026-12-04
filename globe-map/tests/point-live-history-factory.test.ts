// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';
import type { PointLiveEvaluation } from '../src/point-live-evaluation-types.ts';

const point = {
  id: 'a',
  lng: 1,
  lat: 2,
  z: 3,
  observedUtcTimeMs: null,
  attributes: { name: 'original' },
  height: {
    value: 4,
    unit: 'feet' as const,
    reference: 'local-datum',
    placement: 'absolute' as const,
  },
};
const snapshot = { receivedUtcTimeMs: 10, eventUtcTimeMs: 10, points: [point] };

describe.each(['scalar', 'simd'] as const)(
  '%s map-owned live history',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>,
      context: ReturnType<typeof createPointHeightContext>,
      factory: ReturnType<typeof createPointLiveHistoryFactory>;
    beforeEach(async () => {
      core = await createCore(variant);
      context = createPointHeightContext(core, 'sphere');
      factory = createPointLiveHistoryFactory(core, context);
    });
    afterEach(() => {
      factory?.dispose();
      context?.dispose();
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
      ).toEqual(Array(5).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
    });

    it('owns all independent results through history close and releases them before the height context', () => {
      const budget = factory.createPointLiveHistoryBudget(100000);
      const history = factory.createPointLiveHistory({}, budget);
      expect(history.isDisposed()).toBe(false);
      history.accept(snapshot);
      const latest = history.selectLatest(null, false, false);
      const changes = history.selectLatest(null, true, false);
      const evaluated = history.selectAt(10, null);
      const current = history.selectCurrent(11, null, null);
      const pin = history.pin(10, null)!;
      const pinned = history.pinned()!;
      const results = [latest, changes, evaluated, current, pin, pinned];
      budget.release();
      history.release();
      expect(history.isDisposed()).toBe(true);
      const detached = results.map((result) => result.read());
      for (const rows of detached)
        expect(rows[0].point).toMatchObject({ id: 'a', height: point.height });
      factory.dispose();
      context.dispose();
      for (const result of results) {
        expect(() => result.getState()).toThrow(/disposed/);
        expect(() => result.read()).toThrow(/disposed/);
        result.release();
      }
      expect(detached[0][0].point?.attributes.name).toBe('original');
      expect(() => factory.createPointLiveHistory({}, budget)).toThrow(
        /disposed/
      );
      expect(() => factory.createPointLiveHistoryBudget(1)).toThrow(/disposed/);
    });

    it('captures latest clock, revision, generation and reconstruction metadata without observing ranges', () => {
      const budget = factory.createPointLiveHistoryBudget(100000);
      const options = { clock: 'event' as const, retentionMs: 1000 };
      const history = factory.createPointLiveHistory(options, budget);
      const reference = createLiveHistory(
        options,
        createLiveHistoryBudget(100000)
      );
      try {
        const empty = history.selectLatest(null, true, false);
        expect(empty.getState()).toMatchObject({
          clock: 'event',
          generation: 1,
          revision: 0,
          reconstructedIds: 0,
        });
        empty.release();
        for (const value of [
          snapshot,
          { ...snapshot, receivedUtcTimeMs: 20, eventUtcTimeMs: 20 },
        ]) {
          reference.accept(value);
          history.accept(value);
        }
        const batch = {
          receivedUtcTimeMs: 30,
          eventUtcTimeMs: 15,
          operations: [
            { kind: 'sample' as const, point },
            { kind: 'delete' as const, id: 'missing', eventUtcTimeMs: null },
          ],
        };
        reference.acceptBatch(batch);
        history.acceptBatch(batch);
        const expected = reference.latestChanges(null);
        const work = Array.from(
          core.doubles(core.api.gm_live_history_observe(1), 29)
        );
        const selected = history.selectLatest(null, true, false);
        const state = selected.getState();
        expect(state).toMatchObject({
          clock: expected.frame.clock,
          generation: expected.frame.generation,
          revision: expected.frame.revision,
          reconstructedIds: expected.reconstructedIds,
        });
        expect(state.reconstructedIds).toBe(2);
        expect(
          Array.from(core.doubles(core.api.gm_live_history_observe(1), 29))
        ).toEqual(work);
        history.configureClock('arrival');
        history.reset();
        expect(selected.getState()).toBe(state);
        const reset = history.selectLatest(null, false, false);
        expect(reset.getState()).toMatchObject({
          clock: 'arrival',
          generation: 2,
          reconstructedIds: 2,
        });
        reset.release();
        selected.release();
      } finally {
        reference.release();
      }
    });

    it('keeps pin identity across acquisitions and eviction but gives new evaluations and pins new identities', () => {
      const history = factory.createPointLiveHistory(
        {},
        factory.createPointLiveHistoryBudget(100000)
      );
      history.accept(snapshot);
      const pinned = history.pin(10, null)!;
      expect(pinned.identity).toBeTypeOf('object');
      expect(history.pinned()!.identity).toBe(pinned.identity);
      expect(history.selectAt(10, null).identity).not.toBe(pinned.identity);
      expect(history.selectCurrent(10, null, null).identity).not.toBe(
        pinned.identity
      );
      history.configureLimits({
        retentionMs: 1000,
        maxBytes: pinned.getState().managedBytes,
      });
      const evicted = history.pinned()!;
      expect(evicted.getState().onlyPinned).toBe(true);
      expect(evicted.identity).toBe(pinned.identity);
      expect(() => history.pin(NaN, null)).toThrow(RangeError);
      expect(history.pinned()!.identity).toBe(pinned.identity);
      history.unpin();
      expect(history.pinned()).toBeNull();
      const replacement = history.pin(-1, null)!;
      expect(replacement.identity).not.toBe(pinned.identity);
      history.reset();
      expect(history.pinned()).toBeNull();
      expect(history.pin(-1, null)!.identity).not.toBe(replacement.identity);
    });

    it('publishes pin identity before notifications and follows nested replacement, unpin and notification errors', () => {
      const history = factory.createPointLiveHistory(
        {},
        factory.createPointLiveHistoryBudget(100000)
      );
      history.accept(snapshot);
      const previous = history.pin(10, null)!;
      let nested: PointLiveEvaluation | null = null,
        entered = false;
      let off = history.subscribe(() => {
        if (entered) return;
        entered = true;
        expect(history.pinned()!.identity).not.toBe(previous.identity);
        nested = history.pin(9, null);
      });
      const result = history.pin(10, null)!;
      expect(result.identity).toBe(
        (nested as PointLiveEvaluation | null)!.identity
      );
      expect(result.getState().utcTimeMs).toBe(9);
      off();
      const failure = new Error('listener failed');
      let notifiedIdentity: object | undefined;
      off = history.subscribe(() => {
        notifiedIdentity = history.pinned()!.identity;
        throw failure;
      });
      expect(() => history.pin(10, null)).toThrow(failure);
      expect(history.pinned()!.identity).toBe(notifiedIdentity);
      expect(notifiedIdentity).not.toBe(result.identity);
      off();
      off = history.subscribe(() => {
        if (history.pinned()) history.unpin();
      });
      expect(history.pin(10, null)).toBeNull();
      off();
      off = history.subscribe(() => history.release());
      expect(history.pin(10, null)).toBeNull();
      off();
    });

    it('rejects a budget from another runtime without attaching a history', async () => {
      const otherCore = await createCore(variant),
        otherContext = createPointHeightContext(otherCore, 'sphere');
      const other = createPointLiveHistoryFactory(otherCore, otherContext);
      try {
        const budget = other.createPointLiveHistoryBudget(100000);
        expect(() => factory.createPointLiveHistory({}, budget)).toThrow(
          /different core/
        );
        expect(budget.getState().sourceCount).toBe(0);
      } finally {
        other.dispose();
        otherContext.dispose();
      }
    });

    it('preserves pin identity on budget rejection and replaces it only after successful admission', () => {
      const history = factory.createPointLiveHistory(
        {},
        factory.createPointLiveHistoryBudget(100000)
      );
      const result = history.pin(-1, null)!;
      history.configureLimits({
        retentionMs: 1000,
        maxBytes: result.getState().managedBytes,
      });
      expect(() => history.pin(-10, null)).toThrow(RangeError);
      expect(history.pinned()!.identity).toBe(result.identity);
      expect(history.pin(-1, null)!.identity).not.toBe(result.identity);
    });

    it('matches legacy reconstruction counts for a folded baseline, suppressed receipts, lifetime correction and controls', () => {
      const options = {
        clock: 'event' as const,
        retentionMs: 1000,
        timeDomain: 'valid-time' as const,
      };
      const history = factory.createPointLiveHistory(
        options,
        factory.createPointLiveHistoryBudget(1000000)
      );
      const reference = createLiveHistory(
        options,
        createLiveHistoryBudget(1000000)
      );
      try {
        for (const value of [reference, history]) {
          value.acceptBatch({
            receivedUtcTimeMs: 0,
            eventUtcTimeMs: 0,
            operations: [
              { kind: 'sample', point: { ...point, id: 1 } },
              { kind: 'sample', point: { ...point, id: 2 } },
              { kind: 'delete', id: 3 },
            ],
          });
          value.acceptBatch({
            receivedUtcTimeMs: 1,
            eventUtcTimeMs: 10,
            operations: [],
          });
          value.acceptBatch({
            receivedUtcTimeMs: 2,
            eventUtcTimeMs: 20,
            operations: [],
          });
          value.configureLimits({ retentionMs: 1, maxBytes: 1000000 });
          value.configureLimits({ retentionMs: 1000, maxBytes: 1000000 });
          value.accept({
            receivedUtcTimeMs: 3,
            eventUtcTimeMs: 5,
            issuedUtcTimeMs: 20,
            points: [{ ...point, id: 4 }],
          });
        }
        const expected = reference.latestChanges(null);
        const selected = history.selectLatest(null, true, false);
        expect(expected.reconstructedIds).toBe(2);
        const { onlyPinned, ...frame } = expected.frame;
        expect(onlyPinned).toBe(false);
        expect(selected.getState()).toMatchObject({
          ...frame,
          count: expected.changes.length,
          reconstructedIds: 2,
        });
        selected.release();
        for (const value of [reference, history]) {
          value.accept({
            receivedUtcTimeMs: 4,
            eventUtcTimeMs: 5,
            issuedUtcTimeMs: 10,
            points: [],
          });
          value.resume();
        }
        const resumed = history.selectLatest(null, true, false),
          legacy = reference.latestChanges(null);
        expect(resumed.getState()).toMatchObject({
          clock: legacy.frame.clock,
          generation: legacy.frame.generation,
          revision: legacy.frame.revision,
          reconstructedIds: legacy.reconstructedIds,
        });
        expect(resumed.getState()).toMatchObject({
          generation: 1,
          reconstructedIds: 2,
        });
        resumed.release();
        for (const value of [reference, history]) {
          value.reset();
          value.acceptSnapshots([
            { ...snapshot, receivedUtcTimeMs: 10, eventUtcTimeMs: 10 },
            { ...snapshot, receivedUtcTimeMs: 11, eventUtcTimeMs: 30 },
            { ...snapshot, receivedUtcTimeMs: 12, eventUtcTimeMs: 20 },
          ]);
        }
        const final = history.selectLatest(null, true, false),
          legacyFinal = reference.latestChanges(null);
        expect(final.getState()).toMatchObject({
          clock: legacyFinal.frame.clock,
          generation: legacyFinal.frame.generation,
          revision: legacyFinal.frame.revision,
          reconstructedIds: 0,
        });
        final.release();
      } finally {
        reference.release();
      }
    });

    it('does not materialize points while creating or retaining native selections and evaluations', () => {
      const history = factory.createPointLiveHistory(
        {},
        factory.createPointLiveHistoryBudget(1000000)
      );
      core.api.gm_live_store_observe(1);
      core.api.gm_live_evaluation_observe(1);
      history.accept({
        ...snapshot,
        points: Array.from({ length: 1000 }, (_, id) => ({ ...point, id })),
      });
      const latest = history.selectLatest(null, false, false);
      const evaluated = history.selectAt(10, null);
      history.selectCurrent(11, null, null);
      history.pin(10, null);
      history.pinned();
      history.configureClock('event');
      history.setRecording(false);
      history.resume();
      expect(core.doubles(core.api.gm_live_store_observe(1), 8)[7]).toBe(0);
      expect(core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4]).toBe(
        0
      );
      expect(latest.read(0, 1)).toHaveLength(1);
      expect(evaluated.read(0, 2)).toHaveLength(2);
      expect(core.doubles(core.api.gm_live_store_observe(1), 8)[7]).toBe(1);
      expect(core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4]).toBe(
        2
      );
    });
  }
);

it('preserves the current pin token when pin, unpin, reset or close fails before committing', async () => {
  const native = await createCore('scalar');
  let fail = '';
  const meter = createMeter(() => 0),
    call = meter.call;
  meter.call = <T>(name: string, operation: () => T): T =>
    name === 'gm_live_history_' + fail ? (1 as T) : call(name, operation);
  const core = createCoreFacade(native, meter);
  const context = createPointHeightContext(core, 'sphere'),
    factory = createPointLiveHistoryFactory(core, context);
  try {
    const history = factory.createPointLiveHistory(
      {},
      factory.createPointLiveHistoryBudget(100000)
    );
    history.accept(snapshot);
    const result = history.pin(10, null)!;
    for (const [operation, action] of [
      ['pin', () => history.pin(10, null)],
      ['unpin', () => history.unpin()],
      ['reset', () => history.reset()],
      ['close', () => history.release()],
    ] as const) {
      fail = operation;
      expect(action).toThrow(/allocation/);
      expect(history.pinned()!.identity).toBe(result.identity);
    }
  } finally {
    fail = '';
    factory.dispose();
    context.dispose();
  }
  expect(
    Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
  ).toEqual(Array(6).fill(0));
  expect(
    Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
  ).toEqual(Array(5).fill(0));
  expect(Array.from(core.doubles(core.api.gm_live_store_memory(), 10))).toEqual(
    Array(10).fill(0)
  );
});

it('constructs native live histories on the engine without changing displayed points and invalidates map-owned results', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({ id: 'points', type: 'points' });
    source.add([{ id: 'existing', lng: 20, lat: 30, z: 0 }]);
    const budget = engine.createPointLiveHistoryBudget(100000);
    const history = engine.createPointLiveHistory({}, budget);
    history.accept(snapshot);
    const result = history.selectAt(10, null),
      detached = result.read();
    expect(source.getPointCount()).toBe(1);
    expect(source.getPoint('existing')).toMatchObject({ lng: 20, lat: 30 });
    engine.dispose();
    expect(() => history.selectAt(10, null)).toThrow(/disposed/);
    expect(() => result.read()).toThrow(/disposed/);
    expect(() => budget.getState()).toThrow(/disposed/);
    expect(detached[0].point.height).toEqual(point.height);
    expect(
      Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
    ).toEqual(Array(6).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
    ).toEqual(Array(5).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  } finally {
    engine.dispose();
  }
});

it('retains failed close owners and keeps the engine usable until disposal succeeds', async () => {
  const native = await createCore('scalar');
  let failClose = true,
    closes = 0;
  const meter = createMeter(() => 0),
    call = meter.call;
  meter.call = <T>(name: string, operation: () => T): T => {
    if (name === 'gm_live_history_close' && ++closes === 1 && failClose)
      return 1 as T;
    return call(name, operation);
  };
  const core = createCoreFacade(native, meter);
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const budget = engine.createPointLiveHistoryBudget(100000);
    const failed = engine.createPointLiveHistory({}, budget),
      closed = engine.createPointLiveHistory({}, budget);
    failed.accept(snapshot);
    closed.accept(snapshot);
    const result = failed.selectAt(10, null);
    expect(() => engine.dispose()).toThrow(/allocation/);
    expect(failed.isDisposed()).toBe(false);
    expect(closed.isDisposed()).toBe(true);
    expect(closes).toBe(2);
    expect(budget.getState().sourceCount).toBe(1);
    expect(() => closed.accept(snapshot)).toThrow(/disposed/);
    expect(result.read()[0].point.height).toEqual(point.height);
    failed.accept({ ...snapshot, receivedUtcTimeMs: 11 });
    engine.addSource({ id: 'after-failed-close', type: 'points' });
    failClose = false;
    engine.dispose();
    expect(closes).toBe(3);
    expect(() => result.read()).toThrow(/disposed/);
    expect(
      Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
    ).toEqual(Array(6).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  } finally {
    failClose = false;
    engine.dispose();
  }
});

it('releases committed closes after a reentrant disposal callback throws and allows engine cleanup on retry', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const budget = engine.createPointLiveHistoryBudget(1400);
    // Close b first: its final enforcement notifies the still registered a.
    const b = engine.createPointLiveHistory(
      { maxBytes: 1400, checkpointInterval: 1000 },
      budget
    );
    const a = engine.createPointLiveHistory(
      { maxBytes: 450, checkpointInterval: 1000 },
      budget
    );
    const points = Array.from({ length: 3 }, (_, id) => ({
      ...point,
      id,
      endUtcTimeMs: 10000,
      attributes: {},
      height: undefined,
    }));
    a.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points });
    b.accept({
      receivedUtcTimeMs: 1,
      eventUtcTimeMs: 1,
      points: [
        { ...point, height: undefined, attributes: { text: 'x'.repeat(900) } },
      ],
    });
    a.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 2, points });
    b.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 3, points: [] });
    const result = a.selectLatest(null, false, false),
      detached = result.read();
    const failure = new Error('closing callback');
    a.subscribe(() => {
      engine.dispose();
      throw failure;
    });
    expect(() => engine.dispose()).toThrow(failure);
    expect(() => result.read()).toThrow(/disposed/);
    expect(() => budget.getState()).toThrow(/disposed/);
    expect(detached).toHaveLength(3);
    engine.dispose();
    expect(
      Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
    ).toEqual(Array(6).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  } finally {
    engine.dispose();
  }
});

it('completes engine disposal after a terminal display-list observer throws', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { isContextLost: () => true } as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'points', type: 'points' });
  source.add([{ id: 'a', lng: 1, lat: 2, z: 3 }]);
  const failure = new Error('terminal display-list observer');
  const off = engine.observeLayers().subscribe(() => {
    throw failure;
  });
  try {
    expect(() => engine.dispose()).toThrow(failure);
    expect(source.observeState().getSnapshot().disposed).toBe(true);
    expect(() => source.add([{ id: 'b', lng: 1, lat: 2, z: 3 }])).toThrow(
      /disposed/
    );
    expect(engine.observeLayers().getSnapshot()).toEqual([]);
    engine.dispose();
  } finally {
    off();
    engine.dispose();
  }
});
