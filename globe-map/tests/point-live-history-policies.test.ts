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
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

it('matches retention and budget boundaries across snapshot intervals and batched receipt groups', async () => {
  const cores = await Promise.all([createCore('scalar'), createCore('simd')]);
  const contexts = cores.map((core) =>
    createPointHeightContext(core, 'sphere')
  );
  type Input = Pick<
    PointLiveHistory,
    'accept' | 'acceptSnapshots' | 'acceptBatch' | 'markGap' | 'resume'
  >;
  try {
    // Keep each native sequence stream alive across cases, just as the single
    // reference module retains its shared sequence after an owner is disposed.
    for (const maxBytes of [96, 320, 900, 4000])
      for (const retentionMs of [0, 15, 100])
        for (const checkpointInterval of [1, 4]) {
          const options = {
            maxBytes,
            retentionMs,
            checkpointInterval,
            futureToleranceMs: 10,
          };
          const budgets = cores.map((core) =>
            createPointLiveHistoryBudget(core, maxBytes + 100)
          );
          const histories = cores.map((core, index) =>
            createPointLiveHistory(
              core,
              contexts[index],
              options,
              budgets[index]
            )
          );
          const referenceBudget = createLiveHistoryBudget(maxBytes + 100),
            reference = createLiveHistory(options, referenceBudget);
          const points: PointLiveStorePoint[] = Array.from(
            { length: 4 },
            (_, id) => ({
              id,
              lng: id,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: { name: `p${id}` },
            })
          );
          const inputs: readonly ((history: Input) => void)[] = [
            (history) =>
              history.accept({
                receivedUtcTimeMs: 0,
                eventUtcTimeMs: 0,
                points,
              }),
            (history) =>
              history.accept({
                receivedUtcTimeMs: 10,
                eventUtcTimeMs: 10,
                points,
              }),
            (history) =>
              history.acceptBatch({
                receivedUtcTimeMs: 15,
                eventUtcTimeMs: 15,
                operations: [
                  { kind: 'delete', id: 1 },
                  { kind: 'sample', point: { ...points[2], lng: 20 } },
                ],
              }),
            (history) =>
              history.acceptSnapshots([
                {
                  receivedUtcTimeMs: 20,
                  eventUtcTimeMs: 20,
                  points: points.slice(0, 2),
                },
                { receivedUtcTimeMs: 30, eventUtcTimeMs: 30, points: [] },
                {
                  receivedUtcTimeMs: 40,
                  eventUtcTimeMs: 40,
                  points: [points[3]],
                },
              ]),
            (history) =>
              history.acceptBatch({
                receivedUtcTimeMs: 50,
                eventUtcTimeMs: 50,
                operations: [
                  {
                    kind: 'sample',
                    point: { ...points[0], endUtcTimeMs: 1000 },
                  },
                  { kind: 'delete', id: 3, eventUtcTimeMs: 100 },
                ],
              }),
            (history) =>
              history.acceptBatch({
                receivedUtcTimeMs: 60,
                eventUtcTimeMs: null,
                operations: [],
              }),
            (history) => history.markGap('retry', 61),
            (history) =>
              history.accept({
                receivedUtcTimeMs: 70,
                eventUtcTimeMs: null,
                points: points.slice(1),
              }),
            (history) =>
              history.acceptBatch({
                receivedUtcTimeMs: 80,
                eventUtcTimeMs: 80,
                operations: [],
              }),
            (history) => history.resume(),
            (history) =>
              history.accept({
                receivedUtcTimeMs: 90,
                eventUtcTimeMs: 10,
                points: [points[2]],
              }),
            (history) => history.acceptSnapshots([]),
          ];
          const notices = [0, 0];
          let expectedNotices = 0;
          const offs = histories.map((history, index) =>
            history.subscribe(() => notices[index]++)
          );
          const offReference = reference.subscribe(() => expectedNotices++);
          try {
            for (const [step, input] of inputs.entries()) {
              input(reference);
              for (const history of histories) input(history);
              for (const clock of ['arrival', 'event'] as const) {
                reference.configureClock(clock);
                for (const [index, history] of histories.entries()) {
                  history.configureClock(clock);
                  const label = `limit ${maxBytes}, retention ${retentionMs}, interval ${checkpointInterval}, step ${step}, ${clock}, variant ${index}`;
                  expect(history.getState(), label).toEqual(
                    reference.getState()
                  );
                  expect(budgets[index].getState(), label).toEqual(
                    referenceBudget.getState()
                  );
                  expect(notices[index], label).toBe(expectedNotices);
                  for (const generation of [1, 2]) {
                    expect(history.recordTimes(generation), label).toEqual(
                      reference.recordTimes(generation)
                    );
                    for (const id of [0, 1, 2, 3])
                      expect(
                        history.hasRetainedId(id, generation),
                        `${label}, id ${id}, generation ${generation}`
                      ).toBe(reference.hasRetainedId(id, generation));
                  }
                }
              }
            }
          } finally {
            for (const off of offs) off();
            offReference();
            for (const history of histories) history.release();
            reference.release();
            for (const budget of budgets) budget.release();
          }
        }
  } finally {
    for (const context of contexts) context.dispose();
  }
});
