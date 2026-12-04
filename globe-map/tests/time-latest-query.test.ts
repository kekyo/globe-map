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
import { createLayerEngine } from '../src/layer-engine.ts';
import type {
  RecordTimeLatestSource,
  RecordTimeSource,
} from '../src/record-time-types.ts';
import type {
  PointLiveHistory,
  PointLiveHistoryOptions,
} from '../src/point-live-history-types.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s public latest time',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let context: ReturnType<typeof createPointHeightContext>;
    let finite: ReturnType<typeof createPointHistoryFactory>;
    let live: ReturnType<typeof createPointLiveHistoryFactory>;
    let factory: ReturnType<typeof createRecordTimeFactory>;
    let meter: ReturnType<typeof createMeter>;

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
      expect(core.getTimeQueryMemory().currentBytes).toBe(0);
      expect(core.getTimeScheduleMemory().currentBytes).toBe(0);
      expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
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

    const history = (times: readonly number[]) =>
      finite.createPointHistory(
        times.map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        }))
      );
    const liveHistory = (options: PointLiveHistoryOptions) =>
      live.createPointLiveHistory(
        {
          clock: 'event',
          retentionMs: 1000,
          futureToleranceMs: 1000,
          ...options,
        },
        live.createPointLiveHistoryBudget(4000000)
      );
    const receipt = (
      owner: PointLiveHistory,
      event: number,
      received: number
    ) =>
      owner.accept({
        receivedUtcTimeMs: received,
        eventUtcTimeMs: event,
        points: [],
      });
    const list = (times: readonly number[]) =>
      factory.createRecordTimeSchedule({ kind: 'list', utcTimesMs: times });

    // Reproduce the sealed native old-generation fixture with distinct owners.
    // No getState/getSummary call may warm the candidate before latestTime.
    const oldGeneration = () => {
      const owner = liveHistory({ retentionMs: 100 });
      for (const [index, end] of [1000, 150].entries())
        owner.accept({
          receivedUtcTimeMs: index,
          eventUtcTimeMs: index * 100,
          issuedUtcTimeMs: index + 1,
          points: [
            {
              id: 'a',
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: {},
              endUtcTimeMs: end,
            },
          ],
        });
      owner.setRecording(false);
      receipt(owner, 200, 2);
      owner.resume();
      owner.setRecording(false);
      return owner;
    };

    it('selects actual finite/live times and declared schedule ends through public aliases', () => {
      const history = finite.createPointHistory([
        {
          kind: 'sample',
          id: 'a',
          utcTimeMs: 10,
          endUtcTimeMs: 1000,
          segment: null,
          point: { id: 'a', lng: 0, lat: 0, z: 0, attributes: {} },
        },
      ]);
      const schedule = factory.createRecordTimeSchedule({
        kind: 'range',
        startUtcTimeMs: 0,
        endUtcTimeMs: 17,
        stepMs: 10,
      });
      const historyLive = live.createPointLiveHistory(
        { clock: 'event', retentionMs: 1000 },
        live.createPointLiveHistoryBudget(4000000)
      );
      historyLive.accept({
        receivedUtcTimeMs: 20,
        eventUtcTimeMs: 20,
        points: [
          {
            id: 'a',
            lng: 0,
            lat: 0,
            z: 0,
            attributes: {},
            observedUtcTimeMs: null,
            endUtcTimeMs: 150,
          },
        ],
      });
      const query = factory.createRecordTimeQuery();
      expect(query.latestTime([{ kind: 'history', history }])).toBe(10);
      expect(query.latestTime([{ kind: 'schedule', schedule }])).toBe(17);
      expect(
        query.latestTime([{ kind: 'live-history', history: historyLive }])
      ).toBe(20);
      expect(
        query.latestTime([
          { kind: 'history', history },
          { kind: 'schedule', schedule },
          { kind: 'live-history', history: historyLive },
        ])
      ).toBe(20);
      expect(query.latestTime([])).toBeNull();
    });

    it('returns null for empty and timeless histories while accepting negative latest times', () => {
      const query = factory.createRecordTimeQuery();
      const timeless = finite.createPointHistory([
        {
          kind: 'timeless',
          id: 'a',
          point: { id: 'a', lng: 0, lat: 0, z: 0, attributes: {} },
        },
      ]);
      const sources: RecordTimeLatestSource[] = [
        { kind: 'history', history: history([]) },
        { kind: 'history', history: timeless },
        { kind: 'live-history', history: liveHistory({}) },
      ];
      expect(query.latestTime(sources)).toBeNull();
      sources.push({ kind: 'schedule', schedule: list([-100, -10]) });
      expect(query.latestTime(sources)).toBe(-10);
    });

    it('matches independent Math.max candidates at Date bounds and in both source orders', () => {
      const query = factory.createRecordTimeQuery();
      const values = [-8640000000000000, -123, -1, 0, 1, 17, 8640000000000000];
      let comparisons = 0;
      for (let i = 0; i < values.length; i++)
        for (let j = 0; j < values.length; j++) {
          const a = values[i],
            b = values[j],
            c = values[(i + j) % values.length];
          const declared = list([a]),
            finiteOwner = history([b]),
            liveOwner = liveHistory({});
          receipt(liveOwner, c, c);
          const sources: RecordTimeLatestSource[] = [
            { kind: 'schedule', schedule: declared },
            { kind: 'history', history: finiteOwner },
            { kind: 'live-history', history: liveOwner },
          ];
          const expected = Math.max(a, b, c);
          expect(Object.is(query.latestTime(sources), expected)).toBe(true);
          expect(
            Object.is(query.latestTime([...sources].reverse()), expected)
          ).toBe(true);
          comparisons += 2;
          declared.release();
          finiteOwner.release();
          liveOwner.release();
        }
      expect(comparisons).toBe(98);
    });

    it('keeps Math.max zero ties distinct from ordered adjacent ties', () => {
      const query = factory.createRecordTimeQuery();
      const negative: RecordTimeLatestSource = {
        kind: 'schedule',
        schedule: list([-0]),
      };
      const positive: RecordTimeLatestSource = {
        kind: 'schedule',
        schedule: list([0]),
      };
      expect(Object.is(query.latestTime([negative]), -0)).toBe(true);
      expect(Object.is(query.latestTime([negative, negative]), -0)).toBe(true);
      expect(Object.is(query.latestTime([negative, positive]), 0)).toBe(true);
      expect(Object.is(query.latestTime([positive, negative]), 0)).toBe(true);
      expect(
        Object.is(
          query.adjacentRecordTime([negative, positive], -1, 'next'),
          -0
        )
      ).toBe(true);
      expect(
        Object.is(query.adjacentRecordTime([positive, negative], -1, 'next'), 0)
      ).toBe(true);
      expect(
        query.latestTime([
          {
            kind: 'schedule',
            schedule: factory.createRecordTimeSchedule({
              kind: 'range',
              startUtcTimeMs: 0,
              endUtcTimeMs: 17,
              stepMs: Number.MAX_SAFE_INTEGER,
            }),
          },
        ])
      ).toBe(17);
    });

    it('uses the committed receipt across recording, retention, resume, clock and reset changes', () => {
      const owner = liveHistory({ retentionMs: 10 });
      const query = factory.createRecordTimeQuery(),
        sources: RecordTimeLatestSource[] = [
          { kind: 'live-history', history: owner },
        ];
      receipt(owner, 10, 100);
      expect(query.latestTime(sources)).toBe(10);
      owner.setRecording(false);
      receipt(owner, 20, 110);
      expect(query.latestTime(sources)).toBe(20);
      owner.resume();
      // The latest receipt still belongs to the prior generation.
      expect(owner.generationRange()).toBeNull();
      expect(query.latestTime(sources)).toBe(20);
      owner.configureClock('arrival');
      expect(query.latestTime(sources)).toBe(110);
      owner.configureClock('event');
      owner.setRecording(false);
      receipt(owner, 10000, 10000);
      owner.configureLimits({ retentionMs: 1, maxBytes: 4000000 });
      expect(query.latestTime(sources)).toBe(10000);
      expect(owner.recordTimes()).toEqual([]);
      owner.reset();
      expect(query.latestTime(sources)).toBeNull();
    });

    it.each(['cold', 'adopted'] as const)(
      'does not adopt a new old-generation end in a %s owner',
      (mode) => {
        const actual = oldGeneration(),
          reference = oldGeneration(),
          positive = oldGeneration();
        if (mode === 'adopted') {
          actual.getSummary();
          reference.getSummary();
        }
        positive.getSummary();
        const query = factory.createRecordTimeQuery();
        expect(
          query.latestTime([{ kind: 'live-history', history: actual }])
        ).toBe(200);
        for (const owner of [actual, reference, positive])
          receipt(owner, 300, 3);
        const expected = mode === 'cold' ? 1000 : 150;
        expect(actual.generationRange(1)?.endUtcTimeMs).toBe(expected);
        expect(actual.generationRange(1)).toEqual(reference.generationRange(1));
        expect(positive.generationRange(1)?.endUtcTimeMs).toBe(150);
      }
    );

    it('ignores extra live generation properties entirely and never resolves a default generation', () => {
      const owner = liveHistory({});
      receipt(owner, 20, 1);
      const query = factory.createRecordTimeQuery();
      const property = vi.fn(() => {
        throw new Error('generation getter must stay unread');
      });
      const source = new Proxy(
        {
          kind: 'live-history' as const,
          history: owner,
          get generation() {
            return property();
          },
        },
        {
          has(target, key) {
            if (key === 'generation')
              throw new Error('generation existence must stay unread');
            return Reflect.has(target, key);
          },
          getOwnPropertyDescriptor(target, key) {
            if (key === 'generation')
              throw new Error('generation descriptor must stay unread');
            return Reflect.getOwnPropertyDescriptor(target, key);
          },
        }
      );
      const call = meter.call;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_generation')
            throw new Error('No default generation read');
          return call(name, operation);
        }
      );
      expect(query.latestTime([source])).toBe(20);
      for (const generation of [
        undefined,
        null,
        NaN,
        -1,
        1,
        Number.MAX_SAFE_INTEGER,
      ])
        expect(
          query.latestTime([
            {
              kind: 'live-history',
              history: owner,
              generation,
            } as unknown as RecordTimeLatestSource,
          ])
        ).toBe(20);
      expect(property).not.toHaveBeenCalled();
    });

    it('does not enumerate public histories or adopt info and summary metadata', () => {
      const owner = oldGeneration(),
        finiteOwner = history([-10, 10]);
      const query = factory.createRecordTimeQuery();
      for (const name of [
        'getState',
        'getSummary',
        'generationRange',
        'recordTimes',
      ] as const)
        vi.spyOn(owner, name).mockImplementation(() => {
          throw new Error('No public metadata roundtrip');
        });
      // Finite metadata is immutable; observe its native enumeration boundary.
      const call = meter.call;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          if (
            [
              'gm_history_times',
              'gm_live_history_times',
              'gm_live_history_ranges',
              'gm_live_history_gaps',
              'gm_live_history_info',
              'gm_live_history_summary',
              'gm_live_history_generation_range',
              'gm_live_history_generation',
            ].includes(name)
          )
            throw new Error('No enumerating or adopting ABI');
          return call(name, operation);
        }
      );
      expect(
        query.latestTime([
          { kind: 'history', history: finiteOwner },
          { kind: 'live-history', history: owner },
        ])
      ).toBe(200);
    });

    it('accepts genuine same-heap facades and aliases but rejects another context or heap', async () => {
      const facade = createCoreFacade(core, undefined),
        shared = createRecordTimeFactory(facade, context),
        sharedFinite = createPointHistoryFactory(facade, context),
        sharedLive = createPointLiveHistoryFactory(facade, context);
      const otherContext = createPointHeightContext(core, 'sphere'),
        foreign = createRecordTimeFactory(core, otherContext),
        foreignFinite = createPointHistoryFactory(core, otherContext),
        foreignLive = createPointLiveHistoryFactory(core, otherContext);
      const otherCore = await createCore(variant),
        otherHeight = createPointHeightContext(otherCore, 'sphere'),
        other = createRecordTimeFactory(otherCore, otherHeight);
      try {
        const query = factory.createRecordTimeQuery();
        const alias = sharedLive.createPointLiveHistory(
          {},
          sharedLive.createPointLiveHistoryBudget(100000)
        );
        receipt(alias, 10, 10);
        const stable = sharedFinite.createPointHistory([
            { kind: 'delete', id: 0, utcTimeMs: 20 },
          ]),
          schedule = shared.createRecordTimeSchedule({
            kind: 'list',
            utcTimesMs: [30],
          });
        expect(
          query.latestTime([
            { kind: 'schedule', schedule },
            { kind: 'history', history: stable },
            { kind: 'live-history', history: alias },
          ])
        ).toBe(30);
        const outsiders: RecordTimeLatestSource[] = [
          {
            kind: 'schedule',
            schedule: foreign.createRecordTimeSchedule({
              kind: 'list',
              utcTimesMs: [0],
            }),
          },
          { kind: 'history', history: foreignFinite.createPointHistory([]) },
          {
            kind: 'live-history',
            history: foreignLive.createPointLiveHistory(
              {},
              foreignLive.createPointLiveHistoryBudget(100000)
            ),
          },
          {
            kind: 'schedule',
            schedule: other.createRecordTimeSchedule({
              kind: 'list',
              utcTimesMs: [40],
            }),
          },
        ];
        for (const source of outsiders)
          expect(() => query.latestTime([source])).toThrow();
        for (const source of [
          { kind: 'schedule', schedule: { ...schedule } },
          { kind: 'history', history: { ...stable } },
          { kind: 'live-history', history: { ...alias } },
        ] as RecordTimeLatestSource[])
          expect(() => query.latestTime([source])).toThrow();
        expect(
          query.latestTime([{ kind: 'live-history', history: alias }])
        ).toBe(10);
      } finally {
        shared.dispose();
        sharedLive.dispose();
        sharedFinite.dispose();
        foreign.dispose();
        foreignLive.dispose();
        foreignFinite.dispose();
        otherContext.dispose();
        other.dispose();
        otherHeight.dispose();
        expect(otherCore.getTimeQueryMemory().totalCurrentBytes).toBe(0);
      }
    });

    it('reads array and owner getters once, pins duplicate owners once and ignores unrelated properties', () => {
      const owner = liveHistory({});
      receipt(owner, 10, 10);
      const query = factory.createRecordTimeQuery();
      const reads = { length: 0, row: 0, kind: 0, history: 0 };
      const source: RecordTimeLatestSource = {
        get kind() {
          reads.kind++;
          return 'live-history' as const;
        },
        get history() {
          reads.history++;
          return owner;
        },
      };
      const sources = new Proxy([source], {
        get(target, key, receiver) {
          if (key === 'length') reads.length++;
          if (key === '0') reads.row++;
          return Reflect.get(target, key, receiver);
        },
      });
      expect(query.latestTime(sources)).toBe(10);
      expect(reads).toEqual({ length: 1, row: 1, kind: 1, history: 1 });
      expect(
        query.latestTime([
          { kind: 'live-history', history: owner },
          { kind: 'live-history', history: owner },
        ])
      ).toBe(10);
      expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
    });

    it('rejects malformed inputs without retaining borrowed owners and permits retry', () => {
      const query = factory.createRecordTimeQuery(),
        owner = history([10]);
      for (const input of [
        null,
        undefined,
        {},
        new Set(),
        [null],
        [1],
        [{ kind: 'unknown' }],
        [{ kind: 'history', history: null }],
      ])
        expect(() =>
          query.latestTime(
            input as unknown as readonly RecordTimeLatestSource[]
          )
        ).toThrow();
      const failure = new Error('input getter');
      expect(() =>
        query.latestTime([
          { kind: 'history', history: owner },
          {
            get kind() {
              throw failure;
            },
          } as unknown as RecordTimeLatestSource,
        ])
      ).toThrow(failure);
      expect(query.latestTime([{ kind: 'history', history: owner }])).toBe(10);
      expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
    });

    it.each(['owner', 'query', 'factory'] as const)(
      'rejects %s closure during a later source getter',
      (target) => {
        const query = factory.createRecordTimeQuery(),
          owner = history([10]);
        const source: RecordTimeLatestSource = {
          get kind() {
            if (target === 'owner') owner.release();
            else if (target === 'query') query.release();
            else factory.dispose();
            return 'history' as const;
          },
          history: owner,
        };
        expect(() =>
          query.latestTime([{ kind: 'history', history: owner }, source])
        ).toThrow(/disposed/i);
        if (target === 'owner') expect(query.latestTime([])).toBeNull();
        else expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
      }
    );

    it('rejects query reentry from a getter before native ownership is borrowed', () => {
      const query = factory.createRecordTimeQuery(),
        owner = history([10]);
      const source: RecordTimeLatestSource = {
        get kind() {
          expect(() => query.latestTime([])).toThrow(/reentrant/i);
          expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
          return 'history' as const;
        },
        history: owner,
      };
      expect(query.latestTime([source])).toBe(10);
    });

    it.each(['before', 'after', 'work'] as const)(
      'shares all method and owner guards at the %s latest boundary',
      (phase) => {
        const owner = liveHistory({});
        receipt(owner, 10, 1);
        const isolated = liveHistory({});
        receipt(isolated, 30, 2);
        const query = factory.createRecordTimeQuery(),
          other = factory.createRecordTimeQuery();
        const sources: RecordTimeLatestSource[] = [
          { kind: 'live-history', history: owner },
        ];
        const call = meter.call,
          work = meter.work;
        let entered = false;
        const reenter = () => {
          entered = true;
          expect(() => query.latestTime([])).toThrow(/reentrant/i);
          expect(() => query.adjacentRecordTime([], 0, 'next')).toThrow(
            /reentrant/i
          );
          expect(() => query.range([], 'union')).toThrow(/reentrant/i);
          expect(() => query.resolveRange([], null, 0, null)).toThrow(
            /reentrant/i
          );
          expect(() =>
            query.coverageBins([], { startUtcTimeMs: 0, endUtcTimeMs: 10 }, 2)
          ).toThrow(/reentrant/i);
          expect(() => other.latestTime(sources)).toThrow(/reentrant/i);
          expect(() => owner.adjacentRecordTime(0, 'next')).toThrow(
            /reentrant/i
          );
          expect(() => owner.getSummary()).toThrow(/reentrant/i);
          expect(() => owner.generationRange()).toThrow(/reentrant/i);
          expect(
            other.latestTime([{ kind: 'live-history', history: isolated }])
          ).toBe(30);
        };
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (
              name === 'gm_time_query_latest' &&
              phase === 'before' &&
              !entered
            )
              reenter();
            const result = call(name, operation);
            if (
              name === 'gm_time_query_latest' &&
              phase === 'after' &&
              !entered
            )
              reenter();
            return result;
          }
        );
        vi.spyOn(meter, 'work').mockImplementation((name, count) => {
          if (
            name === 'recordTimeLatestCandidates' &&
            phase === 'work' &&
            !entered
          )
            reenter();
          work(name, count);
        });
        expect(query.latestTime(sources)).toBe(10);
        expect(entered).toBe(true);
        expect(other.latestTime(sources)).toBe(10);
      }
    );

    it.each(['adjacent', 'coverage', 'finite', 'summary', 'range'] as const)(
      'rejects latest borrowing while %s owns the same input',
      (kind) => {
        const owner = liveHistory({});
        receipt(owner, 10, 1);
        const stable = history([20]);
        const query = factory.createRecordTimeQuery(),
          other = factory.createRecordTimeQuery();
        const sources: RecordTimeSource[] = [
          { kind: 'live-history', history: owner },
        ];
        const name = {
          adjacent: 'gm_time_query_adjacent',
          coverage: 'gm_time_coverage_extent',
          finite: 'gm_history_adjacent',
          summary: 'gm_live_history_summary',
          range: 'gm_live_history_generation_range',
        }[kind];
        const call = meter.call;
        let entered = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(nativeName: string, operation: () => T): T => {
            if (nativeName === name) {
              entered = true;
              expect(() =>
                other.latestTime(
                  kind === 'finite'
                    ? [{ kind: 'history', history: stable }]
                    : [{ kind: 'live-history', history: owner }]
                )
              ).toThrow(/reentrant/i);
            }
            return call(nativeName, operation);
          }
        );
        if (kind === 'adjacent') query.adjacentRecordTime(sources, 0, 'next');
        else if (kind === 'coverage') query.range(sources, 'union');
        else if (kind === 'finite') stable.adjacentRecordTime(0, 'next');
        else if (kind === 'summary') owner.getSummary();
        else owner.generationRange();
        expect(entered).toBe(true);
        expect(
          other.latestTime([
            { kind: 'history', history: stable },
            { kind: 'live-history', history: owner },
          ])
        ).toBe(20);
      }
    );

    for (const nativeName of [
      'gm_time_query_reserve',
      'gm_time_query_latest',
    ]) {
      it.each(['before', 'after'] as const)(
        `clears descriptors and permits retry after ${nativeName} %s throws`,
        (phase) => {
          const owner = history([10]),
            query = factory.createRecordTimeQuery(),
            sources: RecordTimeLatestSource[] = [
              { kind: 'history', history: owner },
            ];
          const old = query.latestTime(sources),
            call = meter.call,
            failure = new Error('native hook');
          let input = 0,
            injected = false;
          const spy = vi
            .spyOn(meter, 'call')
            .mockImplementation(<T>(name: string, operation: () => T): T => {
              if (name === nativeName && phase === 'before') {
                injected = true;
                throw failure;
              }
              const result = call(name, operation);
              if (name === 'gm_time_query_reserve') input = result as number;
              if (name === nativeName && phase === 'after') {
                injected = true;
                throw failure;
              }
              return result;
            });
          expect(() => query.latestTime(sources)).toThrow(failure);
          expect(injected).toBe(true);
          if (input)
            expect(
              Array.from(new Uint8Array(core.memory.buffer, input, 16))
            ).toEqual(Array(16).fill(0));
          expect(old).toBe(10);
          spy.mockRestore();
          expect(query.latestTime(sources)).toBe(10);
          expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
        }
      );

      it.each(['before', 'after'] as const)(
        `uses fresh memory when ${nativeName} %s grows the heap`,
        (phase) => {
          const query = factory.createRecordTimeQuery(),
            owner = history([10]),
            call = meter.call;
          let grows = 0;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === nativeName && phase === 'before') {
                core.memory.grow(1);
                grows++;
              }
              const result = call(name, operation);
              if (name === nativeName && phase === 'after') {
                core.memory.grow(1);
                grows++;
              }
              return result;
            }
          );
          const result = query.latestTime([
            { kind: 'history', history: owner },
          ]);
          expect(result).toBe(10);
          expect(grows).toBe(1);
          owner.release();
          query.release();
          expect(result).toBe(10);
        }
      );
    }

    it.each([
      'recordTimeLatestCandidates',
      'recordTimeLatestOutputBytes',
    ] as const)(
      'detaches output and releases the guard after %s throws or grows memory',
      (boundary) => {
        const query = factory.createRecordTimeQuery(),
          owner = history([10]),
          sources: RecordTimeLatestSource[] = [
            { kind: 'history', history: owner },
          ];
        const original = meter.work,
          failure = new Error('work hook');
        let mode = 'throw',
          callbacks = 0;
        const spy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            if (name === boundary) {
              callbacks++;
              if (mode === 'throw') throw failure;
              core.memory.grow(1);
            }
            original(name, count);
          });
        expect(() => query.latestTime(sources)).toThrow(failure);
        mode = 'grow';
        const result = query.latestTime(sources);
        expect(result).toBe(10);
        expect(callbacks).toBe(2);
        spy.mockRestore();
        query.release();
        owner.release();
        expect(result).toBe(10);
      }
    );

    it.each(['before', 'after', 'work'] as const)(
      'defers every borrowed input and query destruction at the %s boundary',
      (phase) => {
        const query = factory.createRecordTimeQuery(),
          stable = history([10]),
          owner = liveHistory({}),
          declared = list([30]);
        receipt(owner, 20, 2);
        const sources: RecordTimeLatestSource[] = [
          { kind: 'history', history: stable },
          { kind: 'live-history', history: owner },
          { kind: 'schedule', schedule: declared },
        ];
        const call = meter.call,
          work = meter.work;
        let closed = false;
        const close = () => {
          closed = true;
          stable.release();
          owner.release();
          declared.release();
          query.release();
          expect(core.getTimeQueryMemory().owners).toBe(1);
          expect(core.getTimeScheduleMemory().owners).toBe(1);
          expect(core.getHistoryMemory().histories).toBe(1);
          expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(1);
        };
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_query_latest' && phase === 'before') close();
            const result = call(name, operation);
            if (name === 'gm_time_query_latest' && phase === 'after') close();
            return result;
          }
        );
        vi.spyOn(meter, 'work').mockImplementation((name, count) => {
          if (name === 'recordTimeLatestCandidates' && phase === 'work')
            close();
          work(name, count);
        });
        expect(() => query.latestTime(sources)).toThrow(/disposed/i);
        expect(closed).toBe(true);
        expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
        expect(core.getHistoryMemory().histories).toBe(0);
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
      }
    );

    it.each(['before', 'after'] as const)(
      'rejects record factory disposal %s reserve and returns all query storage',
      (phase) => {
        const query = factory.createRecordTimeQuery(),
          owner = history([10]),
          call = meter.call;
        let closed = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_query_reserve' && phase === 'before') {
              closed = true;
              factory.dispose();
            }
            const result = call(name, operation);
            if (name === 'gm_time_query_reserve' && phase === 'after') {
              closed = true;
              factory.dispose();
            }
            return result;
          }
        );
        expect(() =>
          query.latestTime([{ kind: 'history', history: owner }])
        ).toThrow(/disposed/i);
        expect(closed).toBe(true);
        expect(core.getTimeQueryMemory().currentBytes).toBe(0);
        expect(owner.adjacentRecordTime(0, 'next')).toBe(10);
      }
    );

    it('rejects closing live inputs while preserving the existing adjacent pre-close behavior', () => {
      const query = factory.createRecordTimeQuery(),
        owner = liveHistory({});
      receipt(owner, 10, 1);
      const sources: RecordTimeLatestSource[] = [
          { kind: 'live-history', history: owner },
        ],
        call = meter.call;
      let checks = 0;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_close') {
            checks++;
            expect(() => query.latestTime(sources)).toThrow(/closing/i);
            expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(10);
          }
          const result = call(name, operation);
          if (name === 'gm_live_history_close') {
            checks++;
            expect(() => query.latestTime(sources)).toThrow(/closing/i);
          }
          return result;
        }
      );
      owner.release();
      expect(checks).toBe(2);
      expect(() => query.latestTime(sources)).toThrow(/disposed/i);
      expect(query.latestTime([])).toBeNull();
    });

    it('retries rejected live close and completes committed close despite a post-hook exception', () => {
      const query = factory.createRecordTimeQuery(),
        owner = liveHistory({});
      receipt(owner, 10, 1);
      const sources: RecordTimeLatestSource[] = [
          { kind: 'live-history', history: owner },
        ],
        call = meter.call,
        failure = new Error('close committed');
      let reject = true;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_close' && reject) return 1 as T;
          const result = call(name, operation);
          if (name === 'gm_live_history_close') throw failure;
          return result;
        });
      expect(() => owner.release()).toThrow(/allocation/i);
      expect(query.latestTime(sources)).toBe(10);
      reject = false;
      expect(() => owner.release()).toThrow(failure);
      expect(() => query.latestTime(sources)).toThrow(/disposed/i);
      spy.mockRestore();
      expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
    });

    it.each(['before', 'after'] as const)(
      'preserves the primary latest failure while all %s destroy hooks fail',
      (phase) => {
        const query = factory.createRecordTimeQuery(),
          stable = history([10]),
          owner = liveHistory({}),
          declared = list([30]);
        receipt(owner, 20, 2);
        const call = meter.call,
          primary = new Error('latest primary'),
          secondary = new Error('destroy secondary');
        const destructions: string[] = [];
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            const destroying = [
              'gm_history_destroy',
              'gm_live_history_destroy',
              'gm_time_schedule_destroy',
              'gm_time_query_destroy',
            ].includes(name);
            if (destroying) destructions.push(name);
            if (destroying && phase === 'before') throw secondary;
            const result = call(name, operation);
            if (destroying && phase === 'after') throw secondary;
            if (name === 'gm_time_query_latest') {
              stable.release();
              owner.release();
              declared.release();
              query.release();
              throw primary;
            }
            return result;
          }
        );
        expect(() =>
          query.latestTime([
            { kind: 'history', history: stable },
            { kind: 'live-history', history: owner },
            { kind: 'schedule', schedule: declared },
          ])
        ).toThrow(primary);
        expect(destructions.sort()).toEqual(
          [
            'gm_history_destroy',
            'gm_live_history_destroy',
            'gm_time_query_destroy',
            'gm_time_schedule_destroy',
          ].sort()
        );
        expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
        expect(core.getHistoryMemory().histories).toBe(0);
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
      }
    );

    it.each(['gm_time_query_reserve', 'gm_time_query_latest'] as const)(
      'preserves detached output and permits retry after %s returns null',
      (target) => {
        const owner = history([10]),
          query = factory.createRecordTimeQuery(),
          sources: RecordTimeLatestSource[] = [
            { kind: 'history', history: owner },
          ];
        const previous = query.latestTime(sources),
          call = meter.call;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T =>
            name === target ? (0 as T) : call(name, operation)
          );
        expect(() => query.latestTime(sources)).toThrow(
          /allocation|query failed/i
        );
        spy.mockRestore();
        expect(previous).toBe(10);
        expect(query.latestTime(sources)).toBe(10);
      }
    );

    it.each(['before', 'after'] as const)(
      'defers normal map-owned inputs when the map closes %s latest',
      (phase) => {
        const engine = createLayerEngine(
          core,
          { isContextLost: () => true } as WebGL2RenderingContext,
          () => {},
          () => {},
          () => {}
        );
        try {
          const query = engine.createRecordTimeQuery(),
            stable = engine.createPointHistory([
              { kind: 'delete', id: 0, utcTimeMs: 10 },
            ]),
            declared = engine.createRecordTimeSchedule({
              kind: 'list',
              utcTimesMs: [20],
            });
          const call = meter.call;
          let closed = false;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              const close = () => {
                closed = true;
                engine.dispose();
                expect(engine.isDisposed()).toBe(true);
                expect(core.getTimeQueryMemory().owners).toBe(1);
              };
              if (name === 'gm_time_query_latest' && phase === 'before')
                close();
              const result = call(name, operation);
              if (name === 'gm_time_query_latest' && phase === 'after') close();
              return result;
            }
          );
          expect(() =>
            query.latestTime([
              { kind: 'history', history: stable },
              { kind: 'schedule', schedule: declared },
            ])
          ).toThrow(/disposed/i);
          expect(closed).toBe(true);
          expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
        } finally {
          vi.restoreAllMocks();
          engine.dispose();
        }
      }
    );

    it.each(['before', 'after', 'work'] as const)(
      'leaves a cold old-generation end unadopted after a %s failure',
      (phase) => {
        const owner = oldGeneration(),
          query = factory.createRecordTimeQuery(),
          call = meter.call,
          work = meter.work,
          failure = new Error('non-adopting failure');
        const sources: RecordTimeLatestSource[] = [
          { kind: 'live-history', history: owner },
        ];
        const callSpy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_query_latest' && phase === 'before')
              throw failure;
            const result = call(name, operation);
            if (name === 'gm_time_query_latest' && phase === 'after')
              throw failure;
            return result;
          });
        const workSpy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            if (name === 'recordTimeLatestCandidates' && phase === 'work')
              throw failure;
            work(name, count);
          });
        expect(() => query.latestTime(sources)).toThrow(failure);
        callSpy.mockRestore();
        workSpy.mockRestore();
        receipt(owner, 300, 3);
        expect(owner.generationRange(1)?.endUtcTimeMs).toBe(1000);
        expect(query.latestTime(sources)).toBe(300);
      }
    );

    it.each(['rejected', 'committed-throw'] as const)(
      'finishes a latest borrow after a %s live close attempt',
      (mode) => {
        const owner = liveHistory({});
        receipt(owner, 10, 1);
        const query = factory.createRecordTimeQuery(),
          sources: RecordTimeLatestSource[] = [
            { kind: 'live-history', history: owner },
          ];
        const call = meter.call,
          failure = new Error('close post-hook');
        let entered = false,
          closeFailure: unknown;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'gm_live_history_close' && mode === 'rejected')
              return 1 as T;
            const result = call(name, operation);
            if (name === 'gm_live_history_close') throw failure;
            if (name === 'gm_time_query_latest' && !entered) {
              entered = true;
              try {
                owner.release();
              } catch (error) {
                closeFailure = error;
              }
            }
            return result;
          });
        if (mode === 'rejected') expect(query.latestTime(sources)).toBe(10);
        else expect(() => query.latestTime(sources)).toThrow(/disposed/i);
        expect(entered).toBe(true);
        expect(closeFailure).toBeInstanceOf(Error);
        spy.mockRestore();
        if (mode === 'rejected') {
          expect(query.latestTime(sources)).toBe(10);
          owner.release();
        } else {
          expect(closeFailure).toBe(failure);
          expect(owner.isDisposed()).toBe(true);
        }
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
        expect(query.latestTime([])).toBeNull();
      }
    );

    it('keeps successful reserve growth after a post-hook failure while clearing every descriptor', () => {
      const query = factory.createRecordTimeQuery(),
        owner = history([10]),
        source: RecordTimeLatestSource = { kind: 'history', history: owner };
      const previous = query.latestTime([source]),
        call = meter.call,
        failure = new Error('expanded reserve');
      const initial = core.getTimeQueryMemory();
      let input = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const result = call(name, operation);
          if (name === 'gm_time_query_reserve') {
            input = result as number;
            throw failure;
          }
          return result;
        });
      expect(() => query.latestTime(Array(8).fill(source))).toThrow(failure);
      expect(input).toBeGreaterThan(0);
      expect(
        Array.from(new Uint8Array(core.memory.buffer, input, 128))
      ).toEqual(Array(128).fill(0));
      const expanded = core.getTimeQueryMemory();
      expect(expanded.sourceCapacity).toBe(8);
      expect(expanded.currentBytes).toBeGreaterThan(initial.currentBytes);
      spy.mockRestore();
      expect(previous).toBe(10);
      expect(query.latestTime(Array(8).fill(source))).toBe(10);
      expect(core.getTimeQueryMemory()).toEqual(expanded);
    });

    it('keeps already detached latest and range answers while sharing the existing query workspace', () => {
      const query = factory.createRecordTimeQuery(),
        declared = list([-0, 10]);
      const sources: RecordTimeLatestSource[] = [
        { kind: 'schedule', schedule: declared },
      ];
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      const first = query.latestTime(sources);
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      expect(query.adjacentRecordTime(sources, -1, 'next')).toBe(-0);
      const range = query.range(sources, 'union');
      expect(core.getTimeCoverageMemory().owners).toBe(1);
      expect(query.latestTime([])).toBeNull();
      expect(first).toBe(10);
      expect(range).toEqual({ startUtcTimeMs: -0, endUtcTimeMs: 10 });
      query.release();
      declared.release();
      expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
      expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
      expect(first).toBe(10);
    });

    it('counts fixed output and native metadata work while reusing bounded storage with observation on or off', () => {
      const query = factory.createRecordTimeQuery(),
        declared = list(Array.from({ length: 4096 }, (_, i) => i)),
        regular = factory.createRecordTimeSchedule({
          kind: 'range',
          startUtcTimeMs: -1,
          endUtcTimeMs: 17,
          stepMs: 10,
        }),
        stable = history([10]),
        owner = liveHistory({});
      receipt(owner, 20, 2);
      const sources: RecordTimeLatestSource[] = [
        { kind: 'schedule', schedule: declared },
        { kind: 'schedule', schedule: regular },
        { kind: 'history', history: stable },
        { kind: 'live-history', history: owner },
      ];
      query.latestTime(sources.slice(0, 1));
      core.setTimeQueryObservation(true);
      const initial = core.getTimeQueryMemory();
      query.latestTime([...sources, ...sources]);
      const expanded = core.getTimeQueryMemory();
      expect(expanded.sourceCapacity).toBe(8);
      expect(expanded.peakBytes).toBeGreaterThanOrEqual(
        expanded.currentBytes + initial.descriptorBytes
      );
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      const before = core.getTimeQueryWork(),
        call = meter.call;
      let wrapperAllocations = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'malloc' || name === 'free') {
            wrapperAllocations++;
            throw new Error('No temporary wrapper transfer allocation');
          }
          return call(name, operation);
        });
      meter.enabled = true;
      const measured = meter.measureInput(() => {
        const values = [];
        for (let i = 0; i < 20; i++) values.push(query.latestTime(sources));
        values.push(query.latestTime([]));
        return values;
      });
      spy.mockRestore();
      expect(measured.value).toEqual([...Array(20).fill(4095), null]);
      expect(measured.measurement!.work).toEqual({
        recordTimeLatestCandidates: 20,
        recordTimeLatestOutputBytes: 336,
      });
      const after = core.getTimeQueryWork();
      const delta = Object.fromEntries(
        Object.keys(before).map((key) => [
          key,
          after[key as keyof typeof after] - before[key as keyof typeof before],
        ])
      );
      expect(delta).toEqual({
        queries: 21,
        sourceVisits: 160,
        listComparisons: 0,
        regularEvaluations: 0,
        finiteQueries: 20,
        liveQueries: 20,
        candidates: 80,
        outputBytes: 336,
      });
      expect(wrapperAllocations).toBe(0);
      expect(core.getTimeQueryMemory()).toEqual(expanded);
      core.setTimeQueryObservation(false);
      meter.enabled = false;
      expect(meter.measureInput(() => query.latestTime(sources))).toEqual({
        value: 4095,
        measurement: undefined,
      });
      expect(core.getTimeQueryWork()).toEqual(after);
      console.log(
        JSON.stringify({
          variant,
          latestObservation: {
            initial,
            expanded,
            delta,
            wrapperAllocations,
            wrapperWork: measured.measurement!.work,
            scope:
              'Native query/provider requested bytes; excludes input histories, allocator overhead and JS/WASM capacity. Wrapper malloc hooks do not observe internal C allocation.',
          },
        })
      );
    });
  }
);
