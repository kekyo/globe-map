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
import { getPointLiveStoreMemory } from '../src/point-live-store.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

it('matches both native variants through batch retention, cross-source eviction and recording controls', async () => {
  const cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  const contexts = cores.map((core) =>
    createPointHeightContext(core, 'sphere')
  );
  const budgets = cores.map((core) => createPointLiveHistoryBudget(core, 2200));
  const options = {
    maxBytes: 1500,
    retentionMs: 30,
    checkpointInterval: 3,
    futureToleranceMs: 20,
  };
  const sources = cores.map((core, index) => [
    createPointLiveHistory(core, contexts[index], options, budgets[index]),
    createPointLiveHistory(core, contexts[index], options, budgets[index]),
  ]);
  const referenceBudget = createLiveHistoryBudget(2200);
  const references = [
    createLiveHistory(options, referenceBudget),
    createLiveHistory(options, referenceBudget),
  ];
  const points = Array.from({ length: 5 }, (_, id) => ({
    id,
    lng: id,
    lat: 0,
    z: 0,
    observedUtcTimeMs: null,
    endUtcTimeMs: 10_000,
    attributes: { label: `point ${id}` },
  }));
  type Controls = Pick<
    PointLiveHistory,
    | 'accept'
    | 'acceptBatch'
    | 'acceptSnapshots'
    | 'markGap'
    | 'setRecording'
    | 'resume'
    | 'reset'
    | 'configureLimits'
  >;
  const steps: readonly { source: number; run: (history: Controls) => void }[] =
    [
      {
        source: 0,
        run: (history) =>
          history.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points }),
      },
      {
        source: 1,
        run: (history) =>
          history.accept({
            receivedUtcTimeMs: 1,
            eventUtcTimeMs: 1,
            points: points.slice(0, 2),
          }),
      },
      {
        source: 0,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 10,
            eventUtcTimeMs: 10,
            operations: [
              { kind: 'sample', point: { ...points[0], lng: 10 } },
              { kind: 'delete', id: 1 },
            ],
          }),
      },
      {
        source: 0,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 11,
            eventUtcTimeMs: 10,
            operations: [{ kind: 'sample', point: { ...points[0], lng: 11 } }],
          }),
      },
      {
        source: 1,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 12,
            eventUtcTimeMs: 12,
            operations: [
              { kind: 'sample', point: { ...points[0], id: '0' } },
              { kind: 'delete', id: 0 },
              {
                kind: 'sample',
                point: { ...points[2], lng: 12 },
                eventUtcTimeMs: 100,
              },
            ],
          }),
      },
      {
        source: 0,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 20,
            eventUtcTimeMs: 20,
            operations: [],
          }),
      },
      {
        source: 1,
        run: (history) =>
          history.acceptSnapshots([
            {
              receivedUtcTimeMs: 21,
              eventUtcTimeMs: 21,
              points: points.slice(0, 3),
            },
            {
              receivedUtcTimeMs: 22,
              eventUtcTimeMs: 22,
              points: points.slice(1, 3),
            },
            { receivedUtcTimeMs: 23, eventUtcTimeMs: 23, points: [] },
          ]),
      },
      { source: 0, run: (history) => history.markGap('reconnect', 24) },
      {
        source: 0,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 30,
            eventUtcTimeMs: 30,
            operations: [{ kind: 'sample', point: { ...points[4], lng: 30 } }],
          }),
      },
      {
        source: 0,
        run: (history) =>
          history.accept({
            receivedUtcTimeMs: 40,
            eventUtcTimeMs: 40,
            points: points.slice(2),
          }),
      },
      { source: 1, run: (history) => history.setRecording(false) },
      {
        source: 1,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 50,
            eventUtcTimeMs: 50,
            operations: [{ kind: 'sample', point: points[1] }],
          }),
      },
      { source: 1, run: (history) => history.resume() },
      {
        source: 1,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 51,
            eventUtcTimeMs: 51,
            operations: [
              { kind: 'delete', id: 1 },
              { kind: 'sample', point: points[3] },
            ],
          }),
      },
      {
        source: 0,
        run: (history) =>
          history.configureLimits({ retentionMs: 0, maxBytes: 1500 }),
      },
      {
        source: 0,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 60,
            eventUtcTimeMs: 60,
            operations: [],
          }),
      },
      {
        source: 1,
        run: (history) =>
          history.configureLimits({ retentionMs: 30, maxBytes: 0 }),
      },
      {
        source: 1,
        run: (history) =>
          history.acceptBatch({
            receivedUtcTimeMs: 70,
            eventUtcTimeMs: 70,
            operations: [],
          }),
      },
      {
        source: 1,
        run: (history) =>
          history.configureLimits({ retentionMs: 30, maxBytes: 1500 }),
      },
      {
        source: 1,
        run: (history) =>
          history.accept({
            receivedUtcTimeMs: 80,
            eventUtcTimeMs: 80,
            points: [],
          }),
      },
      { source: 1, run: (history) => history.resume() },
      {
        source: 1,
        run: (history) =>
          history.accept({ receivedUtcTimeMs: 90, eventUtcTimeMs: 90, points }),
      },
      { source: 0, run: (history) => history.reset() },
    ];
  try {
    // All variants receive the same units as one fresh JS reference module, so
    // operation-sequence decimal digits contribute exactly the same JSON charge.
    for (const [step, { source, run }] of steps.entries()) {
      run(references[source]);
      for (const variant of sources) run(variant[source]);
      for (const clock of ['arrival', 'event'] as const) {
        for (let owner = 0; owner < 2; owner++) {
          references[owner].configureClock(clock);
          for (const variant of sources) variant[owner].configureClock(clock);
          const expected = references[owner].latestChanges(5);
          for (const [variant, histories] of sources.entries()) {
            const history = histories[owner];
            const selected = history.selectLatest(5, true, false);
            try {
              const changes = selected.read().map((change) => {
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
              expect(
                changes,
                `step ${step}, clock ${clock}, source ${owner}, variant ${variant}`
              ).toEqual(expected.changes);
              expect(selected.getState()).toMatchObject({
                reset: expected.reset,
                utcTimeMs: expected.frame.utcTimeMs,
                status: expected.frame.status,
                complete: expected.frame.complete,
                generation: expected.frame.generation,
                receivedUtcTimeMs: expected.frame.receivedUtcTimeMs,
                eventUtcTimeMs: expected.frame.eventUtcTimeMs,
                receiptUncertain: expected.frame.receiptUncertain,
                expiredCount: expected.frame.expiredCount,
              });
            } finally {
              selected.release();
            }
            expect(
              history.getState(),
              `step ${step}, clock ${clock}, source ${owner}, variant ${variant}`
            ).toEqual(references[owner].getState());
            for (const generation of [1, 2, 3]) {
              expect(history.recordTimes(generation)).toEqual(
                references[owner].recordTimes(generation)
              );
              for (const id of [0, 1, 2, 3, 4, '0'])
                expect(history.hasRetainedId(id, generation)).toBe(
                  references[owner].hasRetainedId(id, generation)
                );
            }
          }
        }
      }
      for (const budget of budgets)
        expect(budget.getState()).toEqual(referenceBudget.getState());
    }
  } finally {
    for (const history of [...sources.flat(), ...references]) history.release();
    for (const budget of budgets) budget.release();
    for (const context of contexts) context.dispose();
    for (const core of cores)
      expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
        Array(10).fill(0)
      );
  }
});
