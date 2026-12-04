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
  legacyPlaybackAdvance,
  legacyPlaybackStart,
} from './time-playback-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const hashes: Record<string, string | null> = {};
const reports: unknown[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-time-playback-driver-'));
  for (const path of [
    'native/time-playback.c',
    'native/time-playback.h',
    'tests/native/time-playback.c',
    'tests/time-playback-native.test.ts',
    'tests/time-playback-legacy-fixture.ts',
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
      'time-playback',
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
  if (process.env.GM_TIME_PLAYBACK_KEEP === '1')
    console.info(JSON.stringify({ directory }));
  else await rm(directory, { recursive: true, force: true });
});

for (const variant of variants) {
  it.each(['start', 'advance', 'validation', 'lifetime', 'allocation'])(
    `${variant} preserves native playback %s`,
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
      for (const line of lines) {
        const report = { variant, scenario, ...JSON.parse(line) };
        reports.push(report);
        console.info(JSON.stringify(report));
      }
      reports.push({ variant, scenario, passed: true });
    }
  );

  it(`${variant} agrees bit-for-bit with independent legacy expressions`, async () => {
    // Rows contain operation, six input slots, status and two expected outputs.
    const rows: number[][] = [];
    const addStart = (
      start: number,
      end: number,
      current: number | undefined
    ) => {
      rows.push([
        0,
        start,
        end,
        current === undefined ? 0 : 1,
        current ?? NaN,
        0,
        0,
        0,
        ...legacyPlaybackStart(start, end, current),
      ]);
    };
    const addAdvance = (
      anchor: number,
      clock: number,
      now: number,
      speed: number,
      end: number
    ) => {
      rows.push([
        1,
        anchor,
        clock,
        now,
        speed,
        end,
        0,
        0,
        ...legacyPlaybackAdvance(anchor, clock, now, speed, end),
      ]);
    };
    const utc = [
      -8.64e15, -4503599627370496, -1001, -1, -0, 0, 1, 1001, 4503599627370496,
      8.64e15,
    ];
    for (const start of utc)
      for (const end of utc) {
        if (end < start) continue;
        for (const current of [undefined, ...utc])
          addStart(start, end, current);
      }
    for (const anchor of utc)
      for (const end of utc)
        for (const elapsed of [
          -Infinity,
          -1,
          -0,
          0,
          Number.MIN_VALUE,
          0.9999999999999999,
          1,
          1.0000000000000002,
          1.5,
          Number.MAX_VALUE,
          Infinity,
        ])
          for (const speed of [Number.MIN_VALUE, 0.1, 0.5, 1, 1.5, 1e6])
            addAdvance(anchor, 0, elapsed, speed, end);

    addAdvance(-1, 0, 3, 1 / 3, 1);
    let seed = 0x4923ab17;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 2048; i++) {
      const anchor = Math.floor((random() - 0.5) * 1.728e16);
      const end = Math.floor((random() - 0.5) * 1.728e16);
      const clock = (random() - 0.5) * 2 ** Math.floor(random() * 1000);
      const now = (random() - 0.5) * 2 ** Math.floor(random() * 1000);
      const speed = 2 ** (Math.floor(random() * 1093) - 1074);
      addAdvance(anchor, clock, now, speed, end);
      // Fractional increments around integers expose reassociation and truncation.
      addAdvance(
        Math.floor((random() - 0.5) * 2000),
        1,
        1 + random() * 8,
        0.1,
        2000
      );
    }
    const bytes = Buffer.alloc(4 + rows.length * 80);
    bytes.writeUInt32LE(rows.length);
    for (let row = 0; row < rows.length; row++) {
      expect(rows[row]).toHaveLength(10);
      for (let column = 0; column < 10; column++)
        bytes.writeDoubleLE(rows[row][column], 4 + row * 80 + column * 8);
    }
    const path = join(directory, `legacy-${variant}.bin`);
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
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      cases: rows.length,
      bitExact: true,
    });
    const report = {
      variant,
      scenario: 'corpus',
      cases: rows.length,
      bitExact: true,
      inputSha256: createHash('sha256').update(bytes).digest('hex'),
    };
    reports.push(report);
    console.info(JSON.stringify(report));
  });
}
