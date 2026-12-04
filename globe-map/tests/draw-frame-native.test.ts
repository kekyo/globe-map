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
  directory = await mkdtemp(join(tmpdir(), 'chronical-draw-frame-'));
  executable = join(directory, 'draw-frame');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'draw-frame',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'frame',
  'lighting',
  'invalid-frame',
  'float-boundaries',
  'allocation',
  'observation',
  'failed-work',
  'null',
])('preserves independent native draw %s semantics', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
