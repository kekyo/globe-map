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

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const sources: Record<string, string> = {};
const reports: unknown[] = [];
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-terrain-region-driver-'));
  for (const path of [
    'native/terrain.c',
    'native/terrain.h',
    'native/terrain-prepared.h',
    'native/elevation-samples.c',
    'native/elevation-samples.h',
    'native/elevation-samples-internal.h',
    'native/elevation-txt.c',
    'native/elevation-txt.h',
    'native/elevation-tiles.h',
    'native/core.c',
    'native/core.h',
    'native/layout.h',
    'native/raster.c',
    'native/raster.h',
    'native/surface.c',
    'native/surface.h',
    'tests/native/terrain-region.c',
    'tests/terrain-region-native.test.ts',
    'tests/native/Makefile',
  ]) {
    const bytes = await readFile(path);
    sources[path] = createHash('sha256').update(bytes).digest('hex');
    const target = join(directory, 'sources', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  for (const variant of variants) {
    const result = await run('make', [
      '-f',
      'tests/native/Makefile',
      'terrain-region',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
    await writeFile(
      join(directory, `${variant}-build.log`),
      result.stdout + result.stderr
    );
  }
});

afterAll(async () => {
  if (!directory) return;
  const after: Record<string, string> = {};
  for (const path of Object.keys(sources))
    after[path] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const mismatches = Object.keys(sources).filter(
    (path) => sources[path] !== after[path]
  );
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify(
      { directory, sources, after, mismatches, reports },
      null,
      2
    ) + '\n'
  );
  if (process.env.GM_TERRAIN_REGION_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
  expect(mismatches).toEqual([]);
});

for (const variant of variants)
  it.each([
    'seam',
    'parent',
    'periodic',
    'continuous',
    'hierarchy',
    'history',
    'missing',
    'clones',
    'local-spike',
    'local-missing',
    'local-reference',
    'local-zero-weight',
    'local-budget',
    'local-dateline',
    'local-history',
    'local-partial-boundary',
    'summary-spike',
    'summary-missing',
    'summary-work',
    'summary-reference',
    'summary-incoming',
    'summary-boundary-budget',
    'summary-partial-missing',
    'summary-dateline',
    'summary-thin',
    'summary-history',
    'lighting-support',
    'selection',
  ] as const)(
    `preserves conservative terrain %s on ${variant}`,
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
      const report = JSON.parse(stdout);
      reports.push({ variant, ...report });
      console.info(JSON.stringify({ variant, ...report }));
      expect(report.scenario).toBe(scenario);
      expect(report.currentBytes).toBe(0);
      expect(report.fixtures).toBeGreaterThan(0);
      if (scenario === 'seam' || scenario === 'parent') {
        expect(report.observedJump).toBeGreaterThan(199);
        expect(report.residual).toBeGreaterThanOrEqual(report.observedJump);
      }
      if (scenario === 'selection') {
        expect(
          report.cases.map((entry: { name: string }) => entry.name)
        ).toEqual([
          'flat',
          'remote-spike',
          'remote-missing',
          'seam-boundary',
          'parent-boundary',
        ]);
        expect(report.cases[0].vertices).toBe(180);
        expect(report.cases[1].vertices).toBeLessThan(242534);
        expect(report.cases[2].vertices).toBeLessThan(242072);
      } else expect(report.allocationFreeRegionQueries).toBeGreaterThan(0);
      if (scenario === 'periodic') {
        expect(report.samplePairs).toBeGreaterThan(0);
        expect(report.observedJump).toBeGreaterThan(59);
      }
    }
  );
