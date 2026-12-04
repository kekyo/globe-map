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
import type { PointId } from '../src/types.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type Input = Pick<
  PointLiveHistory,
  'accept' | 'acceptBatch' | 'configureLimits' | 'resume'
>;
const point = (id: PointId, lng = 0): PointLiveStorePoint => ({
  id,
  lng,
  lat: 0,
  z: 0,
  observedUtcTimeMs: null,
  attributes: {},
});
const sample = (id: PointId, eventUtcTimeMs: number) => ({
  kind: 'sample' as const,
  point: point(id),
  eventUtcTimeMs,
});
const timeless: PointLiveStorePoint = {
  ...point('static'),
  metadata: {
    kind: 'sample',
    interpolation: 'discrete',
    timeBasis: 'timeless',
    endInclusive: false,
    issuedUtcTimeMs: null,
  },
};
const scenarios: readonly {
  name: string;
  options: PointLiveHistoryOptions;
  ids: readonly PointId[];
  steps: readonly ((history: Input) => void)[];
}[] = [
  {
    name: 'retained times apply a second native-time floor after selecting receipts',
    options: { retentionMs: 10 },
    ids: ['a', 'b', 'excluded', 'static', 'new'],
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 90,
          operations: [sample('a', 80), sample('b', 90)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 85,
          operations: [sample('excluded', 85)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 100,
          operations: [{ kind: 'sample', point: timeless }],
        }),
      (h) => h.resume(),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          points: [point('new')],
        }),
    ],
  },
  {
    name: 'selected timeless-only receipts retain IDs without contributing native times',
    options: { retentionMs: 10 },
    ids: ['static', 'new'],
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          operations: [{ kind: 'sample', point: timeless }],
        }),
      (h) => h.resume(),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('new')],
        }),
    ],
  },
  {
    name: 'filtered negative-zero receipts do not change selected operation range signs',
    options: { retentionMs: 100 },
    ids: ['negative', 'zero', 'maximum', 'static', 'new'],
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: -0,
          points: [point('negative')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          operations: [sample('zero', -0), sample('maximum', 100)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 200,
          operations: [{ kind: 'sample', point: timeless }],
        }),
      (h) => h.resume(),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          points: [point('new')],
        }),
    ],
  },
  {
    name: 'retained membership follows snapshot deltas across unselected operation receipts',
    options: { retentionMs: 5 },
    ids: [1, '1'],
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point(1), point('1')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          operations: [
            { kind: 'delete', id: 1 },
            { kind: 'delete', id: '1' },
          ],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 20, points: [] }),
      (h) => h.configureLimits({ retentionMs: 1, maxBytes: 1_000_000 }),
    ],
  },
  {
    name: 'snapshot conflicts compare the last same-event operation receipt state',
    options: {},
    ids: ['a', 'b'],
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a'), point('b')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          operations: [{ kind: 'sample', point: point('a', 10) }],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          points: [point('a', 10), point('b')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 20,
          operations: [{ kind: 'sample', point: point('a', 20) }],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 4,
          eventUtcTimeMs: 10,
          points: [point('a', 10), point('b', 1)],
        }),
    ],
  },
  {
    name: 'same-event batch roots contain adopted values after rejecting a lower point publication',
    options: {},
    ids: ['a'],
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            {
              ...point('a'),
              observedUtcTimeMs: 0,
              metadata: {
                ...timeless.metadata!,
                timeBasis: 'source',
                issuedUtcTimeMs: 20,
              },
            },
          ],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          operations: [
            {
              kind: 'sample',
              point: {
                ...point('a', 10),
                observedUtcTimeMs: 0,
                metadata: {
                  ...timeless.metadata!,
                  timeBasis: 'source',
                  issuedUtcTimeMs: 10,
                },
              },
            },
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          points: [
            {
              ...point('a'),
              observedUtcTimeMs: 0,
              metadata: {
                ...timeless.metadata!,
                timeBasis: 'source',
                issuedUtcTimeMs: 20,
              },
            },
          ],
        }),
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
  for (const core of cores)
    expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
      Array(10).fill(0)
    );
  for (const core of cores)
    expect(
      Array.from(core.doubles(core.api.gm_live_times_memory(), 5))
    ).toEqual(Array(5).fill(0));
});

it.each(scenarios)('$name', (scenario) => {
  const options = {
    clock: 'event' as const,
    retentionMs: 600000,
    maxBytes: 1_000_000,
    ...scenario.options,
  };
  const budgets = cores.map((core) =>
    createPointLiveHistoryBudget(core, 1_000_000)
  );
  const histories = cores.map((core, index) =>
    createPointLiveHistory(core, contexts[index], options, budgets[index])
  );
  const referenceBudget = createLiveHistoryBudget(1_000_000),
    reference = createLiveHistory(options, referenceBudget);
  try {
    for (const [step, apply] of scenario.steps.entries()) {
      apply(reference);
      for (const history of histories) apply(history);
      for (const [variant, history] of histories.entries()) {
        const label = `${scenario.name}, step=${step}, variant=${variant}`;
        for (const generation of [1, 2]) {
          expect(
            history.recordTimes(generation),
            `${label}, generation=${generation}`
          ).toEqual(reference.recordTimes(generation));
          for (const id of scenario.ids)
            expect(
              history.hasRetainedId(id, generation),
              `${label}, generation=${generation}, id=${typeof id}:${id}`
            ).toBe(reference.hasRetainedId(id, generation));
        }
        expect(history.getState(), label).toEqual(reference.getState());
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
});
