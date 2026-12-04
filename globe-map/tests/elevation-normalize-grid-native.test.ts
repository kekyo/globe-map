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
  directory = await mkdtemp(
    join(tmpdir(), 'chronical-elevation-normalize-grid-')
  );
  executable = join(directory, 'elevation-normalize-grid');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'elevation-normalize-grid',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'dateline',
  'geometry',
  'signedzero',
  'offsets',
  'errors',
  'coverage',
  'degenerate',
  'budgets',
  'cancellation',
  'saturation',
  'allocation',
  'accounting',
  'limits',
  'bounds',
])('preserves native grid normalization %s behavior', async (scenario) => {
  const { stdout, stderr } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
  expect(stderr).toBe('');
});
