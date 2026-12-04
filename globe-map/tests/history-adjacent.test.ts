// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointHistoryFactory } from '../src/point-history.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import { createMeter } from '../src/measurement.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { PointHistoryRecord } from '../src/point-history-types.ts';
import type { PointLiveHistoryOptions } from '../src/point-live-history-types.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type Direction = 'previous' | 'next';
const dateLimit = 8.64e15;
const point = (id: string | number) => ({
  id,
  lng: 0,
  lat: 0,
  z: 0,
  observedUtcTimeMs: null,
  attributes: {},
});

// Frozen discrete-record branch of timeline-ranges.ts:194 at 125689f.
// Regular schedules and multi-source unions are outside this owner API.
const legacyAdjacent = (
  records: readonly number[],
  time: number,
  direction: Direction
): number | null => {
  let low = 0,
    high = records.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (direction === 'previous' ? records[mid] < time : records[mid] <= time)
      low = mid + 1;
    else high = mid;
  }
  const value = records[direction === 'previous' ? low - 1 : low];
  return value === undefined ? null : value;
};

// An intentionally linear oracle does not reuse the native search strategy.
const scanAdjacent = (
  records: readonly number[],
  time: number,
  direction: Direction
): number | null => {
  let result: number | null = null;
  for (const value of records) {
    if (direction === 'previous' ? value >= time : value <= time) continue;
    if (
      result === null ||
      (direction === 'previous' ? value > result : value < result)
    )
      result = value;
  }
  return result;
};

describe.each(['scalar', 'simd'] as const)(
  '%s public adjacent record time',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let context: ReturnType<typeof createPointHeightContext>;
    let finite: ReturnType<typeof createPointHistoryFactory>;
    let live: ReturnType<typeof createPointLiveHistoryFactory>;
    let meter: ReturnType<typeof createMeter>;

    beforeEach(async () => {
      meter = createMeter(() => 0);
      core = await createCore(variant, meter);
      context = createPointHeightContext(core, 'sphere');
      finite = createPointHistoryFactory(core, context);
      live = createPointLiveHistoryFactory(core, context);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      live.dispose();
      finite.dispose();
      context.dispose();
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

    it('selects strict finite neighbors without including the queried time', () => {
      const history = finite.createPointHistory(
        [-10, 0, 10].map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        }))
      );
      expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
      expect(history.adjacentRecordTime(0, 'next')).toBe(10);
      expect(history.adjacentRecordTime(-10, 'previous')).toBeNull();
      expect(history.adjacentRecordTime(10, 'next')).toBeNull();
    });

    it('selects strict live neighbors in the current generation', () => {
      const history = live.createPointLiveHistory(
        { retentionMs: 100 },
        live.createPointLiveHistoryBudget(100000)
      );
      for (const time of [-10, 0, 10])
        history.accept({
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          points: [
            {
              id: 'a',
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: {},
            },
          ],
        });
      expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
      expect(history.adjacentRecordTime(0, 'next')).toBe(10);
      expect(history.adjacentRecordTime(-10, 'previous')).toBeNull();
      expect(history.adjacentRecordTime(10, 'next')).toBeNull();
    });

    const owned = (kind: 'finite' | 'live') => {
      if (kind === 'finite')
        return finite.createPointHistory(
          [-10, 0, 10].map((utcTimeMs, id) => ({
            kind: 'delete' as const,
            id,
            utcTimeMs,
          }))
        );
      const history = live.createPointLiveHistory(
        { retentionMs: 100 },
        live.createPointLiveHistoryBudget(100000)
      );
      for (const time of [-10, 0, 10])
        history.accept({
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          points: [
            {
              id: 'a',
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: {},
            },
          ],
        });
      return history;
    };

    it.each(['finite', 'live'] as const)(
      'rejects same-owner %s reentry before it can overwrite the outer result',
      (kind) => {
        const history = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const original = api[name];
        let first = true;
        let nestedError: unknown;
        const query = vi.spyOn(api, name).mockImplementation((...args) => {
          const address = original(...args);
          if (first) {
            first = false;
            try {
              history.adjacentRecordTime(0, 'next');
            } catch (error) {
              nestedError = error;
            }
          }
          return address;
        });
        expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
        expect(nestedError).toBeInstanceOf(Error);
        expect(query).toHaveBeenCalledTimes(1);
        query.mockRestore();
        expect(history.adjacentRecordTime(0, 'next')).toBe(10);
      }
    );

    it.each([
      ['finite', 'before'],
      ['finite', 'after'],
      ['live', 'before'],
      ['live', 'after'],
    ] as const)(
      'defers physical %s destruction requested %s the native result',
      (kind, phase) => {
        const history = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const original = api[name];
        const owners = (): number =>
          kind === 'finite'
            ? core.getHistoryMemory().histories
            : core.doubles(core.api.gm_live_history_memory(), 6)[2];
        const query = vi.spyOn(api, name).mockImplementation((...args) => {
          const result = phase === 'after' ? original(...args) : undefined;
          if (result !== undefined) {
            expect(result).not.toBe(0);
            expect(Array.from(core.doubles(result, 2))).toEqual([1, -10]);
          }
          history.release();
          expect(() => history.adjacentRecordTime(0, 'next')).toThrow();
          // Stop before using the pointer if a broken wrapper already freed it.
          expect(owners()).toBe(1);
          return result ?? original(...args);
        });
        expect(() => history.adjacentRecordTime(0, 'previous')).toThrow(
          /disposed/i
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(owners()).toBe(0);
        history.release();
        expect(owners()).toBe(0);
      }
    );

    it('matches independent strict selection at fractional, negative and Date endpoints', () => {
      const records: PointHistoryRecord[] = [
        ...[-dateLimit, -11, -1, 0, 1, 11, dateLimit].map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        })),
        { kind: 'delete', id: 'duplicate', utcTimeMs: 11 },
        { kind: 'timeless', id: 'timeless', point: { ...point('timeless') } },
        {
          kind: 'sample',
          id: 'ending',
          utcTimeMs: 2,
          endUtcTimeMs: 7,
          segment: null,
          point: { ...point('ending') },
        },
      ];
      const history = finite.createPointHistory(records);
      const expected = [-dateLimit, -11, -1, 0, 1, 2, 11, dateLimit];
      expect(history.recordTimes).toEqual(expected);
      for (const time of [
        -dateLimit,
        -dateLimit + 1,
        -11,
        -1.5,
        -1,
        -0.5,
        -0,
        0.5,
        1,
        2,
        6.5,
        7,
        11,
        dateLimit - 1,
        dateLimit,
      ]) {
        for (const direction of ['previous', 'next'] as const) {
          const result = scanAdjacent(expected, time, direction);
          expect(legacyAdjacent(expected, time, direction)).toBe(result);
          expect(history.adjacentRecordTime(time, direction)).toBe(result);
        }
      }
      const empty = finite.createPointHistory([]);
      expect(empty.adjacentRecordTime(0, 'previous')).toBeNull();
      expect(empty.adjacentRecordTime(0, 'next')).toBeNull();
    });

    it('preserves finite negative zero and canonicalizes live Set zero', () => {
      const history = finite.createPointHistory([
        { kind: 'delete', id: 'zero', utcTimeMs: -0 },
      ]);
      expect(history.recordTimes[0]).toBe(-0);
      expect(history.adjacentRecordTime(-0.5, 'next')).toBe(-0);
      expect(history.adjacentRecordTime(0.5, 'previous')).toBe(-0);
      expect(history.adjacentRecordTime(-0, 'next')).toBeNull();
      const current = live.createPointLiveHistory(
        { clock: 'event' },
        live.createPointLiveHistoryBudget(100000)
      );
      current.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: -0,
        points: [point('zero')],
      });
      expect(current.recordTimes()).toEqual([0]);
      expect(current.adjacentRecordTime(-0.5, 'next')).toBe(0);
      expect(current.adjacentRecordTime(0.5, 'previous')).toBe(0);
      expect(current.adjacentRecordTime(-0, 'next')).toBeNull();
    });

    it('accepts fractional live boundaries and Date endpoints without rounding the query', () => {
      const empty = live.createPointLiveHistory(
        {},
        live.createPointLiveHistoryBudget(100000)
      );
      expect(empty.adjacentRecordTime(0.5, 'previous')).toBeNull();
      for (const edge of [-dateLimit, dateLimit]) {
        const history = live.createPointLiveHistory(
          {},
          live.createPointLiveHistoryBudget(100000)
        );
        history.accept({
          receivedUtcTimeMs: edge,
          eventUtcTimeMs: edge,
          points: [point(edge)],
        });
        expect(history.adjacentRecordTime(edge, 'previous')).toBeNull();
        expect(history.adjacentRecordTime(edge, 'next')).toBeNull();
        expect(
          history.adjacentRecordTime(
            edge + (edge < 0 ? 1 : -1),
            edge < 0 ? 'previous' : 'next'
          )
        ).toBe(edge);
      }
      const history = owned('live');
      expect(history.adjacentRecordTime(-0.5, 'next')).toBe(0);
      expect(history.adjacentRecordTime(0.5, 'previous')).toBe(0);
    });

    it('rejects invalid query inputs without coercion and remains usable', () => {
      const histories = [owned('finite'), owned('live')];
      const coercion = vi.fn(() => 0);
      for (const history of histories) {
        for (const time of [
          NaN,
          Infinity,
          -Infinity,
          dateLimit + 1,
          -dateLimit - 1,
          '0',
          null,
          { valueOf: coercion },
        ])
          expect(() =>
            history.adjacentRecordTime(time as number, 'next')
          ).toThrow(RangeError);
        for (const direction of ['', 'NEXT', 1, -1, undefined, null])
          expect(() =>
            history.adjacentRecordTime(0, direction as Direction)
          ).toThrow(RangeError);
        expect(history.adjacentRecordTime(0.5, 'previous')).toBe(0);
      }
      const history = live.createPointLiveHistory(
        {},
        live.createPointLiveHistoryBudget(100000)
      );
      for (const generation of [
        0,
        -1,
        0.5,
        NaN,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
        null,
        '1',
      ])
        expect(() =>
          history.adjacentRecordTime(0, 'next', generation as number)
        ).toThrow(RangeError);
      expect(
        history.adjacentRecordTime(0, 'next', Number.MAX_SAFE_INTEGER)
      ).toBeNull();
      expect(history.adjacentRecordTime(0, 'next')).toBeNull();
      expect(coercion).not.toHaveBeenCalled();
    });

    it.each(['observation', 'valid-time'] as const)(
      'matches independent live retention, floors and generations in %s time',
      (timeDomain) => {
        const options: PointLiveHistoryOptions = {
          clock: 'event',
          retentionMs: 10,
          maxBytes: 1000000,
          timeDomain,
        };
        const history = live.createPointLiveHistory(
          options,
          live.createPointLiveHistoryBudget(1000000)
        );
        const referenceBudget = createLiveHistoryBudget(1000000);
        const reference = createLiveHistory(options, referenceBudget);
        try {
          for (const target of [history, reference]) {
            target.acceptBatch({
              receivedUtcTimeMs: 0,
              eventUtcTimeMs: 90,
              operations: [
                { kind: 'sample', point: point('a'), eventUtcTimeMs: 80 },
                { kind: 'sample', point: point('b'), eventUtcTimeMs: 90 },
              ],
            });
            target.acceptBatch({
              receivedUtcTimeMs: 1,
              eventUtcTimeMs: 85,
              operations: [
                { kind: 'sample', point: point('c'), eventUtcTimeMs: 85 },
              ],
            });
            target.acceptBatch({
              receivedUtcTimeMs: 2,
              eventUtcTimeMs: 100,
              operations: [
                {
                  kind: 'sample',
                  point: {
                    ...point('static'),
                    metadata: {
                      kind: 'sample',
                      interpolation: 'discrete',
                      timeBasis: 'timeless',
                      endInclusive: false,
                      issuedUtcTimeMs: null,
                    },
                  },
                },
              ],
            });
            target.resume();
            target.accept({
              receivedUtcTimeMs: 3,
              eventUtcTimeMs: 10,
              points: [point('new')],
            });
          }
          for (const clock of ['arrival', 'event'] as const) {
            history.configureClock(clock);
            reference.configureClock(clock);
            for (const generation of [1, 2, 3]) {
              const expected = reference.recordTimes(generation);
              expect(history.recordTimes(generation)).toEqual(expected);
              for (const time of [
                -1, 0, 1.5, 2, 3, 9.5, 10, 79.5, 80, 85, 89.5, 90, 100, 101,
              ])
                for (const direction of ['previous', 'next'] as const)
                  expect(
                    history.adjacentRecordTime(time, direction, generation)
                  ).toBe(scanAdjacent(expected, time, direction));
            }
            expect(history.adjacentRecordTime(100, 'previous')).toBe(
              scanAdjacent(reference.recordTimes(), 100, 'previous')
            );
          }
          for (const target of [history, reference])
            target.configureLimits({ retentionMs: 0, maxBytes: 1000000 });
          for (const generation of [1, 2]) {
            const expected = reference.recordTimes(generation);
            expect(
              history.adjacentRecordTime(1000, 'previous', generation)
            ).toBe(scanAdjacent(expected, 1000, 'previous'));
          }
          for (const target of [history, reference])
            target.configureLimits({ retentionMs: 0, maxBytes: 0 });
          for (const generation of [1, 2])
            expect(
              history.adjacentRecordTime(1000, 'previous', generation)
            ).toBeNull();
        } finally {
          reference.release();
        }
      }
    );

    it('does not observe adopted coverage when resolving a default generation or rejecting a query', () => {
      for (const observation of [
        'none',
        'adjacent',
        'invalid',
        'state',
      ] as const) {
        const history = live.createPointLiveHistory(
          { clock: 'event', retentionMs: 100 },
          live.createPointLiveHistoryBudget(100000)
        );
        for (let index = 0; index < 2; ++index)
          history.accept({
            receivedUtcTimeMs: index,
            eventUtcTimeMs: index * 100,
            issuedUtcTimeMs: index + 1,
            points: [{ ...point(0), endUtcTimeMs: index ? 150 : 1000 }],
          });
        history.setRecording(false);
        if (observation === 'state')
          expect(history.getState().range?.endUtcTimeMs).toBe(1000);
        else if (observation === 'adjacent') {
          expect(history.adjacentRecordTime(50, 'previous')).toBe(0);
          expect(history.adjacentRecordTime(50, 'next')).toBe(100);
        } else if (observation === 'invalid')
          expect(() => history.adjacentRecordTime(NaN, 'next')).toThrow(
            RangeError
          );
        history.accept({
          receivedUtcTimeMs: 2,
          eventUtcTimeMs: 200,
          points: [],
        });
        expect(history.getState().range?.endUtcTimeMs).toBe(
          observation === 'state' ? 1000 : 150
        );
        history.release();
      }
    });

    it('uses no record enumeration or range metadata for ordinary direct queries', () => {
      const histories = [owned('finite'), owned('live')];
      const names = [
        'gm_history_times_pointer',
        'gm_history_times_count',
        'gm_live_history_times',
        'gm_live_history_info',
        'gm_live_history_ranges',
        'gm_live_history_gaps',
      ] as const;
      const spies = names.map((name) =>
        vi.spyOn(core.api, name).mockImplementation(() => {
          throw new Error('enumeration or coverage access');
        })
      );
      try {
        for (const history of histories) {
          expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
          expect(history.adjacentRecordTime(0, 'next')).toBe(10);
        }
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });

    it('reports candidate count separately from fixed ABI bytes without affecting results', () => {
      const histories = [owned('finite'), owned('live')];
      const query = () =>
        histories.map((history) => [
          history.adjacentRecordTime(0, 'previous'),
          history.adjacentRecordTime(10, 'next'),
        ]);
      core.setHistoryObservation(true);
      core.setLiveObservation(true);
      const initialFinite = core.getHistoryStatistics(),
        initialLive = core.getLiveStatistics();
      const memory = [core.getHistoryMemory(), core.getLiveMemory()];
      meter.enabled = true;
      const on = meter.measureInput(query);
      expect(on.value).toEqual([
        [-10, null],
        [-10, null],
      ]);
      expect(on.measurement?.work).toEqual({
        historyAdjacentCandidates: 1,
        historyAdjacentOutputBytes: 32,
        liveHistoryAdjacentCandidates: 1,
        liveHistoryAdjacentOutputBytes: 32,
      });
      expect(core.getHistoryStatistics().searchComparisons).toBeGreaterThan(
        initialFinite.searchComparisons
      );
      expect(core.getLiveStatistics().times.queryVisits).toBeGreaterThan(
        initialLive.times.queryVisits
      );
      expect(core.getLiveStatistics().times.outputTimes).toBe(
        initialLive.times.outputTimes
      );
      expect([core.getHistoryMemory(), core.getLiveMemory()]).toEqual(memory);
      core.setHistoryObservation(false);
      core.setLiveObservation(false);
      const disabled = [core.getHistoryStatistics(), core.getLiveStatistics()];
      meter.enabled = false;
      const off = meter.measureInput(query);
      expect(off.value).toEqual(on.value);
      expect(off.measurement).toBeUndefined();
      expect([core.getHistoryStatistics(), core.getLiveStatistics()]).toEqual(
        disabled
      );
    });

    it.each(['finite', 'live'] as const)(
      'reads the %s fixed result from the current heap after ABI growth',
      (kind) => {
        const history = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const original = api[name];
        const old = core.memory.buffer;
        const spy = vi.spyOn(api, name).mockImplementation((...args) => {
          core.memory.grow(1);
          const result = original(...args);
          core.memory.grow(1);
          return result;
        });
        expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
        expect(core.memory.buffer).not.toBe(old);
        spy.mockRestore();
        expect(history.adjacentRecordTime(0, 'next')).toBe(10);
      }
    );

    it.each(['finite', 'live'] as const)(
      'keeps independent %s owners and returned numbers separate',
      (kind) => {
        const history = owned(kind),
          other = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const original = api[name];
        let entered = false;
        const spy = vi.spyOn(api, name).mockImplementation((...args) => {
          const result = original(...args);
          if (!entered) {
            entered = true;
            expect(other.adjacentRecordTime(0, 'next')).toBe(10);
          }
          return result;
        });
        const result = history.adjacentRecordTime(0, 'previous');
        expect(result).toBe(-10);
        spy.mockRestore();
        expect(history.adjacentRecordTime(0, 'next')).toBe(10);
        history.release();
        other.release();
        expect(result).toBe(-10);
      }
    );

    it('refuses a live query if generation lookup closed its owner', () => {
      const history = owned('live');
      const query = vi.spyOn(core.api, 'gm_live_history_adjacent');
      const original = core.api.gm_live_history_generation;
      const generation = vi
        .spyOn(core.api, 'gm_live_history_generation')
        .mockImplementation((pointer) => {
          const value = original(pointer);
          history.release();
          return value;
        });
      expect(() => history.adjacentRecordTime(0, 'next')).toThrow(/disposed/i);
      expect(generation).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
    });

    it.each(['finite', 'live'] as const)(
      'releases the %s query guard after a native exception or rejected result',
      (kind) => {
        const history = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const failure = new Error('injected ABI failure');
        const spy = vi
          .spyOn(api, name)
          .mockImplementationOnce(() => {
            throw failure;
          })
          .mockImplementationOnce(() => 0);
        expect(() => history.adjacentRecordTime(0, 'next')).toThrow(failure);
        expect(() => history.adjacentRecordTime(0, 'next')).toThrow();
        spy.mockRestore();
        expect(history.adjacentRecordTime(0, 'next')).toBe(10);
      }
    );

    it.each(['finite', 'live'] as const)(
      'handles %s work exceptions, reentry, heap growth and disposal after copying the result',
      (kind) => {
        const history = owned(kind);
        const expectedName =
          kind === 'finite'
            ? 'historyAdjacentCandidates'
            : 'liveHistoryAdjacentCandidates';
        const failure = new Error('work failed');
        const original = meter.work;
        let mode: 'throw' | 'grow' | 'dispose' = 'throw';
        const spy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            if (name === expectedName) {
              if (mode === 'throw') throw failure;
              expect(() => history.adjacentRecordTime(0, 'next')).toThrow();
              core.memory.grow(1);
              if (mode === 'dispose') history.release();
            }
            original(name, count);
          });
        expect(() => history.adjacentRecordTime(0, 'previous')).toThrow(
          failure
        );
        mode = 'grow';
        expect(history.adjacentRecordTime(0, 'previous')).toBe(-10);
        mode = 'dispose';
        expect(() => history.adjacentRecordTime(0, 'previous')).toThrow(
          /disposed/i
        );
        spy.mockRestore();
        expect(() => history.adjacentRecordTime(0, 'previous')).toThrow(
          /disposed/i
        );
      }
    );

    it.each(['finite', 'live'] as const)(
      'keeps %s native storage until a factory closes an in-flight query',
      (kind) => {
        const history = owned(kind);
        const api = core.api as unknown as Record<
          string,
          (...args: number[]) => number
        >;
        const name =
          kind === 'finite'
            ? 'gm_history_adjacent'
            : 'gm_live_history_adjacent';
        const original = api[name];
        const owners = (): number =>
          kind === 'finite'
            ? core.getHistoryMemory().histories
            : core.doubles(core.api.gm_live_history_memory(), 6)[2];
        vi.spyOn(api, name).mockImplementation((...args) => {
          (kind === 'finite' ? finite : live).dispose();
          expect(owners()).toBe(1);
          return original(...args);
        });
        expect(() => history.adjacentRecordTime(0, 'next')).toThrow(
          /disposed/i
        );
        expect(owners()).toBe(0);
      }
    );

    for (const phase of ['before', 'after'] as const) {
      it.each(['finite', 'live'] as const)(
        `defers %s destruction requested ${phase} the instrumented native call`,
        (kind) => {
          const history = owned(kind);
          const expectedName =
            kind === 'finite'
              ? 'gm_history_adjacent'
              : 'gm_live_history_adjacent';
          const owners = (): number =>
            kind === 'finite'
              ? core.getHistoryMemory().histories
              : core.doubles(core.api.gm_live_history_memory(), 6)[2];
          const original = meter.call;
          const close = () => {
            history.release();
            // This assertion prevents a freed pointer from reaching the native operation.
            expect(owners()).toBe(1);
          };
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === expectedName && phase === 'before') close();
              const result = original(name, operation);
              if (name === expectedName && phase === 'after') close();
              return result;
            }
          );
          expect(() => history.adjacentRecordTime(0, 'next')).toThrow(
            /disposed/i
          );
          expect(owners()).toBe(0);
        }
      );
    }

    it('rejects both public query methods after their real map engine is disposed', () => {
      const engine = createLayerEngine(
        core,
        { isContextLost: () => true } as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
      try {
        const history = engine.createPointHistory([
          { kind: 'delete', id: 1, utcTimeMs: 10 },
        ]);
        const current = engine.createPointLiveHistory(
          {},
          engine.createPointLiveHistoryBudget(100000)
        );
        current.accept({
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 10,
          points: [point(1)],
        });
        expect(history.adjacentRecordTime(0, 'next')).toBe(10);
        expect(current.adjacentRecordTime(0, 'next')).toBe(10);
        engine.dispose();
        expect(() => history.adjacentRecordTime(0, 'next')).toThrow(
          /disposed/i
        );
        expect(() => current.adjacentRecordTime(0, 'next')).toThrow(
          /disposed/i
        );
      } finally {
        engine.dispose();
      }
    });

    it('keeps representative large queries bounded in output without claiming a universal search bound', () => {
      const finiteCount = 100000,
        liveCount = 4096;
      const history = finite.createPointHistory(
        Array.from({ length: finiteCount }, (_, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs: id,
        }))
      );
      const current = live.createPointLiveHistory(
        { clock: 'event', retentionMs: 1000000 },
        live.createPointLiveHistoryBudget(64 * 1024 * 1024)
      );
      current.acceptBatch({
        receivedUtcTimeMs: liveCount,
        eventUtcTimeMs: liveCount,
        operations: Array.from({ length: liveCount }, (_, index) => ({
          kind: 'sample' as const,
          point: point(index),
          eventUtcTimeMs: index,
        })),
      });
      core.setHistoryObservation(true);
      core.setLiveObservation(true);
      const before = {
        finite: core.getHistoryStatistics(),
        live: core.getLiveStatistics(),
        memory: [core.getHistoryMemory(), core.getLiveMemory()],
      };
      meter.enabled = true;
      const measured = meter.measureInput(() => {
        for (const time of [0, 0.5, 49999.5, finiteCount - 1])
          for (const direction of ['previous', 'next'] as const) {
            const candidate =
              direction === 'previous'
                ? Math.ceil(time) - 1
                : Math.floor(time) + 1;
            expect(history.adjacentRecordTime(time, direction)).toBe(
              candidate >= 0 && candidate < finiteCount ? candidate : null
            );
          }
        for (const time of [0, 0.5, 2047.5, liveCount - 1])
          for (const direction of ['previous', 'next'] as const) {
            const candidate =
              direction === 'previous'
                ? Math.ceil(time) - 1
                : Math.floor(time) + 1;
            expect(current.adjacentRecordTime(time, direction)).toBe(
              candidate >= 0 && candidate < liveCount ? candidate : null
            );
          }
      }).measurement!;
      expect(measured.work.historyAdjacentOutputBytes).toBe(8 * 16);
      expect(measured.work.liveHistoryAdjacentOutputBytes).toBe(8 * 16);
      const comparisons =
        core.getHistoryStatistics().searchComparisons -
        before.finite.searchComparisons;
      const visits =
        core.getLiveStatistics().times.queryVisits -
        before.live.times.queryVisits;
      expect(comparisons).toBeLessThan(160);
      // Includes the owner's retention-floor lookups, unlike an index-only query.
      expect(visits).toBeGreaterThan(0);
      expect(visits).toBeLessThan(liveCount);
      expect(core.getLiveStatistics().times.outputTimes).toBe(
        before.live.times.outputTimes
      );
      expect([core.getHistoryMemory(), core.getLiveMemory()]).toEqual(
        before.memory
      );
      console.info(
        JSON.stringify({
          variant,
          finiteCount,
          liveCount,
          queriesEach: 8,
          comparisons,
          visits,
          outputTimes: 0,
          bytesEach: 128,
        })
      );
      // Stable current ownership does not by itself prove zero transient allocation.
      // The allocator-wrapped host tests cover that separate native contract.
    });
  }
);
