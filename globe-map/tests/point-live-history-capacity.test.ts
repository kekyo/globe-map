// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointLiveHistory,
  createPointLiveHistoryBudget,
} from '../src/point-live-history.ts';
import type { PointLiveHistory } from '../src/point-live-history-types.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

let cores: Awaited<ReturnType<typeof createCore>>[];
let contexts: ReturnType<typeof createPointHeightContext>[];
beforeAll(async () => {
  cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  contexts = cores.map((core) => createPointHeightContext(core, 'sphere'));
});
afterAll(() => {
  for (const context of contexts) context.dispose();
  for (const core of cores) {
    expect(
      Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
    ).toEqual(Array(6).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_evaluation_memory(), 5))
    ).toEqual(Array(5).fill(0));
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  }
});

// The complete legacy reference takes about three minutes to admit the late batch.
// Keep the real 200,000-row comparison and give only these capacity cases that budget.
it.each(['timeless union', 'late historical fold'] as const)(
  'evaluates 200,000 observations from a %s while keeping each input within 100,000',
  (scenario) => {
    const limit = 512 * 1024 * 1024,
      options = { clock: 'event' as const, maxBytes: limit, retentionMs: 1000 };
    const reference = createLiveHistory(
      options,
      createLiveHistoryBudget(limit)
    );
    const budgets = cores.map((core) =>
      createPointLiveHistoryBudget(core, limit)
    );
    const histories = cores.map((core, i) =>
      createPointLiveHistory(core, contexts[i], options, budgets[i])
    );
    const initial = Array.from(
      { length: 100000 },
      (_, id): PointLiveStorePoint => ({
        id,
        lng: id % 180,
        lat: 0,
        z: 0,
        observedUtcTimeMs: 0,
        attributes: { group: 'first' },
      })
    );
    const later = initial.map((value) => ({
      ...value,
      id: (value.id as number) + 100000,
      attributes: { group: 'second' },
      ...(scenario === 'timeless union'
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
    }));
    const prepare = (
      history: Pick<PointLiveHistory, 'accept' | 'acceptBatch'>
    ): void => {
      if (scenario === 'timeless union') {
        history.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: initial,
        });
        history.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          points: later,
        });
      } else {
        history.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: initial.map((point) => ({
            kind: 'sample' as const,
            point,
          })),
        });
        history.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          points: [],
        });
        history.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          operations: later.map((point) => ({
            kind: 'sample' as const,
            point,
          })),
        });
      }
    };
    try {
      prepare(reference);
      for (const history of histories) prepare(history);
      const expected = reference.evaluate(0, null);
      expect(expected.points).toHaveLength(200000);
      const { points, records, ...metadata } = expected;
      const expectedBytes = new TextEncoder().encode(
        JSON.stringify(expected)
      ).length;
      for (const [variant, history] of histories.entries()) {
        const core = cores[variant],
          before = core.doubles(core.api.gm_live_evaluation_observe(1), 6)[4];
        const result = history.selectAt(0, null);
        try {
          expect(
            core.doubles(core.api.gm_live_evaluation_observe(0), 6)[4]
          ).toBe(before);
          const { count, managedBytes, ...state } = result.getState();
          expect(count).toBe(200000);
          expect(managedBytes).toBe(expectedBytes);
          expect(state).toEqual(metadata);
          for (let first = 0; first < count; first += 25000) {
            const rows = result.read(first, 25000);
            expect(rows.map((row) => row.point)).toEqual(
              points.slice(first, first + 25000)
            );
            expect(
              rows.map((row) => {
                const { sequence, generation, continuitySegment, ...record } =
                  row.record;
                return record;
              })
            ).toEqual(records.slice(first, first + 25000));
          }
          expect(result.read(count, 0)).toEqual([]);
          expect(() => result.read(count, 1)).toThrow(RangeError);
          expect(result.read(count - 1, 1)[0].point).toEqual(points.at(-1));
        } finally {
          result.release();
        }
      }
    } finally {
      reference.release();
      for (const history of histories) history.release();
      for (const budget of budgets) budget.release();
    }
  },
  600_000
);
