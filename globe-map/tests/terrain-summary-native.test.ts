// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
for (const variant of ['host', 'sanitized'] as const)
  it(`observes terrain summary work without changing queries on ${variant}`, async () => {
    const base = resolve(
      'artifacts/step19-terrain-local-bounds/summary-observation-work/native'
    );
    await mkdir(base, { recursive: true });
    const directory = await mkdtemp(`${base}/${variant}-`);
    const sources: Record<string, string> = {};
    for (const path of [
      'native/terrain.c',
      'native/terrain.h',
      'native/terrain-prepared.h',
      'native/raster.h',
      'native/core.c',
      'native/core.h',
      'native/layout.h',
      'native/elevation-samples.c',
      'native/elevation-samples.h',
      'native/elevation-samples-internal.h',
      'native/elevation-tiles.h',
      'tests/native/terrain-summary.c',
      'tests/native/Makefile',
      'tests/terrain-summary-native.test.ts',
    ]) {
      const bytes = await readFile(path);
      sources[path] = createHash('sha256').update(bytes).digest('hex');
      await mkdir(dirname(`${directory}/sources/${path}`), { recursive: true });
      await writeFile(`${directory}/sources/${path}`, bytes);
    }
    const args = [
      '-f',
      'tests/native/Makefile',
      'terrain-summary',
      `OUT=${directory}/driver`,
    ];
    if (variant === 'sanitized')
      args.push(
        'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie'
      );
    try {
      const built = await run('make', args);
      await writeFile(`${directory}/build.log`, built.stdout + built.stderr);
    } catch (error) {
      const failure = error as Error & { stdout: string; stderr: string };
      await writeFile(
        `${directory}/build.log`,
        failure.stdout + failure.stderr
      );
      await writeFile(
        `${directory}/sources.json`,
        JSON.stringify(sources, null, 2)
      );
      console.info(
        JSON.stringify({ driverDirectory: directory, stage: 'build-red' })
      );
      throw error;
    }
    const reports: unknown[] = [];
    for (const scenario of ['observation', 'baseline']) {
      const { stdout, stderr } = await run(`${directory}/driver`, [scenario], {
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1',
          UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
        },
      });
      expect(stderr).toBe('');
      const report = JSON.parse(stdout);
      expect(report.scenario).toBe(scenario);
      expect(report.liveAllocations).toBe(0);
      reports.push(report);
    }
    const mismatches: string[] = [];
    for (const [path, hash] of Object.entries(sources))
      if (
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex') !== hash
      )
        mismatches.push(path);
    await writeFile(
      `${directory}/summary.json`,
      JSON.stringify({ sources, mismatches, reports }, null, 2) + '\n'
    );
    console.info(JSON.stringify({ driverDirectory: directory, reports }));
    expect(mismatches).toEqual([]);
  });
