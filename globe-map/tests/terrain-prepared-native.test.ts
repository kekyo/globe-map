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
const reports: unknown[] = [];
const sources: Record<string, string> = {};
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-terrain-prepared-driver-'));
  for (const path of [
    'native/terrain.c',
    'native/terrain.h',
    'native/terrain-prepared.h',
    'native/elevation-tiles.c',
    'native/elevation-tiles.h',
    'native/elevation-samples.c',
    'native/elevation-samples.h',
    'native/elevation-samples-internal.h',
    'native/elevation-txt.c',
    'native/elevation-txt.h',
    'native/elevation-halo.c',
    'native/elevation-halo.h',
    'native/core.c',
    'native/core.h',
    'native/raster.h',
    'tests/native/terrain-prepared.c',
    'tests/terrain-prepared-native.test.ts',
    'tests/native/Makefile',
  ]) {
    const bytes = await readFile(path);
    sources[path] = createHash('sha256').update(bytes).digest('hex');
    const saved = join(directory, 'sources', path);
    await mkdir(dirname(saved), { recursive: true });
    await writeFile(saved, bytes);
  }
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'terrain-prepared',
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
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, sources, reports }, null, 2) + '\n'
  );
  if (process.env.GM_TERRAIN_PREPARED_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants)
  it.each([
    'identified',
    'prepared',
    'invalid-ids',
    'array-bridge',
    'coverage',
    'stale',
    'counter',
    'parent',
    'missing',
    'bounds',
    'invalid-state',
    'count',
    'capacity',
    'allocation',
    'observation',
  ])(`admits terrain %s on ${variant}`, async (scenario) => {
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
    expect(report.checks).toBeGreaterThan(0);
    if (scenario === 'allocation') {
      expect(report.faultSites).toEqual([4, 1, 1]);
      expect(report.refusals).toBe(6);
    }
    if (scenario === 'capacity') {
      expect(report.oldLogicalBytes).toBeLessThan(64 * 1024 * 1024);
      expect(report.candidateReferenceBytes).toBe(4056000);
      expect(
        report.oldLogicalBytes + report.candidateReferenceBytes
      ).toBeGreaterThan(64 * 1024 * 1024);
    }
    reports.push({ variant, ...report });
    console.info(JSON.stringify({ variant, ...report }));
  });
