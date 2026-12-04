// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createMeter } from '../src/measurement.ts';
import { createPointHistoryFactory } from '../src/point-history.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import { createRecordTimeFactory } from '../src/record-time-query.ts';
import type { RecordTimeSource } from '../src/record-time-types.ts';
import type {
  PointLiveHistory,
  PointLiveHistoryOptions,
} from '../src/point-live-history-types.ts';
import {
  legacyCombineTimeRanges,
  legacyCommonTimeSegments,
  legacyCoverageBins,
  legacyResolveTimelineRange,
  legacySubtractTimeGaps,
} from './time-coverage-legacy-fixture.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s public time coverage',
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
      expect(core.getTimeScheduleMemory()).toMatchObject({
        owners: 0,
        currentBytes: 0,
      });
      expect(core.getTimeQueryMemory()).toMatchObject({
        owners: 0,
        currentBytes: 0,
      });
      expect(core.getTimeCoverageMemory()).toMatchObject({
        owners: 0,
        sourceCapacity: 0,
        descriptorBytes: 0,
        workspaceBytes: 0,
        viewBytes: 0,
        intervalBytes: 0,
        binBytes: 0,
        runBytes: 0,
        currentBytes: 0,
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
    const pointRange = (startUtcTimeMs: number, endUtcTimeMs: number) => ({
      startUtcTimeMs,
      endUtcTimeMs,
    });

    const mixedSources = (): RecordTimeSource[] => {
      const list = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0, 5, 10],
      });
      const regular = factory.createRecordTimeSchedule({
        kind: 'range',
        startUtcTimeMs: -5,
        endUtcTimeMs: 15,
        stepMs: 7,
      });
      const history = finite.createPointHistory(
        [2, 8].map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        }))
      );
      const historyLive = live.createPointLiveHistory(
        { clock: 'arrival', retentionMs: 1000, futureToleranceMs: 1000 },
        live.createPointLiveHistoryBudget(4000000)
      );
      for (const time of [3, 7])
        historyLive.accept({
          receivedUtcTimeMs: time,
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
        });
      return [
        { kind: 'schedule', schedule: list },
        { kind: 'schedule', schedule: regular },
        { kind: 'history', history },
        { kind: 'live-history', history: historyLive },
      ];
    };

    it('reads raw union and actual common intervals from mixed public owners', () => {
      const query = factory.createRecordTimeQuery();
      const sources = mixedSources();
      expect(query.range(sources, 'union')).toEqual({
        startUtcTimeMs: -5,
        endUtcTimeMs: 15,
      });
      // The list intersects the three continuous ranges only at 5.
      expect(query.range(sources, 'intersection')).toEqual({
        startUtcTimeMs: 5,
        endUtcTimeMs: 5,
      });
    });

    it('resolves live automatic extension and selected time without changing sources', () => {
      const query = factory.createRecordTimeQuery();
      expect(query.resolveRange(mixedSources(), null, 20, -10)).toEqual({
        available: { startUtcTimeMs: -5, endUtcTimeMs: 20 },
        display: { startUtcTimeMs: -10, endUtcTimeMs: 20 },
        outOfRange: true,
      });
    });

    it('returns bounded coverage runs from mixed public owners', () => {
      const query = factory.createRecordTimeQuery();
      expect(
        query.coverageBins(
          mixedSources(),
          { startUtcTimeMs: 0, endUtcTimeMs: 9 },
          10
        )
      ).toEqual([{ start: 0, end: 10, leftPercent: 0, widthPercent: 100 }]);
    });

    it.each(['arrival', 'event'] as const)(
      'matches the frozen interval oracle for actual %s gaps and both raw and known extents',
      (clock) => {
        const owners = [liveHistory({ clock }), liveHistory({ clock })];
        for (const owner of owners) {
          receipt(owner, -10, clock === 'arrival' ? -10 : 0);
          owner.markGap('first', -5);
          receipt(owner, 0, clock === 'arrival' ? 0 : 1);
          owner.markGap('second', 2);
          receipt(owner, 5, clock === 'arrival' ? 5 : 2);
          receipt(owner, 10, clock === 'arrival' ? 10 : 3);
          owner.markGap('open', 9);
        }
        // Only the independent owner enumerates legacy metadata, outside the query.
        const reference = owners[1].getState();
        const raw = reference.range!;
        const gaps = reference.gaps.filter(
          (gap) =>
            gap.clock === clock && gap.generation === reference.generation
        );
        expect(gaps).toHaveLength(3);
        const known = legacySubtractTimeGaps(raw, gaps);
        const window = pointRange(-3, 9);
        const finiteOwner = history([-3, 9]);
        const query = factory.createRecordTimeQuery();
        const sources: RecordTimeSource[] = [
          { kind: 'live-history', history: owners[0] },
          { kind: 'history', history: finiteOwner },
        ];
        for (const name of [
          'getState',
          'recordTimes',
          'generationRange',
        ] as const)
          vi.spyOn(owners[0], name).mockImplementation(() => {
            throw new Error(
              'Coverage must borrow native owners, not enumerate them.'
            );
          });
        expect(query.range(sources, 'union')).toEqual(
          legacyCombineTimeRanges([raw, window], 'union')
        );
        expect(query.range(sources, 'intersection')).toEqual(
          legacyCombineTimeRanges(
            legacyCommonTimeSegments([known, [window]]),
            'union'
          )
        );
        for (const width of [1, 7, 4096]) {
          const range = pointRange(-10.5, 10.5);
          expect(
            query.coverageBins(
              [{ kind: 'live-history', history: owners[0] }],
              range,
              width
            )
          ).toEqual(
            legacyCoverageBins(known, range, width).map((run) => ({
              ...run,
              leftPercent: (run.start / width) * 100,
              widthPercent: ((run.end - run.start) / width) * 100,
            }))
          );
        }
        expect(query.resolveRange(sources, null, 20, -15)).toEqual(
          legacyResolveTimelineRange(
            [
              { range: raw, currentLive: true },
              { range: window, currentLive: false },
            ],
            null,
            20,
            -15
          )
        );
      }
    );

    it('does not turn overlapping bins or disjoint extents into common observed time', () => {
      const query = factory.createRecordTimeQuery();
      const a = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0, 10],
      });
      const b = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [5],
      });
      const sources: RecordTimeSource[] = [
        { kind: 'schedule', schedule: a },
        { kind: 'schedule', schedule: b },
      ];
      expect(query.range(sources, 'union')).toEqual(pointRange(0, 10));
      expect(query.range(sources, 'intersection')).toBeNull();
      expect(query.coverageBins(sources, pointRange(0, 10), 1)).toEqual([
        { start: 0, end: 1, leftPercent: 0, widthPercent: 100 },
      ]);
      const empty = history([]);
      expect(
        query.range([...sources, { kind: 'history', history: empty }], 'union')
      ).toEqual(pointRange(0, 10));
      expect(
        query.range(
          [...sources, { kind: 'history', history: empty }],
          'intersection'
        )
      ).toBeNull();
      expect(query.range([], 'union')).toBeNull();
      expect(query.range([], 'intersection')).toBeNull();
      expect(query.coverageBins([], pointRange(0, 0), 4096)).toEqual([]);
      expect(query.resolveRange([], null, 100, 0)).toEqual({
        available: null,
        display: null,
        outOfRange: false,
      });
      expect(query.resolveRange([], pointRange(0.5, 0.5), 100, 0)).toEqual(
        legacyResolveTimelineRange([], pointRange(0.5, 0.5), 100, 0)
      );
    });

    it('preserves signed zero and inclusive Date-width arithmetic from the independent oracle', () => {
      const query = factory.createRecordTimeQuery();
      const negative = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [-0],
      });
      const positive = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0],
      });
      const sources: RecordTimeSource[] = [
        { kind: 'schedule', schedule: negative },
        { kind: 'schedule', schedule: positive },
      ];
      expect(query.range(sources, 'union')).toEqual(pointRange(-0, 0));
      expect(query.range(sources, 'intersection')).toEqual(pointRange(0, -0));
      expect(query.resolveRange([], pointRange(-0, -0), 0, 0)).toEqual({
        available: pointRange(-0, -0),
        display: pointRange(-0, -0),
        outOfRange: false,
      });
      const times = [-8640000000000000, -1, 0, 1, 8640000000000000];
      const list = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: times,
      });
      const range = pointRange(times[0], times.at(-1)!);
      for (const width of [1, 4096])
        expect(
          query.coverageBins(
            [{ kind: 'schedule', schedule: list }],
            range,
            width
          )
        ).toEqual(
          legacyCoverageBins(
            times.map((time) => pointRange(time, time)),
            range,
            width
          ).map((run) => ({
            ...run,
            leftPercent: (run.start / width) * 100,
            widthPercent: ((run.end - run.start) / width) * 100,
          }))
        );
    });

    it('keeps maximum bounded runs detached and deeply frozen across growth, later queries and disposal', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: Array.from({ length: 2048 }, (_, i) => 2 * i),
      });
      const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
      const range = query.range(sources, 'union');
      const resolved = query.resolveRange(sources, null, 0, null);
      const call = meter.call;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          const result = call(name, operation);
          if (
            name === 'gm_time_coverage_reserve' ||
            name === 'gm_time_coverage_bins'
          )
            core.memory.grow(1);
          return result;
        }
      );
      const runs = query.coverageBins(sources, pointRange(0, 4095), 4096);
      expect(runs).toHaveLength(2048);
      expect(runs[2047]).toEqual({
        start: 4094,
        end: 4095,
        leftPercent: (4094 / 4096) * 100,
        widthPercent: (1 / 4096) * 100,
      });
      expect(
        [
          range,
          resolved,
          resolved.available,
          resolved.display,
          runs,
          ...runs,
        ].every(Object.isFrozen)
      ).toBe(true);
      expect(query.coverageBins([], pointRange(0, 0), 1)).toEqual([]);
      schedule.release();
      query.release();
      expect(range).toEqual(pointRange(0, 4094));
      expect(runs[0]).toEqual({
        start: 0,
        end: 1,
        leftPercent: 0,
        widthPercent: (1 / 4096) * 100,
      });
    });

    // The 6a independently verified old-generation fixture starts with a cold
    // end. Only an explicit summary below may adopt it; coverage must not.
    const oldGeneration = () => {
      const owner = liveHistory({ retentionMs: 100 });
      for (const [index, end] of [1000, 150].entries())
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

    it.each([false, true])(
      'keeps coverage non-adopting while respecting previously adopted=%s old ends',
      (adopted) => {
        const owner = oldGeneration();
        if (adopted) owner.getSummary();
        const query = factory.createRecordTimeQuery();
        const sources: RecordTimeSource[] = [
          { kind: 'live-history', history: owner, generation: 1 },
        ];
        expect(query.range(sources, 'union')).toEqual(pointRange(100, 150));
        query.range(sources, 'intersection');
        query.resolveRange(sources, null, 5000, null);
        query.coverageBins(sources, pointRange(0, 1000), 101);
        receipt(owner, 300, 3);
        expect(owner.generationRange(1)).toEqual(
          pointRange(0, adopted ? 150 : 1000)
        );
        expect(query.range(sources, 'union')).toEqual(owner.generationRange(1));
      }
    );

    it('pins one live owner across explicit older and default current generations', () => {
      const owner = liveHistory({});
      receipt(owner, 10, 1);
      owner.resume();
      receipt(owner, 20, 2);
      const query = factory.createRecordTimeQuery();
      const sources: RecordTimeSource[] = [
        { kind: 'live-history', history: owner, generation: 1 },
        { kind: 'live-history', history: owner },
      ];
      expect(query.range(sources, 'union')).toEqual(pointRange(10, 20));
      expect(query.range(sources, 'intersection')).toBeNull();
      expect(query.resolveRange(sources, null, 30, null).available).toEqual(
        pointRange(10, 30)
      );
      expect(
        query.resolveRange([sources[0]], null, 30, null).available
      ).toEqual(pointRange(10, 10));
      expect(
        query.range(
          [{ kind: 'live-history', history: owner, generation: 999 }],
          'union'
        )
      ).toBeNull();
    });

    it('rejects invalid ranges, flags, widths and generations without poisoning valid requests', () => {
      const query = factory.createRecordTimeQuery(),
        sources = mixedSources();
      const invalid = [
        NaN,
        Infinity,
        -Infinity,
        8640000000000001,
        -8640000000000001,
        '0',
        null,
        undefined,
      ];
      for (const value of invalid) {
        expect(() =>
          query.resolveRange(sources, null, value as number, null)
        ).toThrow();
        expect(() =>
          query.coverageBins(sources, pointRange(value as number, 10), 10)
        ).toThrow();
      }
      for (const width of [
        0,
        -1,
        1.5,
        4097,
        4294967297,
        NaN,
        Infinity,
        null,
        undefined,
      ])
        expect(() =>
          query.coverageBins(sources, pointRange(0, 10), width as number)
        ).toThrow();
      expect(() => query.range(sources, 'common' as 'union')).toThrow();
      expect(() =>
        query.range({ length: 0 } as unknown as RecordTimeSource[], 'union')
      ).toThrow();
      expect(() =>
        query.resolveRange(sources, undefined as unknown as null, 0, null)
      ).toThrow();
      expect(() =>
        query.resolveRange(sources, null, 0, undefined as unknown as null)
      ).toThrow();
      expect(() =>
        query.resolveRange(sources, pointRange(2, 1), 0, null)
      ).toThrow();
      const owner = liveHistory({});
      for (const generation of [
        null,
        0,
        -1,
        0.5,
        Number.MAX_SAFE_INTEGER + 1,
        NaN,
      ])
        expect(() =>
          query.range(
            [
              {
                kind: 'live-history',
                history: owner,
                generation: generation as number,
              },
            ],
            'union'
          )
        ).toThrow();
      expect(query.range(sources, 'union')).toEqual(pointRange(-5, 15));
      expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(2);
    });

    it.each(['schedule', 'history', 'live-history'] as const)(
      'rejects fake, foreign, same-heap other-context and disposed %s owners',
      async (kind) => {
        const otherCore = await createCore(variant),
          otherContext = createPointHeightContext(otherCore, 'sphere');
        const siblingContext = createPointHeightContext(core, 'sphere');
        const foreign = createRecordTimeFactory(otherCore, otherContext),
          sibling = createRecordTimeFactory(core, siblingContext);
        const foreignFinite = createPointHistoryFactory(
            otherCore,
            otherContext
          ),
          siblingFinite = createPointHistoryFactory(core, siblingContext);
        const foreignLive = createPointLiveHistoryFactory(
            otherCore,
            otherContext
          ),
          siblingLive = createPointLiveHistoryFactory(core, siblingContext);
        const query = factory.createRecordTimeQuery();
        const make = (
          f: typeof factory,
          h: typeof finite,
          l: typeof live
        ): RecordTimeSource =>
          kind === 'schedule'
            ? {
                kind,
                schedule: f.createRecordTimeSchedule({
                  kind: 'list',
                  utcTimesMs: [0, 10],
                }),
              }
            : kind === 'history'
              ? {
                  kind,
                  history: h.createPointHistory([
                    { kind: 'delete', id: 0, utcTimeMs: 5 },
                  ]),
                }
              : {
                  kind,
                  history: l.createPointLiveHistory(
                    {},
                    l.createPointLiveHistoryBudget(100000)
                  ),
                };
        try {
          const local = make(factory, finite, live);
          const original =
            local.kind === 'schedule' ? local.schedule : local.history;
          const fake = {
            ...local,
            [kind === 'schedule' ? 'schedule' : 'history']: { ...original },
          } as RecordTimeSource;
          for (const source of [
            fake,
            make(foreign, foreignFinite, foreignLive),
            make(sibling, siblingFinite, siblingLive),
          ])
            expect(() => query.range([source], 'union')).toThrow();
          query.range([local], 'union');
          original.release();
          expect(() => query.range([local], 'union')).toThrow();
          expect(query.range([], 'union')).toBeNull();
        } finally {
          foreign.dispose();
          sibling.dispose();
          foreignLive.dispose();
          siblingLive.dispose();
          foreignFinite.dispose();
          siblingFinite.dispose();
          otherContext.dispose();
          siblingContext.dispose();
        }
      }
    );

    it('accepts a genuine same-memory facade and snapshots argument getters exactly once', () => {
      const facade = createCoreFacade(core, undefined),
        sibling = createRecordTimeFactory(facade, context);
      try {
        const query = factory.createRecordTimeQuery();
        const schedule = sibling.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [2, 8],
        });
        const counts = { kind: 0, schedule: 0, start: 0, end: 0 };
        const source = {
          get kind() {
            counts.kind++;
            return 'schedule' as const;
          },
          get schedule() {
            counts.schedule++;
            return schedule;
          },
        };
        const fixed = {
          get startUtcTimeMs() {
            counts.start++;
            return 0.5;
          },
          get endUtcTimeMs() {
            counts.end++;
            return 9.5;
          },
        };
        expect(query.resolveRange([source], fixed, 20, null).available).toEqual(
          pointRange(0.5, 9.5)
        );
        expect(counts).toEqual({ kind: 1, schedule: 1, start: 1, end: 1 });
        const failure = new Error('getter');
        expect(() =>
          query.range(
            [
              {
                get kind() {
                  expect(() => query.range([], 'union')).toThrow();
                  throw failure;
                },
              } as unknown as RecordTimeSource,
            ],
            'union'
          )
        ).toThrow(failure);
        expect(query.range([source], 'union')).toEqual(pointRange(2, 8));
      } finally {
        sibling.dispose();
      }
    });

    it.each([
      'gm_time_coverage_create',
      'gm_time_coverage_reserve',
      'gm_time_coverage_extent',
      'gm_time_coverage_resolve',
      'gm_time_coverage_bins',
    ] as const)(
      'preserves query usability after pre/post %s hook failures and clears borrowed descriptors',
      (name) => {
        const query = factory.createRecordTimeQuery();
        const schedule = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [0, 10],
        });
        const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
        const failure = new Error('boundary'),
          call = meter.call;
        const run = () =>
          name === 'gm_time_coverage_resolve'
            ? query.resolveRange(sources, null, 20, null)
            : name === 'gm_time_coverage_bins'
              ? query.coverageBins(sources, pointRange(0, 10), 11)
              : query.range(sources, 'union');
        let pointer = 0;
        for (const phase of ['before', 'after'] as const) {
          let entered = false;
          const spy = vi
            .spyOn(meter, 'call')
            .mockImplementation(<T>(current: string, operation: () => T): T => {
              if (current === name && phase === 'before') {
                entered = true;
                throw failure;
              }
              const result = call(current, operation);
              if (current === 'gm_time_coverage_reserve')
                pointer = result as number;
              if (current === name && phase === 'after') {
                entered = true;
                throw failure;
              }
              return result;
            });
          expect(run).toThrow(failure);
          expect(entered).toBe(true);
          spy.mockRestore();
          if (pointer)
            expect(
              Array.from(new Uint8Array(core.memory.buffer, pointer, 16))
            ).toEqual(Array(16).fill(0));
        }
        // A create that succeeded before its post-hook failed remains query-owned.
        expect(core.getTimeCoverageMemory().owners).toBe(1);
        expect(query.range(sources, 'union')).toEqual(pointRange(0, 10));
        expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(10);
      }
    );

    it('keeps adjacent available after lazy coverage allocation refusal and reuses a successful owner', () => {
      const query = factory.createRecordTimeQuery(),
        call = meter.call;
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T =>
          name === 'gm_time_coverage_create' ? (0 as T) : call(name, operation)
        );
      expect(() => query.range([], 'union')).toThrow();
      expect(query.adjacentRecordTime([], 0, 'next')).toBeNull();
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      spy.mockRestore();
      expect(query.range([], 'union')).toBeNull();
      expect(core.getTimeCoverageMemory().owners).toBe(1);
      const create = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_time_coverage_create')
            throw new Error('No second coverage owner.');
          return call(name, operation);
        });
      expect(query.resolveRange([], null, 0, null).available).toBeNull();
      expect(query.coverageBins([], pointRange(0, 0), 1)).toEqual([]);
      create.mockRestore();
    });

    it.each(['before', 'after', 'work'] as const)(
      'holds all method/source borrows through %s callbacks while allowing unrelated owners',
      (phase) => {
        const query = factory.createRecordTimeQuery(),
          second = factory.createRecordTimeQuery();
        const owner = liveHistory({});
        receipt(owner, 2, 2);
        receipt(owner, 8, 8);
        const other = history([20, 30]),
          sources: RecordTimeSource[] = [
            { kind: 'live-history', history: owner },
          ];
        const call = meter.call,
          work = meter.work;
        let observed = 0;
        const inspect = () => {
          observed++;
          expect(() => query.range([], 'union')).toThrow();
          expect(() => query.resolveRange([], null, 0, null)).toThrow();
          expect(() => query.coverageBins([], pointRange(0, 10), 1)).toThrow();
          expect(() => query.adjacentRecordTime([], 0, 'next')).toThrow();
          expect(() => second.range(sources, 'union')).toThrow();
          expect(() => owner.adjacentRecordTime(0, 'next')).toThrow();
          expect(() => owner.generationRange()).toThrow();
          expect(() => owner.getSummary()).toThrow();
          expect(
            second.range([{ kind: 'history', history: other }], 'union')
          ).toEqual(pointRange(20, 30));
        };
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_coverage_bins' && phase === 'before')
              inspect();
            const result = call(name, operation);
            if (name === 'gm_time_coverage_bins' && phase === 'after')
              inspect();
            return result;
          }
        );
        vi.spyOn(meter, 'work').mockImplementation((name, count) => {
          if (name === 'timeCoverageRunsOutputBytes' && phase === 'work')
            inspect();
          work(name, count);
        });
        expect(query.coverageBins(sources, pointRange(0, 9), 10)).toEqual([
          { start: 2, end: 9, leftPercent: 20, widthPercent: 70 },
        ]);
        expect(observed).toBe(1);
      }
    );

    it('rejects new coverage nested in existing adjacent and live summary calls', () => {
      const query = factory.createRecordTimeQuery(),
        other = factory.createRecordTimeQuery();
      const owner = liveHistory({});
      receipt(owner, 0, 0);
      const sources: RecordTimeSource[] = [
        { kind: 'live-history', history: owner },
      ];
      const call = meter.call;
      let callbacks = 0;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          if (
            name === 'gm_time_query_adjacent' ||
            name === 'gm_live_history_summary'
          ) {
            callbacks++;
            expect(() => query.range(sources, 'union')).toThrow();
            expect(() =>
              other.coverageBins(sources, pointRange(0, 0), 1)
            ).toThrow();
          }
          return call(name, operation);
        }
      );
      expect(query.adjacentRecordTime(sources, -1, 'next')).toBe(0);
      expect(owner.getSummary().range).toEqual(pointRange(0, 0));
      expect(callbacks).toBe(2);
    });

    it.each(['before', 'after', 'work'] as const)(
      'rejects disposed answers and defers physical owner cleanup at the %s boundary',
      (phase) => {
        const query = factory.createRecordTimeQuery();
        const owner = history([0, 10]),
          sources: RecordTimeSource[] = [{ kind: 'history', history: owner }];
        const call = meter.call,
          work = meter.work;
        let disposed = false;
        const close = () => {
          disposed = true;
          owner.release();
          query.release();
          expect(core.getTimeCoverageMemory().owners).toBe(1);
          expect(core.getTimeQueryMemory().owners).toBe(1);
          expect(
            Object.values(core.getHistoryMemory()).some((value) => value > 0)
          ).toBe(true);
        };
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_coverage_bins' && phase === 'before') close();
            const result = call(name, operation);
            if (name === 'gm_time_coverage_bins' && phase === 'after') close();
            return result;
          }
        );
        vi.spyOn(meter, 'work').mockImplementation((name, count) => {
          if (name === 'timeCoverageRunsOutputBytes' && phase === 'work')
            close();
          work(name, count);
        });
        expect(() =>
          query.coverageBins(sources, pointRange(0, 10), 11)
        ).toThrow(/disposed/i);
        expect(disposed).toBe(true);
        expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
        expect(core.getTimeQueryMemory().currentBytes).toBe(0);
        expect(Object.values(core.getHistoryMemory())).toEqual(
          Array(6).fill(0)
        );
      }
    );

    it('detaches every run before work, tolerates work memory growth and recovers after work throws', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0, 2, 4],
      });
      const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
      const work = meter.work;
      let mode: 'throw' | 'grow' = 'throw';
      const failure = new Error('output work');
      const spy = vi.spyOn(meter, 'work').mockImplementation((name, count) => {
        if (name === 'timeCoverageRunsOutputBytes') {
          if (mode === 'throw') throw failure;
          core.memory.grow(1);
        }
        work(name, count);
      });
      expect(() => query.coverageBins(sources, pointRange(0, 4), 5)).toThrow(
        failure
      );
      mode = 'grow';
      expect(query.coverageBins(sources, pointRange(0, 4), 5)).toEqual([
        { start: 0, end: 1, leftPercent: 0, widthPercent: 20 },
        { start: 2, end: 3, leftPercent: 40, widthPercent: 20 },
        { start: 4, end: 5, leftPercent: 80, widthPercent: 20 },
      ]);
      spy.mockRestore();
    });

    it('rejects closing live aliases before and after native close without warming range caches', () => {
      const query = factory.createRecordTimeQuery(),
        owner = liveHistory({});
      receipt(owner, 10, 1);
      const call = meter.call;
      let callbacks = 0;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          const check = () => {
            callbacks++;
            const sources: RecordTimeSource[] = [
              { kind: 'live-history', history: owner },
            ];
            expect(() => query.range(sources, 'union')).toThrow(/closing/i);
            expect(() => query.resolveRange(sources, null, 20, null)).toThrow(
              /closing/i
            );
            expect(() =>
              query.coverageBins(sources, pointRange(0, 20), 2)
            ).toThrow(/closing/i);
          };
          if (name === 'gm_live_history_close') check();
          const result = call(name, operation);
          if (name === 'gm_live_history_close') check();
          return result;
        }
      );
      owner.release();
      expect(callbacks).toBe(2);
      expect(query.range([], 'union')).toBeNull();
    });

    it('keeps coverage functional after rejected live close and releases it on a committed close hook failure', () => {
      const query = factory.createRecordTimeQuery(),
        owner = liveHistory({});
      receipt(owner, 10, 1);
      const sources: RecordTimeSource[] = [
          { kind: 'live-history', history: owner },
        ],
        call = meter.call;
      let reject = true;
      const failure = new Error('close after commit');
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          if (name === 'gm_live_history_close' && reject) return 1 as T;
          const result = call(name, operation);
          if (name === 'gm_live_history_close') throw failure;
          return result;
        });
      expect(() => owner.release()).toThrow(/allocation/i);
      expect(query.range(sources, 'union')).toEqual(pointRange(10, 10));
      reject = false;
      expect(() => owner.release()).toThrow(failure);
      expect(() => query.range(sources, 'union')).toThrow(/disposed/i);
      spy.mockRestore();
      expect(query.range([], 'union')).toBeNull();
    });

    it.each(['before', 'after'] as const)(
      'releases native coverage and borrowed map owners after map disposal %s query',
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
            owner = engine.createPointHistory([
              { kind: 'delete', id: 0, utcTimeMs: 10 },
            ]);
          const schedule = engine.createRecordTimeSchedule({
            kind: 'list',
            utcTimesMs: [0, 20],
          });
          const sources: RecordTimeSource[] = [
            { kind: 'history', history: owner },
            { kind: 'schedule', schedule },
          ];
          const call = meter.call;
          let callbacks = 0;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              const close = () => {
                callbacks++;
                engine.dispose();
                expect(engine.isDisposed()).toBe(true);
                expect(core.getTimeCoverageMemory().owners).toBe(1);
              };
              if (name === 'gm_time_coverage_extent' && phase === 'before')
                close();
              const result = call(name, operation);
              if (name === 'gm_time_coverage_extent' && phase === 'after')
                close();
              return result;
            }
          );
          expect(() => query.range(sources, 'union')).toThrow(/disposed/i);
          expect(callbacks).toBe(1);
          expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
          expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
        } finally {
          vi.restoreAllMocks();
          engine.dispose();
        }
      }
    );

    it('separates bounded native output work, current/peak capacity and observation off results', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: Array.from({ length: 10000 }, (_, i) => 2 * i),
      });
      const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
      query.coverageBins(sources, pointRange(0, 19), 20);
      core.setTimeCoverageObservation(true);
      meter.enabled = true;
      const call = meter.call;
      let allocations = 0;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          if (
            [
              'gm_history_times_pointer',
              'gm_history_times_count',
              'gm_live_history_times',
              'gm_live_history_ranges',
              'gm_live_history_gaps',
            ].includes(name)
          )
            throw new Error('No whole-history output.');
          if (name === 'malloc' || name === 'calloc') allocations++;
          return call(name, operation);
        }
      );
      const measured = meter.measureInput(() => ({
        range: query.range(sources, 'union'),
        resolved: query.resolveRange(sources, null, 0, null),
        runs: query.coverageBins(sources, pointRange(0, 4095), 4096),
      }));
      expect(measured.measurement!.work).toMatchObject({
        timeCoverageExtentOutputBytes: 24,
        timeCoverageResolvedOutputBytes: 56,
        timeCoverageRunsOutputBytes: 65544,
        timeCoverageRuns: 2048,
      });
      const work = core.getTimeCoverageWork(),
        memory = core.getTimeCoverageMemory();
      expect(work).toMatchObject({
        queries: 3,
        gapVisits: 0,
        segmentVisits: 0,
        outputBytes: 24 + 56 + 65544,
        runs: 2048,
      });
      expect(memory.owners).toBe(1);
      expect(memory.currentBytes).toBeGreaterThan(0);
      expect(memory.peakBytes).toBeGreaterThan(memory.currentBytes);
      const before = allocations;
      core.setTimeCoverageObservation(false);
      meter.enabled = false;
      const again = meter.measureInput(() => ({
        range: query.range(sources, 'union'),
        resolved: query.resolveRange(sources, null, 0, null),
        runs: query.coverageBins(sources, pointRange(0, 4095), 4096),
      }));
      expect(again.value).toEqual(measured.value);
      expect(again.measurement).toBeUndefined();
      expect(core.getTimeCoverageWork()).toEqual(work);
      expect(core.getTimeCoverageMemory()).toEqual(memory);
      expect(allocations).toBe(before);
      // JS malloc hooks do not observe internal C allocators; stable native capacity
      // plus the 7a allocator-wrapped driver establish reuse, not this counter alone.
      console.log(
        JSON.stringify({
          variant,
          coverageWork: work,
          coverageMemory: memory,
          repeatedWrapperAllocations: allocations - before,
        })
      );
    });

    it('clears grown descriptors after a reserve post-hook failure without rolling capacity back', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0, 10],
      });
      const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
      const old = query.range(sources, 'union'),
        call = meter.call;
      const failure = new Error('reserve after growth');
      let pointer = 0;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const result = call(name, operation);
          if (name === 'gm_time_coverage_reserve') {
            pointer = result as number;
            throw failure;
          }
          return result;
        });
      const many = Array.from({ length: 64 }, () => sources[0]);
      expect(() => query.range(many, 'union')).toThrow(failure);
      spy.mockRestore();
      expect(core.getTimeCoverageMemory().sourceCapacity).toBe(64);
      expect(
        Array.from(new Uint8Array(core.memory.buffer, pointer, 64 * 16))
      ).toEqual(Array(64 * 16).fill(0));
      expect(old).toEqual(pointRange(0, 10));
      expect(query.range(many, 'intersection')).toEqual(old);
    });

    it.each(['before', 'after'] as const)(
      'releases both native query owners once despite %s destructor-hook exceptions',
      (phase) => {
        const query = factory.createRecordTimeQuery();
        query.range([], 'union');
        const first = new Error('coverage cleanup'),
          second = new Error('adjacent cleanup'),
          call = meter.call;
        const callbacks = { coverage: 0, adjacent: 0 };
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            const error =
              name === 'gm_time_coverage_destroy'
                ? first
                : name === 'gm_time_query_destroy'
                  ? second
                  : null;
            if (error)
              callbacks[
                name === 'gm_time_coverage_destroy' ? 'coverage' : 'adjacent'
              ]++;
            if (error && phase === 'before') throw error;
            const result = call(name, operation);
            if (error && phase === 'after') throw error;
            return result;
          });
        expect(() => query.release()).toThrow(first);
        expect(callbacks).toEqual({ coverage: 1, adjacent: 1 });
        expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
        expect(core.getTimeQueryMemory().currentBytes).toBe(0);
        spy.mockRestore();
        query.release();
      }
    );

    it.each(['before', 'after', 'work'] as const)(
      'does not adopt a cold old-generation end when a %s callback rejects coverage publication',
      (phase) => {
        const owner = oldGeneration(),
          query = factory.createRecordTimeQuery();
        const sources: RecordTimeSource[] = [
          { kind: 'live-history', history: owner, generation: 1 },
        ];
        const call = meter.call,
          work = meter.work,
          failure = new Error('publication');
        const nativeSpy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === 'gm_time_coverage_bins' && phase === 'before')
              throw failure;
            const result = call(name, operation);
            if (name === 'gm_time_coverage_bins' && phase === 'after')
              throw failure;
            return result;
          });
        const workSpy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            if (name === 'timeCoverageRunsOutputBytes' && phase === 'work')
              throw failure;
            work(name, count);
          });
        expect(() =>
          query.coverageBins(sources, pointRange(0, 1000), 100)
        ).toThrow(failure);
        nativeSpy.mockRestore();
        workSpy.mockRestore();
        receipt(owner, 300, 3);
        expect(owner.generationRange(1)).toEqual(pointRange(0, 1000));
        expect(query.range(sources, 'union')).toEqual(pointRange(0, 1000));
      }
    );

    it('rejects getter-triggered owner closure before mutation and releases every acquired borrow', () => {
      const query = factory.createRecordTimeQuery();
      const first = history([0, 10]),
        second = history([20, 30]);
      const sources: RecordTimeSource[] = [
        { kind: 'history', history: first },
        {
          kind: 'history',
          get history() {
            first.release();
            return second;
          },
        },
      ];
      expect(() => query.range(sources, 'union')).toThrow(/disposed/i);
      expect(core.getTimeCoverageMemory().owners).toBe(0);
      expect(
        query.range([{ kind: 'history', history: second }], 'union')
      ).toEqual(pointRange(20, 30));
      const owner = liveHistory({});
      receipt(owner, 5, 5);
      const call = meter.call;
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation(<T>(name: string, operation: () => T): T => {
          const result = call(name, operation);
          if (name === 'gm_live_history_generation') owner.release();
          return result;
        });
      expect(() =>
        query.range([{ kind: 'live-history', history: owner }], 'union')
      ).toThrow(/disposed/i);
      spy.mockRestore();
      expect(
        query.range([{ kind: 'history', history: second }], 'union')
      ).toEqual(pointRange(20, 30));
    });

    it.each([
      ['before', 'query'],
      ['after', 'query'],
      ['before', 'factory'],
      ['after', 'factory'],
    ] as const)(
      'cleans lazy create candidates after %s hook closes the %s',
      (phase, target) => {
        const query = factory.createRecordTimeQuery();
        const schedule = factory.createRecordTimeSchedule({
          kind: 'list',
          utcTimesMs: [0, 10],
        });
        const call = meter.call;
        let callbacks = 0;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            const close = () => {
              callbacks++;
              if (target === 'query') query.release();
              else factory.dispose();
            };
            if (name === 'gm_time_coverage_create' && phase === 'before')
              close();
            const result = call(name, operation);
            if (name === 'gm_time_coverage_create' && phase === 'after')
              close();
            return result;
          });
        expect(() =>
          query.range([{ kind: 'schedule', schedule }], 'union')
        ).toThrow(/disposed/i);
        expect(callbacks).toBe(1);
        expect(core.getTimeCoverageMemory().currentBytes).toBe(0);
        expect(core.getTimeQueryMemory().currentBytes).toBe(0);
        expect(core.getTimeScheduleMemory().owners).toBe(
          target === 'factory' ? 0 : 1
        );
        spy.mockRestore();
      }
    );

    it('recovers from null reserve and each native query result while preserving detached old output', () => {
      const query = factory.createRecordTimeQuery();
      const schedule = factory.createRecordTimeSchedule({
        kind: 'list',
        utcTimesMs: [0, 10],
      });
      const sources: RecordTimeSource[] = [{ kind: 'schedule', schedule }];
      const previous = query.range(sources, 'union'),
        call = meter.call;
      for (const rejected of [
        'gm_time_coverage_reserve',
        'gm_time_coverage_extent',
        'gm_time_coverage_resolve',
        'gm_time_coverage_bins',
      ]) {
        let callbacks = 0,
          pointer = 0;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation(<T>(name: string, operation: () => T): T => {
            if (name === rejected) {
              callbacks++;
              return 0 as T;
            }
            const result = call(name, operation);
            if (name === 'gm_time_coverage_reserve') pointer = result as number;
            return result;
          });
        expect(() =>
          rejected === 'gm_time_coverage_bins'
            ? query.coverageBins(sources, pointRange(0, 10), 11)
            : rejected === 'gm_time_coverage_resolve'
              ? query.resolveRange(sources, null, 0, null)
              : query.range(sources, 'union')
        ).toThrow();
        spy.mockRestore();
        expect(callbacks).toBe(1);
        if (pointer)
          expect(
            Array.from(new Uint8Array(core.memory.buffer, pointer, 16))
          ).toEqual(Array(16).fill(0));
        expect(previous).toEqual(pointRange(0, 10));
        expect(query.range(sources, 'union')).toEqual(previous);
        expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(10);
      }
    });
  }
);
