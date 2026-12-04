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
    join(tmpdir(), 'chronical-live-history-evaluation-')
  );
  executable = join(directory, 'live-history-evaluation');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-history-evaluation',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'basic',
  'snapshots',
  'ordering',
  'operations',
  'dependencies',
  'floor-units',
  'cache-order',
  'allocation',
  'reference-limits',
  'sparse',
  'zero-provenance',
  'global-mode',
  'baseline',
  'age-provenance',
  'typed-ids',
  'interpolated',
  'future-groups',
  'current-timeless',
  'readonly-latest',
  'future-allocation',
  'future-reference-limits',
  'capacity-arithmetic',
  'base-capacity',
  'call-counters',
])('selects recorded history %s', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
