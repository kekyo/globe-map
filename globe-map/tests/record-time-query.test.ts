// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createMeter } from '../src/measurement.ts';
import { createPointHistoryFactory } from '../src/point-history.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import { createRecordTimeFactory } from '../src/record-time-query.ts';
import {
  legacyScheduleAdjacent,
  type LegacyRecordSchedule,
} from './time-schedule-legacy-fixture.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s mixed public record times',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let context: ReturnType<typeof createPointHeightContext>;
    let finite: ReturnType<typeof createPointHistoryFactory>;
    let live: ReturnType<typeof createPointLiveHistoryFactory>;
    let factory: ReturnType<typeof createRecordTimeFactory>;
    let meter: ReturnType<typeof createMeter>;
    type Query = ReturnType<
      typeof createRecordTimeFactory
    >['createRecordTimeQuery'];
    type Source = Parameters<
      ReturnType<Query>['adjacentRecordTime']
    >[0][number];

    beforeEach(async () => {
      meter = createMeter(() => 0);
      core = await createCore(variant, meter);
      context = createPointHeightContext(core, 'sphere');
      finite = createPointHistoryFactory(core, context);
      live = createPointLiveHistoryFactory(core, context);
      factory = createRecordTimeFactory(core, context);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      factory.dispose();
      live.dispose();
      finite.dispose();
      context.dispose();
      expect(core.getTimeScheduleMemory()).toMatchObject({
        owners: 0,
        listValues: 0,
        currentBytes: 0,
      });
      expect(core.getTimeQueryMemory()).toMatchObject({
        owners: 0,
        sourceCapacity: 0,
        descriptorBytes: 0,
        outputBytes: 0,
        currentBytes: 0,
        totalCurrentBytes: 0,
      });
      expect(Object.values(core.getHistoryMemory())).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_times_memory(), 5))
      ).toEqual(Array(5).fill(0));
    });

    const history = (times: number[]) =>
      finite.createPointHistory(
        times.map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        }))
      );

    const liveHistory = (times: number[], clock: 'arrival' | 'event') => {
      // The public factory returns an alias; it must resolve to the original native owner.
      const owner = live.createPointLiveHistory(
        {
          clock,
          retentionMs: Number.MAX_SAFE_INTEGER,
          futureToleranceMs: Number.MAX_SAFE_INTEGER,
        },
        live.createPointLiveHistoryBudget(64000000)
      );
      times.forEach((time, index) =>
        owner.accept({
          receivedUtcTimeMs: clock === 'arrival' ? time : index + 1,
          eventUtcTimeMs: time,
          points: [
            {
              id: 'point',
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: {},
            },
          ],
        })
      );
      return owner;
    };

    it('matches independent list, range, finite and public live-alias candidates', () => {
      const query = factory.createRecordTimeQuery();
      const list = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [-40, 0, 60],
      });
      const regular = { startUtcTimeMs: -100, endUtcTimeMs: 100, stepMs: 13 };
      const range = factory.createRecordTimeSchedule({
        kind: 'range',
        ...regular,
      });
      const sources: Source[] = [
        { kind: 'schedule', schedule: list },
        { kind: 'schedule', schedule: range },
        { kind: 'history', history: history([-30, -0, 40]) },
        { kind: 'live-history', history: liveHistory([-20, 0, 30], 'arrival') },
        { kind: 'live-history', history: liveHistory([-10, 10, 50], 'event') },
      ];
      const expected: LegacyRecordSchedule[] = [
        { records: [-40, 0, 60], regular: null },
        { records: [], regular },
        { records: [-30, 0, 40], regular: null },
        { records: [-20, 0, 30], regular: null },
        { records: [-10, 10, 50], regular: null },
      ];
      for (const name of [
        'gm_history_times_pointer',
        'gm_history_times_count',
        'gm_live_history_times',
      ] as const)
        vi.spyOn(core.api, name).mockImplementation(() => {
          throw new Error('Mixed queries must not enumerate history times.');
        });
      for (const direction of ['previous', 'next'] as const)
        for (const time of [-101, -40, -0, 0.5, 10, 100, 101]) {
          expect(query.adjacentRecordTime(sources, time, direction)).toBe(
            legacyScheduleAdjacent(expected, time, direction)
          );
          expect(
            query.adjacentRecordTime([...sources].reverse(), time, direction)
          ).toBe(
            legacyScheduleAdjacent([...expected].reverse(), time, direction)
          );
        }
      expect(query.adjacentRecordTime([], 0, 'next')).toBeNull();
    });

    it.each(['schedule', 'history', 'live-history'] as const)(
      'rejects fake, foreign and closed %s inputs without poisoning the query',
      async (kind) => {
        const query = factory.createRecordTimeQuery();
        const valid = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [-10, 10],
        });
        const foreignCore = await createCore(variant);
        const foreignContext = createPointHeightContext(foreignCore, 'sphere');
        const foreignFactory = createRecordTimeFactory(
          foreignCore,
          foreignContext
        );
        const foreignFinite = createPointHistoryFactory(
          foreignCore,
          foreignContext
        );
        const foreignLive = createPointLiveHistoryFactory(
          foreignCore,
          foreignContext
        );
        try {
          const owned =
            kind === 'schedule'
              ? factory.createRecordTimeSchedule({
                  kind: 'list',
                  utcTimesMs: [0],
                })
              : kind === 'history'
                ? history([0])
                : liveHistory([0], 'arrival');
          const foreign =
            kind === 'schedule'
              ? foreignFactory.createRecordTimeSchedule({
                  kind: 'list',
                  utcTimesMs: [0],
                })
              : kind === 'history'
                ? foreignFinite.createPointHistory([
                    { kind: 'delete', id: 'point', utcTimeMs: 0 },
                  ])
                : foreignLive.createPointLiveHistory(
                    {},
                    foreignLive.createPointLiveHistoryBudget(100000)
                  );
          const source = (owner: unknown): Source =>
            (kind === 'schedule'
              ? { kind, schedule: owner }
              : { kind, history: owner }) as Source;
          for (const owner of [{ ...owned }, foreign]) {
            expect(() =>
              query.adjacentRecordTime([source(owner)], -1, 'next')
            ).toThrow();
            expect(
              query.adjacentRecordTime(
                [{ kind: 'schedule', schedule: valid }],
                0,
                'next'
              )
            ).toBe(10);
          }
          owned.release();
          expect(() =>
            query.adjacentRecordTime([source(owned)], -1, 'next')
          ).toThrow();
          expect(
            query.adjacentRecordTime(
              [{ kind: 'schedule', schedule: valid }],
              0,
              'previous'
            )
          ).toBe(-10);
        } finally {
          foreignFactory.dispose();
          foreignLive.dispose();
          foreignFinite.dispose();
          foreignContext.dispose();
          expect(foreignCore.getTimeQueryMemory().totalCurrentBytes).toBe(0);
          expect(Object.values(foreignCore.getHistoryMemory())).toEqual(
            Array(6).fill(0)
          );
          expect(
            Array.from(
              foreignCore.doubles(foreignCore.api.gm_live_history_memory(), 6)
            )
          ).toEqual(Array(6).fill(0));
        }
      }
    );

    it('accepts legitimate same-heap facades while refusing another height context', () => {
      const facade = createCoreFacade(core, meter);
      const same = createRecordTimeFactory(facade, context);
      const sameFinite = createPointHistoryFactory(facade, context);
      const sameLive = createPointLiveHistoryFactory(facade, context);
      const otherContext = createPointHeightContext(core, 'sphere');
      const other = createRecordTimeFactory(core, otherContext);
      const otherFinite = createPointHistoryFactory(core, otherContext);
      const otherLive = createPointLiveHistoryFactory(core, otherContext);
      try {
        const query = factory.createRecordTimeQuery();
        const schedule = same.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [30],
        });
        const finiteOwner = sameFinite.createPointHistory([
          { kind: 'delete', id: 0, utcTimeMs: 20 },
        ]);
        const liveOwner = sameLive.createPointLiveHistory(
          {},
          sameLive.createPointLiveHistoryBudget(100000)
        );
        liveOwner.accept({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 10,
          points: [],
        });
        expect(
          query.adjacentRecordTime(
            [
              { kind: 'schedule', schedule },
              { kind: 'history', history: finiteOwner },
              { kind: 'live-history', history: liveOwner },
            ],
            0,
            'next'
          )
        ).toBe(10);
        const others: Source[] = [
          {
            kind: 'schedule',
            schedule: other.createRecordTimeSchedule({
              kind: 'list',
              utcTimesMs: [0],
            }),
          },
          {
            kind: 'history',
            history: otherFinite.createPointHistory([
              { kind: 'delete', id: 0, utcTimeMs: 0 },
            ]),
          },
          {
            kind: 'live-history',
            history: otherLive.createPointLiveHistory(
              {},
              otherLive.createPointLiveHistoryBudget(100000)
            ),
          },
        ];
        for (const source of others)
          expect(() =>
            query.adjacentRecordTime([source], -1, 'next')
          ).toThrow();
        expect(
          same
            .createRecordTimeQuery()
            .adjacentRecordTime([{ kind: 'schedule', schedule }], 0, 'next')
        ).toBe(30);
      } finally {
        other.dispose();
        otherLive.dispose();
        otherFinite.dispose();
        otherContext.dispose();
        same.dispose();
        sameLive.dispose();
        sameFinite.dispose();
      }
    });

    it('preserves source-order signed-zero ties and original regular double arithmetic', () => {
      const query = factory.createRecordTimeQuery();
      const negative: Source = {
        kind: 'schedule',
        schedule: factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [-0],
        }),
      };
      // Finite histories preserve -0; live Set semantics canonicalize it to +0.
      const finiteZero = history([-0]);
      expect(
        query.adjacentRecordTime(
          [{ kind: 'history', history: finiteZero }],
          -1,
          'next'
        )
      ).toBe(-0);
      const positive: Source = {
        kind: 'live-history',
        history: liveHistory([-0], 'arrival'),
      };
      expect(query.adjacentRecordTime([negative, positive], -1, 'next')).toBe(
        -0
      );
      expect(query.adjacentRecordTime([positive, negative], -1, 'next')).toBe(
        0
      );
      const range: Source = {
        kind: 'schedule',
        schedule: factory.createRecordTimeSchedule({
          kind: 'range',
          startUtcTimeMs: -8640000000000000,
          endUtcTimeMs: 100,
          stepMs: 1,
        }),
      };
      expect(query.adjacentRecordTime([range], 0.5, 'previous')).toBe(-1);
      expect(query.adjacentRecordTime([range], 0.5, 'next')).toBe(1);
      const zero: Source = {
        kind: 'schedule',
        schedule: factory.createRecordTimeSchedule({
          kind: 'range',
          startUtcTimeMs: -0,
          endUtcTimeMs: -0,
          stepMs: Number.MAX_SAFE_INTEGER,
        }),
      };
      expect(query.adjacentRecordTime([zero], -1, 'next')).toBe(0);
    });

    it('validates public settings and fractional queries without replacing a valid schedule', () => {
      const query = factory.createRecordTimeQuery();
      const valid: Source = {
        kind: 'schedule',
        schedule: factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [-8640000000000000, 0, 8640000000000000],
        }),
      };
      const before = core.getTimeScheduleMemory();
      for (const utcTimesMs of [
        [],
        [1, 1],
        [1, 0],
        [-0, 0],
        [0.5],
        [NaN],
        [Infinity],
        [8640000000000001],
      ])
        expect(() =>
          factory.createRecordTimeSchedule({ kind: 'list', utcTimesMs })
        ).toThrow();
      for (const range of [
        { startUtcTimeMs: 1, endUtcTimeMs: 0, stepMs: 1 },
        { startUtcTimeMs: 0.5, endUtcTimeMs: 1, stepMs: 1 },
        { startUtcTimeMs: 0, endUtcTimeMs: 1, stepMs: 0 },
        { startUtcTimeMs: 0, endUtcTimeMs: 1, stepMs: 1.5 },
        {
          startUtcTimeMs: -8640000000000000,
          endUtcTimeMs: 8640000000000000,
          stepMs: 1,
        },
      ])
        expect(() =>
          factory.createRecordTimeSchedule({ kind: 'range', ...range })
        ).toThrow();
      expect(core.getTimeScheduleMemory()).toEqual(before);
      for (const time of [
        NaN,
        Infinity,
        -Infinity,
        8640000000000001,
        -8640000000000001,
      ])
        expect(() => query.adjacentRecordTime([valid], time, 'next')).toThrow();
      expect(() =>
        query.adjacentRecordTime([valid], 0, 'invalid' as 'next')
      ).toThrow();
      expect(query.adjacentRecordTime([valid], -0.5, 'next')).toBe(0);
      expect(query.adjacentRecordTime([valid], 0.5, 'previous')).toBe(0);
      expect(
        query.adjacentRecordTime([valid], 8640000000000000, 'next')
      ).toBeNull();
    });

    it('snapshots settings and source getters once, and rejects same-query getter reentry', () => {
      const query = factory.createRecordTimeQuery();
      const reads = {
        kind: 0,
        start: 0,
        end: 0,
        step: 0,
        source: 0,
        owner: 0,
        generation: 0,
      };
      const schedule = factory.createRecordTimeSchedule({
        get kind() {
          reads.kind++;
          return 'range' as const;
        },
        get startUtcTimeMs() {
          reads.start++;
          return -10;
        },
        get endUtcTimeMs() {
          reads.end++;
          return 10;
        },
        get stepMs() {
          reads.step++;
          return 10;
        },
      });
      expect(reads).toMatchObject({ kind: 1, start: 1, end: 1, step: 1 });
      const owner = liveHistory([-10, 0, 10], 'arrival');
      const source: Source = {
        get kind() {
          reads.source++;
          expect(() => query.adjacentRecordTime([], 0, 'next')).toThrow();
          return 'live-history' as const;
        },
        get history() {
          reads.owner++;
          return owner;
        },
        get generation() {
          reads.generation++;
          return undefined;
        },
      };
      expect(
        query.adjacentRecordTime(
          [source, { kind: 'schedule', schedule }],
          0,
          'next'
        )
      ).toBe(10);
      expect(reads).toMatchObject({ source: 1, owner: 1, generation: 1 });
      const failure = new Error('source getter');
      expect(() =>
        query.adjacentRecordTime(
          [
            {
              get kind() {
                throw failure;
              },
            } as unknown as Source,
          ],
          0,
          'next'
        )
      ).toThrow(failure);
      expect(
        query.adjacentRecordTime(
          [{ kind: 'schedule', schedule }],
          0,
          'previous'
        )
      ).toBe(-10);
    });

    it('keeps default generation private and the same live owner selectable at multiple generations', () => {
      const query = factory.createRecordTimeQuery();
      const owner = liveHistory([0, 10], 'arrival');
      const firstGeneration = owner.getState().generation;
      owner.resume();
      owner.accept({ receivedUtcTimeMs: 20, eventUtcTimeMs: 30, points: [] });
      const latestGeneration = owner.getState().generation;
      expect(latestGeneration).toBeGreaterThan(firstGeneration);
      const expectedFirst = owner.adjacentRecordTime(
        10,
        'next',
        firstGeneration
      );
      const expectedLatest = owner.adjacentRecordTime(
        10,
        'next',
        latestGeneration
      );
      expect(expectedFirst).toBeNull();
      expect(expectedLatest).toBe(20);
      expect(expectedFirst).not.toBe(expectedLatest);
      vi.spyOn(owner, 'getState').mockImplementation(() => {
        throw new Error('metadata enumeration');
      });
      vi.spyOn(core.api, 'gm_live_history_times').mockImplementation(() => {
        throw new Error('record enumeration');
      });
      expect(
        query.adjacentRecordTime(
          [
            {
              kind: 'live-history',
              history: owner,
              generation: firstGeneration,
            },
          ],
          10,
          'next'
        )
      ).toBe(expectedFirst);
      expect(
        query.adjacentRecordTime(
          [{ kind: 'live-history', history: owner }],
          10,
          'next'
        )
      ).toBe(expectedLatest);
      expect(
        query.adjacentRecordTime(
          [
            {
              kind: 'live-history',
              history: owner,
              generation: firstGeneration,
            },
            {
              kind: 'live-history',
              history: owner,
              generation: latestGeneration,
            },
          ],
          10,
          'next'
        )
      ).toBe(expectedLatest);
      for (const generation of [0, -1, 0.5, NaN, Infinity])
        expect(() =>
          query.adjacentRecordTime(
            [{ kind: 'live-history', history: owner, generation }],
            0,
            'next'
          )
        ).toThrow();
    });

    it.each(['history', 'live-history'] as const)(
      'shares %s guards between single and aggregate queries, but permits disjoint owners',
      (kind) => {
        const owner =
          kind === 'history'
            ? history([-10, 10])
            : liveHistory([-10, 10], 'arrival');
        const separate =
          kind === 'history'
            ? history([-20, 20])
            : liveHistory([-20, 20], 'arrival');
        const source: Source = { kind, history: owner } as Source;
        const disjoint: Source = { kind, history: separate } as Source;
        const query = factory.createRecordTimeQuery(),
          otherQuery = factory.createRecordTimeQuery();
        const original = meter.call;
        let mode: 'aggregate' | 'single' = 'aggregate',
          armed = true,
          rejected = 0;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            const target =
              mode === 'aggregate'
                ? 'gm_time_query_adjacent'
                : kind === 'history'
                  ? 'gm_history_adjacent'
                  : 'gm_live_history_adjacent';
            if (armed && name === target) {
              armed = false;
              expect(() => owner.adjacentRecordTime(0, 'next')).toThrow();
              rejected++;
              expect(() =>
                otherQuery.adjacentRecordTime([source], 0, 'next')
              ).toThrow();
              rejected++;
              expect(otherQuery.adjacentRecordTime([disjoint], 0, 'next')).toBe(
                20
              );
            }
            return original(name, operation);
          }
        );
        expect(query.adjacentRecordTime([source, source], 0, 'previous')).toBe(
          -10
        );
        mode = 'single';
        armed = true;
        expect(owner.adjacentRecordTime(0, 'previous')).toBe(-10);
        expect(rejected).toBe(4);
        expect(query.adjacentRecordTime([source], 0, 'next')).toBe(10);
      }
    );

    it('pins every unique owner before resolving a default generation', () => {
      const query = factory.createRecordTimeQuery();
      const current = liveHistory([-10, 10], 'arrival');
      const stable = history([-20, 20]);
      const original = meter.call;
      let intercepted = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_generation') {
            intercepted++;
            expect(() => stable.adjacentRecordTime(0, 'next')).toThrow();
            expect(() => current.adjacentRecordTime(0, 'next')).toThrow();
          }
          return original(name, operation);
        });
      expect(
        query.adjacentRecordTime(
          [
            { kind: 'live-history', history: current },
            { kind: 'history', history: stable },
            { kind: 'history', history: stable },
          ],
          0,
          'next'
        )
      ).toBe(10);
      expect(intercepted).toBeGreaterThan(0);
      spy.mockRestore();
      expect(stable.adjacentRecordTime(0, 'next')).toBe(20);
      expect(current.adjacentRecordTime(0, 'next')).toBe(10);
    });

    it('rejects a query closed from an input getter and leaves independent histories usable', () => {
      const owner = history([-10, 10]);
      const query = factory.createRecordTimeQuery();
      const source: Source = {
        get kind() {
          factory.dispose();
          return 'history' as const;
        },
        history: owner,
      };
      expect(() => query.adjacentRecordTime([source], 0, 'next')).toThrow();
      expect(core.getTimeQueryMemory().currentBytes).toBe(0);
      expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
    });

    it('rejects disposal during default generation lookup and releases every borrowed owner', () => {
      const query = factory.createRecordTimeQuery();
      const current = liveHistory([-10, 10], 'arrival');
      const stable = history([-20, 20]);
      const original = meter.call;
      let entered = false;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const result = original(name, operation);
          if (name === 'gm_live_history_generation') {
            entered = true;
            current.release();
          }
          return result;
        });
      expect(() =>
        query.adjacentRecordTime(
          [
            { kind: 'history', history: stable },
            { kind: 'live-history', history: current },
          ],
          0,
          'next'
        )
      ).toThrow();
      expect(entered).toBe(true);
      spy.mockRestore();
      expect(stable.adjacentRecordTime(0, 'next')).toBe(20);
      expect(
        query.adjacentRecordTime(
          [{ kind: 'history', history: stable }],
          0,
          'next'
        )
      ).toBe(20);
    });

    it('observes public workspace reuse and simultaneous capacity peaks without changing query results', () => {
      core.setTimeQueryObservation(true);
      const values = Array.from({ length: 4096 }, (_, index) => index - 2048);
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: values,
      });
      const query = factory.createRecordTimeQuery();
      const source: Source = { kind: 'schedule', schedule };
      expect(query.adjacentRecordTime([source], 0.5, 'next')).toBe(1);
      const first = core.getTimeQueryMemory();
      expect(query.adjacentRecordTime(Array(8).fill(source), 0.5, 'next')).toBe(
        1
      );
      const expanded = core.getTimeQueryMemory();
      expect(expanded.sourceCapacity).toBeGreaterThanOrEqual(8);
      expect(expanded.peakBytes).toBeGreaterThanOrEqual(
        expanded.currentBytes + first.descriptorBytes
      );
      expect(expanded.totalCurrentBytes).toBe(
        expanded.currentBytes + core.getTimeScheduleMemory().currentBytes
      );
      const beforeWork = core.getTimeQueryWork();
      const original = meter.call;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'malloc' || name === 'free')
            throw new Error(
              'A warmed query does not allocate temporary transfer buffers.'
            );
          return original(name, operation);
        });
      expect(query.adjacentRecordTime([source], 0.5, 'next')).toBe(1);
      spy.mockRestore();
      const work = core.getTimeQueryWork();
      expect(work.queries - beforeWork.queries).toBe(1);
      expect(work.listComparisons - beforeWork.listComparisons).toBeGreaterThan(
        0
      );
      expect(work.listComparisons - beforeWork.listComparisons).toBeLessThan(
        32
      );
      expect(work.outputBytes - beforeWork.outputBytes).toBe(16);
      core.setTimeQueryObservation(false);
      const frozen = core.getTimeQueryWork();
      expect(query.adjacentRecordTime([source], 0.5, 'next')).toBe(1);
      expect(core.getTimeQueryWork()).toEqual(frozen);
      expect(core.getTimeQueryMemory()).toEqual(expanded);
      schedule.release();
      query.release();
      expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
      expect(core.getTimeQueryMemory().totalPeakBytes).toBe(
        expanded.totalPeakBytes
      );
    });

    it('copies output from fresh memory and preserves detached answers across input disposal', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [-10, 10],
      });
      const original = meter.call;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const value = original(name, operation);
          if (
            name === 'gm_time_query_adjacent' ||
            name === 'gm_time_query_reserve'
          )
            core.memory.grow(1);
          return value;
        });
      const result = query.adjacentRecordTime(
        [{ kind: 'schedule', schedule }],
        0,
        'next'
      );
      expect(result).toBe(10);
      spy.mockRestore();
      schedule.release();
      query.release();
      expect(result).toBe(10);
    });

    it('keeps input settings independent of a borrowed heap view before allocation grows memory', () => {
      const pointer = core.allocate(24);
      const original = meter.call;
      try {
        const values = core.doubles(pointer, 3);
        values.set([-10, 0, 10]);
        let grown = false;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'malloc' && !grown) {
              grown = true;
              core.memory.grow(1);
            }
            return original(name, operation);
          });
        const schedule = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: values,
        });
        expect(grown).toBe(true);
        spy.mockRestore();
        core.doubles(pointer, 3).fill(100);
        expect(
          factory
            .createRecordTimeQuery()
            .adjacentRecordTime([{ kind: 'schedule', schedule }], 0, 'next')
        ).toBe(10);
      } finally {
        core.api.free(pointer);
      }
    });

    it('keeps work callbacks inside the borrow and distinguishes candidates from fixed output bytes', () => {
      const query = factory.createRecordTimeQuery();
      const owner = history([-10, 10]);
      const sources: Source[] = [{ kind: 'history', history: owner }];
      meter.enabled = true;
      const measured = meter.measureInput(() => [
        query.adjacentRecordTime(sources, 0, 'next'),
        query.adjacentRecordTime([], 0, 'next'),
      ]);
      expect(measured.value).toEqual([10, null]);
      expect(measured.measurement!.work.recordTimeAdjacentCandidates).toBe(1);
      expect(measured.measurement!.work.recordTimeAdjacentOutputBytes).toBe(32);
      meter.enabled = false;
      expect(
        meter.measureInput(() => query.adjacentRecordTime(sources, 0, 'next'))
      ).toEqual({ value: 10, measurement: undefined });
      const original = meter.work,
        failure = new Error('work failure');
      let mode: 'throw' | 'grow' | 'dispose' = 'throw',
        callbacks = 0;
      const spy = vi.spyOn(meter, 'work').mockImplementation((name, count) => {
        if (name === 'recordTimeAdjacentCandidates') {
          callbacks++;
          if (mode === 'throw') throw failure;
          expect(() => owner.adjacentRecordTime(0, 'next')).toThrow();
          core.memory.grow(1);
          if (mode === 'dispose') owner.release();
        }
        original(name, count);
      });
      expect(() => query.adjacentRecordTime(sources, 0, 'next')).toThrow(
        failure
      );
      mode = 'grow';
      expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(10);
      mode = 'dispose';
      expect(() => query.adjacentRecordTime(sources, 0, 'next')).toThrow();
      expect(callbacks).toBe(3);
      spy.mockRestore();
      expect(query.adjacentRecordTime([], 0, 'next')).toBeNull();
    });

    it.each([
      'gm_time_schedule_create_list',
      'gm_time_schedule_create_regular',
      'gm_time_query_create',
      'malloc',
    ] as const)(
      'recovers unpublished ownership when %s instrumentation throws before or after native creation',
      (target) => {
        const stable = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [-10, 10],
        });
        const query = factory.createRecordTimeQuery();
        query.adjacentRecordTime(
          [{ kind: 'schedule', schedule: stable }],
          0,
          'next'
        );
        const before = core.getTimeQueryMemory(),
          beforeProvider = core.getTimeScheduleMemory();
        for (const phase of ['before', 'after'] as const) {
          const original = meter.call,
            failure = new Error(`${target} ${phase}`);
          let calls = 0,
            temporaryAllocations = 0,
            temporaryReleases = 0;
          const spy = vi
            .spyOn(meter, 'call')
            .mockImplementation(<T>(name: string, operation: () => T): T => {
              const run = (): T => {
                const value = original(name, operation);
                if (name === 'malloc') temporaryAllocations++;
                if (name === 'free') temporaryReleases++;
                return value;
              };
              if (name === target && calls++ === 0) {
                if (phase === 'before') throw failure;
                run();
                throw failure;
              }
              return run();
            });
          const create = () =>
            target === 'gm_time_query_create'
              ? factory.createRecordTimeQuery()
              : target === 'gm_time_schedule_create_regular'
                ? factory.createRecordTimeSchedule({
                    kind: 'range',
                    startUtcTimeMs: 0,
                    endUtcTimeMs: 10,
                    stepMs: 1,
                  })
                : factory.createRecordTimeSchedule({
                    kind: 'list',
                    utcTimesMs: [0, 10],
                  });
          expect(create).toThrow(failure);
          expect(calls).toBeGreaterThan(0);
          expect(temporaryReleases).toBe(temporaryAllocations);
          spy.mockRestore();
          expect(core.getTimeQueryMemory()).toEqual(before);
          expect(core.getTimeScheduleMemory()).toEqual(beforeProvider);
          expect(
            query.adjacentRecordTime(
              [{ kind: 'schedule', schedule: stable }],
              0,
              'next'
            )
          ).toBe(10);
          const retry = create();
          retry.release();
          expect(core.getTimeQueryMemory()).toEqual(before);
          expect(core.getTimeScheduleMemory()).toEqual(beforeProvider);
        }
      }
    );

    it('retains a grown workspace after a post-reserve exception without publishing a result or stale input', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [-10, 10],
      });
      const source: Source = { kind: 'schedule', schedule };
      expect(query.adjacentRecordTime([source], 0, 'next')).toBe(10);
      const before = core.getTimeQueryMemory(),
        original = meter.call;
      const failure = new Error('post-reserve');
      let input = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const value = original(name, operation);
          if (name === 'gm_time_query_reserve') {
            input = value as number;
            throw failure;
          }
          return value;
        });
      expect(() =>
        query.adjacentRecordTime(Array(8).fill(source), 0, 'previous')
      ).toThrow(failure);
      spy.mockRestore();
      expect(core.getTimeQueryMemory().sourceCapacity).toBeGreaterThan(
        before.sourceCapacity
      );
      expect(
        Array.from(new Uint8Array(core.memory.buffer, input, 8 * 16))
      ).toEqual(Array(8 * 16).fill(0));
      expect(query.adjacentRecordTime([source], 0, 'next')).toBe(10);
    });

    it('does not observe adopted coverage through successful, default-generation or rejected mixed queries', () => {
      for (const observation of [
        'none',
        'mixed',
        'invalid',
        'state',
      ] as const) {
        const owner = live.createPointLiveHistory(
          { clock: 'event', retentionMs: 100 },
          live.createPointLiveHistoryBudget(100000)
        );
        const query = factory.createRecordTimeQuery();
        for (let index = 0; index < 2; index++)
          owner.accept({
            receivedUtcTimeMs: index,
            eventUtcTimeMs: index * 100,
            issuedUtcTimeMs: index + 1,
            points: [
              {
                id: 'point',
                lng: 0,
                lat: 0,
                z: 0,
                observedUtcTimeMs: null,
                attributes: {},
                endUtcTimeMs: index ? 150 : 1000,
              },
            ],
          });
        owner.setRecording(false);
        const sources: Source[] = [{ kind: 'live-history', history: owner }];
        if (observation === 'state')
          expect(owner.getState().range?.endUtcTimeMs).toBe(1000);
        else if (observation === 'mixed') {
          expect(query.adjacentRecordTime(sources, 50, 'previous')).toBe(0);
          expect(query.adjacentRecordTime(sources, 50, 'next')).toBe(100);
        } else if (observation === 'invalid')
          expect(() =>
            query.adjacentRecordTime(sources, NaN, 'next')
          ).toThrow();
        owner.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 200, points: [] });
        expect(owner.getState().range?.endUtcTimeMs).toBe(
          observation === 'state' ? 1000 : 150
        );
        owner.release();
        query.release();
      }
    });

    it('keeps a live owner usable when native close fails during its mixed borrow', () => {
      const owner = liveHistory([-10, 10], 'arrival');
      const query = factory.createRecordTimeQuery();
      const original = meter.call;
      let armed = true,
        rejectedClose: unknown;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_close') return 1 as T;
          if (name === 'gm_time_query_adjacent' && armed) {
            armed = false;
            try {
              owner.release();
            } catch (error) {
              rejectedClose = error;
            }
          }
          return original(name, operation);
        });
      expect(
        query.adjacentRecordTime(
          [{ kind: 'live-history', history: owner }],
          0,
          'next'
        )
      ).toBe(10);
      expect(rejectedClose).toBeInstanceOf(Error);
      expect(owner.isDisposed()).toBe(false);
      spy.mockRestore();
      expect(owner.adjacentRecordTime(0, 'previous')).toBe(-10);
      owner.release();
      expect(() =>
        query.adjacentRecordTime(
          [{ kind: 'live-history', history: owner }],
          0,
          'next'
        )
      ).toThrow();
    });

    it.each(['before', 'after'] as const)(
      'finishes all deferred releases despite a %s-destroy meter exception and preserves the initial error',
      (phase) => {
        const a = history([-10, 10]),
          b = liveHistory([-20, 20], 'arrival');
        const query = factory.createRecordTimeQuery();
        const primary = new Error('query failure'),
          secondary = new Error('destroy failure');
        const original = meter.call;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'gm_history_destroy' && phase === 'before')
              throw secondary;
            const value = original(name, operation);
            if (name === 'gm_history_destroy' && phase === 'after')
              throw secondary;
            if (name === 'gm_time_query_adjacent') {
              a.release();
              b.release();
              throw primary;
            }
            return value;
          });
        expect(() =>
          query.adjacentRecordTime(
            [
              { kind: 'history', history: a },
              { kind: 'live-history', history: b },
            ],
            0,
            'next'
          )
        ).toThrow(primary);
        spy.mockRestore();
        expect(core.getHistoryMemory().histories).toBe(0);
        expect(
          Array.from(core.doubles(core.api.gm_live_history_memory(), 6))[2]
        ).toBe(0);
        expect(query.adjacentRecordTime([], 0, 'next')).toBeNull();
      }
    );

    it.each(['throw', 'self', 'scope'] as const)(
      'rolls back the new live-alias registration when it encounters %s',
      (action) => {
        for (const phase of ['before', 'after'] as const) {
          const local = createPointLiveHistoryFactory(core, context);
          const original = WeakMap.prototype.set;
          const before = Array.from(
            core.doubles(core.api.gm_live_history_memory(), 6)
          );
          const budget = local.createPointLiveHistoryBudget(100000);
          const failure = new Error('live alias registration');
          let matched = 0,
            intercepted:
              ReturnType<typeof local.createPointLiveHistory> | undefined;
          let result:
              ReturnType<typeof local.createPointLiveHistory> | undefined,
            caught: unknown;
          try {
            WeakMap.prototype.set = new Proxy(original, {
              apply: (target, self, args) => {
                const candidate = args[0];
                if (
                  candidate &&
                  typeof candidate === 'object' &&
                  'accept' in candidate &&
                  'isDisposed' in candidate &&
                  'release' in candidate &&
                  typeof candidate.release === 'function'
                ) {
                  matched++;
                  // The first object is the existing native wrapper; only its new public alias is injected.
                  if (matched === 2) {
                    WeakMap.prototype.set = original;
                    intercepted = candidate as ReturnType<
                      typeof local.createPointLiveHistory
                    >;
                    const effect = () => {
                      if (action === 'throw') throw failure;
                      if (action === 'self') intercepted!.release();
                      else local.dispose();
                    };
                    if (phase === 'before') effect();
                    const value = Reflect.apply(target, self, args);
                    if (phase === 'after') effect();
                    return value;
                  }
                }
                return Reflect.apply(target, self, args);
              },
            });
            try {
              result = local.createPointLiveHistory({}, budget);
            } catch (error) {
              caught = error;
            }
          } finally {
            WeakMap.prototype.set = original;
            result?.release();
            local.dispose();
          }
          expect(matched).toBe(2);
          expect(intercepted).toBeDefined();
          expect(result).toBeUndefined();
          if (action === 'throw') expect(caught).toBe(failure);
          else expect(caught).toBeInstanceOf(Error);
          expect(
            Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
          ).toEqual(before);
          const query = factory.createRecordTimeQuery();
          expect(() =>
            query.adjacentRecordTime(
              [{ kind: 'live-history', history: intercepted! }],
              0,
              'next'
            )
          ).toThrow();
          const retry = liveHistory([10], 'arrival');
          expect(
            query.adjacentRecordTime(
              [{ kind: 'live-history', history: retry }],
              0,
              'next'
            )
          ).toBe(10);
          retry.release();
          query.release();
        }
      }
    );

    it('keeps an unpublished live alias reachable for factory cleanup when its first native close is rejected', () => {
      const local = createPointLiveHistoryFactory(core, context);
      const budget = local.createPointLiveHistoryBudget(100000);
      const original = WeakMap.prototype.set;
      const nativeCreate = core.api.gm_live_history_create;
      const failure = new Error('alias publication');
      const baseline = core.doubles(core.api.gm_live_history_memory(), 6)[2];
      let pointer = 0,
        aliases = 0,
        caught: unknown;
      const created = vi
        .spyOn(core.api, 'gm_live_history_create')
        .mockImplementation((...args) => {
          pointer = nativeCreate(...args);
          return pointer;
        });
      const originalCall = meter.call;
      let closeCalls = 0;
      const close = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_close' && closeCalls++ === 0)
            return 1 as T;
          return originalCall(name, operation);
        });
      try {
        WeakMap.prototype.set = new Proxy(original, {
          apply: (target, self, args) => {
            const candidate = args[0];
            if (
              candidate &&
              typeof candidate === 'object' &&
              'accept' in candidate &&
              'isDisposed' in candidate &&
              ++aliases === 2
            ) {
              WeakMap.prototype.set = original;
              throw failure;
            }
            return Reflect.apply(target, self, args);
          },
        });
        try {
          local.createPointLiveHistory({}, budget);
        } catch (error) {
          caught = error;
        }
        WeakMap.prototype.set = original;
        expect(caught).toBe(failure);
        expect(closeCalls).toBe(1);
        close.mockRestore();
        local.dispose();
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(
          baseline
        );
      } finally {
        WeakMap.prototype.set = original;
        close.mockRestore();
        created.mockRestore();
        local.dispose();
        // Reclaim the deliberately rejected candidate only in the broken-product RED run.
        // The assertion above remains the public lifetime contract, before this fixture cleanup.
        if (
          pointer &&
          core.doubles(core.api.gm_live_history_memory(), 6)[2] > baseline
        ) {
          core.api.gm_live_history_close(pointer);
          core.api.gm_live_history_destroy(pointer);
        }
      }
    });

    it('commits live logical closure and deferred destruction when a post-close meter throws during a mixed query', () => {
      const current = liveHistory([-10, 10], 'arrival');
      const query = factory.createRecordTimeQuery();
      const original = meter.call,
        failure = new Error('post native close');
      let closeCompleted = false;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_time_query_adjacent') current.release();
          const result = original(name, operation);
          if (name === 'gm_live_history_close') {
            expect(result).toBe(0);
            closeCompleted = true;
            throw failure;
          }
          return result;
        });
      try {
        expect(() =>
          query.adjacentRecordTime(
            [{ kind: 'live-history', history: current }],
            0,
            'next'
          )
        ).toThrow(failure);
        expect(closeCompleted).toBe(true);
        expect(current.isDisposed()).toBe(true);
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
      } finally {
        spy.mockRestore();
        current.release();
      }
    });

    it('closes every finite owner when a nonborrowed destroy hook throws during mixed factory disposal', () => {
      const first = history([-20, 20]),
        borrowed = history([-10, 10]);
      const query = factory.createRecordTimeQuery();
      const original = meter.call,
        failure = new Error('first finite destroy');
      let destroys = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_time_query_adjacent') finite.dispose();
          const result = original(name, operation);
          if (name === 'gm_history_destroy' && ++destroys === 1) throw failure;
          return result;
        });
      try {
        expect(() =>
          query.adjacentRecordTime(
            [{ kind: 'history', history: borrowed }],
            0,
            'next'
          )
        ).toThrow(failure);
        expect(core.getHistoryMemory().histories).toBe(0);
        expect(() => borrowed.adjacentRecordTime(0, 'next')).toThrow();
        expect(destroys).toBe(2);
      } finally {
        spy.mockRestore();
        first.release();
        borrowed.release();
      }
    });

    for (const kind of ['schedule', 'query'] as const) {
      it.each(
        kind === 'schedule'
          ? (['alias', 'factory'] as const)
          : (['factory'] as const)
      )(
        `rolls back ${kind} registration failures at the %s boundary`,
        (registry) => {
          const originalWeak = WeakMap.prototype.set,
            originalAdd = Set.prototype.add;
          const before = core.getTimeQueryMemory(),
            beforeProvider = core.getTimeScheduleMemory();
          for (const phase of ['before', 'after'] as const) {
            const failure = new Error(`${kind} ${registry} ${phase}`);
            let intercepted = false,
              result: { release(): void } | undefined,
              caught: unknown;
            const restore = () => {
              WeakMap.prototype.set = originalWeak;
              Set.prototype.add = originalAdd;
            };
            const intercept = (
              invoke: () => unknown,
              value: unknown
            ): unknown => {
              const publicOwner =
                value &&
                typeof value === 'object' &&
                'release' in value &&
                typeof value.release === 'function';
              if (
                publicOwner ||
                (registry === 'factory' && typeof value === 'function')
              ) {
                intercepted = true;
                restore();
                if (phase === 'before') throw failure;
                const returned = invoke();
                void returned;
                throw failure;
              }
              return invoke();
            };
            try {
              if (registry === 'alias')
                WeakMap.prototype.set = new Proxy(originalWeak, {
                  apply: (target, self, args) =>
                    intercept(() => Reflect.apply(target, self, args), args[0]),
                });
              else
                Set.prototype.add = new Proxy(originalAdd, {
                  apply: (target, self, args) =>
                    intercept(() => Reflect.apply(target, self, args), args[0]),
                });
              try {
                result =
                  kind === 'schedule'
                    ? factory.createRecordTimeSchedule({
                        kind: 'list',
                        utcTimesMs: [0, 10],
                      })
                    : factory.createRecordTimeQuery();
              } catch (error) {
                caught = error;
              }
            } finally {
              restore();
              result?.release();
            }
            expect(intercepted).toBe(true);
            expect(result).toBeUndefined();
            expect(caught).toBe(failure);
            expect(core.getTimeQueryMemory()).toEqual(before);
            expect(core.getTimeScheduleMemory()).toEqual(beforeProvider);
            const retry =
              kind === 'schedule'
                ? factory.createRecordTimeSchedule({
                    kind: 'list',
                    utcTimesMs: [0, 10],
                  })
                : factory.createRecordTimeQuery();
            retry.release();
            expect(core.getTimeQueryMemory()).toEqual(before);
            expect(core.getTimeScheduleMemory()).toEqual(beforeProvider);
          }
        }
      );

      it.each(['self', 'scope'] as const)(
        `never publishes a ${kind} closed by %s during registration`,
        (action) => {
          for (const phase of ['before', 'after'] as const) {
            const local = createRecordTimeFactory(core, context);
            const original = WeakMap.prototype.set,
              originalAdd = Set.prototype.add;
            const before = core.getTimeQueryMemory(),
              beforeProvider = core.getTimeScheduleMemory();
            let intercepted = false,
              result: { release(): void } | undefined,
              caught: unknown;
            try {
              const intercept = (
                invoke: () => unknown,
                owner: unknown
              ): unknown => {
                if (
                  owner &&
                  typeof owner === 'object' &&
                  'release' in owner &&
                  typeof owner.release === 'function'
                ) {
                  intercepted = true;
                  WeakMap.prototype.set = original;
                  Set.prototype.add = originalAdd;
                  const dispose = owner.release;
                  const close = () => {
                    if (action === 'self') dispose();
                    else local.dispose();
                  };
                  if (phase === 'before') close();
                  const value = invoke();
                  if (phase === 'after') close();
                  return value;
                }
                return invoke();
              };
              if (kind === 'schedule')
                WeakMap.prototype.set = new Proxy(original, {
                  apply: (target, self, args) =>
                    intercept(() => Reflect.apply(target, self, args), args[0]),
                });
              else
                Set.prototype.add = new Proxy(originalAdd, {
                  apply: (target, self, args) =>
                    intercept(() => Reflect.apply(target, self, args), args[0]),
                });
              try {
                result =
                  kind === 'schedule'
                    ? local.createRecordTimeSchedule({
                        kind: 'list',
                        utcTimesMs: [0],
                      })
                    : local.createRecordTimeQuery();
              } catch (error) {
                caught = error;
              }
            } finally {
              WeakMap.prototype.set = original;
              Set.prototype.add = originalAdd;
              result?.release();
              local.dispose();
            }
            expect(intercepted).toBe(true);
            expect(result).toBeUndefined();
            expect(caught).toBeInstanceOf(Error);
            expect(core.getTimeQueryMemory()).toEqual(before);
            expect(core.getTimeScheduleMemory()).toEqual(beforeProvider);
          }
        }
      );
    }

    for (const phase of ['before', 'after'] as const) {
      it.each(['schedule', 'history', 'live-history', 'query'] as const)(
        `defers %s storage when disposal occurs ${phase} the entered aggregate ABI`,
        (kind) => {
          const query = factory.createRecordTimeQuery();
          const owner =
            kind === 'history'
              ? history([-10, 10])
              : kind === 'live-history'
                ? liveHistory([-10, 10], 'arrival')
                : factory.createRecordTimeSchedule({
                    kind: 'list',
                    utcTimesMs: [-10, 10],
                  });
          const source: Source =
            kind === 'history' || kind === 'live-history'
              ? ({ kind, history: owner } as Source)
              : ({ kind: 'schedule', schedule: owner } as Source);
          const target = kind === 'query' ? query : owner;
          const destroyName =
            kind === 'history'
              ? 'gm_history_destroy'
              : kind === 'live-history'
                ? 'gm_live_history_destroy'
                : kind === 'query'
                  ? 'gm_time_query_destroy'
                  : 'gm_time_schedule_destroy';
          const original = meter.call;
          let destroyed = 0,
            entered = 0;
          const close = () => {
            target.release();
            // Fail before passing a freed pointer to C if physical destruction was not deferred.
            expect(destroyed).toBe(0);
          };
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === destroyName) destroyed++;
              if (name === 'gm_time_query_adjacent') {
                entered++;
                if (phase === 'before') close();
              }
              const result = original(name, operation);
              if (name === 'gm_time_query_adjacent' && phase === 'after') {
                expect(Array.from(core.doubles(result as number, 2))).toEqual([
                  1, -10,
                ]);
                close();
              }
              return result;
            }
          );
          expect(() =>
            query.adjacentRecordTime([source], 0, 'previous')
          ).toThrow();
          expect(entered).toBe(1);
          expect(destroyed).toBe(1);
          target.release();
          expect(destroyed).toBe(1);
        }
      );

      it(`recovers from ${phase}-ABI meter exceptions with input pointers cleared`, () => {
        const query = factory.createRecordTimeQuery();
        const schedule = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [-10, 10],
        });
        const original = meter.call;
        const failure = new Error(`${phase} aggregate meter`);
        let pointer = 0,
          input = 0;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_query_adjacent' && phase === 'before')
              throw failure;
            const value = original(name, operation);
            if (name === 'gm_time_query_reserve') input = value as number;
            if (name === 'gm_time_query_adjacent' && phase === 'after')
              throw failure;
            return value;
          });
        expect(() =>
          query.adjacentRecordTime([{ kind: 'schedule', schedule }], 0, 'next')
        ).toThrow(failure);
        pointer = input;
        expect(pointer).not.toBe(0);
        expect(
          Array.from(new Uint8Array(core.memory.buffer, pointer, 16))
        ).toEqual(Array(16).fill(0));
        spy.mockRestore();
        expect(
          query.adjacentRecordTime([{ kind: 'schedule', schedule }], 0, 'next')
        ).toBe(10);
      });
    }
  }
);
