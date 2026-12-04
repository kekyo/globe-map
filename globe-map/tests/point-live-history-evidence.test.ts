// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointLiveHistory,
  createPointLiveHistoryBudget,
} from '../src/point-live-history.ts';
import type { PointLiveHistory } from '../src/point-live-history-types.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import { getPointLiveStoreMemory } from '../src/point-live-store.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

it('matches issued suppression and retained temporal identity evidence in both native variants', async () => {
  const cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  const contexts = cores.map((core) =>
    createPointHeightContext(core, 'sphere')
  );
  const point: PointLiveStorePoint = {
    id: 1,
    lng: 1,
    lat: 0,
    z: 0,
    observedUtcTimeMs: null,
    attributes: {},
  };
  const timeless: PointLiveStorePoint = {
    ...point,
    metadata: {
      kind: 'sample',
      timeBasis: 'timeless',
      interpolation: 'discrete',
      endInclusive: false,
      issuedUtcTimeMs: null,
    },
  };
  type Input = Pick<
    PointLiveHistory,
    | 'accept'
    | 'acceptSnapshots'
    | 'acceptBatch'
    | 'resume'
    | 'configureLimits'
    | 'setRecording'
  >;
  type Step = {
    readonly run: (history: Input) => void;
    readonly rejected?: boolean;
  };
  const cases: readonly {
    readonly name: string;
    readonly steps: readonly Step[];
  }[] = [
    {
      name: 'collection issue property and atomic suppression',
      steps: [
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 100,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 20,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 1,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 19,
              points: [{ ...point, lng: 9 }],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 2,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: null,
              points: [],
            }),
        },
        {
          rejected: true,
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 3,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 0,
              points: [{ ...point, lat: 91 }],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 101,
              eventUtcTimeMs: 10,
              points: [{ ...point, lng: 2 }],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 102,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 19,
              points: [],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 103,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 20,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 104,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 50,
              points: [{ ...point, lng: 3 }],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 105,
              eventUtcTimeMs: 20,
              issuedUtcTimeMs: 1,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 90,
              eventUtcTimeMs: 10,
              issuedUtcTimeMs: 49,
              points: [],
            }),
        },
        {
          run: (history) =>
            history.acceptSnapshots([
              {
                receivedUtcTimeMs: 90,
                eventUtcTimeMs: 10,
                issuedUtcTimeMs: 49,
                points: [],
              },
              {
                receivedUtcTimeMs: 107,
                eventUtcTimeMs: 30,
                issuedUtcTimeMs: 1,
                points: [point],
              },
              {
                receivedUtcTimeMs: 93,
                eventUtcTimeMs: 30,
                issuedUtcTimeMs: 0,
                points: [],
              },
            ]),
        },
        {
          rejected: true,
          run: (history) =>
            history.acceptSnapshots([
              { receivedUtcTimeMs: 108, eventUtcTimeMs: 40, points: [] },
              {
                receivedUtcTimeMs: 109,
                eventUtcTimeMs: 30,
                issuedUtcTimeMs: 0,
                points: [{ ...point, lat: 91 }],
              },
            ]),
        },
        { run: (history) => history.setRecording(false) },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 110,
              eventUtcTimeMs: 30,
              issuedUtcTimeMs: 200,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 95,
              eventUtcTimeMs: 30,
              issuedUtcTimeMs: 199,
              points: [],
            }),
        },
        { run: (history) => history.resume() },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 111,
              eventUtcTimeMs: 30,
              issuedUtcTimeMs: 0,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 112,
              eventUtcTimeMs: null,
              issuedUtcTimeMs: -100,
              points: [point],
            }),
        },
      ],
    },
    {
      name: 'snapshot timeless proof survives latest replacement and generation changes',
      steps: [
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 0,
              eventUtcTimeMs: null,
              points: [timeless],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 1,
              eventUtcTimeMs: null,
              points: [timeless],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 2,
              eventUtcTimeMs: null,
              points: [],
            }),
        },
        {
          rejected: true,
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 3,
              eventUtcTimeMs: null,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 3,
              eventUtcTimeMs: null,
              points: [{ ...point, id: '1' }],
            }),
        },
        {
          rejected: true,
          run: (history) =>
            history.acceptBatch({
              receivedUtcTimeMs: 4,
              eventUtcTimeMs: 10000,
              operations: [{ kind: 'delete', id: 1 }],
            }),
        },
        { run: (history) => history.resume() },
        {
          rejected: true,
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 4,
              eventUtcTimeMs: null,
              points: [point],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 5,
              eventUtcTimeMs: null,
              points: [],
            }),
        },
        {
          run: (history) =>
            history.configureLimits({ maxBytes: 100000, retentionMs: 0 }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 6,
              eventUtcTimeMs: null,
              points: [point],
            }),
        },
      ],
    },
    ...(['snapshot', 'sample', 'delete'] as const).map((kind) => ({
      name: `retained ${kind} timestamped proof`,
      steps: [
        {
          run: (history: Input) =>
            kind === 'snapshot'
              ? history.accept({
                  receivedUtcTimeMs: 0,
                  eventUtcTimeMs: null,
                  points: [point],
                })
              : history.acceptBatch({
                  receivedUtcTimeMs: 0,
                  eventUtcTimeMs: 10000,
                  operations: [
                    kind === 'sample' ? { kind, point } : { kind, id: 1 },
                  ],
                }),
        },
        {
          run: (history: Input) =>
            history.accept({
              receivedUtcTimeMs: 1,
              eventUtcTimeMs: null,
              points: [],
            }),
        },
        {
          rejected: true,
          run: (history: Input) =>
            history.accept({
              receivedUtcTimeMs: 2,
              eventUtcTimeMs: null,
              points: [timeless],
            }),
        },
        {
          run: (history: Input) =>
            history.configureLimits({ maxBytes: 100000, retentionMs: 0 }),
        },
        {
          run: (history: Input) =>
            history.accept({
              receivedUtcTimeMs: 2,
              eventUtcTimeMs: null,
              points: [timeless],
            }),
        },
      ],
    })),
    {
      name: 'skipped rows still participate in whole-unit timeless validation',
      steps: [
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 0,
              eventUtcTimeMs: 0,
              issuedUtcTimeMs: 10,
              points: [],
            }),
        },
        {
          rejected: true,
          run: (history) =>
            history.acceptSnapshots([
              {
                receivedUtcTimeMs: 1,
                eventUtcTimeMs: 0,
                issuedUtcTimeMs: 0,
                points: [timeless],
              },
              { receivedUtcTimeMs: 2, eventUtcTimeMs: 2, points: [point] },
            ]),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 1,
              eventUtcTimeMs: 0,
              issuedUtcTimeMs: 0,
              points: [timeless],
            }),
        },
        {
          run: (history) =>
            history.accept({
              receivedUtcTimeMs: 3,
              eventUtcTimeMs: 3,
              points: [point],
            }),
        },
      ],
    },
  ];
  try {
    // Preserve all three global receipt sequences across cases so byte charges
    // include the same decimal sequence digits after successful and rejected units.
    for (const scenario of cases) {
      const options = {
        maxBytes: 100000,
        retentionMs: 1000,
        checkpointInterval: 4,
        futureToleranceMs: 0,
      };
      const budgets = cores.map((core) =>
        createPointLiveHistoryBudget(core, 100000)
      );
      const histories = cores.map((core, index) =>
        createPointLiveHistory(core, contexts[index], options, budgets[index])
      );
      const referenceBudget = createLiveHistoryBudget(100000),
        reference = createLiveHistory(options, referenceBudget);
      const notices = [0, 0];
      let expectedNotices = 0;
      const offs = histories.map((history, index) =>
        history.subscribe(() => notices[index]++)
      );
      const offReference = reference.subscribe(() => expectedNotices++);
      try {
        for (const [step, action] of scenario.steps.entries()) {
          const label = `${scenario.name}, step ${step}`;
          if (action.rejected)
            expect(() => action.run(reference), label).toThrow(RangeError);
          else action.run(reference);
          for (const history of histories) {
            if (action.rejected)
              expect(() => action.run(history), label).toThrow(RangeError);
            else action.run(history);
          }
          for (const clock of ['arrival', 'event'] as const) {
            reference.configureClock(clock);
            const expected = reference.latestChanges(null);
            for (const [variant, history] of histories.entries()) {
              history.configureClock(clock);
              expect(budgets[variant].getState(), label).toEqual(
                referenceBudget.getState()
              );
              expect(notices[variant], label).toBe(expectedNotices);
              expect(history.recordTimes(), label).toEqual(
                reference.recordTimes()
              );
              const selection = history.selectLatest(null, true, false);
              try {
                const actual = selection.read().map((change) => {
                  if (!change.record) return change;
                  const {
                    sequence: _sequence,
                    generation: _generation,
                    continuitySegment: _continuity,
                    ...record
                  } = change.record;
                  return {
                    ...change,
                    record: { ...record, interpolation: null },
                  };
                });
                expect(actual, `${label}, ${clock}, ${variant}`).toEqual(
                  expected.changes
                );
                expect(selection.getState().reset, label).toBe(expected.reset);
              } finally {
                selection.release();
              }
              expect(
                history.getState(),
                `${label}, ${clock}, ${variant}`
              ).toEqual(reference.getState());
              for (const generation of [1, 2])
                for (const id of [1, '1'])
                  expect(history.hasRetainedId(id, generation), label).toBe(
                    reference.hasRetainedId(id, generation)
                  );
            }
          }
        }
      } finally {
        offReference();
        for (const off of offs) off();
        reference.release();
        for (const history of histories) history.release();
        for (const budget of budgets) budget.release();
      }
    }
  } finally {
    for (const context of contexts) context.dispose();
    for (const core of cores)
      expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
        Array(10).fill(0)
      );
  }
});

it.each(['scalar', 'simd'] as const)(
  'shares %s retained evidence across identical snapshots and changes one ID at a time',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'sphere');
    const budget = createPointLiveHistoryBudget(core, 10_000_000);
    const history = createPointLiveHistory(
      core,
      context,
      { maxBytes: 10_000_000, checkpointInterval: 1000 },
      budget
    );
    const points = Array.from({ length: 1000 }, (_, id) => ({
      id,
      lng: id / 10,
      lat: 0,
      z: 0,
      observedUtcTimeMs: null,
      attributes: {},
    }));
    try {
      history.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points });
      const firstCharge = history.getState().managedBytes;
      const evidenceBytes = core.doubles(
        core.api.gm_live_history_memory(),
        5
      )[3];
      for (let index = 1; index < 30; index++) {
        history.accept({
          receivedUtcTimeMs: index,
          eventUtcTimeMs: index,
          points,
        });
        expect(history.getState().managedBytes).toBe(firstCharge + index * 96);
        expect(core.doubles(core.api.gm_live_history_memory(), 5)[3]).toBe(
          evidenceBytes
        );
        expect(getPointLiveStoreMemory(core).observations).toBeLessThanOrEqual(
          2000
        );
      }
      const before = Array.from(
        core.doubles(core.api.gm_live_history_observe(1), 9)
      );
      history.acceptBatch({
        receivedUtcTimeMs: 30,
        eventUtcTimeMs: 30,
        operations: [{ kind: 'sample', point: { ...points[777], lng: 12 } }],
      });
      const work = Array.from(
        core.doubles(core.api.gm_live_history_observe(0), 9),
        (value, index) => value - before[index]
      );
      expect(work[0]).toBe(1);
      expect(work.slice(2, 5)).toEqual([0, 0, 0]);
      expect(work[6]).toBeLessThan(30);
      expect(work[7]).toBeLessThan(100);
      expect(work[8]).toBe(1);
      expect(getPointLiveStoreMemory(core)).toMatchObject({
        keys: 1000,
        temporaryBytes: 0,
      });
      expect(getPointLiveStoreMemory(core).observations).toBeLessThanOrEqual(
        2001
      );
    } finally {
      history.release();
      budget.release();
      context.dispose();
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 5))
      ).toEqual(Array(5).fill(0));
      expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
        Array(10).fill(0)
      );
    }
  }
);
