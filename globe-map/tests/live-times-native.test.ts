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
  directory = await mkdtemp(join(tmpdir(), 'step19-time-query-agent-driver-'));
  for (const name of [
    'native/live-times.c',
    'native/live-times.h',
    'native/allocation-observation.c',
    'native/allocation-observation.h',
    'tests/native/live-times.c',
    'tests/live-times-native.test.ts',
    'tests/native/Makefile',
  ]) {
    const bytes = await readFile(name);
    sources[name] = createHash('sha256').update(bytes).digest('hex');
    const saved = join(directory, 'sources', name);
    await mkdir(dirname(saved), { recursive: true });
    await writeFile(saved, bytes);
  }
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'live-times',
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
  if (process.env.GM_LIVE_TIMES_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants)
  it.each([
    'selected-times',
    'signed-zero',
    'transactions',
    'allocation',
    'invalid',
    'sparse',
    'model',
    'limits',
    'adjacent-basic',
    'adjacent-boundaries',
    'adjacent-filters',
    'adjacent-transactions',
    'adjacent-invalid',
    'adjacent-model',
    'adjacent-sparse',
  ])(
    `preserves native time-index %s contracts on ${variant}`,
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
      const details = lines.map((line) => JSON.parse(line));
      reports.push({ variant, scenario, details });
      for (const detail of details)
        console.info(JSON.stringify({ variant, scenario, ...detail }));
    }
  );
