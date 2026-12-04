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
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-store-'));
  executable = join(directory, 'live-store');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-store',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  'snapshot',
  'batch',
  'invalid',
  'allocation',
  'dirty',
  'deadlines',
  'timeless',
  'sequence',
  'diagnostics',
  'selection-allocation',
  'canonical',
  'limits',
  'capacity-ids',
  'capacity-bytes',
  'signed-zero',
  'controls',
  'staged-controls',
  'snapshot-continuity',
  'skipped-admission',
  'reconstructed-event',
  'reconstructed-collection',
  'reconstructed-without-event',
  'display-lifetime',
  'reconstructed-boundary',
  'reconstructed-order-limit',
  'selection-rows',
  'selection-changes',
])('preserves native live-store %s contracts', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
