// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createHeightGridFactory,
  createTimelineMarksCalculation,
  type HeightGridFactory,
  type TimelineMarkInterval,
  type TimelineMarksCalculation,
} from '../src/index.ts';
import { createObservedTimelineMarksCalculation } from '../src/benchmark.ts';
import {
  legacyMarkCandidates,
  legacyMarkPlan,
  legacyTimelineMarks,
  type TimelineMarkOptions,
} from './time-marks-legacy-fixture.ts';

const units = ['second', 'minute', 'hour', 'day', 'month', 'year'] as const;
const day = 86400000;
const intervals: readonly TimelineMarkInterval[] = [
  ...[1, 5, 10, 15, 30].map((count) => ({
    unit: 'second' as const,
    count,
    approximateMs: count * 1000,
  })),
  ...[1, 5, 10, 15, 30].map((count) => ({
    unit: 'minute' as const,
    count,
    approximateMs: count * 60000,
  })),
  ...[1, 3, 6, 12].map((count) => ({
    unit: 'hour' as const,
    count,
    approximateMs: count * 3600000,
  })),
  ...[1, 2, 7, 14].map((count) => ({
    unit: 'day' as const,
    count,
    approximateMs: count * day,
  })),
  ...[1, 3, 6].map((count) => ({
    unit: 'month' as const,
    count,
    approximateMs: count * 30 * day,
  })),
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 10000, 100000].map((count) => ({
    unit: 'year' as const,
    count,
    approximateMs: count * 365.25 * day,
  })),
];

// Compare the host/native path to the independently frozen full implementation,
// including exact double values after the legacy application path was removed.
const compare = (
  calculation: TimelineMarksCalculation,
  options: TimelineMarkOptions,
  nows: readonly number[]
) => {
  const { range, width, nowLabel } = options;
  const start = range.startUtcTimeMs,
    end = range.endUtcTimeMs;
  const plan = calculation.plan(start, end, width);
  const [enabled, unit, count, approximateMs, shiftStep] = legacyMarkPlan(
    start,
    end,
    width
  );
  expect(plan).toEqual({
    interval: enabled ? { unit: units[unit], count, approximateMs } : null,
    shiftStep,
  });
  const candidates = legacyMarkCandidates(options);
  expect(calculation.prepare(start, end, width, candidates, nowLabel)).toEqual(
    plan
  );
  const layouts = nows.map((now) => {
    const expected = legacyTimelineMarks({ ...options, now });
    const result = calculation.layout(now);
    expect(result).toEqual(expected);
    return result;
  });
  return { plan, candidates, layouts };
};

describe.each(['scalar', 'simd'] as const)(
  '%s host calendar and native marks',
  (wasm) => {
    let factory: HeightGridFactory;
    let previousZone: string | undefined;
    beforeEach(async () => {
      previousZone = process.env.TZ;
      factory = await createHeightGridFactory({ wasm });
    });
    afterEach(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
      factory.release();
    });

    it('matches 240 independent calendar cases through native planning, preparation and repeated layout', () => {
      const calculation = createTimelineMarksCalculation(factory);
      let cases = 0,
        layouts = 0;
      for (const tz of ['UTC', 'America/New_York', 'Asia/Kathmandu']) {
        process.env.TZ = tz;
        for (const zone of ['UTC', 'local'] as const)
          for (const [start, end] of [
            [
              Date.parse('2026-11-01T04:00:00Z'),
              Date.parse('2026-11-01T09:00:00Z'),
            ],
            [
              Date.parse('2026-03-07T05:00:00Z'),
              Date.parse('2026-03-11T04:00:00Z'),
            ],
            [
              Date.parse('2028-01-01T00:00:00Z'),
              Date.parse('2028-04-01T00:00:00Z'),
            ],
            [0, 2000000],
            [0.1, 2000000],
            [-8.64e15, 8.64e15],
            [-0, 0],
            [-1.75, 1.75],
          ])
            for (const width of [1, 320, 1200, 4096, Number.MAX_VALUE]) {
              const now =
                start === 0 || start === 0.1 ? 5000 : start + (end - start) / 2;
              const options = {
                range: { startUtcTimeMs: start, endUtcTimeMs: end },
                width,
                now,
                zone,
                nowLabel: '(現在)😀',
              };
              compare(calculation, options, [now, NaN, start, end]);
              cases++;
              layouts += 4;
            }
      }
      expect(cases).toBe(240);
      expect(layouts).toBe(960);
      console.info(
        JSON.stringify({
          wasm,
          scenario: 'calendar',
          cases,
          layouts,
          exact: true,
        })
      );
    });

    it('accepts every native interval in both UTC and local calendar generation', () => {
      process.env.TZ = 'America/New_York';
      const calculation = createTimelineMarksCalculation(factory);
      let cases = 0;
      for (const interval of intervals)
        for (const zone of ['UTC', 'local'] as const) {
          const end = interval.approximateMs;
          const result = compare(
            calculation,
            {
              range: { startUtcTimeMs: 0, endUtcTimeMs: end },
              width: 105,
              now: 0,
              zone,
              nowLabel: 'now',
            },
            [NaN, 0, end / 2, end]
          );
          expect(result.plan.interval).toEqual(interval);
          expect(result.candidates.length).toBeGreaterThan(0);
          expect(result.candidates.length).toBeLessThanOrEqual(1000);
          cases++;
        }
      expect(intervals).toHaveLength(33);
      expect(cases).toBe(66);
      console.info(
        JSON.stringify({
          wasm,
          scenario: 'intervals',
          intervals: intervals.length,
          cases,
          layouts: cases * 4,
          exact: true,
        })
      );
    });

    it('retains second labels, year transitions and leap days', () => {
      process.env.TZ = 'UTC';
      const calculation = createTimelineMarksCalculation(factory);
      const seconds = compare(
        calculation,
        {
          range: { startUtcTimeMs: 0, endUtcTimeMs: 2100 },
          width: Number.MAX_VALUE,
          now: NaN,
          zone: 'UTC',
          nowLabel: 'now',
        },
        [NaN, 1000]
      );
      expect(seconds.candidates).toEqual([
        { value: 0, label: '1/1 00:00:00' },
        { value: 1000, label: '00:00:01' },
        { value: 2000, label: '00:00:02' },
      ]);
      const start = Date.parse('2026-12-31T23:59:58Z'),
        end = Date.parse('2027-01-01T00:00:02Z');
      const midnight = compare(
        calculation,
        {
          range: { startUtcTimeMs: start, endUtcTimeMs: end },
          width: Number.MAX_VALUE,
          now: NaN,
          zone: 'UTC',
          nowLabel: 'now',
        },
        [NaN, start, end]
      );
      expect(midnight.candidates.map((c) => c.label)).toEqual([
        '12/31 23:59:58',
        '23:59:59',
        '2027/1/1 00:00:00',
        '00:00:01',
        '00:00:02',
      ]);
      const leap = compare(
        calculation,
        {
          range: {
            startUtcTimeMs: Date.parse('2028-02-28T00:00:00Z'),
            endUtcTimeMs: Date.parse('2028-03-02T00:00:00Z'),
          },
          width: 1200,
          now: NaN,
          zone: 'UTC',
          nowLabel: 'now',
        },
        [NaN]
      );
      expect(leap.candidates.map((c) => c.label)).toEqual([
        '2/28',
        '2/29',
        '3/1',
        '3/2',
      ]);
      expect(
        leap.candidates.map((c) => new Date(c.value).toISOString())
      ).toEqual([
        '2028-02-28T00:00:00.000Z',
        '2028-02-29T00:00:00.000Z',
        '2028-03-01T00:00:00.000Z',
        '2028-03-02T00:00:00.000Z',
      ]);
    });

    it('distinguishes repeated local hours and advances calendar days across a short DST day', () => {
      process.env.TZ = 'America/New_York';
      const calculation = createTimelineMarksCalculation(factory);
      const start = Date.parse('2026-11-01T04:00:00Z'),
        end = Date.parse('2026-11-01T09:00:00Z');
      const repeated = compare(
        calculation,
        {
          range: { startUtcTimeMs: start, endUtcTimeMs: end },
          width: 525,
          now: NaN,
          zone: 'local',
          nowLabel: 'now',
        },
        [NaN, start + 3600000, start + 7200000]
      );
      expect(repeated.plan.interval).toEqual({
        unit: 'hour',
        count: 1,
        approximateMs: 3600000,
      });
      expect(repeated.candidates.map((c) => c.label)).toEqual([
        '11/1 00:00',
        '01:00 UTC-04:00',
        '01:00 UTC-05:00',
        '02:00',
        '03:00',
        '04:00',
      ]);
      const spring = compare(
        calculation,
        {
          range: {
            startUtcTimeMs: Date.parse('2026-03-07T05:00:00Z'),
            endUtcTimeMs: Date.parse('2026-03-11T04:00:00Z'),
          },
          width: 1200,
          now: NaN,
          zone: 'local',
          nowLabel: 'now',
        },
        [NaN]
      );
      expect(spring.candidates.map((c) => c.label)).toEqual([
        '3/7',
        '3/8',
        '3/9',
        '3/10',
        '3/11',
      ]);
      expect(
        spring.candidates
          .slice(1)
          .map((c, i) => c.value - spring.candidates[i].value)
      ).toEqual([day, day - 3600000, day, day]);
    });

    it('preserves raw-start fallback and Date endpoints without rounding fractional ranges', () => {
      process.env.TZ = 'UTC';
      const calculation = createTimelineMarksCalculation(factory);
      for (const [start, end] of [
        [-8.64e15, 8.64e15],
        [-8.64e15, -8.64e15],
        [8.64e15, 8.64e15],
        [-1.75, -0.25],
        [0.1, 0.10000000000000002],
        [0, Number.MIN_VALUE],
      ]) {
        const range = Object.freeze({
          startUtcTimeMs: start,
          endUtcTimeMs: end,
        });
        const result = compare(
          calculation,
          { range, width: 4096, now: NaN, zone: 'UTC', nowLabel: 'now' },
          [NaN, start, end]
        );
        expect(result.candidates).toHaveLength(1);
        expect(Object.is(result.candidates[0].value, start)).toBe(true);
        expect(range).toEqual({ startUtcTimeMs: start, endUtcTimeMs: end });
      }
    });

    it('limits calendar iterations including skipped fractional starts and preserves duplicate now', () => {
      process.env.TZ = 'UTC';
      const calculation = createTimelineMarksCalculation(factory);
      for (const start of [0, 0.1]) {
        const result = compare(
          calculation,
          {
            range: { startUtcTimeMs: start, endUtcTimeMs: 2000000 },
            width: Number.MAX_VALUE,
            now: 5000,
            zone: 'UTC',
            nowLabel: 'now',
          },
          [5000]
        );
        expect(result.candidates).toHaveLength(start === 0 ? 1000 : 999);
        expect(result.candidates[0].value).toBe(start === 0 ? 0 : 1000);
        expect(result.candidates.at(-1)?.value).toBe(999000);
        expect(result.layouts[0]).toHaveLength(start === 0 ? 1001 : 1000);
        expect(
          result.layouts[0]
            .filter((mark) => mark.value === 5000)
            .map((mark) => mark.label)
        ).toEqual(['00:00:05', 'now']);
      }
    });

    it('returns no calendar candidates for a disabled native interval', () => {
      const calculation = createTimelineMarksCalculation(factory);
      for (const width of [0, -1, NaN, Infinity, -Infinity]) {
        const result = compare(
          calculation,
          {
            range: { startUtcTimeMs: -0.5, endUtcTimeMs: 12345.5 },
            width,
            now: 0,
            zone: 'UTC',
            nowLabel: 'now',
          },
          [0, NaN, Infinity]
        );
        expect(result.plan).toEqual({ interval: null, shiftStep: 123 });
        expect(result.candidates).toEqual([]);
        expect(result.layouts).toEqual([[], [], []]);
      }
    });

    it('reuses prepared calendar text across recording modes without input transfers or repeated allocations', () => {
      process.env.TZ = 'UTC';
      const observed = createObservedTimelineMarksCalculation(factory),
        calculation = observed.calculation;
      const options: TimelineMarkOptions = {
        range: { startUtcTimeMs: 0, endUtcTimeMs: 60000 },
        width: 320,
        now: 0,
        zone: 'UTC',
        nowLabel: '(現在)😀',
      };
      const candidates = legacyMarkCandidates(options);
      expect(candidates.map((c) => c.label)).toEqual([
        '1/1 00:00:00',
        '00:00:30',
        '00:01:00',
      ]);
      observed.setRecording(true);
      const preparation = observed.measureInput(() =>
        calculation.prepare(0, 60000, 320, candidates, options.nowLabel)
      );
      expect(preparation.measurement?.work).toEqual({
        'timelineMarks.candidateInputBytes': 72,
        'timelineMarks.textInputBytes': 68,
        'timelineMarks.outputBytes': 40,
      });
      expect(observed.resources().currentBytes).toBe(312);
      let rows = 0;
      const repeated = observed.measureInput(() => {
        for (let now = 0; now < 200; now++) {
          const result = calculation.layout(now);
          expect(result).toEqual(legacyTimelineMarks({ ...options, now }));
          rows += result.length;
        }
      });
      expect(repeated.measurement?.operations.gm_time_marks_layout.calls).toBe(
        200
      );
      expect(repeated.measurement?.operations.malloc).toBeUndefined();
      expect(repeated.measurement?.operations.free).toBeUndefined();
      expect(repeated.measurement?.work).toEqual({
        'timelineMarks.outputBytes': rows * 32,
      });
      expect(rows * 32).toBe(19200);
      observed.setRecording(false);
      const silent = observed.measureInput(() => {
        for (let now = 0; now < 200; now++)
          expect(calculation.layout(now)).toEqual(
            legacyTimelineMarks({ ...options, now })
          );
      });
      expect(silent.measurement).toBeUndefined();
      expect(observed.resources().currentBytes).toBe(312);
      calculation.release();
      expect(observed.resources().currentBytes).toBe(0);
      console.info(
        JSON.stringify({
          wasm,
          scenario: 'reuse',
          layoutCalls: 400,
          recordedLayoutCalls: 200,
          inputBytes: 0,
          repeatedAllocations: 0,
          outputBytes: rows * 32,
          ownedBytes: 312,
          disposedBytes: 0,
        })
      );
    });
  }
);
