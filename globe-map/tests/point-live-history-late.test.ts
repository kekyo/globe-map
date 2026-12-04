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
import type {
  PointLiveHistory,
  PointLiveHistoryOptions,
} from '../src/point-live-history-types.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import { getPointLiveStoreMemory } from '../src/point-live-store.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type Input = Pick<
  PointLiveHistory,
  'accept' | 'acceptSnapshots' | 'acceptBatch' | 'markGap' | 'resume'
>;
const point = (id: string, lng: number): PointLiveStorePoint => ({
  id,
  lng,
  lat: 0,
  z: 0,
  observedUtcTimeMs: null,
  attributes: {},
});
const sample = (id: string, lng: number, eventUtcTimeMs: number) => ({
  kind: 'sample' as const,
  point: point(id, lng),
  eventUtcTimeMs,
});
const zeroPoint = (end: boolean): PointLiveStorePoint => ({
  id: -0,
  lng: -0,
  lat: -0,
  z: -0,
  observedUtcTimeMs: -0,
  ...(end ? { endUtcTimeMs: -0 } : {}),
  segment: -0,
  height: {
    value: -0,
    unit: 'meters',
    placement: 'absolute',
    reference: 'zero',
  },
  attributes: { zero: -0, other: 'unchanged' },
  metadata: {
    kind: 'sample',
    interpolation: 'application',
    timeBasis: 'source',
    endInclusive: true,
    issuedUtcTimeMs: -0,
  },
});
const cases: readonly {
  name: string;
  options: PointLiveHistoryOptions;
  steps: readonly ((history: Input) => void)[];
}[] = [
  {
    name: 'late full snapshots preserve continuous births and split discovered deletions',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1000,
          eventUtcTimeMs: 100,
          points: [point('a', 1)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2000,
          eventUtcTimeMs: 300,
          points: [point('a', 3)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3000,
          eventUtcTimeMs: 50,
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({ receivedUtcTimeMs: 4000, eventUtcTimeMs: 200, points: [] }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 5000,
          eventUtcTimeMs: 400,
          points: [point('a', 4)],
        }),
    ],
  },
  {
    name: 'late deletion keeps the future value with a new lifetime',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0), point('b', 0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          operations: [sample('a', 20, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 10,
          operations: [{ kind: 'delete', id: 'a' }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 30,
          operations: [sample('a', 30, 30)],
        }),
    ],
  },
  {
    name: 'late snapshot membership applies before later per-ID operations',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0), point('b', 0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          operations: [sample('a', 20, 20)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 10,
          points: [point('a', 10)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 30,
          operations: [sample('b', 30, 30)],
        }),
    ],
  },
  {
    name: 'an earlier operation sequence preserves birth after a late snapshot',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0), point('b', 0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          operations: [sample('a', 20, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 10,
          operations: [{ kind: 'delete', id: 'a' }],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 15,
          points: [point('a', 15)],
        }),
    ],
  },
  {
    name: 'expired future history does not replace a still-known latest value',
    options: { retentionMs: 150 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 40,
          operations: [sample('a', 40, 40)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 5,
          operations: [sample('b', 5, 5)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 10,
          operations: [sample('b', 10, 10)],
        }),
    ],
  },
  {
    name: 'late continuous snapshots keep a birth after baseline eviction',
    options: { retentionMs: 100 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 100,
          points: [point('a', 2)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 150,
          eventUtcTimeMs: 150,
          points: [point('a', 3)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 160,
          eventUtcTimeMs: 120,
          points: [point('a', 4)],
        }),
    ],
  },
  {
    name: 'a late snapshot outside historical coverage does not rename latest births',
    options: { retentionMs: 50 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 90,
          points: [point('a', 1)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          points: [point('a', 2)],
        }),
      (h) =>
        h.accept({ receivedUtcTimeMs: 1000, eventUtcTimeMs: 95, points: [] }),
    ],
  },
  {
    name: 'a new batch follows snapshot-only late lifetime correction',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 1)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          points: [point('a', 2)],
        }),
      (h) =>
        h.accept({ receivedUtcTimeMs: 200, eventUtcTimeMs: 10, points: [] }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 30,
          operations: [sample('a', 3, 30)],
        }),
    ],
  },
  {
    name: 'a snapshot collection observes preceding unpublished lifetime corrections',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 30,
          eventUtcTimeMs: 30,
          points: [point('a', 30)],
        }),
      (h) =>
        h.acceptSnapshots([
          { receivedUtcTimeMs: 100, eventUtcTimeMs: 20, points: [] },
          {
            receivedUtcTimeMs: 200,
            eventUtcTimeMs: 40,
            points: [point('a', 40)],
          },
        ]),
    ],
  },
  {
    name: 'an unrelated batch clears the snapshot-only display lifetime override',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0), point('b', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 30,
          eventUtcTimeMs: 30,
          points: [point('a', 30), point('b', 30)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          points: [point('b', 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 40,
          operations: [sample('b', 40, 40)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 50,
          points: [point('a', 50), point('b', 50)],
        }),
    ],
  },
  {
    name: 'duplicate late operations retain source order across a late full snapshot',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0), point('b', 0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          operations: [sample('a', 20, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 30,
          operations: [sample('b', 30, 30)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 300,
          eventUtcTimeMs: 10,
          operations: [
            { kind: 'delete', id: 'a' },
            sample('c', 10, 10),
            sample('a', 11, 11),
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 400,
          eventUtcTimeMs: 15,
          points: [point('c', 15), point('a', 15)],
        }),
    ],
  },
  {
    name: 'late event reconstruction preserves JSON negative-zero normalization',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', -0)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 20,
          operations: [sample('a', -0, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: 10,
          operations: [{ kind: 'delete', id: 'a' }],
        }),
    ],
  },
  ...[false, true].map((end) => ({
    name: `late reconstruction normalizes all JSON number fields, end=${end}`,
    options: {},
    steps: [
      (h: Input) =>
        h.accept({
          receivedUtcTimeMs: -100,
          eventUtcTimeMs: -100,
          points: [zeroPoint(end)],
        }),
      (h: Input) =>
        h.acceptBatch({
          receivedUtcTimeMs: -0,
          eventUtcTimeMs: -0,
          operations: [
            { kind: 'sample', point: zeroPoint(end), eventUtcTimeMs: -0 },
          ],
        }),
      (h: Input) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: -10,
          operations: [{ kind: 'delete', id: -0 }],
        }),
      (h: Input) =>
        h.acceptBatch({
          receivedUtcTimeMs: 200,
          eventUtcTimeMs: -0,
          operations: [
            { kind: 'sample', point: zeroPoint(end), eventUtcTimeMs: -0 },
          ],
        }),
    ],
  })),
];

let cores: Awaited<ReturnType<typeof createCore>>[];
let contexts: ReturnType<typeof createPointHeightContext>[];
beforeAll(async () => {
  cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  contexts = cores.map((core) => createPointHeightContext(core, 'sphere'));
});
afterAll(() => {
  for (const context of contexts) context.dispose();
  for (const core of cores)
    expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
      Array(10).fill(0)
    );
});

it.each(cases)('$name', (scenario) => {
  for (const clock of ['arrival', 'event'] as const) {
    const options = {
      maxBytes: 1_000_000,
      retentionMs: 600000,
      ...scenario.options,
      clock,
    };
    const budgets = cores.map((core) =>
      createPointLiveHistoryBudget(core, 1_000_000)
    );
    const histories = cores.map((core, index) =>
      createPointLiveHistory(core, contexts[index], options, budgets[index])
    );
    const referenceBudget = createLiveHistoryBudget(1_000_000);
    const reference = createLiveHistory(options, referenceBudget);
    try {
      for (const [step, run] of scenario.steps.entries()) {
        run(reference);
        for (const history of histories) run(history);
        const expected = reference.latestChanges(null);
        for (const [variant, history] of histories.entries()) {
          const label = `${scenario.name}, ${step}, ${clock}, ${variant}`;
          const selected = history.selectLatest(null, true, false);
          try {
            const actual = selected.read().map((change) => {
              if (!change.record) return change;
              const {
                sequence: _sequence,
                generation: _generation,
                continuitySegment: _continuity,
                ...record
              } = change.record;
              return { ...change, record: { ...record, interpolation: null } };
            });
            expect(actual, label).toEqual(expected.changes);
            expect(selected.getState().reset, label).toBe(expected.reset);
          } finally {
            selected.release();
          }
          expect(history.getState(), label).toEqual(reference.getState());
          const full = history.selectLatest(null, false, false);
          try {
            const rows = full.read(),
              latest = reference.latest(null);
            expect(
              rows.map((change) => change.point),
              label
            ).toEqual(latest.points);
            expect(
              rows.map((change) => {
                if (!change.record) return null;
                const {
                  sequence: _sequence,
                  generation: _generation,
                  continuitySegment: _continuity,
                  ...record
                } = change.record;
                return { ...record, interpolation: null };
              }),
              label
            ).toEqual(latest.records);
          } finally {
            full.release();
          }
          expect(history.recordTimes(), label).toEqual(reference.recordTimes());
          expect(budgets[variant].getState(), label).toEqual(
            referenceBudget.getState()
          );
        }
      }
    } finally {
      reference.release();
      for (const history of histories) history.release();
      for (const budget of budgets) budget.release();
    }
  }
});
