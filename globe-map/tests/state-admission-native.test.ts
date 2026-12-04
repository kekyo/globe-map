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
  directory = await mkdtemp(join(tmpdir(), 'chronical-state-admission-'));
  executable = join(directory, 'state-admission');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'state-admission',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  'add',
  'add-horizontal',
  'add-growth',
  'update-horizontal',
  'queued-update',
  'queued-horizontal',
  'rejected-attributes',
  'queued-retry',
  'snapshot-retry',
])(
  'rejects allocation failures before publishing a complete %s phase',
  async (scenario) => {
    const { stdout } = await run(executable, [scenario]);
    expect(stdout.trim()).toBe('ok');
  }
);

it.each(['snapshot-vacancies', 'snapshot-retiring'])(
  'reuses admitted point capacity and preserves public identities during %s',
  async (scenario) => {
    const { stdout } = await run(executable, [scenario]);
    const result = JSON.parse(stdout);
    expect(result.high).toBe(result.count);
    expect(result.featuresAfter).toBe(result.featuresBefore);
    expect(result.pointsAfter).toBe(result.pointsBefore);
  }
);
