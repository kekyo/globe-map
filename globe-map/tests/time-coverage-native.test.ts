// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  legacyCombineTimeRanges,
  legacyCommonTimeSegments,
  legacyCoverageBins,
  legacyResolveTimelineRange,
  legacySubtractTimeGaps,
} from './time-coverage-legacy-fixture.ts';
import type { LegacyTimeRange } from './time-coverage-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const hashes: Record<string, string | null> = {};
const reports: unknown[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-time-coverage-driver-'));
  const nativeSources = (await readdir('native', { recursive: true }))
    .filter((path) => /\.(c|h)$/.test(path))
    .map((path) => join('native', path));
  for (const path of [
    ...nativeSources,
    'tests/native/time-coverage.c',
    'tests/time-coverage-native.test.ts',
    'tests/time-coverage-legacy-fixture.ts',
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
      'time-coverage',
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
}, 120000);
afterAll(async () => {
  if (!directory) return;
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, hashes, reports }, null, 2) + '\n'
  );
  if (process.env.GM_TIME_COVERAGE_KEEP === '1')
    console.info(JSON.stringify({ directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants)
  it.each([
    'extent',
    'resolve',
    'bins',
    'provider',
    'live-helper',
    'gap-order',
    'validation',
    'generations',
    'missing',
    'cache',
    'observation',
    'allocation',
    'limits',
    'scale',
  ])(`${variant} queries native mixed coverage %s`, async (scenario) => {
    const { stdout, stderr } = await run(join(directory, variant), [scenario], {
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
      const report = { variant, scenario, ...JSON.parse(line) };
      reports.push(report);
      console.info(JSON.stringify(report));
    }
    reports.push({ variant, scenario, passed: true });
  });

interface SourceFixture {
  readonly kind: 0 | 1 | 2 | 3 | 4;
  readonly values: number[];
}
interface QueryFixture {
  readonly sources: SourceFixture[];
  readonly fixed: LegacyTimeRange | null;
  readonly now: number;
  readonly selected: number | null;
  readonly range: LegacyTimeRange;
  readonly width: number;
}
const range = (
  startUtcTimeMs: number,
  endUtcTimeMs: number
): LegacyTimeRange => ({ startUtcTimeMs, endUtcTimeMs });
const fixtures = (): QueryFixture[] => {
  const result: QueryFixture[] = [];
  const sourceSets: SourceFixture[][] = [
    [],
    [{ kind: 0, values: [-0] }],
    [
      { kind: 0, values: [0] },
      { kind: 0, values: [-0] },
    ],
    [{ kind: 1, values: [-0, -0, 1] }],
    [{ kind: 2, values: [-0] }],
    [{ kind: 3, values: [-0] }],
    [{ kind: 4, values: [-0] }],
    [{ kind: 2, values: [] }],
    [
      { kind: 3, values: [] },
      { kind: 1, values: [0, 10, 3] },
    ],
    [
      { kind: 0, values: [0] },
      { kind: 0, values: [1] },
    ],
    [{ kind: 0, values: [-8.64e15, 0, 8.64e15] }],
    [{ kind: 2, values: [-8.64e15, 8.64e15] }],
    [{ kind: 1, values: [-8.64e15, -8.64e15, 1] }],
    [{ kind: 1, values: [8.64e15, 8.64e15, 1] }],
    [{ kind: 1, values: [0, 1e12, 1] }],
    [
      { kind: 0, values: [-10, -0, 10] },
      { kind: 1, values: [-2, 15, 7] },
      { kind: 2, values: [-5, 5] },
      { kind: 3, values: [-3, 3] },
      { kind: 4, values: [-1, 1] },
    ],
  ];
  for (const sources of sourceSets)
    for (const width of [1, 2, 3, 7, 511, 512, 513, 4095, 4096])
      result.push({
        sources,
        width,
        fixed: width % 2 ? null : range(-0, 1.5),
        now: 20.5,
        selected: width % 3 ? -15.25 : null,
        range: width === 4096 ? range(-8.64e15, 8.64e15) : range(-10.5, 10.5),
      });
  let seed = 0x195a74e1;
  const random = (): number =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 160; ++i) {
    const sources: SourceFixture[] = [];
    for (let at = 0; at < 1 + (i % 5); ++at) {
      const kind = ((i + at) % 5) as SourceFixture['kind'];
      const start = (random() % 80) - 40,
        step = 1 + (random() % 6),
        count = 1 + (random() % 8);
      sources.push({
        kind,
        values:
          kind === 1
            ? [start, start + (count - 1) * step + 1, step]
            : Array.from({ length: count }, (_, j) => start + j * step),
      });
    }
    result.push({
      sources,
      fixed: i % 4 ? null : range(-20, 20),
      now: 31.5,
      selected: i % 3 ? null : -50.5,
      range: range(-50, 50),
      width: 1 + (random() % 4096),
    });
  }
  for (const value of [-8.64e15, -0, 0, 8.64e15])
    result.push({
      sources: [{ kind: 0, values: [value] }],
      fixed: range(value, value),
      now: value,
      selected: value,
      range: range(value, value),
      width: 4096,
    });
  return result;
};
const sourceRange = ({
  kind,
  values,
}: SourceFixture): LegacyTimeRange | null =>
  !values.length
    ? null
    : range(values[0], kind === 1 ? values[1] : values.at(-1)!);
const sourceSegments = (source: SourceFixture): readonly LegacyTimeRange[] =>
  source.kind === 0
    ? source.values.map((value) => range(value, value))
    : sourceRange(source)
      ? [sourceRange(source)!]
      : [];
const encodedRange = (value: LegacyTimeRange | null): number[] =>
  value ? [1, value.startUtcTimeMs, value.endUtcTimeMs] : [0, 0, 0];

for (const variant of variants)
  it(`${variant} matches the independent range oracle with actual native owners`, async () => {
    const input = fixtures(),
      chunks: Buffer[] = [];
    const header = Buffer.alloc(4);
    header.writeUInt32LE(input.length);
    chunks.push(header);
    let bitmapComparisons = 0;
    for (const fixture of input) {
      const row = Buffer.alloc(64);
      row.writeUInt32LE(fixture.sources.length, 0);
      row.writeUInt32LE(fixture.fixed ? 1 : 0, 4);
      row.writeDoubleLE(fixture.fixed?.startUtcTimeMs ?? NaN, 8);
      row.writeDoubleLE(fixture.fixed?.endUtcTimeMs ?? NaN, 16);
      row.writeDoubleLE(fixture.now, 24);
      row.writeUInt32LE(fixture.selected === null ? 0 : 1, 32);
      row.writeDoubleLE(fixture.selected ?? NaN, 36);
      row.writeDoubleLE(fixture.range.startUtcTimeMs, 44);
      row.writeDoubleLE(fixture.range.endUtcTimeMs, 52);
      row.writeUInt32LE(fixture.width, 60);
      chunks.push(row);
      for (const source of fixture.sources) {
        const bytes = Buffer.alloc(8 + source.values.length * 8);
        bytes.writeUInt32LE(source.kind, 0);
        bytes.writeUInt32LE(source.values.length, 4);
        source.values.forEach((value, index) =>
          bytes.writeDoubleLE(value, 8 + index * 8)
        );
        chunks.push(bytes);
      }
      const raw = fixture.sources.flatMap((source) =>
        sourceRange(source) ? [sourceRange(source)!] : []
      );
      const segments = fixture.sources.map(sourceSegments);
      const common = legacyCombineTimeRanges(
        legacyCommonTimeSegments(segments),
        'union'
      );
      // An intentionally simple integer bitmap independently checks small common sets.
      // It compares numeric equality; the binary frozen oracle separately keeps zero signs.
      if (
        raw.every(
          (value) =>
            Math.abs(value.startUtcTimeMs) <= 100 &&
            Math.abs(value.endUtcTimeMs) <= 100
        )
      ) {
        const present = Array.from({ length: 201 }, (_, i) => i - 100).filter(
          (time) =>
            segments.length &&
            segments.every((items) =>
              items.some(
                (value) =>
                  time >= value.startUtcTimeMs && time <= value.endUtcTimeMs
              )
            )
        );
        expect(common === null).toBe(!present.length);
        if (common && present.length) {
          expect(common.startUtcTimeMs === present[0]).toBe(true);
          expect(common.endUtcTimeMs === present.at(-1)).toBe(true);
        }
        bitmapComparisons++;
      }
      const resolved = legacyResolveTimelineRange(
        fixture.sources.map((source) => ({
          range: sourceRange(source),
          currentLive: source.kind >= 3,
        })),
        fixture.fixed,
        fixture.now,
        fixture.selected
      );
      const bins = legacyCoverageBins(
        segments.flat(),
        fixture.range,
        fixture.width
      );
      const expected = [
        encodedRange(legacyCombineTimeRanges(raw, 'union')),
        encodedRange(common),
        [
          ...encodedRange(resolved.available),
          ...encodedRange(resolved.display),
          resolved.outOfRange ? 1 : 0,
        ],
        [
          bins.length,
          ...bins.flatMap((run) => [
            run.start,
            run.end,
            (run.start / fixture.width) * 100,
            ((run.end - run.start) / fixture.width) * 100,
          ]),
        ],
      ];
      for (const values of expected) {
        const bytes = Buffer.alloc(4 + values.length * 8);
        bytes.writeUInt32LE(values.length);
        values.forEach((value, index) =>
          bytes.writeDoubleLE(value, 4 + index * 8)
        );
        chunks.push(bytes);
      }
    }
    expect(bitmapComparisons).toBeGreaterThan(0);
    const path = join(directory, `oracle-${variant}.bin`),
      bytes = Buffer.concat(chunks);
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
      }
    );
    expect(stderr).toBe('');
    const lines = stdout.trim().split('\n');
    expect(lines.pop()).toBe('ok');
    for (const line of lines)
      reports.push({ variant, scenario: 'corpus', ...JSON.parse(line) });
    const report = {
      variant,
      scenario: 'oracle-input',
      cases: input.length,
      bitmapComparisons,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    reports.push(report);
    console.info(JSON.stringify(report));
  });

for (const variant of variants)
  it(
    variant +
      ' preserves ordered real gaps against the frozen subtraction oracle',
    async () => {
      const gapSets: readonly (readonly (readonly [
        number,
        number | null,
      ])[])[] = [
        [],
        [[-10, -5]],
        [[5, null]],
        [[-10, null]],
        [[-20, null]],
        [[20, null]],
        [[0, 0]],
        [
          [-5, 0],
          [0, 5],
        ],
        [
          [3, 8],
          [-3, 5],
        ],
        [
          [-3, 5],
          [3, 8],
        ],
        [
          [-2, -0],
          [-5, 0],
        ],
        [
          [-5, 0],
          [-2, -0],
        ],
        [
          [-5, -0],
          [-5, 0],
        ],
        [
          [-5, 0],
          [-5, -0],
        ],
        [[-20, -10]],
        [
          [-8, -4],
          [-6, -2],
          [5, null],
        ],
        Array.from({ length: 10 }, (_, i) => [-9 + i * 2, -8 + i * 2] as const),
      ];
      const cases = gapSets.flatMap((gaps) =>
        [0, 1]
          .filter(
            (clock) =>
              clock ||
              gaps.every(
                ([, end], index) =>
                  end === null ||
                  index === 0 ||
                  gaps[index - 1][1] === null ||
                  end >= gaps[index - 1][1]!
              )
          )
          .flatMap((clock) =>
            [1, 7, 4096].flatMap((width) =>
              [0, 1].map((list) => ({ gaps, clock, width, list }))
            )
          )
      );
      const chunks: Buffer[] = [];
      const header = Buffer.alloc(4);
      header.writeUInt32LE(cases.length);
      chunks.push(header);
      for (const { gaps, clock, width, list } of cases) {
        const extent = range(-10, 10),
          bytes = Buffer.alloc(32);
        bytes.writeUInt32LE(clock, 0);
        bytes.writeUInt32LE(gaps.length, 4);
        bytes.writeUInt32LE(width, 8);
        bytes.writeUInt32LE(list, 12);
        bytes.writeDoubleLE(-10, 16);
        bytes.writeDoubleLE(10, 24);
        chunks.push(bytes);
        for (const [start, end] of gaps) {
          const bytes = Buffer.alloc(20);
          bytes.writeDoubleLE(start);
          bytes.writeDoubleLE(end ?? NaN, 8);
          bytes.writeUInt32LE(end === null ? 1 : 0, 16);
          chunks.push(bytes);
        }
        const segments = legacySubtractTimeGaps(
          extent,
          gaps.map(([startUtcTimeMs, endUtcTimeMs]) => ({
            startUtcTimeMs,
            endUtcTimeMs,
          }))
        );
        const encoded = Buffer.alloc(4 + segments.length * 16);
        encoded.writeUInt32LE(segments.length);
        segments.forEach((segment, index) => {
          encoded.writeDoubleLE(segment.startUtcTimeMs, 4 + index * 16);
          encoded.writeDoubleLE(segment.endUtcTimeMs, 12 + index * 16);
        });
        chunks.push(encoded);
        const window = list
          ? [-10, -1, 0, 1, 10].map((value) => range(value, value))
          : [range(-1, 10)];
        const common = legacyCombineTimeRanges(
          legacyCommonTimeSegments([segments, window]),
          'union'
        );
        const bins = legacyCoverageBins(segments, extent, width);
        for (const values of [
          encodedRange(extent),
          encodedRange(common),
          [
            bins.length,
            ...bins.flatMap((run) => [
              run.start,
              run.end,
              (run.start / width) * 100,
              ((run.end - run.start) / width) * 100,
            ]),
          ],
        ]) {
          const bytes = Buffer.alloc(4 + values.length * 8);
          bytes.writeUInt32LE(values.length);
          values.forEach((value, index) =>
            bytes.writeDoubleLE(value, 4 + index * 8)
          );
          chunks.push(bytes);
        }
      }
      const bytes = Buffer.concat(chunks),
        path = join(directory, 'gap-oracle-' + variant + '.bin');
      await writeFile(path, bytes);
      const { stdout, stderr } = await run(
        join(directory, variant),
        ['gap-corpus', path],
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
        reports.push({ variant, scenario: 'gap-corpus', ...JSON.parse(line) });
      const report = {
        variant,
        scenario: 'gap-oracle-input',
        cases: cases.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      reports.push(report);
      console.info(JSON.stringify(report));
    }
  );
