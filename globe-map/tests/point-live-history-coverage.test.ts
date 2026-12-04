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
  | 'accept'
  | 'acceptSnapshots'
  | 'acceptBatch'
  | 'configureClock'
  | 'configureLimits'
  | 'setRecording'
  | 'resume'
  | 'reset'
>;
const plain = (id = 'a'): PointLiveStorePoint => ({
  id,
  lng: 0,
  lat: 0,
  z: 0,
  observedUtcTimeMs: null,
  attributes: {},
});
const point = (
  end: number,
  issued: number | null,
  id = 'a'
): PointLiveStorePoint => ({
  ...plain(id),
  observedUtcTimeMs: 0,
  endUtcTimeMs: end,
  metadata: {
    kind: 'sample',
    interpolation: 'discrete',
    timeBasis: 'source',
    endInclusive: end === 0,
    issuedUtcTimeMs: issued,
  },
});
const sample = (end: number, issued: number | null, event = 0, id = 'a') => ({
  kind: 'sample' as const,
  point: point(end, issued, id),
  eventUtcTimeMs: event,
});
const scenarios: readonly {
  name: string;
  options: PointLiveHistoryOptions;
  steps: readonly ((history: Input) => void)[];
}[] = [
  {
    name: 'collection publications replace longer old coverage at the same target',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 10,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 20,
          points: [point(100, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 19,
          points: [point(900, null)],
        }),
      (h) => h.configureClock('arrival'),
      (h) => h.configureClock('event'),
    ],
  },
  {
    name: 'same-target operation publications and deletions determine adopted coverage',
    options: {},
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [sample(1000, 10)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          operations: [sample(100, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          operations: [sample(2000, 5)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'delete', id: 'a', eventUtcTimeMs: 0 }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 4,
          eventUtcTimeMs: 0,
          operations: [sample(1500, 1)],
        }),
    ],
  },
  {
    name: 'full and empty snapshots replace only their own target group',
    options: {},
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [sample(1000, 10)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point(100, null)],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 10, points: [] }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          operations: [],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 4, eventUtcTimeMs: 0, points: [] }),
    ],
  },
  {
    name: 'receipt selection retains operations whose own event precedes the floor',
    options: { retentionMs: 10 },
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          operations: [sample(1000, 10, 0), sample(200, 10, 100, 'b')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          operations: [sample(100, 20, 0)],
        }),
    ],
  },
  {
    name: 'removing a selected newer publication reveals the older candidate and relaxing limits restores it',
    options: { retentionMs: 10 },
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 50,
          operations: [sample(100, 20)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          operations: [sample(1000, 10), sample(200, 10, 100, 'b')],
        }),
      (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 100000 }),
      (h) =>
        h.configureLimits({
          retentionMs: 10,
          maxBytes: 100000,
          timeDomain: 'valid-time',
        }),
      (h) =>
        h.configureLimits({
          retentionMs: 10,
          maxBytes: 100000,
          timeDomain: 'observation',
        }),
    ],
  },
  {
    name: 'changing latest generation recalculates coverage for the previous generation',
    options: { retentionMs: 10 },
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 80,
          operations: [sample(1000, 20, 80)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 90,
          operations: [sample(100, 10, 80), sample(95, 10, 90, 'b')],
        }),
      (h) => h.setRecording(false),
      (h) =>
        h.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 100, points: [] }),
      (h) => h.resume(),
      (h) => h.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 10, points: [] }),
    ],
  },
  {
    name: 'versioned state starts while recording is disabled and survives resume until reset',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) => h.setRecording(false),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          operations: [sample(200, 1, 10)],
        }),
      (h) => h.resume(),
      (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 100000 }),
      (h) => h.reset(),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 4,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
    ],
  },
  {
    name: 'suppressed and null collection publications do not activate adopted coverage',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 20,
          points: [plain()],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 19,
          points: [point(50, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: null,
          points: [point(50, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 21,
          points: [point(-0, null)],
        }),
    ],
  },
  {
    name: 'timeless ends do not extend versioned event coverage and empty batches preserve the group',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 1,
          points: [
            {
              ...point(1000, 1),
              metadata: { ...point(1000, 1).metadata!, timeBasis: 'timeless' },
            },
          ],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          operations: [],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          points: [point(100, null, 'b')],
        }),
    ],
  },
  {
    name: 'a null collection publication keeps raw nonversioned coverage',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: null,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 0,
          points: [point(50, null)],
        }),
    ],
  },
  {
    name: 'budget-stopped reception can activate coverage over retained receipts',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 1000 }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          points: [
            { ...plain('large'), attributes: { text: 'x'.repeat(2000) } },
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 1,
          points: [point(50, null)],
        }),
    ],
  },
  {
    name: 'published empty collection receipt alone does not activate versioned intervals',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 1,
          points: [],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          issuedUtcTimeMs: 2,
          points: [point(200, null)],
        }),
    ],
  },
  {
    name: 'an ineligible operation can activate versioned state without entering coverage',
    options: { futureToleranceMs: 0 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 1000,
          operations: [sample(2000, 1, 1000)],
        }),
    ],
  },
  {
    name: 'arrival-only collection publication activates retained event coverage',
    options: {},
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1000, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point(100, null)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: null,
          issuedUtcTimeMs: 1,
          points: [point(200, null)],
        }),
    ],
  },
  {
    name: 'batch metadata alone does not retain the snapshot baseline flag',
    options: {},
    steps: [
      (h) => h.setRecording(false),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [
            {
              kind: 'sample',
              point: { ...plain(), metadata: point(100, null).metadata },
            },
          ],
        }),
      (h) => h.setRecording(true),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [plain()],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 20,
          points: [plain()],
        }),
      (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 180 }),
    ],
  },
  {
    name: 'multiple snapshots update coverage before each intermediate budget eviction',
    options: { maxBytes: 450 },
    steps: [
      (h) =>
        h.acceptSnapshots([
          {
            receivedUtcTimeMs: 0,
            eventUtcTimeMs: 0,
            issuedUtcTimeMs: 10,
            points: [point(1000, null)],
          },
          {
            receivedUtcTimeMs: 1,
            eventUtcTimeMs: 0,
            issuedUtcTimeMs: 20,
            points: [point(100, null)],
          },
          {
            receivedUtcTimeMs: 2,
            eventUtcTimeMs: 10,
            points: [point(200, null)],
          },
        ]),
      (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 200 }),
      (h) => h.resume(),
    ],
  },
];
let cores: Awaited<ReturnType<typeof createCore>>[];
let contexts: ReturnType<typeof createPointHeightContext>[];
beforeAll(async () => {
  cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  contexts = cores.map((core) => createPointHeightContext(core, 'sphere'));
});
afterAll(() => {
  for (const context of contexts) context.dispose();
  for (const core of cores) {
    expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
      Array(10).fill(0)
    );
    expect(
      Array.from(core.doubles(core.api.gm_live_coverage_memory(), 5))
    ).toEqual(Array(5).fill(0));
  }
});
it.each(scenarios)('$name', (scenario) => {
  const options = {
    clock: 'event' as const,
    retentionMs: 1000,
    maxBytes: 100000,
    ...scenario.options,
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
  const off = histories.map((history, i) =>
    history.subscribe(() => ++notices[i])
  );
  const offReference = reference.subscribe(() => ++expectedNotices);
  try {
    for (const [step, apply] of scenario.steps.entries()) {
      apply(reference);
      for (const history of histories) apply(history);
      for (const [variant, history] of histories.entries()) {
        const label = `${scenario.name}, step=${step}, variant=${variant}`;
        expect(history.getState(), label).toEqual(reference.getState());
        expect(budgets[variant].getState(), label).toEqual(
          referenceBudget.getState()
        );
        expect(notices[variant], label).toBe(expectedNotices);
        for (const generation of [1, 2])
          expect(history.recordTimes(generation), label).toEqual(
            reference.recordTimes(generation)
          );
      }
    }
  } finally {
    offReference();
    for (const unsubscribe of off) unsubscribe();
    reference.release();
    for (const history of histories) history.release();
    for (const budget of budgets) budget.release();
  }
});

it.each(['state', 'times', 'identity', 'none'] as const)(
  'preserves the effect of a %s query on cached event coverage',
  (query) => {
    const options = {
      clock: 'event' as const,
      retentionMs: 10,
      maxBytes: 100000,
    };
    const budgets = cores.map((core) =>
      createPointLiveHistoryBudget(core, 100000)
    );
    const histories = cores.map((core, variant) =>
      createPointLiveHistory(core, contexts[variant], options, budgets[variant])
    );
    const reference = createLiveHistory(
      options,
      createLiveHistoryBudget(100000)
    );
    const all = [reference, ...histories];
    try {
      for (const history of all) {
        history.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 80,
          operations: [sample(1000, 20, 80)],
        });
        history.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 90,
          operations: [sample(100, 10, 80), sample(95, 10, 90, 'b')],
        });
        history.setRecording(false);
        if (query === 'state')
          expect(history.getState().range?.endUtcTimeMs).toBe(1000);
        if (query === 'times') expect(history.recordTimes()).toEqual([80, 90]);
        if (query === 'identity') expect(history.hasRetainedId('a')).toBe(true);
      }
      // A receipt without a retained record advances the selection floor but
      // leaves an already queried validity end cached until limits or revision change.
      for (const history of all)
        history.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 100,
          points: [],
        });
      expect(reference.getState().range).toEqual({
        startUtcTimeMs: 90,
        endUtcTimeMs: query === 'state' ? 1000 : 100,
      });
      for (const history of histories)
        expect(history.getState()).toEqual(reference.getState());
      const revision = reference.getState().revision;
      for (const history of all)
        history.configureLimits({ retentionMs: 10, maxBytes: 100000 });
      expect(reference.getState().revision).toBe(revision);
      expect(reference.getState().range?.endUtcTimeMs).toBe(100);
      for (const history of histories)
        expect(history.getState()).toEqual(reference.getState());
      for (const history of all) {
        history.resume();
        history.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          points: [],
        });
      }
      expect(
        reference
          .getState()
          .ranges.find(
            (range) => range.clock === 'event' && range.generation === 1
          )?.endUtcTimeMs
      ).toBe(1000);
      for (const history of histories)
        expect(history.getState()).toEqual(reference.getState());
    } finally {
      reference.release();
      for (const history of histories) history.release();
      for (const budget of budgets) budget.release();
    }
  }
);

it('keeps adopted coverage consistent through shared-budget eviction and atomic collection rejection', () => {
  const options = {
    clock: 'event' as const,
    maxBytes: 100000,
    retentionMs: 1000,
  };
  const budgets = cores.map((core) => createPointLiveHistoryBudget(core, 1200));
  const owners = cores.map((core, variant) =>
    [0, 1].map(() =>
      createPointLiveHistory(core, contexts[variant], options, budgets[variant])
    )
  );
  const referenceBudget = createLiveHistoryBudget(1200),
    expected = [0, 1].map(() => createLiveHistory(options, referenceBudget));
  const calls = [
      [0, 0],
      [0, 0],
    ],
    referenceCalls = [0, 0];
  let otherSourceEvictions = 0;
  const off = owners.flatMap((pair, variant) =>
    pair.map((owner, source) => owner.subscribe(() => ++calls[variant][source]))
  );
  const offReference = expected.map((owner, source) =>
    owner.subscribe(() => ++referenceCalls[source])
  );
  const steps: readonly {
    source: number;
    apply: (history: Input) => void;
    rejected?: boolean;
  }[] = [
    {
      source: 0,
      apply: (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 10,
          points: [point(1000, null)],
        }),
    },
    {
      source: 0,
      apply: (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          issuedUtcTimeMs: 20,
          points: [point(100, null)],
        }),
    },
    {
      source: 1,
      apply: (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 50,
          operations: [sample(100, 20)],
        }),
    },
    {
      source: 1,
      apply: (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 100,
          operations: [sample(1000, 10), sample(200, 10, 100, 'b')],
        }),
    },
    {
      source: 1,
      apply: (h) => h.configureLimits({ retentionMs: 10, maxBytes: 100000 }),
    },
    {
      source: 0,
      apply: (h) =>
        h.acceptSnapshots([
          {
            receivedUtcTimeMs: 4,
            eventUtcTimeMs: 10,
            issuedUtcTimeMs: 1,
            points: [point(200, null)],
          },
          {
            receivedUtcTimeMs: 5,
            eventUtcTimeMs: 20,
            issuedUtcTimeMs: 2,
            points: [point(300, null, 'b')],
          },
          {
            receivedUtcTimeMs: 6,
            eventUtcTimeMs: 10,
            issuedUtcTimeMs: 3,
            points: [],
          },
        ]),
    },
    {
      source: 1,
      apply: (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 100000 }),
    },
    {
      source: 0,
      rejected: true,
      apply: (h) =>
        h.acceptSnapshots([
          {
            receivedUtcTimeMs: 7,
            eventUtcTimeMs: 30,
            issuedUtcTimeMs: 4,
            points: [point(500, null)],
          },
          {
            receivedUtcTimeMs: 8,
            eventUtcTimeMs: 40,
            issuedUtcTimeMs: 5,
            points: [{ ...point(600, null), lat: 91 }],
          },
        ]),
    },
    { source: 1, apply: (h) => h.resume() },
    {
      source: 1,
      apply: (h) =>
        h.accept({ receivedUtcTimeMs: 7, eventUtcTimeMs: 10, points: [] }),
    },
    {
      source: 0,
      apply: (h) => h.configureLimits({ retentionMs: 1000, maxBytes: 200 }),
    },
  ];
  try {
    for (const [step, action] of steps.entries()) {
      const before = cores.map((core) =>
        Array.from(core.doubles(core.api.gm_live_coverage_memory(), 5))
      );
      const other = 1 - action.source,
        beforeOther = expected[other].getState().recordCount;
      if (action.rejected)
        expect(() => action.apply(expected[action.source])).toThrow(RangeError);
      else action.apply(expected[action.source]);
      if (expected[other].getState().recordCount < beforeOther)
        ++otherSourceEvictions;
      for (const [variant, pair] of owners.entries()) {
        if (action.rejected)
          expect(() => action.apply(pair[action.source])).toThrow(RangeError);
        else action.apply(pair[action.source]);
        for (const [source, history] of pair.entries()) {
          const label = `shared step=${step}, variant=${variant}, source=${source}`;
          expect(history.getState(), label).toEqual(
            expected[source].getState()
          );
          expect(history.recordTimes(1), label).toEqual(
            expected[source].recordTimes(1)
          );
          expect(calls[variant][source], label).toBe(referenceCalls[source]);
        }
        expect(budgets[variant].getState()).toEqual(referenceBudget.getState());
        if (action.rejected)
          expect(
            Array.from(
              cores[variant].doubles(
                cores[variant].api.gm_live_coverage_memory(),
                5
              )
            )
          ).toEqual(before[variant]);
      }
    }
    expect(otherSourceEvictions).toBeGreaterThan(0);
  } finally {
    for (const unsubscribe of [...off, ...offReference]) unsubscribe();
    for (const owner of [...expected, ...owners.flat()]) owner.release();
    for (const budget of budgets) budget.release();
  }
});
