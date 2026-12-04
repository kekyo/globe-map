// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointLiveHistory,
  createPointLiveHistoryBudget,
} from '../src/point-live-history.ts';
import type {
  PointLiveHistory,
  PointLiveHistoryBudget,
} from '../src/point-live-history-types.ts';
import type { PointLiveEvaluation } from '../src/point-live-evaluation-types.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import type {
  LiveHistory,
  LiveHistoryEvaluation,
} from './reference/live-history.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type Inputs = Pick<
  PointLiveHistory,
  | 'accept'
  | 'acceptBatch'
  | 'configureLimits'
  | 'configureClock'
  | 'setRecording'
  | 'resume'
  | 'reset'
  | 'markGap'
>;
const point = (id: string | number, lng: number): PointLiveStorePoint => ({
  id,
  lng,
  lat: 0,
  z: 0,
  observedUtcTimeMs: null,
  attributes: {},
});
let cores: Awaited<ReturnType<typeof createCore>>[],
  contexts: ReturnType<typeof createPointHeightContext>[];
let reference: LiveHistory,
  references: LiveHistory[],
  histories: PointLiveHistory[],
  budgets: PointLiveHistoryBudget[];
let results: PointLiveEvaluation[];
beforeAll(async () => {
  cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  contexts = cores.map((core) => createPointHeightContext(core, 'sphere'));
});
beforeEach(() => {
  const options = {
    clock: 'event' as const,
    retentionMs: 1000,
    maxBytes: 1000000,
  };
  reference = createLiveHistory(options, createLiveHistoryBudget(1000000));
  references = [reference];
  budgets = cores.map((core) => createPointLiveHistoryBudget(core, 1000000));
  histories = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, budgets[i])
  );
  results = [];
});
afterEach(() => {
  for (const result of results) result.release();
  for (const item of references) item.release();
  for (const history of histories) history.release();
  for (const budget of budgets) budget.release();
});
afterAll(() => {
  for (const context of contexts) context.dispose();
  for (const core of cores) {
    expect(
      Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
    ).toEqual(Array(5).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
    ).toEqual(Array(6).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  }
});
const apply = (action: (history: Inputs) => void): void => {
  action(reference);
  for (const history of histories) action(history);
};
const keep = (
  result: PointLiveEvaluation | null
): PointLiveEvaluation | null => {
  if (result) results.push(result);
  return result;
};
const compare = (
  actual: PointLiveEvaluation | null,
  expected: LiveHistoryEvaluation | null,
  bytes: number
): void => {
  if (!expected) {
    expect(actual).toBeNull();
    return;
  }
  expect(actual).not.toBeNull();
  const { count, managedBytes, ...state } = actual!.getState();
  const { points, records, ...metadata } = expected;
  expect(state).toEqual(metadata);
  expect(count).toBe(points.length);
  expect(managedBytes).toBe(bytes);
  const rows = actual!.read();
  expect(
    rows.map((row, i) => {
      if (!row.record.interpolation) return row.point;
      expect(row.point.lng).toBeCloseTo(points[i].lng, 10);
      expect(row.point.lat).toBeCloseTo(points[i].lat, 10);
      expect(row.point.z).toBeCloseTo(points[i].z, 10);
      if (typeof row.point.height?.value === 'number')
        expect(row.point.height.value).toBeCloseTo(
          points[i].height!.value!,
          10
        );
      else expect(row.point.height?.value).toEqual(points[i].height?.value);
      return {
        ...row.point,
        lng: points[i].lng,
        lat: points[i].lat,
        z: points[i].z,
        ...(row.point.height
          ? { height: { ...row.point.height, value: points[i].height!.value } }
          : {}),
      };
    })
  ).toEqual(points);
  expect(
    rows.map((row) => {
      const { sequence, generation, continuitySegment, ...record } = row.record;
      return record;
    })
  ).toEqual(records);
};

it('owns a frozen pin, keeps its charge through eviction, and unpins without changing revision', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 10)],
    })
  );
  const expected = reference.pin(0, null),
    bytes = reference.getState().pinnedBytes;
  const saved = histories.map((h) => keep(h.pin(0, null)));
  for (const [i, result] of saved.entries()) {
    compare(result, expected, bytes);
    expect(histories[i].getState()).toEqual(reference.getState());
  }
  apply((h) => h.configureLimits({ retentionMs: 1000, maxBytes: bytes }));
  expect(reference.getState()).toMatchObject({
    onlyPinned: true,
    pending: true,
    pinnedBytes: bytes,
    recordCount: 0,
  });
  for (const [i, history] of histories.entries()) {
    compare(keep(history.pinned()), reference.pinned(), bytes);
    compare(saved[i], expected, bytes);
    expect(history.getState()).toEqual(reference.getState());
    expect(history.hasRetainedId('a')).toBe(true);
  }
  const revision = reference.getState().revision;
  reference.unpin();
  for (const history of histories) history.unpin();
  for (const history of histories) {
    expect(history.pinned()).toBeNull();
    expect(history.getState()).toEqual(reference.getState());
    expect(history.getState()).toMatchObject({
      revision,
      pinnedBytes: 0,
      onlyPinned: false,
      pending: false,
    });
  }
});

it('rejects a one-byte-too-small pin and preserves the old pin on replacement failure', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 0)],
    })
  );
  const empty = reference.pin(-1, null),
    bytes = reference.getState().pinnedBytes;
  for (const history of histories)
    compare(keep(history.pin(-1, null)), empty, bytes);
  apply((h) => h.configureLimits({ retentionMs: 1000, maxBytes: bytes }));
  const previous = reference.pinned();
  // The out-of-range result gains another digit in its evaluation instant.
  expect(() => reference.pin(-10, null)).toThrow(RangeError);
  for (const history of histories) {
    expect(() => history.pin(-10, null)).toThrow(RangeError);
    compare(keep(history.pinned()), previous, bytes);
    expect(history.getState()).toEqual(reference.getState());
    const before = history.getState();
    expect(() =>
      history.configureLimits({ retentionMs: 0, maxBytes: bytes - 1 })
    ).toThrow(RangeError);
    expect(history.getState()).toEqual(before);
  }
});

it.each(['out-of-range', 'empty', 'gap', 'timeless'] as const)(
  'pins a %s result with the exact full-result JSON charge',
  (mode) => {
    if (mode !== 'out-of-range')
      apply((h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points:
            mode === 'empty'
              ? []
              : [
                  {
                    ...point('a', 0),
                    ...(mode === 'timeless'
                      ? {
                          metadata: {
                            kind: 'sample' as const,
                            interpolation: 'step' as const,
                            timeBasis: 'timeless' as const,
                            endInclusive: false,
                            issuedUtcTimeMs: null,
                          },
                        }
                      : {}),
                  },
                ],
        })
      );
    if (mode === 'gap') apply((h) => h.markGap('network', 1));
    const time = mode === 'gap' || mode === 'timeless' ? 1 : 0;
    const expected = reference.pin(time, null),
      bytes = reference.getState().pinnedBytes;
    expect(bytes).toBe(
      new TextEncoder().encode(JSON.stringify(expected)).length
    );
    for (const history of histories) {
      compare(keep(history.pin(time, null)), expected, bytes);
      expect(history.getState()).toEqual(reference.getState());
    }
  }
);

it('keeps clock-only pending unchanged and restricts pin-only IDs to the pinned clock and generation', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point(1, 0), point('1', 1), point(-0, 2), point('expired', 3)],
    })
  );
  reference.pin(0, null);
  for (const history of histories) keep(history.pin(0, null));
  apply((h) => h.configureClock('arrival'));
  expect(reference.getState().pending).toBe(false);
  for (const history of histories)
    expect(history.getState()).toEqual(reference.getState());
  apply((h) => h.configureClock('event'));
  const bytes = reference.getState().pinnedBytes;
  apply((h) => h.configureLimits({ retentionMs: 0, maxBytes: bytes }));
  apply((h) => h.resume());
  apply((h) =>
    h.accept({ receivedUtcTimeMs: 10, eventUtcTimeMs: 10, points: [] })
  );
  for (const history of histories) {
    for (const id of [1, '1', 0, 'expired']) {
      expect(history.hasRetainedId(id)).toBe(false);
      expect(history.hasRetainedId(id, 1)).toBe(true);
    }
    expect(history.getState()).toEqual(reference.getState());
  }
  apply((h) => h.configureClock('arrival'));
  for (const history of histories)
    expect(history.hasRetainedId(1, 1)).toBe(false);
  apply((h) => h.configureClock('event'));
  for (const history of histories)
    expect(history.hasRetainedId(1, 1)).toBe(true);
  reference.unpin();
  for (const history of histories) history.unpin();
  for (const history of histories)
    expect(history.hasRetainedId(1, 1)).toBe(false);
});

it('keeps independently acquired results alive through reset and close', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 0)],
    })
  );
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 1,
      eventUtcTimeMs: 10,
      points: [point('a', 10)],
    })
  );
  const expected = reference.pin(5, null, undefined, { maxGapMs: 10 }),
    bytes = reference.getState().pinnedBytes;
  const saved = histories.map((h) =>
    keep(h.pin(5, null, undefined, { maxGapMs: 10 }))
  );
  apply((h) => h.reset());
  for (const history of histories) {
    expect(history.pinned()).toBeNull();
    expect(history.getState()).toEqual(reference.getState());
    history.release();
  }
  for (const result of saved) compare(result, expected, bytes);
});

it('performs pin metadata and ID queries without point readback or reevaluation', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: Array.from({ length: 1000 }, (_, id) => point(id, id % 180)),
    })
  );
  reference.pin(0, null);
  for (const [i, history] of histories.entries()) {
    const core = cores[i];
    core.api.gm_live_evaluation_observe(1);
    core.api.gm_live_history_observe(1);
    keep(history.pin(0, null));
    const before = Array.from(
      core.doubles(core.api.gm_live_history_observe(0), 29)
    );
    const output = core.doubles(core.api.gm_live_evaluation_observe(0), 6)[4];
    for (let repeat = 0; repeat < 20; repeat++) {
      expect(keep(history.pinned())!.getState().count).toBe(1000);
      expect(history.getState().pinnedBytes).toBe(
        reference.getState().pinnedBytes
      );
      expect(history.hasRetainedId(999)).toBe(true);
    }
    const after = Array.from(
      core.doubles(core.api.gm_live_history_observe(0), 29)
    );
    expect(after.slice(20)).toEqual(before.slice(20));
    expect(core.doubles(core.api.gm_live_evaluation_observe(0), 6)[4]).toBe(
      output
    );
  }
});

it('does not notify for an absent unpin and notifies once for each actual pin change', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 0)],
    })
  );
  const counts = [0, 0, 0],
    all = [reference, ...histories];
  const off = all.map((history, i) => history.subscribe(() => counts[i]++));
  try {
    for (const history of all) history.unpin();
    expect(counts).toEqual([0, 0, 0]);
    reference.pin(0, null);
    for (const history of histories) keep(history.pin(0, null));
    expect(counts).toEqual([1, 1, 1]);
    for (const history of all) history.unpin();
    expect(counts).toEqual([2, 2, 2]);
    for (const history of all) history.unpin();
    expect(counts).toEqual([2, 2, 2]);
  } finally {
    for (const unsubscribe of off) unsubscribe();
  }
});

it.each(['repin', 'unpin', 'dispose', 'throw'] as const)(
  'returns the pin surviving a notification that performs %s',
  (action) => {
    apply((h) =>
      h.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point('a', 0)],
      })
    );
    apply((h) =>
      h.accept({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 10,
        points: [point('a', 10)],
      })
    );
    const all = [reference, ...histories];
    let expected: LiveHistoryEvaluation | null = null,
      bytes = 0;
    const counts: number[] = [];
    for (const [i, history] of all.entries()) {
      let calls = 0;
      const off = history.subscribe(() => {
        if (++calls !== 1) return;
        if (action === 'repin') {
          const nested = history.pin(10, null);
          if (nested && 'read' in nested) keep(nested);
        } else if (action === 'unpin') history.unpin();
        else if (action === 'dispose') history.release();
        else throw new Error('notification failed');
      });
      try {
        if (action === 'throw') {
          expect(() => history.pin(0, null)).toThrow('notification failed');
          const result = history.pinned();
          if (i === 0) {
            expected = result as LiveHistoryEvaluation;
            bytes = reference.getState().pinnedBytes;
          } else compare(keep(result as PointLiveEvaluation), expected, bytes);
        } else {
          const result = history.pin(0, null);
          if (i === 0) {
            expected = result as LiveHistoryEvaluation | null;
            bytes = action === 'dispose' ? 0 : reference.getState().pinnedBytes;
          } else
            compare(
              keep(result as PointLiveEvaluation | null),
              expected,
              bytes
            );
        }
        counts.push(calls);
      } finally {
        off();
      }
    }
    expect(counts).toEqual(
      Array(3).fill(action === 'repin' || action === 'unpin' ? 2 : 1)
    );
  }
);

it('reserves all pinned bytes before admitting receipts and notifies evicted sources after coherent shared accounting', () => {
  const limit = 900,
    options = { clock: 'event' as const, retentionMs: 1000, maxBytes: limit };
  const pool = createLiveHistoryBudget(limit),
    first = createLiveHistory(options, pool),
    second = createLiveHistory(options, pool);
  references.push(first, second);
  const nativePools = cores.map((core) =>
    createPointLiveHistoryBudget(core, limit)
  );
  budgets.push(...nativePools);
  const nativeFirst = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, nativePools[i])
  );
  const nativeSecond = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, nativePools[i])
  );
  histories.push(...nativeFirst, ...nativeSecond);
  const snapshot = {
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: [point('a', 0)],
  };
  first.accept(snapshot);
  for (const history of nativeFirst) history.accept(snapshot);
  const expected = first.pin(0, null),
    frozen = first.getState().pinnedBytes;
  for (const history of nativeFirst)
    compare(keep(history.pin(0, null)), expected, frozen);
  const observed: number[][] = [[], [], []];
  const off = [first, ...nativeFirst].map((history, i) =>
    history.subscribe(() => {
      const state = i === 0 ? pool.getState() : nativePools[i - 1].getState();
      expect(state.managedBytes).toBeLessThanOrEqual(limit);
      observed[i].push(state.managedBytes);
    })
  );
  try {
    for (let time = 1; time <= 10; time++) {
      const next = {
        receivedUtcTimeMs: time,
        eventUtcTimeMs: time,
        points: [point('b', time)],
      };
      second.accept(next);
      for (const history of nativeSecond) history.accept(next);
      for (let i = 0; i < 2; i++) {
        expect(nativeFirst[i].getState()).toEqual(first.getState());
        expect(nativeSecond[i].getState()).toEqual(second.getState());
        expect(nativePools[i].getState()).toEqual(pool.getState());
      }
    }
    expect(observed[0].length).toBeGreaterThan(0);
    expect(observed[1]).toEqual(observed[0]);
    expect(observed[2]).toEqual(observed[0]);
    expect(first.getState().onlyPinned).toBe(true);
    for (const history of nativeFirst)
      compare(keep(history.pinned()), first.pinned(), frozen);
    const large = {
      receivedUtcTimeMs: 11,
      eventUtcTimeMs: 11,
      points: [{ ...point('large', 0), attributes: { text: 'x'.repeat(600) } }],
    };
    second.accept(large);
    for (const history of nativeSecond) history.accept(large);
    expect(second.getState().recordingStatus).toBe('budget-exceeded');
    for (const history of nativeSecond)
      expect(history.getState()).toEqual(second.getState());
  } finally {
    for (const unsubscribe of off) unsubscribe();
  }
});

it('rejects a new pin when another source reserves the remaining shared budget', () => {
  const limit = 600,
    options = { clock: 'event' as const, retentionMs: 1000, maxBytes: 1000 };
  const pool = createLiveHistoryBudget(limit),
    first = createLiveHistory(options, pool),
    second = createLiveHistory(options, pool);
  references.push(first, second);
  const nativePools = cores.map((core) =>
    createPointLiveHistoryBudget(core, limit)
  );
  budgets.push(...nativePools);
  const nativeFirst = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, nativePools[i])
  );
  const nativeSecond = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, nativePools[i])
  );
  histories.push(...nativeFirst, ...nativeSecond);
  const input = {
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: [point('a', 0)],
  };
  first.accept(input);
  for (const history of nativeFirst) history.accept(input);
  first.pin(0, null);
  for (const history of nativeFirst) keep(history.pin(0, null));
  const firstBytes = first.getState().pinnedBytes;
  expect(firstBytes).toBeLessThan(limit);
  const candidate = second.evaluate(-1, null);
  expect(
    firstBytes + new TextEncoder().encode(JSON.stringify(candidate)).length
  ).toBeGreaterThan(limit);
  expect(() => second.pin(-1, null)).toThrow(RangeError);
  for (let i = 0; i < 2; i++) {
    expect(() => nativeSecond[i].pin(-1, null)).toThrow(RangeError);
    expect(nativeSecond[i].pinned()).toBeNull();
    compare(keep(nativeFirst[i].pinned()), first.pinned(), firstBytes);
    expect(nativePools[i].getState()).toEqual(pool.getState());
  }
});

it('reports onlyPinned and pending immediately when the new pin evicts its own dependency', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 0)],
    })
  );
  const evaluated = reference.evaluate(0, null),
    bytes = new TextEncoder().encode(JSON.stringify(evaluated)).length;
  apply((h) => h.configureLimits({ retentionMs: 1000, maxBytes: bytes }));
  expect(reference.getState().recordCount).toBe(1);
  const expected = reference.pin(0, null);
  expect(expected.onlyPinned).toBe(true);
  expect(reference.getState()).toMatchObject({
    pending: true,
    pinnedBytes: bytes,
    recordCount: 0,
  });
  expect(new TextEncoder().encode(JSON.stringify(expected)).length).toBe(
    bytes - 1
  );
  for (const history of histories) {
    compare(keep(history.pin(0, null)), expected, bytes);
    expect(history.getState()).toEqual(reference.getState());
  }
});

it.each([null, 9, 10])(
  'tracks a snapshot next receipt only when maxGap %s actually interpolates',
  (gap) => {
    apply((h) =>
      h.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 10,
        points: [point('a', 10)],
      })
    );
    apply((h) =>
      h.accept({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 0,
        points: [point('a', 0)],
      })
    );
    apply((h) =>
      h.accept({
        receivedUtcTimeMs: 2,
        eventUtcTimeMs: 20,
        points: [point('a', 20)],
      })
    );
    const interpolation = gap === null ? null : { maxGapMs: gap };
    const expected = reference.pin(5, null, undefined, interpolation),
      bytes = reference.getState().pinnedBytes;
    for (const history of histories)
      compare(
        keep(history.pin(5, null, undefined, interpolation)),
        expected,
        bytes
      );
    apply((h) => h.configureLimits({ retentionMs: 1, maxBytes: 1000000 }));
    expect(reference.getState().recordCount).toBe(2);
    expect(reference.pinned()!.onlyPinned).toBe(gap === 10);
    for (const history of histories) {
      compare(keep(history.pinned()), reference.pinned(), bytes);
      expect(history.getState()).toEqual(reference.getState());
    }
  }
);

it.each(['issued', 'height', 'step'] as const)(
  'retains future operation-group dependencies after %s rejects interpolation',
  (rejection) => {
    const left = {
      ...point('a', 0),
      observedUtcTimeMs: 0,
      metadata: {
        kind: 'sample' as const,
        interpolation:
          rejection === 'step' ? ('step' as const) : ('linear' as const),
        timeBasis: 'source' as const,
        endInclusive: false,
        issuedUtcTimeMs: 1,
      },
      height: {
        value: 0,
        unit: 'meters' as const,
        reference: 'left',
        placement: 'absolute' as const,
      },
    };
    const right = {
      ...left,
      lng: 10,
      observedUtcTimeMs: 10,
      metadata: {
        ...left.metadata,
        interpolation: 'linear' as const,
        issuedUtcTimeMs: rejection === 'issued' ? 2 : 1,
      },
      height: {
        ...left.height,
        value: 10,
        reference: rejection === 'height' ? 'right' : 'left',
      },
    };
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        operations: [{ kind: 'sample', point: left }],
      })
    );
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 10,
        operations: [{ kind: 'sample', point: right }],
      })
    );
    apply((h) =>
      h.acceptBatch({ receivedUtcTimeMs: 2, eventUtcTimeMs: 1, operations: [] })
    );
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 3,
        eventUtcTimeMs: 20,
        operations: [],
      })
    );
    // Move the left observation into the reconstruction base before pinning,
    // leaving its later provenance receipt newer than the future candidate.
    apply((h) =>
      h.configureLimits({
        retentionMs: 2,
        maxBytes: 1000000,
        timeDomain: 'valid-time',
      })
    );
    const expected = reference.pin(5, null, undefined, { maxGapMs: 10 }),
      bytes = reference.getState().pinnedBytes;
    expect(expected.records[0].interpolation).toBeNull();
    expect(expected.points[0].lng).toBe(0);
    for (const history of histories)
      compare(
        keep(history.pin(5, null, undefined, { maxGapMs: 10 })),
        expected,
        bytes
      );
    apply((h) => h.configureLimits({ retentionMs: 1, maxBytes: 1000000 }));
    expect(reference.pinned()!.onlyPinned).toBe(true);
    for (const history of histories) {
      compare(keep(history.pinned()), reference.pinned(), bytes);
      expect(history.getState()).toEqual(reference.getState());
    }
  }
);

it('excludes expired records from pin-only identity evidence after latest membership changes', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [
        { ...point('expired', 0), observedUtcTimeMs: 0, endUtcTimeMs: 20 },
        { ...point('visible', 1), observedUtcTimeMs: 10, endUtcTimeMs: 20 },
      ],
    })
  );
  const expected = reference.pin(10, 5),
    bytes = reference.getState().pinnedBytes;
  expect(expected.points.map((row) => row.id)).toEqual(['visible']);
  for (const history of histories)
    compare(keep(history.pin(10, 5)), expected, bytes);
  apply((h) => h.configureLimits({ retentionMs: 0, maxBytes: bytes }));
  apply((h) =>
    h.accept({ receivedUtcTimeMs: 20, eventUtcTimeMs: 20, points: [] })
  );
  expect(reference.hasRetainedId('visible')).toBe(true);
  expect(reference.hasRetainedId('expired')).toBe(false);
  for (const history of histories) {
    expect(history.hasRetainedId('visible')).toBe(true);
    expect(history.hasRetainedId('expired')).toBe(false);
    expect(history.getState()).toEqual(reference.getState());
  }
});

it.each(['budget rejection', 'invalid request', 'no request'] as const)(
  'preserves the range-cache observation made by %s',
  (mode) => {
    apply((h) => h.configureLimits({ retentionMs: 10, maxBytes: 100000 }));
    const metadata = (issued: number) => ({
      kind: 'sample' as const,
      interpolation: 'step' as const,
      timeBasis: 'source' as const,
      endInclusive: false,
      issuedUtcTimeMs: issued,
    });
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 80,
        operations: [
          {
            kind: 'sample',
            eventUtcTimeMs: 80,
            point: {
              ...point('a', 0),
              observedUtcTimeMs: 80,
              endUtcTimeMs: 1000,
              metadata: metadata(20),
            },
          },
        ],
      })
    );
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 90,
        operations: [
          {
            kind: 'sample',
            eventUtcTimeMs: 80,
            point: {
              ...point('a', 10),
              observedUtcTimeMs: 80,
              endUtcTimeMs: 100,
              metadata: metadata(10),
            },
          },
          {
            kind: 'sample',
            eventUtcTimeMs: 90,
            point: {
              ...point('b', 20),
              observedUtcTimeMs: 90,
              endUtcTimeMs: 95,
              metadata: metadata(10),
            },
          },
        ],
      })
    );
    apply((h) => h.setRecording(false));
    apply((h) =>
      h.acceptBatch({
        receivedUtcTimeMs: 2,
        eventUtcTimeMs: 90,
        operations: [
          {
            kind: 'sample',
            point: {
              ...point('large-static', 0),
              attributes: { text: 'x'.repeat(110000) },
              metadata: { ...metadata(0), timeBasis: 'timeless' },
            },
          },
        ],
      })
    );
    for (const history of [reference, ...histories]) {
      if (mode === 'budget rejection')
        expect(() => history.pin(91, null)).toThrow(RangeError);
      if (mode === 'invalid request')
        expect(() => history.pin(NaN, null)).toThrow(RangeError);
      expect(history.pinned()).toBeNull();
    }
    apply((h) =>
      h.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 100, points: [] })
    );
    const state = reference.getState();
    expect(state.range?.endUtcTimeMs).toBe(
      mode === 'budget rejection' ? 1000 : 100
    );
    for (const history of histories) expect(history.getState()).toEqual(state);
  }
);

it('validates pin arguments before replacing ownership and rejects pin access after disposal', () => {
  apply((h) =>
    h.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a', 0)],
    })
  );
  const expected = reference.pin(0, null),
    bytes = reference.getState().pinnedBytes;
  for (const history of histories) keep(history.pin(0, null));
  for (const [i, history] of histories.entries()) {
    const before = history.getState(),
      core = cores[i];
    const memory = Array.from(
      core.doubles(core.api.gm_live_evaluation_memory(), 5)
    );
    for (const time of [NaN, Infinity, 0.5, 8640000000000001])
      expect(() => history.pin(time, null)).toThrow(RangeError);
    for (const age of [-1, 0.5, Infinity, NaN])
      expect(() => history.pin(0, age)).toThrow(RangeError);
    for (const generation of [0, -1, 1.5, Infinity, NaN])
      expect(() => history.pin(0, null, generation)).toThrow(RangeError);
    for (const interpolation of [
      {},
      [],
      { maxGapMs: -1 },
      { maxGapMs: 0.5 },
      { maxGapMs: NaN },
      { maxGapMs: Infinity },
      { maxGapMs: 1, extra: true },
    ]) {
      expect(() =>
        history.pin(0, null, undefined, interpolation as { maxGapMs: number })
      ).toThrow(RangeError);
    }
    expect(history.getState()).toEqual(before);
    expect(
      Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
    ).toEqual(memory);
    compare(keep(history.pinned()), expected, bytes);
    history.release();
    expect(() => history.pin(0, null)).toThrow('disposed');
    expect(() => history.pinned()).toThrow('disposed');
    expect(() => history.unpin()).toThrow('disposed');
  }
});
