// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
let directory: string;
let executable: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-history-queries-'));
  executable = join(directory, 'live-history-queries');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-history-queries',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'ranges',
  'generations',
  'retained',
  'output-allocation',
  'adjacent',
  'adjacent-filters',
])('preserves native history query %s contracts', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
