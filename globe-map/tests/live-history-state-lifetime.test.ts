// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createLayerEngine } from '../src/layer-engine.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s explicit live state lifetime',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let meter: ReturnType<typeof createMeter>;
    let engine: ReturnType<typeof createLayerEngine>;
    beforeEach(async () => {
      meter = createMeter(() => 0);
      core = await createCore(variant, meter);
      engine = createLayerEngine(
        core,
        { isContextLost: () => true } as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
      engine.dispose();
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
    });
    const populated = () => {
      const history = engine.createPointLiveHistory(
        { clock: 'arrival' },
        engine.createPointLiveHistoryBudget(100000)
      );
      history.accept({ receivedUtcTimeMs: 10, eventUtcTimeMs: 10, points: [] });
      history.markGap('a retained reason 日本語', 11);
      history.accept({ receivedUtcTimeMs: 20, eventUtcTimeMs: 20, points: [] });
      return history;
    };
    it('defers destruction through the entire explicit state read when its history closes after ranges', () => {
      const history = populated(),
        invoke = meter.call;
      let destroyed = 0;
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'gm_live_history_destroy') destroyed++;
        const result = invoke(name, operation);
        if (name === 'gm_live_history_ranges') {
          history.release();
          // Stop before the next native call if storage was already freed.
          expect(destroyed).toBe(0);
        }
        return result;
      });
      expect(() => history.getState()).toThrow('disposed');
      expect(destroyed).toBe(1);
      expect(history.getState()).toMatchObject({ ranges: [], gaps: [] });
    });
    it.each([
      'gm_live_history_info',
      'gm_live_history_ranges',
      'gm_live_history_gaps',
    ] as const)(
      'rejects history closure after %s and releases storage once',
      (boundary) => {
        const history = populated(),
          invoke = meter.call;
        let fired = false,
          destroyed = 0;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'gm_live_history_destroy') destroyed++;
          const result = invoke(name, operation);
          if (name === boundary && !fired) {
            fired = true;
            history.release();
            expect(destroyed).toBe(0);
          }
          return result;
        });
        expect(() => history.getState()).toThrow('disposed');
        expect(fired).toBe(true);
        expect(destroyed).toBe(1);
        expect(history.getState()).toMatchObject({
          range: null,
          ranges: [],
          gaps: [],
        });
      }
    );

    it.each(['before-info', 'after-gaps', 'work'] as const)(
      'rejects map closure at %s while protecting native storage',
      (phase) => {
        const history = populated(),
          invoke = meter.call,
          work = meter.work;
        let fired = false,
          destroyed = 0;
        const close = () => {
          fired = true;
          engine.dispose();
          expect(destroyed).toBe(0);
        };
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'gm_live_history_destroy') destroyed++;
          if (
            phase === 'before-info' &&
            name === 'gm_live_history_info' &&
            !fired
          )
            close();
          const result = invoke(name, operation);
          if (
            phase === 'after-gaps' &&
            name === 'gm_live_history_gaps' &&
            !fired
          )
            close();
          return result;
        });
        if (phase === 'work')
          vi.spyOn(meter, 'work').mockImplementation((name, amount) => {
            if (name === 'liveHistoryRangeOutputRows' && !fired) close();
            return work(name, amount);
          });
        expect(() => history.getState()).toThrow('disposed');
        expect(fired).toBe(true);
        expect(destroyed).toBe(1);
      }
    );

    it('detaches values and reasons before work and reads fresh views after native memory growth', () => {
      const history = populated(),
        expected = history.getState();
      for (const boundary of [
        'gm_live_history_info',
        'gm_live_history_ranges',
        'gm_live_history_gaps',
        'liveHistoryRangeOutputRows',
        'liveHistoryGapOutputBytes',
      ]) {
        const invoke = meter.call,
          work = meter.work;
        let grew = false;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          const result = invoke(name, operation);
          if (name === boundary && !grew) {
            grew = true;
            core.memory.grow(1);
          }
          return result;
        });
        vi.spyOn(meter, 'work').mockImplementation((name, amount) => {
          if (name === boundary && !grew) {
            grew = true;
            core.memory.grow(1);
          }
          return work(name, amount);
        });
        expect(history.getState()).toEqual(expected);
        expect(grew).toBe(true);
        vi.restoreAllMocks();
      }
      expect(expected.gaps[0].reason).toBe('a retained reason 日本語');
    });

    it.each([
      'gm_live_history_info',
      'gm_live_history_ranges',
      'gm_live_history_gaps',
      'work',
    ] as const)(
      'releases the borrow after %s throws and permits retry',
      (boundary) => {
        const history = populated(),
          expected = history.getState(),
          failure = new Error(boundary);
        const invoke = meter.call,
          work = meter.work;
        if (boundary === 'work')
          vi.spyOn(meter, 'work').mockImplementation((name, amount) => {
            if (name === 'liveHistoryGapOutputBytes') throw failure;
            return work(name, amount);
          });
        else
          vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
            const result = invoke(name, operation);
            if (name === boundary) throw failure;
            return result;
          });
        expect(() => history.getState()).toThrow(failure);
        vi.restoreAllMocks();
        expect(history.getState()).toEqual(expected);
      }
    );

    it.each(['before', 'after'] as const)(
      'preserves the read failure when deferred destroy throws %s native release',
      (phase) => {
        const history = populated(),
          failure = new Error('primary-read'),
          secondary = new Error('secondary-destroy'),
          invoke = meter.call;
        let destroyed = 0;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'gm_live_history_destroy') {
            destroyed++;
            if (phase === 'before') throw secondary;
            invoke(name, operation);
            throw secondary;
          }
          const result = invoke(name, operation);
          if (name === 'gm_live_history_ranges') {
            history.release();
            throw failure;
          }
          return result;
        });
        expect(() => history.getState()).toThrow(failure);
        expect(destroyed).toBe(1);
        engine.dispose();
        expect(
          Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
        ).toEqual(Array(6).fill(0));
      }
    );

    it('shares exclusion with summary, range, adjacent and mixed queries through the last work hook', () => {
      const history = populated(),
        other = populated(),
        query = engine.createRecordTimeQuery(),
        work = meter.work;
      let checked = false;
      vi.spyOn(meter, 'work').mockImplementation((name, amount) => {
        if (name === 'liveHistoryGapOutputBytes' && !checked) {
          checked = true;
          expect(() => history.getState()).toThrow('Reentrant');
          expect(() => history.getSummary()).toThrow('Reentrant');
          expect(() => history.generationRange()).toThrow('Reentrant');
          expect(() => history.adjacentRecordTime(10, 'next')).toThrow(
            'Reentrant'
          );
          expect(() =>
            query.latestTime([{ kind: 'live-history', history }])
          ).toThrow('Reentrant');
          expect(other.getSummary().latestUtcTimeMs).toBe(20);
        }
        return work(name, amount);
      });
      expect(history.getState().latestUtcTimeMs).toBe(20);
      expect(checked).toBe(true);
      query.release();
    });

    it('rejects in-progress closure but preserves the cached detached closed state', () => {
      const history = populated(),
        invoke = meter.call;
      let checked = false;
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'gm_live_history_close') {
          checked = true;
          expect(() => history.getState()).toThrow('closing');
        }
        return invoke(name, operation);
      });
      history.release();
      expect(checked).toBe(true);
      const closed = history.getState();
      expect(history.getState()).toBe(closed);
      expect(closed).toMatchObject({ ranges: [], gaps: [] });
    });
  }
);
