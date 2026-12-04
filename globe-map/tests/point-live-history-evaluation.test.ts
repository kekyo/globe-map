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
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type Input = Pick<
  PointLiveHistory,
  | 'accept'
  | 'acceptSnapshots'
  | 'acceptBatch'
  | 'configureLimits'
  | 'markGap'
  | 'setRecording'
  | 'resume'
>;
const point = (id: string | number, x = 0): PointLiveStorePoint => ({
  id,
  lng: x,
  lat: 0,
  z: 0,
  attributes: {},
  observedUtcTimeMs: null,
});
const interval = (
  id: string,
  end: number,
  issued: number | null = null
): PointLiveStorePoint => ({
  ...point(id),
  observedUtcTimeMs: 0,
  endUtcTimeMs: end,
  metadata: {
    kind: 'interval',
    interpolation: 'step',
    timeBasis: 'source',
    endInclusive: false,
    issuedUtcTimeMs: issued,
  },
});
const scenarios: readonly {
  name: string;
  options?: PointLiveHistoryOptions;
  steps: readonly ((history: Input) => void)[];
  times: readonly number[];
  age?: number | null;
  generations?: readonly number[];
}[] = [
  {
    name: 'empty history and unknown generations',
    steps: [],
    times: [-1, 0, 10],
    generations: [1, 2],
  },
  {
    name: 'future event receipts update a continuous chosen lifetime',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          points: [point('a', 100)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point('a')],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 50,
          points: [point('a', 50)],
        }),
    ],
    times: [-1, 0, 25, 50, 100, 101],
  },
  {
    name: 'late empty snapshots split historical lifetimes',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          points: [point('a', 100)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point('a')],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 50, points: [] }),
    ],
    times: [0, 25, 50, 100],
  },
  {
    name: 'same-time snapshot uses the last receipt and original typed-ID order',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('z'), point(1), point('1')],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point('1', 1), point('z', 2), point(1, 3)],
        }),
    ],
    times: [0, 1],
  },
  {
    name: 'snapshot deltas preserve insertion order and append reintroduced IDs',
    options: { checkpointInterval: 2 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('z'), point('a'), point('b')],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('b', 1), point('z', 2)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 20,
          points: [point('a', 3), point('b', 4), point('z', 5)],
        }),
    ],
    times: [0, 10, 20],
  },
  {
    name: 'recorded JSON normalizes observation zeros and retains collection receipt zeros',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: -0,
          eventUtcTimeMs: -0,
          points: [
            {
              ...point(-0, -0),
              lat: -0,
              z: -0,
              observedUtcTimeMs: -0,
              segment: -0,
              attributes: {
                zero: -0,
                '\ufeffkey': '\ufeffvalue',
                ['__proto__']: 'safe',
                absent: null,
                flag: true,
                small: 5e-324,
                quote: '"\\\n',
              },
              height: {
                value: -0,
                unit: 'feet',
                reference: 'datum\ud800',
                placement: 'absolute',
              },
            },
          ],
        }),
    ],
    times: [-0, 0],
  },
  {
    name: 'observation age expires only beyond the inclusive maximum',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            { ...point('observed'), observedUtcTimeMs: -5 },
            point('fallback'),
          ],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 20, points: [] }),
    ],
    times: [0, 5, 6, 10, 11],
    age: 10,
  },
  {
    name: 'snapshot gap precedes coverage and recovery starts a new lifetime',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a')],
        }),
      (h) => h.markGap('network', 10),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 20,
          points: [point('a', 20)],
        }),
    ],
    times: [0, 5, 9, 10, 19, 20, 21],
  },
  {
    name: 'incomplete batches preserve per-ID receipts and canonical operation order',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [
            { kind: 'sample', point: point('a') },
            { kind: 'sample', point: point('b', 1) },
          ],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          operations: [
            { kind: 'delete', id: 'a' },
            { kind: 'sample', point: point('a', 2) },
          ],
        }),
    ],
    times: [0, 5, 10, 11],
  },
  {
    name: 'native folding keeps operations in receipt-floor-excluded frames',
    options: { retentionMs: 10 },
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: interval('old', 1000) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 100,
          operations: [
            {
              kind: 'sample',
              point: interval('new', 1000),
              eventUtcTimeMs: 100,
            },
          ],
        }),
    ],
    times: [89, 100, 105, 999, 1000],
  },
  {
    name: 'empty batches advance chosen receipt without clearing values',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [interval('a', 100)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          operations: [],
        }),
    ],
    times: [0, 9, 10, 50, 100],
  },
  {
    name: 'nonempty all-ineligible batches do not create an event unit',
    options: { futureToleranceMs: 0 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [interval('a', 100)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 10,
          operations: [
            {
              kind: 'sample',
              point: interval('b', 1000),
              eventUtcTimeMs: 1000,
            },
          ],
        }),
    ],
    times: [0, 10, 50, 100],
  },
  {
    name: 'rejected lower publication still advances selected receipt metadata',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: interval('a', 100, 20) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          operations: [
            { kind: 'sample', point: { ...interval('a', 100, 10), lng: 10 } },
          ],
        }),
    ],
    times: [0, 50, 100],
  },
  {
    name: 'same-time delete and sample create a new native lifetime',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: interval('a', 100, 20) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          operations: [
            { kind: 'delete', id: 'a' },
            { kind: 'sample', point: interval('a', 100, 1) },
          ],
        }),
    ],
    times: [0, 50],
  },
  {
    name: 'native snapshots replace membership while empty batches preserve completeness',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: point('a') }],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('b'), point('a', 10)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 20,
          operations: [],
        }),
      (h) => h.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 30, points: [] }),
    ],
    times: [0, 10, 20, 30],
  },
  {
    name: 'native gap status and future boundary retain recorded coverage',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: point('a') }],
        }),
      (h) => h.markGap('network', 10),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 20,
          points: [point('a', 20)],
        }),
    ],
    times: [-1, 0, 9, 10, 19, 20, 21],
  },
  {
    name: 'retention promotes checkpoint membership and native reconstruction bases',
    options: { retentionMs: 10, checkpointInterval: 2 },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a'), point('b')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 5,
          eventUtcTimeMs: 5,
          operations: [{ kind: 'sample', point: point('a', 5) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 15,
          eventUtcTimeMs: 15,
          operations: [{ kind: 'sample', point: point('c', 15) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 20,
          eventUtcTimeMs: 20,
          operations: [],
        }),
    ],
    times: [0, 5, 10, 15, 20],
  },
  {
    name: 'an operation in another generation switches the owner evaluation path',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          points: [point('a', 100)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 0,
          points: [point('a')],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 50,
          points: [point('a', 50)],
        }),
      (h) => h.resume(),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          operations: [],
        }),
    ],
    times: [0, 10, 25, 50, 100],
    generations: [1, 2],
  },
  {
    name: 'arrival order and receipt rollback stay distinct from event order',
    options: { clock: 'arrival' },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 100,
          points: [point('a', 100)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 20,
          eventUtcTimeMs: 0,
          points: [point('a')],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 15,
          eventUtcTimeMs: 50,
          operations: [{ kind: 'sample', point: point('a', 50) }],
        }),
    ],
    times: [9, 10, 15, 20, 21],
  },
  {
    name: 'operation event zeros are normalized separately from collection receipts',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: -0,
          eventUtcTimeMs: -0,
          operations: [
            { kind: 'sample', point: point(-0, -0), eventUtcTimeMs: -0 },
          ],
        }),
    ],
    times: [-0, 0],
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
it.each(scenarios)('$name', (scenario) => {
  const options = {
    clock: 'event' as const,
    retentionMs: 1000,
    maxBytes: 100000,
    ...scenario.options,
  };
  const reference = createLiveHistory(options, createLiveHistoryBudget(100000));
  const budgets = cores.map((core) =>
    createPointLiveHistoryBudget(core, 100000)
  );
  const histories = cores.map((core, i) =>
    createPointLiveHistory(core, contexts[i], options, budgets[i])
  );
  try {
    for (const apply of scenario.steps) {
      apply(reference);
      for (const history of histories) apply(history);
    }
    for (const generation of scenario.generations ?? [1])
      for (const time of scenario.times) {
        const expected = reference.evaluate(
          time,
          scenario.age ?? null,
          generation
        );
        for (const [variant, history] of histories.entries()) {
          const core = cores[variant],
            label = `${scenario.name}, variant=${variant}, time=${time}, generation=${generation}`;
          const previousOutput = core.doubles(
            core.api.gm_live_evaluation_observe(1),
            6
          )[4];
          const selected = history.selectAt(
            time,
            scenario.age ?? null,
            generation
          );
          try {
            expect(
              core.doubles(core.api.gm_live_evaluation_observe(0), 6)[4] -
                previousOutput,
              label
            ).toBe(0);
            const { count, managedBytes, ...metadata } = selected.getState();
            expect(count, label).toBe(expected.points.length);
            const rows = selected.read();
            const result = {
              ...metadata,
              points: rows.map((row) => row.point),
              records: rows.map((row) => {
                const {
                  sequence,
                  generation: _generation,
                  continuitySegment,
                  ...record
                } = row.record;
                return record;
              }),
            };
            expect(result, label).toEqual(expected);
            expect(managedBytes, label).toBe(
              new TextEncoder().encode(JSON.stringify(expected)).length
            );
            expect(selected.read(0, Math.min(1, count)), label).toEqual(
              rows.slice(0, 1)
            );
            expect(() => selected.read(count + 1)).toThrow(RangeError);
            expect(selected.read(), label).toEqual(rows);
          } finally {
            selected.release();
            selected.release();
          }
        }
      }
    for (const history of histories)
      expect(history.getState()).toEqual(reference.getState());
  } finally {
    reference.release();
    for (const history of histories) history.release();
    for (const budget of budgets) budget.release();
  }
});

it('keeps recorded selections alive after their histories and budgets are released', () => {
  const reference = createLiveHistory({}, createLiveHistoryBudget(100000));
  reference.accept({
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: [point('a')],
  });
  const expected = reference.evaluate(0, null);
  reference.release();
  for (const [index, core] of cores.entries()) {
    const budget = createPointLiveHistoryBudget(core, 100000),
      history = createPointLiveHistory(core, contexts[index], {}, budget);
    history.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: [point('a')],
    });
    const result = history.selectAt(0, null);
    const before = result.read();
    history.release();
    budget.release();
    try {
      expect(result.read()).toEqual(before);
      expect(result.read().map((row) => row.point)).toEqual(expected.points);
      expect(result.getState().count).toBe(1);
    } finally {
      result.release();
    }
    expect(() => result.read()).toThrow('disposed');
  }
});

it.each(['gap', 'out-of-range', 'invalid', 'none'] as const)(
  'preserves range-cache effects of a %s evaluation before an unrecorded receipt',
  (query) => {
    const options = {
      clock: 'event' as const,
      retentionMs: 10,
      maxBytes: 100000,
    };
    const reference = createLiveHistory(
      options,
      createLiveHistoryBudget(100000)
    );
    const budgets = cores.map((core) =>
      createPointLiveHistoryBudget(core, 100000)
    );
    const histories = cores.map((core, i) =>
      createPointLiveHistory(core, contexts[i], options, budgets[i])
    );
    try {
      for (const history of [reference, ...histories]) {
        history.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 80,
          operations: [
            {
              kind: 'sample',
              point: interval('a', 1000, 20),
              eventUtcTimeMs: 80,
            },
          ],
        });
        history.acceptBatch({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 90,
          operations: [
            {
              kind: 'sample',
              point: interval('a', 100, 10),
              eventUtcTimeMs: 80,
            },
            {
              kind: 'sample',
              point: interval('b', 95, 10),
              eventUtcTimeMs: 90,
            },
          ],
        });
        history.markGap('network', 85);
        history.setRecording(false);
      }
      const time = query === 'gap' ? 90 : query === 'invalid' ? NaN : 0;
      if (query === 'invalid') {
        expect(() => reference.evaluate(time, null)).toThrow(RangeError);
        for (const history of histories)
          expect(() => history.selectAt(time, null)).toThrow(RangeError);
      } else if (query !== 'none') {
        expect(reference.evaluate(time, null).status).toBe(query);
        for (const history of histories) {
          const result = history.selectAt(time, null);
          try {
            expect(result.getState().status).toBe(query);
          } finally {
            result.release();
          }
        }
      }
      for (const history of [reference, ...histories])
        history.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 100,
          points: [],
        });
      const state = reference.getState();
      expect(state.range?.endUtcTimeMs).toBe(
        query === 'gap' || query === 'out-of-range' ? 1000 : 100
      );
      for (const history of histories)
        expect(history.getState()).toEqual(state);
    } finally {
      reference.release();
      for (const history of histories) history.release();
      for (const budget of budgets) budget.release();
    }
  }
);

it('rejects invalid evaluation arguments without changing retained state or native ownership', () => {
  const reference = createLiveHistory({}, createLiveHistoryBudget(100000));
  reference.accept({
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: [point('a')],
  });
  const expected = reference.getState();
  reference.release();
  for (const [variant, core] of cores.entries()) {
    const budget = createPointLiveHistoryBudget(core, 100000),
      history = createPointLiveHistory(core, contexts[variant], {}, budget);
    let notices = 0;
    const off = history.subscribe(() => ++notices);
    try {
      history.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point('a')],
      });
      const state = history.getState(),
        memory = Array.from(core.doubles(core.api.gm_live_history_memory(), 6));
      const before = notices;
      for (const time of [
        NaN,
        Infinity,
        -Infinity,
        0.5,
        8640000000000001,
        -8640000000000001,
      ])
        expect(() => history.selectAt(time, null)).toThrow(RangeError);
      for (const age of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
        expect(() => history.selectAt(0, age)).toThrow(RangeError);
      for (const generation of [
        0,
        -1,
        0.5,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
      ])
        expect(() => history.selectAt(0, null, generation)).toThrow(RangeError);
      expect(history.getState()).toEqual(state);
      expect(state).toEqual(expected);
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(memory);
      expect(notices).toBe(before);
      const selected = history.selectAt(0, null);
      try {
        expect(selected.read().map((row) => row.point.id)).toEqual(['a']);
      } finally {
        selected.release();
      }
    } finally {
      off();
      history.release();
      budget.release();
    }
    expect(() => history.selectAt(0, null)).toThrow('disposed');
  }
});

it.each(['arrival', 'event'] as const)(
  'matches mixed late receipts and ordered operations after every %s-clock update',
  (clock) => {
    const options = {
      clock,
      retentionMs: 1000,
      maxBytes: 1000000,
      checkpointInterval: 3,
    };
    const reference = createLiveHistory(
      options,
      createLiveHistoryBudget(1000000)
    );
    const budgets = cores.map((core) =>
      createPointLiveHistoryBudget(core, 1000000)
    );
    const histories = cores.map((core, i) =>
      createPointLiveHistory(core, contexts[i], options, budgets[i])
    );
    let seed = 9127;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    try {
      for (let step = 0; step < 30; step++) {
        const event = (random() % 10) * 10;
        const values = Array.from({ length: 6 }, (_, index) => ({
          ...interval(`id-${index}`, 150, random() % 3),
          lng: random() % 180,
        }));
        if (step % 5 === 0) {
          const snapshot = {
            receivedUtcTimeMs: step,
            eventUtcTimeMs: event,
            points: values.filter(() => random() % 3 !== 0).reverse(),
          };
          for (const history of [reference, ...histories])
            history.accept(snapshot);
        } else {
          const operations = values.slice(0, 1 + (random() % 6)).map((value) =>
            random() % 4 === 0
              ? {
                  kind: 'delete' as const,
                  id: value.id,
                  eventUtcTimeMs: (random() % 10) * 10,
                }
              : {
                  kind: 'sample' as const,
                  point: value,
                  eventUtcTimeMs: (random() % 10) * 10,
                }
          );
          for (const history of [reference, ...histories])
            history.acceptBatch({
              receivedUtcTimeMs: step,
              eventUtcTimeMs: event,
              operations,
            });
        }
        for (const time of [0, clock === 'event' ? event : step, 75, 149]) {
          const expected = reference.evaluate(time, null);
          for (const [variant, history] of histories.entries()) {
            const result = history.selectAt(time, null);
            try {
              const { count, managedBytes, ...metadata } = result.getState(),
                rows = result.read();
              const actual = {
                ...metadata,
                points: rows.map((row) => row.point),
                records: rows.map((row) => {
                  const { sequence, generation, continuitySegment, ...record } =
                    row.record;
                  return record;
                }),
              };
              const label = `${clock}, step=${step}, time=${time}, variant=${variant}`;
              expect(actual, label).toEqual(expected);
              expect(count, label).toBe(expected.points.length);
              expect(managedBytes, label).toBe(
                new TextEncoder().encode(JSON.stringify(expected)).length
              );
            } finally {
              result.release();
            }
          }
        }
      }
    } finally {
      reference.release();
      for (const history of histories) history.release();
      for (const budget of budgets) budget.release();
    }
  }
);
