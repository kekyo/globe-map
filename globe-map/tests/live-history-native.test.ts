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
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-history-'));
  executable = join(directory, 'live-history');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-history',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'state',
  'retention',
  'shared',
  'wrapper',
  'allocation',
  'conflicts',
  'empty-baseline',
  'collection-allocation',
  'control-allocation',
  'limits',
  'sparse',
  'invalid-tail',
  'gap-priority',
  'gap-floor',
  'retained-issued',
  'retained-timeless',
  'evidence-boundaries',
  'batch-evidence',
  'evidence-memory',
  'evidence-allocation',
  'late-events',
  'late-allocation',
  'late-sparse',
  'late-collection',
  'signed-ranges',
  'metadata-index',
  'metadata-sparse',
  'metadata-allocation',
  'coverage-state',
  'coverage-allocation',
  'coverage-sparse',
  'coverage-pool-allocation',
  'coverage-cache',
  'coverage-cache-exhausted',
])('preserves native history %s contracts', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
