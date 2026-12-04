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
  directory = await mkdtemp(join(tmpdir(), 'chronical-surface-build-'));
  executable = join(directory, 'surface-build');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'surface-build-observation',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  'work',
  'ownership',
  'rollback',
  'budget',
  'equivalence',
  'triangle-limit',
] as const)(
  'observes native surface build %s with bounded allocator ownership',
  async (scenario) => {
    const { stdout } = await run(executable, [scenario]);
    const result = JSON.parse(stdout);
    expect(result.status).toBe('ok');
    expect(result.scenario).toBe(scenario);
    expect(result.finalBytes).toBe(0);
    expect(result.finalPointers).toBe(0);
    expect(result.window.peak).toBeGreaterThanOrEqual(result.window.baseline);
    expect(result.window.requested).toBe(
      result.window.allocated + result.window.failedRequested
    );
    expect(
      Object.values(result.sizes).every(
        (size) => typeof size === 'number' && size > 0
      )
    ).toBe(true);
    // Preserve actual host sizes and allocation-window observations in test output.
    // Missing base fields are null; test-only zero fallbacks are never evidence.
    console.info(stdout.trim());
  }
);
