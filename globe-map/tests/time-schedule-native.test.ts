// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { legacyScheduleAdjacent } from './time-schedule-legacy-fixture.ts';
import type { LegacyRecordSchedule } from './time-schedule-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
type Variant = (typeof variants)[number];
interface SourceFixture {
  readonly kind: 0 | 1 | 2 | 3 | 4;
  readonly values: number[];
}
interface QueryFixture {
  readonly sources: SourceFixture[];
  readonly time: number;
  readonly direction: 'previous' | 'next';
}
const sourcePaths = [
  'native/time-schedule.h',
  'native/time-schedule.c',
  'native/history.h',
  'native/history.c',
  'native/live-history.h',
  'native/live-history.c',
  'native/live-times.h',
  'native/live-times.c',
  'tests/native/time-schedule.c',
  'tests/time-schedule-native.test.ts',
  'tests/time-schedule-legacy-fixture.ts',
  'tests/native/Makefile',
];
const hashes: Record<string, string> = {};
const reports: Record<string, unknown>[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-time-schedule-driver-'));
  for (const path of sourcePaths) {
    const bytes = await readFile(path);
    hashes[path] = createHash('sha256').update(bytes).digest('hex');
    const target = join(directory, 'sources', path);
    await mkdir(target.slice(0, target.lastIndexOf('/')), { recursive: true });
    await writeFile(target, bytes);
  }
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'time-schedule',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
}, 120000);
afterAll(async () => {
  if (directory)
    await writeFile(
      join(directory, 'summary.json'),
      JSON.stringify({ directory, hashes, reports }, null, 2) + '\n'
    );
  if (directory && process.env.GM_TIME_SCHEDULE_KEEP !== '1')
    await rm(directory, { recursive: true, force: true });
  else if (directory) console.info(JSON.stringify({ directory }));
});
const execute = async (variant: Variant, args: string[]): Promise<void> => {
  const { stdout, stderr } = await run(join(directory, variant), args, {
    env: {
      ...process.env,
      ASAN_OPTIONS: 'detect_leaks=1',
      UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
    },
  });
  expect(stderr).toBe('');
  const lines = stdout.trim().split('\n');
  expect(lines.pop()).toBe('ok');
  for (const line of lines) {
    const report = { variant, scenario: args[0], ...JSON.parse(line) };
    reports.push(report);
    console.info(JSON.stringify(report));
  }
};

const schedules = (sources: SourceFixture[]): LegacyRecordSchedule[] =>
  sources.map(({ kind, values }) =>
    kind === 1
      ? {
          records: [],
          regular: {
            startUtcTimeMs: values[0],
            endUtcTimeMs: values[1],
            stepMs: values[2],
          },
        }
      : {
          records: kind >= 3 ? Array.from(new Set(values)) : values,
          regular: null,
        }
  );

// A second, intentionally linear oracle covers small arithmetic schedules only.
// Extreme regular inputs instead preserve the frozen JS expression's rounding.
const scan = (
  input: LegacyRecordSchedule[],
  time: number,
  direction: 'previous' | 'next'
): number | null => {
  let result: number | null = null;
  for (const { records, regular } of input) {
    const values = [...records];
    if (regular)
      for (
        // Arithmetic schedules form their first value with an addition too.
        let value = regular.startUtcTimeMs + 0;
        value <= regular.endUtcTimeMs;
        value += regular.stepMs
      )
        values.push(value);
    for (const value of values)
      if (
        (direction === 'previous' ? value < time : value > time) &&
        (result === null ||
          (direction === 'previous' ? value > result : value < result))
      )
        result = value;
  }
  return result;
};

const fixtures = (): QueryFixture[] => {
  const output: QueryFixture[] = [];
  const regulars = [
    [-8.64e15, 100, 1],
    [-8.64e15, 367199254740991, Number.MAX_SAFE_INTEGER],
    [-0, -0, 1],
    [0, 10, Number.MAX_SAFE_INTEGER],
    [-8.64e15, -8.64e15, 1],
    [8.64e15, 8.64e15, 1],
    [-10, 10, 4],
    [0, 10, 3],
    [-1000, 1e12, 7],
  ];
  const boundaries = [
    -8.64e15,
    -8.64e15 + 1,
    -1001,
    -10.5,
    -1,
    -0.5,
    -0,
    0,
    0.5,
    1,
    9,
    9.5,
    10,
    100,
    1e12,
    8.64e15 - 1,
    8.64e15,
  ];
  for (const values of regulars)
    for (const time of boundaries)
      for (const direction of ['previous', 'next'] as const)
        output.push({ sources: [{ kind: 1, values }], time, direction });
  for (const kind of [0, 2, 3, 4] as const)
    for (const zero of [-0, 0])
      for (const time of [-0.5, -0, 0, 0.5])
        for (const direction of ['previous', 'next'] as const)
          output.push({
            sources: [{ kind, values: [-10, zero, 10] }],
            time,
            direction,
          });
  for (const direction of ['previous', 'next'] as const)
    output.push({ sources: [], time: 0, direction });
  let seed = 0x86b19f43;
  const random = (): number =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 320; i++) {
    const sources: SourceFixture[] = [];
    for (let s = 0; s < 1 + (i % 4); s++) {
      const kind = ((i + s) % 5) as SourceFixture['kind'];
      const start = (random() % 2000) - 1000;
      const step = 1 + (random() % 50);
      const count = 1 + (random() % 12);
      sources.push({
        kind,
        values:
          kind === 1
            ? [start, start + (count - 1) * step + (step > 1 ? 1 : 0), step]
            : Array.from({ length: count }, (_, n) => start + n * step),
      });
    }
    const time = ((random() % 12000) - 6000) / 4;
    for (const direction of ['previous', 'next'] as const)
      output.push({ sources, time, direction });
  }
  return output;
};

for (const variant of variants) {
  it.each([
    'mixed',
    'workspace-basic',
    'workspace-clear',
    'workspace-allocation',
    'workspace-memory',
    'workspace-lifetime',
    'validation',
    'zero-order',
    'regular',
    'generations',
    'cache',
    'allocation',
    'observation',
    'large',
  ])(
    `${variant}: preserves native mixed schedule %s contracts`,
    async (name) => {
      await execute(variant, [name]);
    }
  );
  it(`${variant}: matches the frozen full-schedule oracle including regular rounding`, async () => {
    const input = fixtures(),
      chunks: Buffer[] = [];
    const header = Buffer.alloc(4);
    header.writeUInt32LE(input.length);
    chunks.push(header);
    const counts = [0, 0, 0, 0, 0];
    let linearComparisons = 0,
      positive = 0,
      negative = 0;
    for (const fixture of input) {
      const parsed = schedules(fixture.sources);
      const expected = legacyScheduleAdjacent(
        parsed,
        fixture.time,
        fixture.direction
      );
      if (
        parsed.every(
          ({ regular }) =>
            !regular ||
            (Math.abs(regular.startUtcTimeMs) <= 1000000 &&
              (regular.endUtcTimeMs - regular.startUtcTimeMs) / regular.stepMs <
                100)
        )
      ) {
        expect(
          Object.is(scan(parsed, fixture.time, fixture.direction), expected)
        ).toBe(true);
        linearComparisons++;
      }
      if (fixture.time > 0) positive++;
      if (fixture.time < 0) negative++;
      const row = Buffer.alloc(28);
      row.writeUInt32LE(fixture.sources.length, 0);
      row.writeDoubleLE(fixture.time, 4);
      row.writeUInt32LE(fixture.direction === 'next' ? 1 : 0, 12);
      row.writeUInt32LE(expected === null ? 0 : 1, 16);
      row.writeDoubleLE(expected ?? 0, 20);
      chunks.push(row);
      for (const { kind, values } of fixture.sources) {
        counts[kind]++;
        const source = Buffer.alloc(8 + values.length * 8);
        source.writeUInt32LE(kind, 0);
        source.writeUInt32LE(values.length, 4);
        for (let i = 0; i < values.length; i++)
          source.writeDoubleLE(values[i], 8 + i * 8);
        chunks.push(source);
      }
    }
    expect(positive).toBeGreaterThan(0);
    expect(negative).toBeGreaterThan(0);
    expect(counts.every((count) => count > 0)).toBe(true);
    const path = join(directory, `oracle-${variant}.bin`),
      bytes = Buffer.concat(chunks);
    await writeFile(path, bytes);
    const report = {
      variant,
      scenario: 'oracle-input',
      cases: input.length,
      counts,
      positive,
      negative,
      linearComparisons,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    reports.push(report);
    console.info(JSON.stringify(report));
    await execute(variant, ['corpus', path]);
  });
}
