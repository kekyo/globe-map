// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  legacyMarkCandidates,
  legacyMarkLayout,
  legacyMarkPlan,
  legacyMarkWidth,
  legacyTimelineMarks,
} from './time-marks-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const reports: unknown[] = [];
const hashes: Record<string, string | null> = {};
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-time-marks-driver-'));
  for (const path of [
    'native/time-marks.c',
    'native/time-marks.h',
    'tests/native/time-marks.c',
    'tests/time-marks-native.test.ts',
    'tests/time-marks-legacy-fixture.ts',
    'tests/native/Makefile',
  ]) {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      hashes[path] = null;
      continue;
    }
    hashes[path] = createHash('sha256').update(bytes).digest('hex');
    const target = join(directory, 'sources', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  for (const variant of variants) {
    const { stdout, stderr } = await run('make', [
      '-f',
      'tests/native/Makefile',
      'time-marks',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
    await writeFile(join(directory, `${variant}-build.log`), stdout);
    await writeFile(join(directory, `${variant}-build.stderr`), stderr);
    expect(stderr).toBe('');
  }
});
afterAll(async () => {
  if (!directory) return;
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, hashes, reports }, null, 2) + '\n'
  );
  if (process.env.GM_TIME_MARKS_KEEP === '1')
    console.info(JSON.stringify({ directory }));
  else await rm(directory, { recursive: true, force: true });
});

interface Case {
  readonly op: number;
  readonly input: readonly [number, number, number, number];
  readonly candidates: number[];
  readonly text: string;
  readonly nowOffset: number;
  readonly nowLength: number;
  readonly capacity: number;
  readonly status: number;
  readonly output: number[];
}
const encode = (rows: readonly Case[]): Buffer => {
  const size = rows.reduce(
    (sum, row) =>
      sum +
      64 +
      row.candidates.length * 8 +
      row.text.length * 2 +
      row.output.length * 8,
    4
  );
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32LE(rows.length);
  let at = 4;
  for (const row of rows) {
    for (const value of [
      row.op,
      row.candidates.length / 3,
      row.text.length,
      row.nowOffset,
      row.nowLength,
      row.capacity,
      row.output.length,
      row.status >>> 0,
    ]) {
      bytes.writeUInt32LE(value, at);
      at += 4;
    }
    for (const value of [...row.input, ...row.candidates]) {
      bytes.writeDoubleLE(value, at);
      at += 8;
    }
    for (let i = 0; i < row.text.length; i++) {
      bytes.writeUInt16LE(row.text.charCodeAt(i), at);
      at += 2;
    }
    for (const value of row.output) {
      bytes.writeDoubleLE(value, at);
      at += 8;
    }
  }
  expect(at).toBe(bytes.length);
  return bytes;
};

for (const variant of variants) {
  it.each(['plan', 'width', 'layout', 'validation', 'lifetime', 'allocation'])(
    `${variant} preserves native marks %s`,
    async (scenario) => {
      const { stdout, stderr } = await run(
        join(directory, variant),
        [scenario],
        {
          env: {
            ...process.env,
            ASAN_OPTIONS: 'detect_leaks=1',
            UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
          },
        }
      );
      expect(stderr).toBe('');
      const lines = stdout.trim().split('\n');
      expect(lines.pop()).toBe('ok');
      for (const line of lines)
        reports.push({ variant, scenario, ...JSON.parse(line) });
      reports.push({ variant, scenario, passed: true });
    }
  );

  it(`${variant} matches independent legacy numeric and calendar-boundary corpora bit-for-bit`, async () => {
    const rows: Case[] = [];
    const addPlan = (start: number, end: number, width: number) => {
      rows.push({
        op: 0,
        input: [start, end, width, NaN],
        candidates: [],
        text: '',
        nowOffset: 0,
        nowLength: 0,
        capacity: 0,
        status: 0,
        output: legacyMarkPlan(start, end, width),
      });
    };
    const addWidth = (text: string, width: number) => {
      rows.push({
        op: 1,
        input: [0, 0, width, NaN],
        candidates: [],
        text,
        nowOffset: 0,
        nowLength: 0,
        capacity: 0,
        status: 0,
        output: [legacyMarkWidth(text, width)],
      });
    };
    const addLayout = (
      start: number,
      end: number,
      width: number,
      now: number,
      labels: readonly { value: number; label: string }[],
      nowLabel: string
    ) => {
      let text = '';
      const candidates: number[] = [];
      for (const label of labels) {
        candidates.push(label.value, text.length, label.label.length);
        text += label.label;
      }
      const nowOffset = text.length;
      text += nowLabel;
      const output = legacyMarkLayout(start, end, width, now, labels, nowLabel);
      rows.push({
        op: 2,
        input: [start, end, width, now],
        candidates,
        text,
        nowOffset,
        nowLength: nowLabel.length,
        capacity: labels.length + (now >= start && now <= end ? 1 : 0),
        status: output.length,
        output: output.flat(),
      });
      return output;
    };
    // Exercise both sides of every legacy interval threshold without sourcing the native table.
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
        ])
          addPlan(0, interval * multiplier, width);
    for (const span of [
      0,
      Number.MIN_VALUE,
      0.1,
      99.99999999999999,
      100,
      100.00000000000001,
      2 * day - 0.25,
      2 * day,
      2 * day + 0.25,
      60 * day - 0.25,
      60 * day,
      60 * day + 0.25,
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
      ])
        addPlan(-0, span, width);
    for (const start of [
      -8.64e15,
      -1.5,
      -1,
      -Number.MIN_VALUE,
      -0,
      0,
      Number.MIN_VALUE,
      0.25,
      1,
      8.64e15,
    ])
      for (const end of [-8.64e15, -1, -0, 0, 0.75, 1, 8.64e15])
        if (end >= start)
          for (const width of [Number.MIN_VALUE, 1, 4096, Number.MAX_VALUE])
            addPlan(start, end, width);

    const labels = [
      '',
      'a',
      'aaaaaaaaaa',
      '(現在)',
      'A\u00ff\u0100😀\ud800B\udc00',
      '\udbff\udfff\ud800\udc00\udc00\ud800',
      'a'.repeat(30000),
      'a現在😀'.repeat(5000),
    ];
    for (const label of labels)
      for (const width of [
        Number.MIN_VALUE,
        1,
        6.2,
        6.200000000000001,
        10,
        62,
        100,
        4096,
        Number.MAX_VALUE,
      ])
        addWidth(label, width);
    // Deterministic random UTF-16 input covers isolated halves, pairs and slice boundaries.
    let seed = 0x913fa12;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 512; i++) {
      let label = '';
      for (let j = 0; j < i % 65; j++)
        label += String.fromCharCode(Math.floor(random() * 65536));
      addWidth(label, [Number.MIN_VALUE, 12.4, 1000, Number.MAX_VALUE][i % 4]);
    }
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
        for (const text of ['', 'a', '(現在)', '😀'])
          addLayout(
            0,
            100,
            width,
            now,
            [
              { value: -1, label: text },
              { value: -0, label: text },
              { value: 8, label: text },
              { value: 50, label: text },
              { value: 75, label: text },
              { value: 25, label: text },
              { value: 100, label: text },
              { value: 101, label: text },
            ],
            text
          );
    for (let i = 0; i < 512; i++) {
      const start = (random() - 0.5) * 1e6,
        end = start + random() * 1e6;
      const candidates = Array.from({ length: i % 25 }, () => ({
        value: start + (random() * 1.5 - 0.25) * (end - start),
        label: labels[Math.floor(random() * 6)],
      }));
      addLayout(
        start,
        end,
        [Number.MIN_VALUE, 100, 320, 1000, 1e20, Number.MAX_VALUE][i % 6],
        i % 3 === 0 ? NaN : start + random() * (end - start),
        candidates,
        labels[i % 6]
      );
    }
    addLayout(-0, 0, 100, -0, [{ value: 0, label: '' }], '');
    for (const values of [
      [56, 72],
      [56.00000000000001, 71.99999999999999],
      [56.000000000000014, 71.99999999999999],
    ])
      addLayout(
        0,
        128,
        128,
        64,
        values.map((value) => ({ value, label: '' })),
        ''
      );
    for (const width of [Number.MIN_VALUE, Number.MAX_VALUE])
      addLayout(
        0,
        Number.MIN_VALUE,
        width,
        NaN,
        [-1, 1, 0, Number.MIN_VALUE].map((value) => ({ value, label: '' })),
        ''
      );
    addLayout(0, 1, Number.MAX_VALUE, 0.5, [{ value: 0.5, label: '' }], '');
    addLayout(
      -8.64e15,
      8.64e15,
      Number.MAX_VALUE,
      0,
      [
        { value: -8.64e15, label: 'low' },
        { value: -0, label: 'zero' },
        { value: 8.64e15, label: 'high' },
      ],
      'now'
    );

    const previous = process.env.TZ;
    let calendarCases = 0;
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
              const now =
                start === 0 || start === 0.1 ? 5000 : start + (end - start) / 2;
              const options = {
                range: { startUtcTimeMs: start, endUtcTimeMs: end },
                width,
                now,
                zone,
                nowLabel: '(現在)😀',
              };
              const candidates = legacyMarkCandidates(options),
                result = addLayout(
                  start,
                  end,
                  width,
                  now,
                  candidates,
                  options.nowLabel
                );
              const decoded = result.map((row) => ({
                value: row[1],
                label:
                  row[0] === candidates.length
                    ? options.nowLabel
                    : candidates[row[0]].label,
                labelWidth: row[2],
                align: ['start', 'center', 'end'][row[3]],
              }));
              expect(decoded).toEqual(legacyTimelineMarks(options));
              addPlan(start, end, width);
              calendarCases++;
              if (
                zone === 'UTC' &&
                width === Number.MAX_VALUE &&
                start === 0 &&
                end === 2000000
              ) {
                expect(result).toHaveLength(1001);
                expect(
                  result.filter((row) => row[1] === 5000).map((row) => row[0])
                ).toEqual([5, 1000]);
              }
              if (zone === 'UTC' && width === Number.MAX_VALUE && start === 0.1)
                expect(result).toHaveLength(1000);
              if (zone === 'UTC' && width === 4096 && start === -8.64e15)
                expect(candidates).toEqual([
                  { value: start, label: '-271821' },
                ]);
            }
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
    const bytes = encode(rows),
      path = join(directory, `legacy-${variant}.bin`);
    await writeFile(path, bytes);
    const { stdout, stderr } = await run(
      join(directory, variant),
      ['corpus', path],
      {
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1',
          UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
        },
        maxBuffer: 1024 * 1024,
      }
    );
    expect(stderr).toBe('');
    const lines = stdout.trim().split('\n');
    expect(lines.pop()).toBe('ok');
    expect(JSON.parse(lines[0])).toEqual({
      cases: rows.length,
      bitExact: true,
    });
    const report = {
      variant,
      scenario: 'corpus',
      cases: rows.length,
      calendarCases,
      bitExact: true,
      inputBytes: bytes.length,
      inputSha256: createHash('sha256').update(bytes).digest('hex'),
    };
    reports.push(report);
    console.info(JSON.stringify(report));
  });
}
