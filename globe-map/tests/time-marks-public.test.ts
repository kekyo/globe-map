// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHeightGridFactory,
  createHeightGridScope,
  createTimelineMarksCalculation,
  type HeightGridFactory,
  type TimelineMarkCandidate,
  type TimelineMarksPlan,
} from '../src/index.ts';
import { createObservedTimelineMarksCalculation } from '../src/benchmark.ts';
import { attachHeightGridFactory } from '../src/height-grid-factory.ts';
import {
  legacyMarkCandidates,
  legacyMarkLayout,
  legacyMarkPlan,
  legacyTimelineMarks,
} from './time-marks-legacy-fixture.ts';

const units = ['second', 'minute', 'hour', 'day', 'month', 'year'] as const;
const referencePlan = (
  start: number,
  end: number,
  width: number
): TimelineMarksPlan => {
  const [enabled, unit, count, approximateMs, shiftStep] = legacyMarkPlan(
    start,
    end,
    width
  );
  return {
    interval: enabled ? { unit: units[unit], count, approximateMs } : null,
    shiftStep,
  };
};
const referenceLayout = (
  start: number,
  end: number,
  width: number,
  now: number,
  candidates: readonly TimelineMarkCandidate[],
  nowLabel: string
) =>
  legacyMarkLayout(start, end, width, now, candidates, nowLabel).map(
    ([index, value, labelWidth, alignment]) => ({
      value,
      label: index === candidates.length ? nowLabel : candidates[index].label,
      labelWidth,
      align: (['start', 'center', 'end'] as const)[alignment],
    })
  );

describe.each(['scalar', 'simd'] as const)(
  '%s shared timeline marks',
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

    it('shares the existing heap and returns deeply frozen independent values', () => {
      const instantiate = vi.spyOn(WebAssembly, 'instantiate');
      const calc = createTimelineMarksCalculation(root);
      expect(calc.variant).toBe(wasm);
      expect(() => calc.layout(0)).toThrow(Error);
      const plan = calc.prepare(0, 100, 100, [{ value: 0, label: 'a' }], 'now');
      const result = calc.layout(100);
      expect(plan).toEqual(referencePlan(0, 100, 100));
      expect(result).toEqual(
        referenceLayout(0, 100, 100, 100, [{ value: 0, label: 'a' }], 'now')
      );
      expect(Object.isFrozen(plan)).toBe(true);
      expect(Object.isFrozen(plan.interval)).toBe(true);
      expect(Object.isFrozen(result)).toBe(true);
      expect(result.every(Object.isFrozen)).toBe(true);
      expect(instantiate).not.toHaveBeenCalled();
      calc.release();
      expect(result).toHaveLength(2);
      expect(plan.interval?.unit).toBe('second');
      expect(() => calc.plan(0, 1, 1)).toThrow(/disposed/);
      expect(() => calc.prepare(0, 1, 1, [], '')).toThrow(/disposed/);
      expect(() => calc.layout(0)).toThrow(/disposed/);
      calc.release();
    });

    it('matches every interval threshold and the fractional and disabled-width plan boundaries', () => {
      const calc = createTimelineMarksCalculation(root);
      const day = 86400000;
      const intervals = [
        ...[1, 5, 10, 15, 30].map((n) => n * 1000),
        ...[1, 5, 10, 15, 30].map((n) => n * 60000),
        ...[1, 3, 6, 12].map((n) => n * 3600000),
        ...[1, 2, 7, 14].map((n) => n * day),
        ...[1, 3, 6].map((n) => n * 30 * day),
        ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 10000, 100000].map(
          (n) => n * 365.25 * day
        ),
      ];
      let cases = 0;
      for (const interval of intervals)
        for (const multiplier of [1, 1 - Number.EPSILON, 1 + Number.EPSILON])
          for (const width of [
            1,
            104.99999999999999,
            105,
            209.99999999999997,
            210,
            420,
            1000,
            Number.MAX_VALUE,
          ]) {
            expect(calc.plan(0, interval * multiplier, width)).toEqual(
              referencePlan(0, interval * multiplier, width)
            );
            cases++;
          }
      for (const [start, end] of [
        [-0, 0],
        [0, Number.MIN_VALUE],
        [-1.75, 1.75],
        [0.75, 100.5],
        [-8.64e15, 8.64e15],
        ...[
          2 * day - 0.25,
          2 * day,
          2 * day + 0.25,
          60 * day - 0.25,
          60 * day,
          60 * day + 0.25,
        ].map((end) => [0, end]),
      ])
        for (const width of [
          NaN,
          Infinity,
          -Infinity,
          -1,
          -0,
          0,
          Number.MIN_VALUE,
          1,
          4096,
          Number.MAX_VALUE,
        ]) {
          expect(calc.plan(start, end, width)).toEqual(
            referencePlan(start, end, width)
          );
          cases++;
        }
      console.info(
        JSON.stringify({ wasm, scenario: 'plan', cases, exact: true })
      );
    });

    it('preserves native binary64 geometry across widths, text and current-time boundaries', () => {
      const calc = createTimelineMarksCalculation(root);
      let cases = 0;
      for (const width of [
        Number.MIN_VALUE,
        1,
        6.2,
        8,
        14.2,
        16,
        100,
        320,
        1000,
        1e20,
        Number.MAX_VALUE,
      ])
        for (const now of [
          NaN,
          Infinity,
          -Infinity,
          -1,
          -0,
          0.25,
          1,
          50,
          100,
          101,
        ])
          for (const label of [
            '',
            'aaaaaaaaaa',
            '(現在)',
            '\u0000\ud800😀\udfff',
          ]) {
            const candidates = [-1, -0, 8, 50, 75, 25, 100, 101].map(
              (value) => ({ value, label })
            );
            expect(calc.prepare(0, 100, width, candidates, label)).toEqual(
              referencePlan(0, 100, width)
            );
            expect(calc.layout(now)).toEqual(
              referenceLayout(0, 100, width, now, candidates, label)
            );
            cases++;
          }
      console.info(
        JSON.stringify({ wasm, scenario: 'geometry', cases, exact: true })
      );
    });

    it('matches deterministic independently calculated mixed fractional candidates', () => {
      const calc = createTimelineMarksCalculation(root);
      let seed = 0x1759ab31;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const texts = ['', 'a', 'aa', '現在', '\ud800x\udfff', '😀'];
      for (let i = 0; i < 512; i++) {
        const start = (random() - 0.5) * 1e6,
          end = start + random() * 1e6;
        const candidates = Array.from({ length: i % 25 }, () => ({
          value: start + (random() * 1.5 - 0.25) * (end - start),
          label: texts[Math.floor(random() * texts.length)],
        }));
        const width = [
          Number.MIN_VALUE,
          100,
          320,
          1000,
          1e20,
          Number.MAX_VALUE,
        ][i % 6];
        const now = i % 3 ? start + random() * (end - start) : NaN;
        calc.prepare(start, end, width, candidates, texts[i % texts.length]);
        expect(calc.layout(now)).toEqual(
          referenceLayout(
            start,
            end,
            width,
            now,
            candidates,
            texts[i % texts.length]
          )
        );
      }
      console.info(
        JSON.stringify({ wasm, scenario: 'mixed', cases: 512, exact: true })
      );
    });

    it('matches the complete frozen calendar implementation across UTC, DST and Date limits', () => {
      const calc = createTimelineMarksCalculation(root);
      const previous = process.env.TZ;
      let cases = 0;
      try {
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
                const options = {
                  range: { startUtcTimeMs: start, endUtcTimeMs: end },
                  width,
                  now:
                    start === 0 || start === 0.1
                      ? 5000
                      : start + (end - start) / 2,
                  zone,
                  nowLabel: '(現在)😀',
                };
                const candidates = legacyMarkCandidates(options);
                expect(
                  calc.prepare(start, end, width, candidates, options.nowLabel)
                ).toEqual(referencePlan(start, end, width));
                const actual = calc.layout(options.now);
                expect(actual).toEqual(legacyTimelineMarks(options));
                if (
                  zone === 'UTC' &&
                  width === Number.MAX_VALUE &&
                  start === 0 &&
                  end === 2000000
                ) {
                  expect(actual).toHaveLength(1001);
                  expect(
                    actual
                      .filter((row) => row.value === 5000)
                      .map((row) => row.label)
                  ).toEqual(['00:00:05', '(現在)😀']);
                }
                if (
                  zone === 'UTC' &&
                  width === Number.MAX_VALUE &&
                  start === 0.1
                )
                  expect(actual).toHaveLength(1000);
                cases++;
              }
        }
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
      console.info(
        JSON.stringify({ wasm, scenario: 'calendar', cases, exact: true })
      );
    });

    it('keeps rounded 8px equality, input order, duplicate now and signed-zero values', () => {
      const calc = createTimelineMarksCalculation(root);
      for (const values of [
        [56, 72],
        [56.00000000000001, 71.99999999999999],
        [56.000000000000014, 71.99999999999999],
      ]) {
        const candidates = values.map((value) => ({ value, label: '' }));
        calc.prepare(0, 128, 128, candidates, '');
        expect(calc.layout(64)).toEqual(
          referenceLayout(0, 128, 128, 64, candidates, '')
        );
      }
      calc.prepare(0, 1, Number.MAX_VALUE, [{ value: 0.5, label: '' }], '');
      expect(calc.layout(0.5)).toEqual([
        { value: 0.5, label: '', labelWidth: 0, align: 'center' },
        { value: 0.5, label: '', labelWidth: 0, align: 'center' },
      ]);
      calc.prepare(-0, 1, 100, [{ value: -0, label: '' }], '');
      expect(Object.is(calc.layout(NaN)[0].value, -0)).toBe(true);
      const candidates = [-1, 1, 0, Number.MIN_VALUE].map((value) => ({
        value,
        label: '',
      }));
      for (const width of [Number.MIN_VALUE, Number.MAX_VALUE]) {
        calc.prepare(0, Number.MIN_VALUE, width, candidates, '');
        expect(calc.layout(NaN)).toEqual(
          referenceLayout(0, Number.MIN_VALUE, width, NaN, candidates, '')
        );
      }
      const unsorted = [
        { value: 75, label: '' },
        { value: 25, label: '' },
      ];
      calc.prepare(0, 100, 100, unsorted, '');
      expect(calc.layout(10).map((row) => row.value)).toEqual([10, 75]);
    });

    it('preserves code units, lone surrogates, NUL and sequential width for long labels', () => {
      const calc = createTimelineMarksCalculation(root);
      const labels = [
        'aaaaaaaaaa',
        '\u0000\u00ff\u0100',
        '\udbff\udfff\ud800\udc00\udc00\ud800',
        'a'.repeat(30000),
        'a現在😀'.repeat(5000),
      ];
      for (const label of labels) {
        const candidates = [{ value: 0, label }];
        calc.prepare(0, 1, 1e6, candidates, label);
        expect(calc.layout(1)).toEqual(
          referenceLayout(0, 1, 1e6, 1, candidates, label)
        );
      }
      calc.prepare(0, 1, 1000, [{ value: 0, label: 'aaaaaaaaaa' }], '');
      expect(calc.layout(NaN)[0].labelWidth).toBe(62.000000000000014);
    });

    it('ignores poisoned remaining input for disabled width but validates range first', () => {
      const calc = createTimelineMarksCalculation(root);
      let reads = 0;
      const poison = new Proxy([], {
        get: () => {
          reads++;
          throw new Error('must not read');
        },
      });
      const label = {
        toString: () => {
          reads++;
          throw new Error('must not coerce');
        },
      } as unknown as string;
      for (const width of [0, -0, -1, NaN, Infinity, -Infinity]) {
        expect(calc.prepare(-0.25, 200.5, width, poison, label)).toEqual({
          interval: null,
          shiftStep: 2,
        });
        expect(calc.layout(label as unknown as number)).toEqual([]);
        expect(() => calc.prepare(NaN, 1, width, poison, label)).toThrow(
          RangeError
        );
        expect(() => calc.prepare(1, 0, width, poison, label)).toThrow(
          RangeError
        );
      }
      expect(reads).toBe(0);
      calc.prepare(0, 1, 100, [], '');
      expect(calc.layout(0.5)).toEqual([
        { value: 0.5, label: '', labelWidth: 0, align: 'center' },
      ]);
    });

    it('captures each input once and is unaffected by later caller mutation', () => {
      const calc = createTimelineMarksCalculation(root);
      const reads = { length: 0, slot: 0, value: 0, label: 0 };
      const first = {
        get value() {
          reads.value++;
          return 25.5;
        },
        get label() {
          reads.label++;
          return 'before';
        },
      };
      const mutable = { value: 75.5, label: 'right' };
      const source = new Proxy([first, mutable], {
        get(target, key, receiver) {
          if (key === 'length') reads.length++;
          if (key === '0') reads.slot++;
          return Reflect.get(target, key, receiver);
        },
      });
      const expected = referenceLayout(
        0,
        100,
        1000,
        50,
        [
          { value: 25.5, label: 'before' },
          { value: 75.5, label: 'right' },
        ],
        'now'
      );
      calc.prepare(0, 100, 1000, source, 'now');
      expect(reads).toEqual({ length: 1, slot: 1, value: 1, label: 1 });
      mutable.value = -9;
      mutable.label = 'changed';
      source.splice(0);
      expect(calc.layout(50)).toEqual(expected);
      const saved = calc.layout(50);
      const plan = calc.plan(-8.64e15, 8.64e15, 1);
      expect(plan).toEqual(referencePlan(-8.64e15, 8.64e15, 1));
      expect(calc.layout(50)).toEqual(saved);
      calc.prepare(0, 1, 100, [{ value: 0, label: 'new' }], 'new-now');
      expect(saved).toEqual(expected);
    });

    it('rejects invalid public input without changing the previous preparation', () => {
      const calc = createTimelineMarksCalculation(root);
      const candidates = [
        { value: 0, label: 'a' },
        { value: 100, label: 'b' },
      ];
      calc.prepare(0, 100, 1000, candidates, 'now');
      const saved = calc.layout(50);
      for (const value of [
        NaN,
        Infinity,
        -Infinity,
        8640000000000001,
        -8640000000000001,
      ]) {
        expect(() => calc.plan(value, 100, 0)).toThrow(RangeError);
        expect(() =>
          calc.prepare(0, 100, 100, [{ value, label: 'x' }], '')
        ).toThrow(RangeError);
        expect(calc.layout(50)).toEqual(saved);
      }
      const invalid = [
        () =>
          calc.prepare(
            0,
            100,
            100,
            Array.from({ length: 1001 }, () => ({ value: 0, label: '' })),
            ''
          ),
        () =>
          calc.prepare(
            0,
            100,
            100,
            [{ value: '0' as unknown as number, label: '' }],
            ''
          ),
        () =>
          calc.prepare(
            0,
            100,
            100,
            [{ value: 0, label: new String('x') as unknown as string }],
            ''
          ),
        () => calc.prepare(0, 100, 100, [], undefined as unknown as string),
        () =>
          calc.prepare(
            0,
            100,
            100,
            null as unknown as TimelineMarkCandidate[],
            ''
          ),
        () => calc.plan('0' as unknown as number, 100, 100),
        () => calc.plan(0, 100, new Number(100) as unknown as number),
        () => calc.layout('50' as unknown as number),
      ];
      for (const call of invalid) {
        expect(call).toThrow(RangeError);
        expect(calc.layout(50)).toEqual(saved);
      }
      const failure = new Error('candidate getter failed');
      expect(() =>
        calc.prepare(
          0,
          100,
          100,
          [
            {
              get value(): number {
                throw failure;
              },
              label: '',
            },
          ],
          ''
        )
      ).toThrow(failure);
      expect(calc.layout(50)).toEqual(saved);
      calc.prepare(0.1, 100.5, 100, [{ value: 0.1, label: 'retry' }], '');
      expect(calc.layout(NaN)[0].value).toBe(0.1);
    });

    it('preserves scope independence and allows existing sibling owners after root closure', () => {
      const a = createHeightGridScope(root),
        b = createHeightGridScope(root);
      scopes.push(a, b);
      const rootCalc = createTimelineMarksCalculation(root),
        aCalc = createTimelineMarksCalculation(a),
        bCalc = createTimelineMarksCalculation(b);
      rootCalc.prepare(0, 1, 100, [], 'root');
      bCalc.prepare(0, 1, 100, [], 'sibling');
      a.release();
      expect(() => aCalc.plan(0, 1, 100)).toThrow(/disposed/);
      expect(rootCalc.layout(0)).toHaveLength(1);
      root.release();
      expect(() => rootCalc.layout(0)).toThrow(/disposed/);
      expect(() => createTimelineMarksCalculation(b)).toThrow(/closed/);
      expect(() => createHeightGridScope(b)).toThrow(/closed/);
      const label = 'a現在😀'.repeat(5000);
      bCalc.prepare(0, 1, 1e6, [{ value: 0, label }], 'sibling');
      expect(bCalc.layout(1)).toEqual(
        referenceLayout(0, 1, 1e6, 1, [{ value: 0, label }], 'sibling')
      );
      b.release();
      expect(() => bCalc.layout(0)).toThrow(/disposed/);
    });

    it('rejects fake or closed factories without consulting their public getters', () => {
      let reads = 0;
      const fake = {
        get variant() {
          reads++;
          return wasm;
        },
      } as HeightGridFactory;
      expect(() => createTimelineMarksCalculation(fake)).toThrow(RangeError);
      expect(() => createObservedTimelineMarksCalculation(fake)).toThrow(
        RangeError
      );
      expect(() => createTimelineMarksCalculation({ ...root })).toThrow(
        RangeError
      );
      expect(reads).toBe(0);
      root.release();
      expect(() => createTimelineMarksCalculation(root)).toThrow(/disposed/);
    });

    it('reacquires views after external shared-memory growth and keeps detached results', () => {
      const inspection = attachHeightGridFactory(root, wasm, undefined);
      scopes.push(inspection.factory);
      const calc = createTimelineMarksCalculation(root);
      calc.prepare(
        -0,
        1,
        Number.MAX_VALUE,
        [
          { value: -0, label: '' },
          { value: 0.5, label: '😀' },
        ],
        'now'
      );
      const saved = calc.layout(NaN);
      inspection.core.memory.grow(1);
      expect(calc.layout(NaN)).toEqual(saved);
      expect(Object.is(saved[0].value, -0)).toBe(true);
      expect(calc.plan(-0.5, 1.5, 100)).toEqual(referencePlan(-0.5, 1.5, 100));
    });

    it('measures actual input/output bytes and reuses both banks without per-layout transfers', () => {
      const observed = createObservedTimelineMarksCalculation(root);
      const ordinary = createTimelineMarksCalculation(root);
      const { calculation: calc } = observed;
      const capacity = observed.resources().wasmCapacityBytes;
      expect(observed.resources()).toEqual({
        currentBytes: 40,
        peakBytes: 40,
        wasmCapacityBytes: capacity,
      });
      expect(observed.measureInput(() => calc.plan(0, 100, 320))).toEqual({
        value: ordinary.plan(0, 100, 320),
        measurement: undefined,
      });
      observed.setRecording(true);
      const candidates = [
        { value: 0, label: 'aa' },
        { value: 100, label: 'bb' },
      ];
      const first = observed.measureInput(() =>
        calc.prepare(0, 100, 320, candidates, 'now')
      );
      expect(first.measurement?.work).toEqual({
        'timelineMarks.candidateInputBytes': 48,
        'timelineMarks.textInputBytes': 14,
        'timelineMarks.outputBytes': 40,
      });
      expect(first.measurement?.operations).toMatchObject({
        malloc: { calls: 1 },
        gm_time_marks_plan: { calls: 1 },
        gm_time_marks_layout: { calls: 1 },
      });
      expect(observed.resources().currentBytes).toBe(200);
      calc.prepare(0, 100, 320, candidates, 'now');
      expect(observed.resources().currentBytes).toBe(360);
      const warmed = observed.measureInput(() =>
        calc.prepare(0, 100, 320, candidates, 'now')
      );
      expect(warmed.measurement?.operations.malloc).toBeUndefined();
      expect(warmed.measurement?.operations.free).toBeUndefined();
      ordinary.prepare(0, 100, 320, candidates, 'now');
      let rows = 0;
      const repeated = observed.measureInput(() => {
        for (let now = 0; now < 200; now++) {
          const result = calc.layout(now);
          expect(result).toEqual(ordinary.layout(now));
          expect(result).toEqual(
            referenceLayout(0, 100, 320, now, candidates, 'now')
          );
          rows += result.length;
        }
        return rows;
      });
      expect(repeated.measurement?.operations.gm_time_marks_layout.calls).toBe(
        200
      );
      expect(repeated.measurement?.operations.malloc).toBeUndefined();
      expect(repeated.measurement?.operations.free).toBeUndefined();
      expect(repeated.measurement?.work).toEqual({
        'timelineMarks.outputBytes': rows * 32,
      });
      expect(observed.resources()).toEqual({
        currentBytes: 360,
        peakBytes: 360,
        wasmCapacityBytes: capacity,
      });
      const disabled = observed.measureInput(() =>
        calc.prepare(0, 100, 0, candidates, 'now')
      );
      expect(disabled.measurement?.work).toEqual({
        'timelineMarks.outputBytes': 40,
      });
      const empty = observed.measureInput(() => calc.layout(NaN));
      expect(empty.value).toEqual([]);
      expect(
        Object.values(empty.measurement?.work ?? {}).every(
          (value) => value === 0
        )
      ).toBe(true);
      expect(observed.resources().currentBytes).toBe(360);
      observed.setRecording(false);
      expect(
        observed.measureInput(() => calc.plan(0, 1, 100)).measurement
      ).toBeUndefined();
      calc.release();
      expect(observed.resources().currentBytes).toBe(0);
      expect(observed.resources().peakBytes).toBe(360);
      console.info(
        JSON.stringify({
          wasm,
          scenario: 'reuse',
          layoutCalls: 200,
          inputBytes: 0,
          outputBytes: rows * 32,
          peakBytes: 360,
          disposedBytes: 0,
        })
      );
    });
  }
);
