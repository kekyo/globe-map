// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createMeter } from '../src/measurement.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s map-owned mixed time queries',
  (variant) => {
    it.each(['before', 'after'] as const)(
      'defers borrowed storage until a query unwinds after map disposal %s native selection',
      async (phase) => {
        const meter = createMeter(() => 0),
          core = await createCore(variant, meter);
        const engine = createLayerEngine(
          core,
          { isContextLost: () => true } as WebGL2RenderingContext,
          () => {},
          () => {},
          () => {}
        );
        try {
          const query = engine.createRecordTimeQuery();
          const schedule = engine.createRecordTimeSchedule({
            kind: 'list',
            utcTimesMs: [10, 20],
          });
          const finite = engine.createPointHistory([
            { kind: 'delete', id: 1, utcTimeMs: 15 },
          ]);
          const live = engine.createPointLiveHistory(
            {},
            engine.createPointLiveHistoryBudget(100000)
          );
          live.accept({
            receivedUtcTimeMs: 12,
            eventUtcTimeMs: 12,
            points: [],
          });
          const sources = [
            { kind: 'schedule' as const, schedule },
            { kind: 'history' as const, history: finite },
            { kind: 'live-history' as const, history: live },
          ];
          expect(query.adjacentRecordTime(sources, 10, 'next')).toBe(12);
          const original = meter.call;
          let closed = false;
          vi.spyOn(meter, 'call').mockImplementation(
            <T>(name: string, operation: () => T): T => {
              const close = () => {
                closed = true;
                engine.dispose();
                expect(engine.isDisposed()).toBe(true);
                // All four addresses remain backed until the synchronous query releases them.
                expect(core.getTimeScheduleMemory().owners).toBe(1);
                expect(core.getTimeQueryMemory().owners).toBe(1);
                expect(
                  Object.values(core.getHistoryMemory()).some(
                    (value) => value > 0
                  )
                ).toBe(true);
                expect(
                  core.doubles(core.api.gm_live_history_memory(), 6)[2]
                ).toBe(1);
              };
              if (name === 'gm_time_query_adjacent' && phase === 'before')
                close();
              const result = original(name, operation);
              if (name === 'gm_time_query_adjacent' && phase === 'after')
                close();
              return result;
            }
          );
          expect(() => query.adjacentRecordTime(sources, 10, 'next')).toThrow(
            /disposed/i
          );
          expect(closed).toBe(true);
          expect(() => query.adjacentRecordTime([], 0, 'next')).toThrow(
            /disposed/i
          );
          expect(() => engine.createRecordTimeQuery()).toThrow(/disposed/i);
          expect(() =>
            engine.createRecordTimeSchedule({ kind: 'list', utcTimesMs: [0] })
          ).toThrow(/disposed/i);
        } finally {
          vi.restoreAllMocks();
          engine.dispose();
        }
        expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
        expect(Object.values(core.getHistoryMemory())).toEqual(
          Array(6).fill(0)
        );
        expect(
          Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
        ).toEqual(Array(6).fill(0));
        expect(
          Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
        ).toEqual(Array(10).fill(0));
      }
    );

    it('keeps time owners usable when a native live close rejects map disposal, then releases them on retry', async () => {
      const meter = createMeter(() => 0),
        core = await createCore(variant, meter);
      const engine = createLayerEngine(
        core,
        { isContextLost: () => true } as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
      try {
        const query = engine.createRecordTimeQuery();
        const schedule = engine.createRecordTimeSchedule({
          kind: 'range',
          startUtcTimeMs: 0,
          endUtcTimeMs: 20,
          stepMs: 10,
        });
        const live = engine.createPointLiveHistory(
          {},
          engine.createPointLiveHistoryBudget(100000)
        );
        live.accept({ receivedUtcTimeMs: 5, eventUtcTimeMs: 5, points: [] });
        const sources = [
          { kind: 'schedule' as const, schedule },
          { kind: 'live-history' as const, history: live },
        ];
        const call = meter.call;
        let reject = true;
        vi.spyOn(meter, 'call').mockImplementation(
          <T>(name: string, operation: () => T): T => {
            if (name === 'gm_live_history_close' && reject) {
              reject = false;
              return 1 as T;
            }
            return call(name, operation);
          }
        );
        expect(() => engine.dispose()).toThrow(/allocation/);
        expect(engine.isDisposed()).toBe(false);
        expect(query.adjacentRecordTime(sources, 0, 'next')).toBe(5);
        const second = engine.createRecordTimeQuery();
        expect(
          second.adjacentRecordTime([{ kind: 'schedule', schedule }], 0, 'next')
        ).toBe(10);
        engine.dispose();
        expect(() => query.adjacentRecordTime(sources, 0, 'next')).toThrow(
          /disposed/i
        );
        expect(() => second.adjacentRecordTime([], 0, 'next')).toThrow(
          /disposed/i
        );
      } finally {
        vi.restoreAllMocks();
        engine.dispose();
      }
      expect(core.getTimeQueryMemory().totalCurrentBytes).toBe(0);
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
    });
  }
);
