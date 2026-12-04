// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import { createMeter } from '../src/measurement.ts';
import { createRecordTimeFactory } from '../src/record-time-query.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type {
  PointLiveHistory,
  PointLiveHistoryOptions,
} from '../src/point-live-history-types.ts';

type Query = 'summary' | 'range';
const query = (history: PointLiveHistory, kind: Query) =>
  kind === 'summary' ? history.getSummary() : history.generationRange();
const nativeName = (kind: Query) =>
  kind === 'summary'
    ? 'gm_live_history_summary'
    : 'gm_live_history_generation_range';

describe.each(['scalar', 'simd'] as const)(
  '%s public live history summary and generation range',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let context: ReturnType<typeof createPointHeightContext>;
    let live: ReturnType<typeof createPointLiveHistoryFactory>;
    let meter: ReturnType<typeof createMeter>;
    let times: ReturnType<typeof createRecordTimeFactory>;

    beforeEach(async () => {
      meter = createMeter(() => 0);
      core = await createCore(variant, meter);
      context = createPointHeightContext(core, 'sphere');
      live = createPointLiveHistoryFactory(core, context);
      times = createRecordTimeFactory(core, context);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      times.dispose();
      live.dispose();
      context.dispose();
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_times_memory(), 5))
      ).toEqual(Array(5).fill(0));
      expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
    });

    const owner = (options: PointLiveHistoryOptions) =>
      live.createPointLiveHistory(
        { clock: 'event', retentionMs: 1000, ...options },
        live.createPointLiveHistoryBudget(4_000_000)
      );

    const populated = () => {
      const history = owner({});
      for (const time of [10, 20])
        history.accept({
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          points: [],
        });
      return history;
    };

    // Public receipts reproduce the independently verified 6a old-generation
    // cache fixture. Do not warm this owner with getState before its query.
    const oldGeneration = () => {
      const history = owner({ retentionMs: 100 });
      for (const [index, end] of [1000, 150].entries())
        history.accept({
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
      history.setRecording(false);
      history.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 200, points: [] });
      history.resume();
      history.setRecording(false);
      return history;
    };

    it('returns a detached empty summary through the public factory alias', () => {
      const history = live.createPointLiveHistory(
        { clock: 'event', retentionMs: 1000 },
        live.createPointLiveHistoryBudget(100000)
      );
      const summary = history.getSummary();
      expect(summary).toMatchObject({
        clock: 'event',
        generation: 1,
        range: null,
        rangeCount: 0,
        gapCount: 0,
        clockGenerationCount: 0,
        recordCount: 0,
      });
      expect(Object.isFrozen(summary)).toBe(true);
      expect('ranges' in summary).toBe(false);
      expect('gaps' in summary).toBe(false);
      history.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 10, points: [] });
      expect(summary.recordCount).toBe(0);
      expect(summary.range).toBeNull();
      expect(history.getSummary()).toMatchObject({
        range: { startUtcTimeMs: 10, endUtcTimeMs: 10 },
        rangeCount: 2,
        gapCount: 0,
        clockGenerationCount: 1,
        recordCount: 1,
      });
    });

    it('selects a current or older generation and distinguishes an absent range', () => {
      const history = live.createPointLiveHistory(
        { clock: 'event', retentionMs: 1000 },
        live.createPointLiveHistoryBudget(100000)
      );
      expect(history.generationRange()).toBeNull();
      history.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 10, points: [] });
      const first = history.generationRange();
      expect(first).toEqual({ startUtcTimeMs: 10, endUtcTimeMs: 10 });
      expect(Object.isFrozen(first)).toBe(true);
      history.resume();
      history.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 20, points: [] });
      expect(history.generationRange()).toEqual({
        startUtcTimeMs: 20,
        endUtcTimeMs: 20,
      });
      expect(history.generationRange(1)).toEqual(first);
      expect(history.generationRange(999)).toBeNull();
      history.release();
      expect(first).toEqual({ startUtcTimeMs: 10, endUtcTimeMs: 10 });
    });

    it.each(['arrival', 'event'] as const)(
      'matches detached legacy metadata and counts across %s generations and retention',
      (clock) => {
        const actual = owner({ clock, retentionMs: 100 });
        const reference = owner({ clock, retentionMs: 100 });
        const compare = () => {
          // Only the independent reference enumerates ranges and gaps.
          const { ranges, gaps, ...metadata } = reference.getState();
          const summary = actual.getSummary();
          expect(summary).toEqual({
            ...metadata,
            rangeCount: ranges.length,
            gapCount: gaps.length,
            clockGenerationCount: ranges.filter(
              (range) => range.clock === clock
            ).length,
          });
          for (const generation of [1, 2, 3, Number.MAX_SAFE_INTEGER]) {
            const range = ranges.find(
              (range) =>
                range.clock === clock && range.generation === generation
            );
            expect(actual.generationRange(generation)).toEqual(
              range
                ? {
                    startUtcTimeMs: range.startUtcTimeMs,
                    endUtcTimeMs: range.endUtcTimeMs,
                  }
                : null
            );
          }
        };
        compare();
        for (const history of [actual, reference]) {
          history.accept({
            receivedUtcTimeMs: 0,
            eventUtcTimeMs: 10,
            points: [],
          });
          history.markGap('provider lost', 5);
          history.accept({
            receivedUtcTimeMs: 20,
            eventUtcTimeMs: 30,
            points: [],
          });
          history.resume();
          history.accept({
            receivedUtcTimeMs: 40,
            eventUtcTimeMs: 50,
            points: [],
          });
        }
        compare();
        for (const history of [actual, reference])
          history.configureLimits({ retentionMs: 10, maxBytes: 4_000_000 });
        compare();
        for (const history of [actual, reference]) history.reset();
        compare();
      }
    );

    it('adopts old-generation ends exactly like getState while range alone remains non-observing', () => {
      const summary = oldGeneration(),
        legacy = oldGeneration(),
        cold = oldGeneration();
      expect(summary.getSummary().range).toBeNull();
      expect(legacy.getState().range).toBeNull();
      expect(cold.generationRange(1)?.endUtcTimeMs).toBe(150);
      for (const history of [summary, legacy, cold])
        history.accept({
          receivedUtcTimeMs: 3,
          eventUtcTimeMs: 300,
          points: [],
        });
      expect(summary.generationRange(1)?.endUtcTimeMs).toBe(150);
      expect(legacy.generationRange(1)?.endUtcTimeMs).toBe(150);
      expect(cold.generationRange(1)?.endUtcTimeMs).toBe(1000);
      const before = summary.getSummary();
      summary.configureLimits({ retentionMs: 100, maxBytes: 4_000_000 });
      expect(summary.generationRange(1)?.endUtcTimeMs).toBe(1000);
      expect(summary.getSummary().revision).toBe(before.revision);
    });

    it('rejects invalid generations without coercion or adopting a cold end', () => {
      const history = oldGeneration();
      const coerce = vi.fn(() => 1);
      for (const generation of [
        0,
        -0,
        -1,
        1.5,
        NaN,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
        null,
        '1',
        { valueOf: coerce },
      ])
        expect(() => history.generationRange(generation as number)).toThrow(
          RangeError
        );
      expect(coerce).not.toHaveBeenCalled();
      history.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 300, points: [] });
      expect(history.generationRange(1)?.endUtcTimeMs).toBe(1000);
      expect(history.generationRange(Number.MAX_SAFE_INTEGER)).toBeNull();
      expect(history.generationRange(undefined)).toBeNull();
    });

    it.each([-0, 0])(
      'preserves the legacy signed-zero endpoints for %s',
      (zero) => {
        const actual = owner({ clock: 'arrival' }),
          reference = owner({ clock: 'arrival' });
        for (const history of [actual, reference])
          history.accept({
            receivedUtcTimeMs: zero,
            eventUtcTimeMs: zero,
            points: [],
          });
        const expected = reference.getState().range!;
        const range = actual.generationRange()!;
        const summary = actual.getSummary();
        expect(Object.is(range.startUtcTimeMs, expected.startUtcTimeMs)).toBe(
          true
        );
        expect(Object.is(range.endUtcTimeMs, expected.endUtcTimeMs)).toBe(true);
        expect(
          Object.is(summary.range!.startUtcTimeMs, expected.startUtcTimeMs)
        ).toBe(true);
        expect(actual.generationRange(999)).toBeNull();
      }
    );

    it('keeps closed summary detached and rejects generation queries without touching native storage', () => {
      const history = populated();
      const before = history.getSummary(),
        range = history.generationRange();
      history.release();
      for (const name of [
        'gm_live_history_summary',
        'gm_live_history_generation_range',
        'gm_live_history_generation',
      ] as const)
        vi.spyOn(core.api, name).mockImplementation(() => {
          throw new Error('Closed query touched native storage');
        });
      const closed = history.getSummary();
      expect(closed).toMatchObject({
        rangeCount: 0,
        gapCount: 0,
        clockGenerationCount: 0,
        range: null,
      });
      expect(Object.isFrozen(closed)).toBe(true);
      expect('ranges' in closed || 'gaps' in closed).toBe(false);
      expect(() => history.generationRange()).toThrow(/disposed|closed/i);
      expect(range).toEqual({ startUtcTimeMs: 10, endUtcTimeMs: 20 });
      expect(before.range).toEqual(range);
    });

    it.each(['summary', 'range'] as const)(
      'rejects %s during close before its detached snapshot exists',
      (kind) => {
        const history = populated(),
          call = meter.call;
        let attempts = 0;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_live_history_close') {
              attempts++;
              expect(() => query(history, kind)).toThrow(
                /closing|dispos|reentrant/i
              );
            }
            return call(name, operation);
          }
        );
        history.release();
        expect(attempts).toBe(1);
        expect(history.getSummary().rangeCount).toBe(0);
      }
    );

    for (const kind of ['summary', 'range'] as const) {
      for (const phase of ['before', 'after', 'work'] as const) {
        it(`keeps ${kind} detached when memory grows ${phase} its ABI`, () => {
          const history = populated(),
            call = meter.call,
            work = meter.work;
          let growth = 0;
          const grow = () => {
            core.memory.grow(1);
            growth++;
          };
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === nativeName(kind) && phase === 'before') grow();
              const result = call(name, operation);
              if (name === nativeName(kind) && phase === 'after') grow();
              return result;
            }
          );
          vi.spyOn(meter, 'work').mockImplementation((name, count) => {
            if (phase === 'work') grow();
            work(name, count);
          });
          const result = query(history, kind);
          expect(growth).toBe(1);
          expect(result).toMatchObject(
            kind === 'summary'
              ? {
                  range: { startUtcTimeMs: 10, endUtcTimeMs: 20 },
                  rangeCount: 2,
                }
              : { startUtcTimeMs: 10, endUtcTimeMs: 20 }
          );
          vi.restoreAllMocks();
          history.accept({
            receivedUtcTimeMs: 30,
            eventUtcTimeMs: 30,
            points: [],
          });
          query(history, kind);
          history.release();
          expect(result).toMatchObject(
            kind === 'summary'
              ? {
                  range: { startUtcTimeMs: 10, endUtcTimeMs: 20 },
                  rangeCount: 2,
                }
              : { startUtcTimeMs: 10, endUtcTimeMs: 20 }
          );
        });

        it(`releases ${kind} borrowing after a ${phase} exception and permits retry`, () => {
          const history = populated(),
            call = meter.call,
            work = meter.work;
          const failure = new Error(`${kind}-${phase}`);
          let injected = false;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (
                name === nativeName(kind) &&
                phase === 'before' &&
                !injected
              ) {
                injected = true;
                throw failure;
              }
              const result = call(name, operation);
              if (name === nativeName(kind) && phase === 'after' && !injected) {
                injected = true;
                throw failure;
              }
              return result;
            }
          );
          vi.spyOn(meter, 'work').mockImplementation((name, count) => {
            if (phase === 'work' && !injected) {
              injected = true;
              throw failure;
            }
            work(name, count);
          });
          expect(() => query(history, kind)).toThrow(failure);
          expect(injected).toBe(true);
          expect(history.isDisposed()).toBe(false);
          expect(query(history, kind)).toMatchObject(
            kind === 'summary'
              ? { rangeCount: 2 }
              : { startUtcTimeMs: 10, endUtcTimeMs: 20 }
          );
        });

        it(`rejects ${kind} closed ${phase} its ABI while retaining storage until unwind`, () => {
          const history = populated(),
            call = meter.call,
            work = meter.work;
          let injected = false;
          const close = () => {
            injected = true;
            history.release();
            expect(history.isDisposed()).toBe(true);
            expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(
              1
            );
            expect(history.getSummary().rangeCount).toBe(0);
          };
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === nativeName(kind) && phase === 'before' && !injected)
                close();
              const result = call(name, operation);
              if (name === nativeName(kind) && phase === 'after' && !injected)
                close();
              return result;
            }
          );
          vi.spyOn(meter, 'work').mockImplementation((name, count) => {
            if (phase === 'work' && !injected) close();
            work(name, count);
          });
          expect(() => query(history, kind)).toThrow(/disposed|closed/i);
          expect(injected).toBe(true);
          expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
          expect(history.getSummary().rangeCount).toBe(0);
        });
      }

      it.each(['before', 'after', 'work'] as const)(
        `shares ${kind} exclusion with direct, adjacent and mixed queries at %s`,
        (phase) => {
          const history = populated(),
            other = populated();
          const mixed = times.createRecordTimeQuery();
          const call = meter.call,
            work = meter.work;
          let entered = false;
          const reenter = () => {
            entered = true;
            expect(() => history.getSummary()).toThrow(/reentrant/i);
            expect(() => history.generationRange()).toThrow(/reentrant/i);
            expect(() => history.adjacentRecordTime(0, 'next')).toThrow(
              /reentrant/i
            );
            expect(() =>
              mixed.adjacentRecordTime(
                [{ kind: 'live-history', history }],
                0,
                'next'
              )
            ).toThrow(/reentrant/i);
            expect(other.getSummary().rangeCount).toBe(2);
            expect(other.generationRange()).toEqual({
              startUtcTimeMs: 10,
              endUtcTimeMs: 20,
            });
          };
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (name === nativeName(kind) && phase === 'before' && !entered)
                reenter();
              const result = call(name, operation);
              if (name === nativeName(kind) && phase === 'after' && !entered)
                reenter();
              return result;
            }
          );
          vi.spyOn(meter, 'work').mockImplementation((name, count) => {
            if (phase === 'work' && !entered) reenter();
            work(name, count);
          });
          expect(query(history, kind)).not.toBeNull();
          expect(entered).toBe(true);
          expect(
            mixed.adjacentRecordTime(
              [{ kind: 'live-history', history }],
              0,
              'next'
            )
          ).toBe(10);
        }
      );

      it.each(['before', 'after'] as const)(
        `defers the map-owned ${kind} storage across %s native map disposal`,
        (phase) => {
          const engine = createLayerEngine(
            core,
            { isContextLost: () => true } as WebGL2RenderingContext,
            () => {},
            () => {},
            () => {}
          );
          try {
            const history = engine.createPointLiveHistory(
              {},
              engine.createPointLiveHistoryBudget(100000)
            );
            history.accept({
              receivedUtcTimeMs: 5,
              eventUtcTimeMs: 5,
              points: [],
            });
            const call = meter.call;
            let closed = false;
            const close = () => {
              closed = true;
              engine.dispose();
              expect(engine.isDisposed()).toBe(true);
              expect(
                core.doubles(core.api.gm_live_history_memory(), 6)[2]
              ).toBe(1);
            };
            vi.spyOn(meter, 'call').mockImplementation(
              <T>(name: string, operation: () => T): T => {
                if (name === nativeName(kind) && phase === 'before') close();
                const result = call(name, operation);
                if (name === nativeName(kind) && phase === 'after') close();
                return result;
              }
            );
            expect(() => query(history, kind)).toThrow(/disposed|closed/i);
            expect(closed).toBe(true);
            expect(history.getSummary().rangeCount).toBe(0);
            expect(() => history.generationRange()).toThrow(/disposed|closed/i);
            expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(
              0
            );
          } finally {
            vi.restoreAllMocks();
            engine.dispose();
          }
        }
      );
    }

    it.each(['adjacent', 'mixed'] as const)(
      'refuses both new APIs during an existing %s borrow',
      (kind) => {
        const history = populated(),
          mixed = times.createRecordTimeQuery();
        const call = meter.call;
        let entered = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (
              name ===
              (kind === 'adjacent'
                ? 'gm_live_history_adjacent'
                : 'gm_time_query_adjacent')
            ) {
              entered = true;
              expect(() => history.getSummary()).toThrow(/reentrant/i);
              expect(() => history.generationRange()).toThrow(/reentrant/i);
            }
            return call(name, operation);
          }
        );
        expect(
          kind === 'adjacent'
            ? history.adjacentRecordTime(0, 'next')
            : mixed.adjacentRecordTime(
                [{ kind: 'live-history', history }],
                0,
                'next'
              )
        ).toBe(10);
        expect(entered).toBe(true);
        expect(history.getSummary().rangeCount).toBe(2);
      }
    );

    it('rejects closure during default generation lookup before entering the range ABI', () => {
      const history = populated(),
        call = meter.call;
      let ranges = 0;
      vi.spyOn(meter, 'call').mockImplementation(
        <T>(name: string, operation: () => T): T => {
          const result = call(name, operation);
          if (name === 'gm_live_history_generation') history.release();
          if (name === 'gm_live_history_generation_range') ranges++;
          return result;
        }
      );
      expect(() => history.generationRange()).toThrow(/disposed|closed/i);
      expect(ranges).toBe(0);
      expect(history.getSummary().rangeCount).toBe(0);
    });

    it.each(['summary', 'range'] as const)(
      'keeps %s usable when native close is rejected during its borrow',
      (kind) => {
        const history = populated(),
          call = meter.call;
        let entered = false,
          rejected = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_live_history_close' && !rejected) {
              rejected = true;
              return 1 as T;
            }
            if (name === nativeName(kind) && !entered) {
              entered = true;
              expect(() => history.release()).toThrow(/allocation/i);
              expect(history.isDisposed()).toBe(false);
            }
            return call(name, operation);
          }
        );
        expect(query(history, kind)).not.toBeNull();
        expect(rejected).toBe(true);
        history.release();
        expect(history.isDisposed()).toBe(true);
        expect(history.getSummary().rangeCount).toBe(0);
      }
    );

    it.each(['summary', 'range'] as const)(
      'finishes closure and deferred release after a post-close exception inside %s',
      (kind) => {
        const history = populated(),
          call = meter.call;
        const failure = new Error('post-close');
        let entered = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === nativeName(kind) && !entered) {
              entered = true;
              history.release();
            }
            const result = call(name, operation);
            if (name === 'gm_live_history_close') throw failure;
            return result;
          }
        );
        expect(() => query(history, kind)).toThrow(failure);
        expect(history.isDisposed()).toBe(true);
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
        expect(history.getSummary().rangeCount).toBe(0);
      }
    );

    for (const kind of ['summary', 'range'] as const) {
      it.each(['before', 'after', 'work'] as const)(
        `${kind} preserves the documented adoption boundary when instrumentation fails at %s`,
        (phase) => {
          const history = oldGeneration(),
            call = meter.call,
            work = meter.work;
          const failure = new Error('query hook');
          let injected = false;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              if (
                name === nativeName(kind) &&
                phase === 'before' &&
                !injected
              ) {
                injected = true;
                throw failure;
              }
              const result = call(name, operation);
              if (name === nativeName(kind) && phase === 'after' && !injected) {
                injected = true;
                throw failure;
              }
              return result;
            }
          );
          vi.spyOn(meter, 'work').mockImplementation((name, count) => {
            if (phase === 'work' && !injected) {
              injected = true;
              throw failure;
            }
            work(name, count);
          });
          expect(() =>
            kind === 'summary'
              ? history.getSummary()
              : history.generationRange(1)
          ).toThrow(failure);
          expect(injected).toBe(true);
          history.accept({
            receivedUtcTimeMs: 3,
            eventUtcTimeMs: 300,
            points: [],
          });
          expect(history.generationRange(1)?.endUtcTimeMs).toBe(
            kind === 'summary' && phase !== 'before' ? 150 : 1000
          );
        }
      );

      it(`rejects a null native ${kind} result and remains reusable`, () => {
        const history = populated(),
          call = meter.call;
        let refused = false;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === nativeName(kind) && !refused) {
              refused = true;
              return 0 as T;
            }
            return call(name, operation);
          }
        );
        expect(() => query(history, kind)).toThrow(/query failed/i);
        expect(query(history, kind)).not.toBeNull();
        expect(history.isDisposed()).toBe(false);
      });

      it(`finishes every deferred ${kind} release when factory disposal interrupts its work`, () => {
        const history = populated(),
          other = populated();
        const work = meter.work;
        let closed = false;
        vi.spyOn(meter, 'work').mockImplementation((name, count) => {
          if (!closed) {
            closed = true;
            live.dispose();
            expect(history.isDisposed()).toBe(true);
            expect(other.isDisposed()).toBe(true);
            expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(
              1
            );
          }
          work(name, count);
        });
        expect(() => query(history, kind)).toThrow(/disposed|closed/i);
        expect(closed).toBe(true);
        expect(core.doubles(core.api.gm_live_history_memory(), 6)[2]).toBe(0);
        expect(history.getSummary().rangeCount).toBe(0);
        expect(other.getSummary().rangeCount).toBe(0);
      });
    }

    it('returns fixed bytes without enumerating ranges, gaps or times, and keeps measurement non-interfering', () => {
      const actual = owner({ retentionMs: 100000 }),
        reference = owner({ retentionMs: 100000 });
      for (const history of [actual, reference]) {
        for (let generation = 1; generation <= 16; generation++) {
          if (generation > 1) history.resume();
          history.accept({
            receivedUtcTimeMs: generation * 10,
            eventUtcTimeMs: generation * 20,
            points: [],
          });
          history.markGap('x'.repeat(4096), generation * 10 + 1);
        }
      }
      const { ranges, gaps, ...metadata } = reference.getState();
      reference.release();
      const expected = {
        ...metadata,
        rangeCount: ranges.length,
        gapCount: gaps.length,
        clockGenerationCount: ranges.filter((range) => range.clock === 'event')
          .length,
      };
      expect(expected.rangeCount).toBe(32);
      expect(expected.gapCount).toBeGreaterThanOrEqual(32);
      for (const name of [
        'gm_live_history_info',
        'gm_live_history_ranges',
        'gm_live_history_gaps',
        'gm_live_history_times',
      ] as const)
        vi.spyOn(core.api, name).mockImplementation(() => {
          throw new Error(`Explicit output forbidden: ${name}`);
        });
      const operation = () => ({
        summary: actual.getSummary(),
        range: actual.generationRange(),
        absent: actual.generationRange(999),
      });
      core.setLiveObservation(true);
      core.resetAllocationPeaks();
      const before = core.getAllocationStatistics(),
        workBefore = core.getLiveStatistics();
      meter.enabled = true;
      const on = meter.measureInput(operation);
      const after = core.getAllocationStatistics(),
        workAfter = core.getLiveStatistics();
      expect(on.value.summary).toEqual(expected);
      expect(on.value.absent).toBeNull();
      expect(on.measurement?.work).toEqual({
        liveHistorySummaryOutputBytes: 216,
        liveHistoryGenerationRangeOutputBytes: 48,
      });
      expect(after).toEqual(before);
      expect(workAfter.times.outputTimes).toBe(workBefore.times.outputTimes);
      expect(workAfter.history.materializedSnapshotRows).toBe(
        workBefore.history.materializedSnapshotRows
      );
      expect(workAfter.times.queryVisits).toBeGreaterThan(
        workBefore.times.queryVisits
      );
      core.setLiveObservation(false);
      meter.enabled = false;
      const disabled = core.getLiveStatistics();
      const off = meter.measureInput(operation);
      expect(off.value).toEqual(on.value);
      expect(off.measurement).toBeUndefined();
      expect(core.getLiveStatistics()).toEqual(disabled);
      live.dispose();
      expect(core.getAllocationStatistics().currentBytes).toBe(0);
      console.info(
        'LIVE_HISTORY_SUMMARY_MEASUREMENT',
        JSON.stringify({
          variant,
          generations: 16,
          ranges: expected.rangeCount,
          gaps: expected.gapCount,
          reasonBytes: 4096,
          work: on.measurement?.work,
          before,
          after,
          released: core.getAllocationStatistics(),
          queryVisits:
            workAfter.times.queryVisits - workBefore.times.queryVisits,
          outputTimes:
            workAfter.times.outputTimes - workBefore.times.outputTimes,
        })
      );
    });
  }
);
