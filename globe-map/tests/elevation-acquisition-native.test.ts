// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const reports: unknown[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-elevation-acquisition-inventory-driver-')
  );
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'elevation-acquisition',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
});
afterAll(async () => {
  if (!directory) return;
  const sources: Record<string, string> = {};
  for (const path of [
    'native/elevation-acquisition.c',
    'native/elevation-acquisition.h',
    'native/elevation-demand.c',
    'native/elevation-tiles.c',
    'tests/native/elevation-acquisition.c',
    'tests/elevation-acquisition-native.test.ts',
    'tests/native/Makefile',
  ])
    sources[path] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, sources, reports }, null, 2) + '\n'
  );
  if (process.env.GM_ELEVATION_ACQUISITION_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants)
  it.each([
    'lifecycle',
    'empty-error',
    'error-flag',
    'cancel-before-start',
    'late-abort',
    'aba',
    'retry-retains',
    'missing',
    'errors',
    'retired-errors',
    'requests',
    'order',
    'generation',
    'tiles',
    'invalid',
    'limits',
    'allocation',
    'saturation',
    'observation',
  ])(`preserves native DEM acquisition %s on ${variant}`, async (scenario) => {
    const { stdout, stderr } = await run(join(directory, variant), [scenario], {
      env: {
        ...process.env,
        ASAN_OPTIONS: 'detect_leaks=1',
        UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
      },
    });
    expect(stderr).toBe('');
    const report = JSON.parse(stdout);
    expect(report.scenario).toBe(scenario);
    expect(report.currentBytes).toBe(0);
    expect(report.accountingChecks).toBeGreaterThan(0);
    if (scenario === 'allocation') {
      expect(report.faultSites.every((count: number) => count > 0)).toBe(true);
      expect(
        report.faultSites.reduce((sum: number, count: number) => sum + count, 0)
      ).toBe(report.refusals);
    }
    if (scenario === 'retired-errors') expect(report.errorsReleased).toBe(64);
    reports.push({ variant, ...report });
    console.info(JSON.stringify({ variant, ...report }));
  });
