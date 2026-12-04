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
const reports: Record<string, unknown>[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-terrain-correction-driver-')
  );
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'terrain-correction-equality',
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
    'native/terrain.c',
    'native/terrain.h',
    'native/elevation-samples.c',
    'native/elevation-samples.h',
    'native/elevation-samples-internal.h',
    'native/core.c',
    'tests/native/terrain-correction-equality.c',
    'tests/terrain-correction-equality-native.test.ts',
    'tests/native/Makefile',
  ])
    sources[path] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, sources, reports }, null, 2) + '\n'
  );
  if (process.env.GM_TERRAIN_CORRECTION_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants)
  it.each([
    'lifecycle',
    'metadata',
    'payload',
    'mixed',
    'invalid',
    'lifetime',
    'observation',
    'limits',
  ])(`compares correction %s on ${variant}`, async (scenario) => {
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
    expect(report.comparisons).toBeGreaterThan(0);
    if (scenario === 'invalid') expect(report.comparedSamples).toBe(0);
    if (scenario === 'limits') {
      expect(report.zeroCellComparisons).toBe(1);
      expect(report.comparedSamples).toBe(1056784 * 3);
    }
    reports.push({ variant, ...report });
    console.info(JSON.stringify({ variant, ...report }));
  });
