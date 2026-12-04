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
const hashes: Record<string, string> = {};
const reports: unknown[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-live-history-summary-driver-')
  );
  for (const path of [
    'native/live-history.c',
    'native/live-history.h',
    'tests/native/live-history-summary.c',
    'tests/live-history-summary-native.test.ts',
    'tests/native/Makefile',
  ]) {
    const bytes = await readFile(path);
    hashes[path] = createHash('sha256').update(bytes).digest('hex');
    const target = join(directory, 'sources', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  for (const variant of variants) {
    const { stdout, stderr } = await run('make', [
      '-f',
      'tests/native/Makefile',
      'live-history-summary',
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
  if (directory) {
    await writeFile(
      join(directory, 'summary.json'),
      JSON.stringify({ directory, hashes, reports }, null, 2) + '\n'
    );
    if (process.env.GM_LIVE_HISTORY_SUMMARY_KEEP === '1')
      console.info(JSON.stringify({ directory }));
    else await rm(directory, { recursive: true, force: true });
  }
});
for (const variant of variants)
  it.each([
    'summary',
    'generation-range',
    'independent',
    'cache-current',
    'cache-old-generation',
    'sparse-clocks',
    'signed-zero',
    'invalid-lifetime',
    'retention',
    'scale',
    'observation',
    'allocation',
  ])(`${variant} preserves fixed live-history %s`, async (scenario) => {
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
