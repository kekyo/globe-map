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
import type {
  PointHistoryInterpolation,
  PointHistoryMetadata,
  PointHistoryPoint,
} from '../src/point-history-types.ts';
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
  | 'markGap'
  | 'setRecording'
  | 'resume'
  | 'configureClock'
>;
interface Query {
  readonly time: number;
  readonly gap: number | null;
  readonly age?: number | null;
  readonly generation?: number;
  readonly current?: boolean;
}
interface Scenario {
  readonly name: string;
  readonly options?: PointLiveHistoryOptions;
  readonly steps: readonly ((history: Input) => void)[];
  readonly queries: readonly Query[];
}
const point = (id: string | number, lng: number): PointLiveStorePoint => ({
  id,
  lng,
  lat: 0,
  z: 0,
  attributes: {},
  observedUtcTimeMs: null,
});
const metadata = (
  interpolation: PointHistoryMetadata['interpolation'],
  issued: number | null
): PointHistoryMetadata => ({
  kind: 'sample',
  interpolation,
  timeBasis: 'source',
  endInclusive: false,
  issuedUtcTimeMs: issued,
});
const scenarios: readonly Scenario[] = [
  {
    name: 'current without any latest receipt returns historical out-of-range metadata',
    steps: [],
    queries: [
      { time: 0, gap: null, current: true },
      { time: 10, gap: 10, current: true },
    ],
  },
  {
    name: 'current beyond the latest instant preserves raw numeric zero signs',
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
              attributes: { zero: -0 },
            },
          ],
        }),
    ],
    queries: [
      { time: 0, gap: null, current: true },
      { time: 1, gap: null, current: true },
    ],
  },
  {
    name: 'snapshot interpolation selects the last receipt in the first future time group',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('a', 10)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          points: [point('a', 20)],
        }),
    ],
    queries: [
      { time: 0, gap: 10 },
      { time: 5, gap: 10 },
      { time: 5, gap: 9 },
      { time: 5, gap: null },
      { time: 10, gap: 10 },
    ],
  },
  {
    name: 'snapshot future lifetimes remain shared across late arrival order',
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
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 50,
          points: [point('a', 50)],
        }),
    ],
    queries: [
      { time: 25, gap: 100 },
      { time: 75, gap: 100 },
    ],
  },
  {
    name: 'snapshot deletion and a transport gap prevent interpolation',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) => h.markGap('network', 5),
      (h) => h.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 10, points: [] }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 20,
          points: [point('a', 20)],
        }),
    ],
    queries: [
      { time: 3, gap: 100 },
      { time: 5, gap: 100 },
      { time: 15, gap: 100 },
    ],
  },
  {
    name: 'great-circle interpolation crosses the dateline with compatible original heights',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            {
              ...point('a', 170),
              lat: 30,
              z: 10,
              height: {
                value: 100,
                unit: 'feet',
                reference: 'datum\ud800',
                placement: 'absolute',
              },
            },
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [
            {
              ...point('a', -170),
              lat: 35,
              z: 20,
              height: {
                value: 200,
                unit: 'feet',
                reference: 'datum\ud800',
                placement: 'absolute',
              },
            },
          ],
        }),
    ],
    queries: [
      { time: 5, gap: 10 },
      { time: 1, gap: 10 },
      { time: 9, gap: 10 },
    ],
  },
  {
    name: 'source linear interpolation works without application interpolation',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: {
                ...point('a', 0),
                observedUtcTimeMs: 0,
                metadata: metadata('linear', 1),
                attributes: { label: 'left' },
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: {
                ...point('a', 20),
                observedUtcTimeMs: 10,
                metadata: metadata('linear', 1),
                attributes: { label: 'right' },
              },
            },
          ],
        }),
    ],
    queries: [
      { time: 0, gap: null },
      { time: 5, gap: null },
      { time: 5, gap: 0 },
      { time: 10, gap: null },
    ],
  },
  {
    name: 'per-ID spans use the first relevant future group and retain captured right observations',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: { ...point('a', 0), metadata: metadata('linear', null) },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: { ...point('b', 0), metadata: metadata('linear', null) },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: { ...point('a', 10), metadata: metadata('linear', null) },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 15,
              point: { ...point('a', 150), metadata: metadata('linear', null) },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 20,
              point: { ...point('b', 40), metadata: metadata('linear', null) },
            },
          ],
        }),
    ],
    queries: [
      { time: 5, gap: null },
      { time: 12, gap: null },
    ],
  },
  {
    name: 'a rejected lower publication resolves a future ID without searching later groups',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: {
                ...point('a', 0),
                observedUtcTimeMs: 0,
                metadata: metadata('linear', 20),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: {
                ...point('a', 10),
                observedUtcTimeMs: 0,
                metadata: metadata('linear', 10),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 20,
              point: {
                ...point('a', 40),
                observedUtcTimeMs: 20,
                metadata: metadata('linear', 20),
              },
            },
          ],
        }),
    ],
    queries: [
      { time: 5, gap: null },
      { time: 15, gap: null },
    ],
  },
  {
    name: 'future same-time delete and sample split lifetime and do not interpolate',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: { ...point('a', 0), metadata: metadata('linear', null) },
            },
            { kind: 'delete', eventUtcTimeMs: 10, id: 'a' },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: { ...point('a', 10), metadata: metadata('linear', null) },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 20,
              point: { ...point('a', 20), metadata: metadata('linear', null) },
            },
          ],
        }),
    ],
    queries: [
      { time: 5, gap: null },
      { time: 10, gap: null },
      { time: 15, gap: null },
    ],
  },
  {
    name: 'a future snapshot resolves every pending ID after the full same-time group',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [
            { kind: 'sample', point: point('a', 0) },
            { kind: 'sample', point: point('b', 0) },
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('a', 10), point('b', 10)],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 10,
          operations: [{ kind: 'sample', point: point('a', 20) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 10,
          operations: [],
        }),
    ],
    queries: [
      { time: 5, gap: 10 },
      { time: 0, gap: 10 },
      { time: 10, gap: 10 },
    ],
  },
  {
    name: 'a future gap prevents native interpolation before the first right endpoint',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          operations: [
            {
              kind: 'sample',
              point: { ...point('a', 0), metadata: metadata('linear', null) },
            },
          ],
        }),
      (h) => h.markGap('network', 7),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [{ ...point('a', 10), metadata: metadata('linear', null) }],
        }),
    ],
    queries: [
      { time: 5, gap: null },
      { time: 7, gap: null },
      { time: 10, gap: null },
    ],
  },
  {
    name: 'publication, segment and height compatibility independently prevent interpolation',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            ...['issued', 'segment', 'height', 'step'].map((id) => ({
              kind: 'sample' as const,
              eventUtcTimeMs: 0,
              point: {
                ...point(id, 0),
                segment: 'left',
                metadata: metadata(id === 'step' ? 'step' : 'linear', 1),
                height: {
                  value: 0,
                  unit: 'meters' as const,
                  reference: 'a',
                  placement: 'absolute' as const,
                },
              },
            })),
            ...['issued', 'segment', 'height', 'step'].map((id) => ({
              kind: 'sample' as const,
              eventUtcTimeMs: 10,
              point: {
                ...point(id, 10),
                segment: id === 'segment' ? 'right' : 'left',
                metadata: metadata('linear', id === 'issued' ? 2 : 1),
                height: {
                  value: 10,
                  unit: 'meters' as const,
                  reference: id === 'height' ? 'b' : 'a',
                  placement: 'absolute' as const,
                },
              },
            })),
          ],
        }),
    ],
    queries: [
      { time: 5, gap: 10 },
      { time: 0, gap: 10 },
      { time: 10, gap: 10 },
    ],
  },
  {
    name: 'age and validity expiry filter left candidates before interpolation',
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: null,
          operations: [
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: {
                ...point('age', 0),
                observedUtcTimeMs: 0,
                metadata: metadata('linear', null),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 0,
              point: {
                ...point('end', 0),
                endUtcTimeMs: 5,
                metadata: metadata('linear', null),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: {
                ...point('age', 10),
                observedUtcTimeMs: 10,
                metadata: metadata('linear', null),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 10,
              point: {
                ...point('end', 10),
                metadata: metadata('linear', null),
              },
            },
          ],
        }),
    ],
    queries: [
      { time: 4, gap: null, age: 5 },
      { time: 5, gap: null, age: 5 },
      { time: 6, gap: null, age: 5 },
    ],
  },
  {
    name: 'latest timeless overlays historical rows at the end and keeps historical metadata',
    options: { timeDomain: 'valid-time' },
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            {
              ...point('static', 1),
              metadata: { ...metadata('linear', null), timeBasis: 'timeless' },
            },
            point('timed', 2),
          ],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [
            point('timed', 10),
            {
              ...point('static', 3),
              metadata: { ...metadata('linear', null), timeBasis: 'timeless' },
            },
            {
              ...point('new-static', 4),
              metadata: { ...metadata('step', null), timeBasis: 'timeless' },
            },
          ],
        }),
    ],
    queries: [
      { time: -10, gap: 10, age: 0 },
      { time: 0, gap: 10 },
      { time: 5, gap: 10 },
      { time: 1000, gap: 10, age: 0 },
    ],
  },
  {
    name: 'timeless overlay makes gaps ready without changing incomplete coverage',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            point('timed', 1),
            {
              ...point('static', 2),
              metadata: { ...metadata('step', null), timeBasis: 'timeless' },
            },
          ],
        }),
      (h) => h.markGap('network', 5),
    ],
    queries: [
      { time: 5, gap: 10, age: 0 },
      { time: 100, gap: null, age: 0 },
      { time: 100, gap: null, age: 0, current: true },
    ],
  },
  {
    name: 'unrecorded timeless batches overlay a snapshot-only history',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('timed', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('timed', 10)],
        }),
      (h) => h.setRecording(false),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 20,
          operations: [
            {
              kind: 'sample',
              point: {
                ...point('static', 20),
                metadata: { ...metadata('step', null), timeBasis: 'timeless' },
              },
            },
          ],
        }),
    ],
    queries: [
      { time: 5, gap: 10 },
      { time: 20, gap: 10 },
      { time: 30, gap: null, current: true },
    ],
  },
  {
    name: 'latest timeless overlay is restricted to the selected generation',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [
            {
              ...point('static', 1),
              metadata: { ...metadata('step', null), timeBasis: 'timeless' },
            },
          ],
        }),
      (h) => h.resume(),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [
            {
              ...point('static', 2),
              metadata: { ...metadata('step', null), timeBasis: 'timeless' },
            },
          ],
        }),
    ],
    queries: [
      { time: 0, gap: null, generation: 1 },
      { time: 0, gap: null, generation: 2 },
      { time: 10, gap: null, generation: 1 },
      { time: 10, gap: null, generation: 2 },
    ],
  },
  {
    name: 'current uses historical evaluation through the latest instant and latest values afterwards',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 1,
          eventUtcTimeMs: 10,
          points: [point('a', 10)],
        }),
    ],
    queries: [
      { time: -1, gap: 10, current: true },
      { time: 5, gap: 10, current: true },
      { time: 10, gap: 10, current: true },
      { time: 11, gap: 10, current: true },
      { time: 21, gap: 10, age: 10, current: true },
    ],
  },
  {
    name: 'current after resume uses the latest receipt generation only beyond its clock',
    steps: [
      (h) =>
        h.accept({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 0,
          points: [point('a', 0)],
        }),
      (h) => h.resume(),
    ],
    queries: [
      { time: 0, gap: null, current: true },
      { time: 1, gap: null, current: true },
      { time: 0, gap: null, generation: 1 },
    ],
  },
  {
    name: 'current preserves raw latest zeros and snapshot-corrected display lifetimes',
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
          points: [point('a', 0)],
        }),
      (h) =>
        h.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 50,
          points: [
            point('a', -0),
            { ...point(-0, -0), lat: -0, z: -0, attributes: { zero: -0 } },
          ],
        }),
    ],
    queries: [
      { time: 25, gap: 100, current: true },
      { time: 100, gap: null, current: true },
      { time: 101, gap: null, current: true },
    ],
  },
  {
    name: 'arrival current uses receipt instants and original per-ID age bases',
    options: { clock: 'arrival' },
    steps: [
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 0,
          eventUtcTimeMs: 100,
          operations: [{ kind: 'sample', point: point('a', 0) }],
        }),
      (h) =>
        h.acceptBatch({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 0,
          operations: [{ kind: 'sample', point: point('b', 10) }],
        }),
    ],
    queries: [
      { time: 5, gap: 10, current: true },
      { time: 10, gap: 10, current: true },
      { time: 11, gap: null, age: 10, current: true },
      { time: 20, gap: null, age: 10, current: true },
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
    for (const query of scenario.queries) {
      const interpolation = query.gap === null ? null : { maxGapMs: query.gap };
      const expected = query.current
        ? reference.current(query.time, query.age ?? null, interpolation)
        : reference.evaluate(
            query.time,
            query.age ?? null,
            query.generation,
            interpolation
          );
      for (const [variant, history] of histories.entries()) {
        const core = cores[variant],
          label = `${scenario.name}, variant=${variant}, query=${JSON.stringify(query)}`;
        const before = core.doubles(
          core.api.gm_live_evaluation_observe(1),
          6
        )[4];
        const result = query.current
          ? history.selectCurrent(query.time, query.age ?? null, interpolation)
          : history.selectAt(
              query.time,
              query.age ?? null,
              query.generation,
              interpolation
            );
        try {
          expect(
            core.doubles(core.api.gm_live_evaluation_observe(0), 6)[4],
            label
          ).toBe(before);
          const { count, managedBytes, ...state } = result.getState(),
            rows = result.read();
          expect(count, label).toBe(expected.points.length);
          const actual = {
            ...state,
            points: rows.map((row) => row.point),
            records: rows.map((row) => {
              const { sequence, generation, continuitySegment, ...record } =
                row.record;
              return record;
            }),
          };
          expect(managedBytes, label).toBe(
            new TextEncoder().encode(JSON.stringify(actual)).length
          );
          // Spherical arithmetic can round the last bits differently; all
          // held coordinates and non-coordinate provenance still compare exactly.
          const points = actual.points.map(
            (value, index): PointHistoryPoint => {
              if (!expected.records[index].interpolation) return value;
              const target = expected.points[index];
              for (const key of ['lng', 'lat', 'z'] as const)
                expect(value[key], label).toBeCloseTo(target[key], 10);
              if (
                typeof value.height?.value === 'number' &&
                typeof target.height?.value === 'number'
              )
                expect(value.height.value, label).toBeCloseTo(
                  target.height.value,
                  10
                );
              return {
                ...value,
                lng: target.lng,
                lat: target.lat,
                z: target.z,
                ...(value.height && target.height
                  ? { height: { ...value.height, value: target.height.value } }
                  : {}),
              };
            }
          );
          expect({ ...actual, points }, label).toEqual(expected);
        } finally {
          result.release();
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

it.each(['historical', 'current'] as const)(
  'preserves the range-cache effect of the %s branch after the latest instant',
  (mode) => {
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
              eventUtcTimeMs: 80,
              point: {
                ...point('a', 0),
                observedUtcTimeMs: 80,
                endUtcTimeMs: 1000,
                metadata: metadata('step', 20),
              },
            },
          ],
        });
        history.acceptBatch({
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
                metadata: metadata('step', 10),
              },
            },
            {
              kind: 'sample',
              eventUtcTimeMs: 90,
              point: {
                ...point('b', 20),
                observedUtcTimeMs: 90,
                endUtcTimeMs: 95,
                metadata: metadata('step', 10),
              },
            },
          ],
        });
        history.setRecording(false);
      }
      const expected =
        mode === 'current'
          ? reference.current(91, null, null)
          : reference.evaluate(91, null);
      for (const history of histories) {
        const selected =
          mode === 'current'
            ? history.selectCurrent(91, null, null)
            : history.selectAt(91, null);
        try {
          expect(selected.getState().status).toBe(expected.status);
        } finally {
          selected.release();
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
        mode === 'historical' ? 1000 : 100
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

it('rejects malformed interpolation and current arguments without changing retained state', () => {
  for (const [variant, core] of cores.entries()) {
    const budget = createPointLiveHistoryBudget(core, 100000),
      history = createPointLiveHistory(core, contexts[variant], {}, budget);
    try {
      const state = history.getState(),
        memory = Array.from(core.doubles(core.api.gm_live_history_memory(), 6));
      for (const invalid of [
        {},
        [],
        { maxGapMs: -1 },
        { maxGapMs: 0.5 },
        { maxGapMs: NaN },
        { maxGapMs: Infinity },
        { maxGapMs: 0, unknown: true },
      ]) {
        const interpolation = invalid as unknown as PointHistoryInterpolation;
        expect(() =>
          history.selectAt(0, null, undefined, interpolation)
        ).toThrow(RangeError);
        expect(() => history.selectCurrent(0, null, interpolation)).toThrow(
          RangeError
        );
      }
      expect(() =>
        history.selectCurrent(
          0,
          null,
          undefined as unknown as PointHistoryInterpolation
        )
      ).toThrow(RangeError);
      for (const time of [NaN, Infinity, 0.5, 8640000000000001])
        expect(() => history.selectCurrent(time, null, null)).toThrow(
          RangeError
        );
      expect(() => history.selectCurrent(0, -1, null)).toThrow(RangeError);
      expect(history.getState()).toEqual(state);
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(memory);
    } finally {
      history.release();
      budget.release();
    }
    expect(() => history.selectCurrent(0, null, null)).toThrow('disposed');
  }
});

it('keeps both interpolation endpoints alive after disposing history before the first read', () => {
  const reference = createLiveHistory(
    { clock: 'event' },
    createLiveHistoryBudget(100000)
  );
  const snapshots = [0, 10].map((time) => ({
    receivedUtcTimeMs: time,
    eventUtcTimeMs: time,
    points: [
      { ...point('a', time), attributes: { label: time ? 'right' : 'left' } },
    ],
  }));
  for (const snapshot of snapshots) reference.accept(snapshot);
  const expected = reference.evaluate(5, null, undefined, { maxGapMs: 10 });
  reference.release();
  for (const [variant, core] of cores.entries()) {
    const budget = createPointLiveHistoryBudget(core, 100000),
      history = createPointLiveHistory(
        core,
        contexts[variant],
        { clock: 'event' },
        budget
      );
    for (const snapshot of snapshots) history.accept(snapshot);
    const selected = history.selectAt(5, null, undefined, { maxGapMs: 10 });
    history.release();
    budget.release();
    try {
      const rows = selected.read();
      expect(rows).toHaveLength(1);
      expect(rows[0].point).toMatchObject({
        id: 'a',
        attributes: { label: 'left' },
      });
      expect(rows[0].point.lng).toBeCloseTo(expected.points[0].lng, 10);
      const { sequence, generation, continuitySegment, ...record } =
        rows[0].record;
      expect(record).toEqual(expected.records[0]);
      expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
    } finally {
      selected.release();
    }
  }
});
