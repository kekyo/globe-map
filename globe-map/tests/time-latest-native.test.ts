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

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const hashes: Record<string, string> = {};
const reports: unknown[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-time-latest-driver-'));
  const nativeSources = (await readdir('native', { recursive: true }))
    .filter((path) => /\.(c|h)$/.test(path))
    .map((path) => join('native', path));
  for (const path of [
    ...nativeSources,
    'tests/native/time-latest.c',
    'tests/time-latest-native.test.ts',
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
      'time-latest',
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
    if (process.env.GM_TIME_LATEST_KEEP === '1')
      console.info(JSON.stringify({ directory }));
    else await rm(directory, { recursive: true, force: true });
  }
});
for (const variant of variants)
  it.each([
    'mixed',
    'absent',
    'numeric',
    'lifecycle',
    'cache-current',
    'cache-old-generation',
    'validation',
    'workspace',
    'observation',
    'allocation',
    'memory',
    'large',
  ])(`${variant} preserves native latest-time %s`, async (scenario) => {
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

for (const variant of variants)
  it(`${variant} agrees with independent Math.max across five native source kinds`, async () => {
    const fixtures = [
      [-0, -0, -0, -0, -0],
      [-0, 0, -0, -0, -0],
      [0, -0, -0, -0, -0],
      [-0, -0, -0, -0, 0],
      Array<number>(5).fill(-8.64e15),
      Array<number>(5).fill(8.64e15),
      [-90, -91, -100, -15, -80],
    ];
    let seed = 0x731fb29c;
    for (let i = 0; i < 256; i++) {
      const values: number[] = [];
      for (let source = 0; source < 5; source++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        values.push((seed % 200000) - 100000);
      }
      fixtures.push(values);
    }
    const bytes = Buffer.alloc(4 + fixtures.length * 48);
    bytes.writeUInt32LE(fixtures.length);
    for (let row = 0; row < fixtures.length; row++) {
      const values = fixtures[row];
      // One explicit record/receipt per owner makes its expected latest unambiguous.
      for (let column = 0; column < 5; column++)
        bytes.writeDoubleLE(values[column], 4 + row * 48 + column * 8);
      bytes.writeDoubleLE(Math.max(...values), 4 + row * 48 + 40);
    }
    const path = join(directory, `math-max-${variant}.bin`);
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
    for (const line of lines) {
      const report = { variant, scenario: 'corpus', ...JSON.parse(line) };
      reports.push(report);
      console.info(JSON.stringify(report));
    }
    reports.push({
      variant,
      scenario: 'corpus',
      passed: true,
      cases: fixtures.length,
      inputSha256: createHash('sha256').update(bytes).digest('hex'),
    });
  });
