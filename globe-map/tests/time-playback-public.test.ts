// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHeightGridFactory,
  createHeightGridScope,
  createTimelineCalculation,
} from '../src/index.ts';
import { attachHeightGridFactory } from '../src/height-grid-factory.ts';
import { createObservedTimelineCalculation } from '../src/benchmark.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import {
  legacyPlaybackAdvance,
  legacyPlaybackStart,
} from './time-playback-legacy-fixture.ts';

describe.each(['scalar', 'simd'] as const)(
  '%s shared playback calculation',
  (wasm) => {
    let root: HeightGridFactory;
    const scopes: HeightGridFactory[] = [];
    beforeEach(async () => {
      root = await createHeightGridFactory({ wasm });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      for (const scope of scopes.splice(0)) scope.release();
      root.release();
    });

    it('shares the root heap with independent scopes and calculation storage', () => {
      const instantiate = vi.spyOn(WebAssembly, 'instantiate');
      const scope = createHeightGridScope(root);
      scopes.push(scope);
      const first = attachHeightGridFactory(root, wasm, undefined);
      const second = attachHeightGridFactory(scope, wasm, undefined);
      scopes.push(first.factory, second.factory);
      expect(first.core.memory).toBe(second.core.memory);
      const calculation = createTimelineCalculation(root);
      const saved = calculation.start(-10, 20, 15);
      expect(saved).toEqual({ utcTimeMs: 15, playing: true });
      expect(Object.isFrozen(saved)).toBe(true);
      scope.release();
      second.dispose();
      expect(calculation.advance(15, 100, 103, 2, 20)).toEqual({
        utcTimeMs: 20,
        playing: false,
      });
      expect(saved).toEqual({ utcTimeMs: 15, playing: true });
      expect(instantiate).not.toHaveBeenCalled();
    });

    it('preserves root and sibling ownership across disposal and new scopes', () => {
      const a = createHeightGridScope(root),
        b = createHeightGridScope(root);
      scopes.push(a, b);
      const rootCalc = createTimelineCalculation(root);
      const aCalc = createTimelineCalculation(a),
        bCalc = createTimelineCalculation(b);
      a.release();
      expect(() => aCalc.start(0, 100, null)).toThrow(/disposed/);
      expect(rootCalc.start(0, 100, null).utcTimeMs).toBe(0);
      root.release();
      expect(() => rootCalc.advance(0, 0, 1, 1, 100)).toThrow(/disposed/);
      expect(() => createHeightGridScope(b)).toThrow(/closed/);
      expect(() => createTimelineCalculation(b)).toThrow(/closed/);
      expect(bCalc.advance(0, 0, 1, 1, 100).utcTimeMs).toBe(1);
      b.release();
      expect(() => bCalc.start(0, 100, null)).toThrow(/disposed/);
      rootCalc.release();
      aCalc.release();
      bCalc.release();
    });

    it('rejects forged or disposed factories without consulting public getters', () => {
      let reads = 0;
      const fake = {
        get variant() {
          reads++;
          return wasm;
        },
      } as HeightGridFactory;
      expect(() => createHeightGridScope(fake)).toThrow(RangeError);
      expect(() => createTimelineCalculation(fake)).toThrow(RangeError);
      expect(() => createObservedTimelineCalculation(fake)).toThrow(RangeError);
      expect(() => createHeightGridScope({ ...root })).toThrow(RangeError);
      expect(reads).toBe(0);
      root.release();
      expect(() => createHeightGridScope(root)).toThrow(/disposed/);
      expect(() => createTimelineCalculation(root)).toThrow(/disposed/);
    });

    it('preserves start selection, signed zeros, end clamps and legacy elapsed arithmetic', () => {
      const calculation = createTimelineCalculation(root);
      const utc = [
        -8.64e15, -4503599627370496, -20, -1, -0, 0, 1, 20, 4503599627370496,
        8.64e15,
      ];
      let cases = 0;
      for (const start of utc)
        for (const end of utc) {
          if (end < start) continue;
          for (const current of [undefined, ...utc]) {
            const [time, playing] = legacyPlaybackStart(start, end, current);
            expect(calculation.start(start, end, current ?? null)).toEqual({
              utcTimeMs: time,
              playing: !!playing,
            });
            cases++;
          }
        }
      for (const anchor of utc)
        for (const end of utc)
          for (const elapsed of [
            -Infinity,
            -1,
            -0,
            0,
            Number.MIN_VALUE,
            0.9999999999999999,
            1,
            1.5,
            Number.MAX_VALUE,
            Infinity,
          ])
            for (const speed of [Number.MIN_VALUE, 0.1, 1 / 3, 1, 1e6]) {
              const [time, playing] = legacyPlaybackAdvance(
                anchor,
                0,
                elapsed,
                speed,
                end
              );
              expect(
                calculation.advance(anchor, 0, elapsed, speed, end)
              ).toEqual({ utcTimeMs: time, playing: !!playing });
              cases++;
            }
      expect(calculation.advance(-1, 0, 3, 1 / 3, 1)).toEqual({
        utcTimeMs: 0,
        playing: true,
      });
      console.info(
        JSON.stringify({ wasm, cases: cases + 1, legacyBitExact: true })
      );
    });

    it('rejects invalid numbers and non-number coercion without poisoning later calls', () => {
      const calculation = createTimelineCalculation(root);
      const bad = [
        NaN,
        Infinity,
        -Infinity,
        0.5,
        8640000000000001,
        -8640000000000001,
      ];
      for (const value of bad) {
        expect(() => calculation.start(value, 100, null)).toThrow(RangeError);
        expect(() => calculation.start(0, value, null)).toThrow(RangeError);
        expect(() => calculation.start(0, 100, value)).toThrow(RangeError);
        expect(() => calculation.advance(value, 0, 1, 1, 100)).toThrow(
          RangeError
        );
        expect(() => calculation.advance(0, 0, 1, 1, value)).toThrow(
          RangeError
        );
      }
      for (const speed of [0, -1, 1000001, NaN, Infinity])
        expect(() => calculation.advance(0, 0, 1, speed, 100)).toThrow(
          RangeError
        );
      for (const [clock, now] of [
        [NaN, 0],
        [0, NaN],
        [Infinity, Infinity],
        [-Infinity, -Infinity],
      ])
        expect(() => calculation.advance(0, clock, now, 1, 100)).toThrow(
          RangeError
        );
      let conversions = 0;
      for (const value of [
        undefined,
        null,
        '1',
        true,
        1n,
        Symbol(),
        {
          valueOf: () => {
            conversions++;
            return 1;
          },
        },
      ]) {
        expect(() => calculation.start(value as number, 100, null)).toThrow(
          RangeError
        );
        expect(() =>
          calculation.advance(0, value as number, 1, 1, 100)
        ).toThrow(RangeError);
      }
      expect(conversions).toBe(0);
      expect(() => calculation.start(100, 0, null)).toThrow(RangeError);
      expect(calculation.start(0, 0, null)).toEqual({
        utcTimeMs: 0,
        playing: false,
      });
      expect(calculation.advance(1, Infinity, 0, 1, 100).utcTimeMs).toBe(1);
    });

    it('recreates memory views after growth and retains independent old results', () => {
      const inspection = attachHeightGridFactory(root, wasm, undefined);
      scopes.push(inspection.factory);
      const calculation = createTimelineCalculation(root);
      const old = calculation.start(-0, 10, null);
      inspection.core.memory.grow(1);
      expect(calculation.advance(-1, 0, 3, 1 / 3, 1)).toEqual({
        utcTimeMs: 0,
        playing: true,
      });
      expect(Object.is(old.utcTimeMs, -0)).toBe(true);
    });

    it('measures the same calculation independently and reports scratch apart from heap capacity', () => {
      const observed = createObservedTimelineCalculation(root);
      const ordinary = createTimelineCalculation(root);
      const capacity = observed.resources().wasmCapacityBytes;
      expect(observed.resources()).toEqual({
        currentBytes: 16,
        peakBytes: 16,
        wasmCapacityBytes: capacity,
      });
      expect(
        observed.measureInput(() => observed.calculation.start(0, 100, null))
      ).toEqual({
        value: ordinary.start(0, 100, null),
        measurement: undefined,
      });
      observed.setRecording(true);
      const result = observed.measureInput(() => {
        for (let i = 0; i < 100; i++) {
          observed.calculation.start(0, 100, null);
          expect(observed.calculation.advance(0, 0, i, 1, 100)).toEqual(
            ordinary.advance(0, 0, i, 1, 100)
          );
        }
        return 42;
      });
      expect(result.value).toBe(42);
      expect(result.measurement?.operations).toMatchObject({
        gm_time_playback_start: { calls: 100 },
        gm_time_playback_advance: { calls: 100 },
      });
      expect(result.measurement?.operations.malloc).toBeUndefined();
      expect(result.measurement?.work).toEqual({
        'timelinePlayback.outputBytes': 3200,
      });
      expect(observed.resources()).toEqual({
        currentBytes: 16,
        peakBytes: 16,
        wasmCapacityBytes: capacity,
      });
      observed.setRecording(false);
      expect(
        observed.measureInput(() =>
          observed.calculation.advance(0, 0, 1, 1, 100)
        ).measurement
      ).toBeUndefined();
      const disposed = observed.measureInput(() =>
        observed.calculation.release()
      );
      expect(disposed.measurement).toBeUndefined();
      expect(observed.resources()).toEqual({
        currentBytes: 0,
        peakBytes: 16,
        wasmCapacityBytes: capacity,
      });
      ordinary.release();
    });
  }
);
