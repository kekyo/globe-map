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
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-projection-'));
  executable = join(directory, 'projection');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-projection',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'targets',
  'observation',
  'invalid-tail',
  'lifetime',
  'reentry',
  'height',
  'attributes',
  'same-snapshot',
  'completed-phase',
  'utf8-id',
  'utf8-segment',
  'utf8-key',
  'utf8-value',
  'duplicate-ids',
  'time-contract',
  'external-target',
  'readded-target',
  'phase-time',
  'derived-overflow',
  'owner-lifetime',
  'prepare-allocation',
  'replace-allocation',
  'add-allocation',
  'update-allocation',
])('projects native live observations with %s semantics', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
