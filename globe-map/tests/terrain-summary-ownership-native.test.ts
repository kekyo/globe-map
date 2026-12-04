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
  for (const scenario of [
    'construction',
    'leases',
    'failure',
    'observation',
    'previous',
    'admission',
  ])
    it(`maintains terrain summary ${scenario} on ${variant}`, async () => {
      const base = resolve(
        'artifacts/step19-terrain-local-bounds/summary-ownership-work/native'
      );
      await mkdir(base, { recursive: true });
      const directory = await mkdtemp(`${base}/${variant}-${scenario}-`);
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
        'tests/native/terrain-summary-ownership.c',
        'tests/native/Makefile',
        'tests/terrain-summary-ownership-native.test.ts',
      ]) {
        const bytes = await readFile(path);
        sources[path] = createHash('sha256').update(bytes).digest('hex');
        await mkdir(dirname(`${directory}/sources/${path}`), {
          recursive: true,
        });
        await writeFile(`${directory}/sources/${path}`, bytes);
      }
      const args = [
        '-f',
        'tests/native/Makefile',
        'terrain-summary-ownership',
        `OUT=${directory}/driver`,
      ];
      if (variant === 'sanitized')
        args.push(
          'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie'
        );
      await writeFile(
        `${directory}/sources.json`,
        JSON.stringify(sources, null, 2) + '\n'
      );
      try {
        const built = await run('make', args);
        await writeFile(`${directory}/build.log`, built.stdout + built.stderr);
        const { stdout, stderr } = await run(
          `${directory}/driver`,
          [scenario],
          {
            env: {
              ...process.env,
              ASAN_OPTIONS: 'detect_leaks=1',
              UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
            },
          }
        );
        await writeFile(`${directory}/run.log`, stdout + stderr);
        expect(stderr).toBe('');
        const report = JSON.parse(stdout);
        expect(report.scenario).toBe(scenario);
        expect(report.liveBytes).toBe(0);
        await writeFile(
          `${directory}/summary.json`,
          JSON.stringify({ sources, report }, null, 2) + '\n'
        );
      } catch (error) {
        const failure = error as Error & { stdout: string; stderr: string };
        await writeFile(
          `${directory}/failure.log`,
          `${failure.message}\n${failure.stdout ?? ''}${failure.stderr ?? ''}`
        );
        throw error;
      } finally {
        const mismatches: string[] = [];
        for (const [path, hash] of Object.entries(sources))
          if (
            createHash('sha256')
              .update(await readFile(path))
              .digest('hex') !== hash
          )
            mismatches.push(path);
        await writeFile(
          `${directory}/identity.json`,
          JSON.stringify({ mismatches, sources }, null, 2) + '\n'
        );
        expect(mismatches).toEqual([]);
      }
    });
