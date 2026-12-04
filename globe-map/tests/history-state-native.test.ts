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
  directory = await mkdtemp(join(tmpdir(), 'chronical-history-state-'));
  executable = join(directory, 'history-state');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'history-state',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  'replacement',
  'generation',
  'height',
  'invalid',
  'reorder',
  'empty-id',
  'publication',
  'allocation',
  'isolation',
])('applies native historical %s atomically', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
