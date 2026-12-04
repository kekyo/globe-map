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
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-evaluation-'));
  executable = join(directory, 'live-evaluation');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'live-evaluation',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'ownership',
  'filtering',
  'interpolation',
  'heights',
  'normalized',
  'invalid',
  'allocation',
  'capacity',
])('preserves independent live evaluation %s', async (scenario) => {
  const { stdout } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
});
it('charges the exact public evaluation JSON including provenance', async () => {
  const { stdout } = await run(executable, ['charge']);
  const result = {
    complete: true,
    utcTimeMs: 5,
    status: 'ready',
    points: [{ id: 1, lng: 10, lat: 20, z: 30, attributes: {} }],
    records: [
      {
        id: 1,
        observedUtcTimeMs: null,
        receivedUtcTimeMs: 3,
        ageBasisUtcTimeMs: 2,
        lifetime: 9,
        segment: null,
        interpolation: null,
      },
    ],
    expiredCount: 0,
    clock: 'event',
    generation: 1,
    revision: 7,
    receivedUtcTimeMs: 3,
    eventUtcTimeMs: 2,
    receiptUncertain: false,
    onlyPinned: false,
  };
  expect(Number(stdout.trim())).toBe(
    new TextEncoder().encode(JSON.stringify(result)).length
  );
});
