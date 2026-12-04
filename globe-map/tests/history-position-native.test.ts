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
import {
  interpolateLinearTemporalPosition,
  interpolateTemporalPosition,
} from './reference/temporal-interpolation.ts';

const run = promisify(execFile);
let directory: string;
let executable: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-history-position-'));
  executable = join(directory, 'history-position');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'history-position',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each(['paths', 'endpoints', 'antipodes', 'limits', 'invalid', 'overlap'])(
  'preserves finite-history native %s semantics',
  async (scenario) => {
    const { stdout } = await run(executable, [scenario]);
    expect(stdout.trim()).toBe('ok');
  }
);

it('matches the existing history coordinate policies across representative intervals', async () => {
  const intervals = [
    [
      [170, 0, -100],
      [-170, 0, 300],
    ],
    [
      [540, 10, 0],
      [20, 30, 100],
    ],
    [
      [-45, 60, -10],
      [45, 60, 90],
    ],
    [
      [0, 0, 0],
      [180, 0, 10],
    ],
    [
      [15, 45, 0],
      [195, -45, 10],
    ],
    [
      [0, 0, 0],
      [179.9999, 0, 10],
    ],
    [
      [1, 2, 0],
      [1 + 1e-11, 2 + 1e-11, 10],
    ],
    [
      [40, 90, -1e308],
      [-140, 90, 1e308],
    ],
    [
      [1e308, 23, -1e308],
      [-1e308, -23, 1e308],
    ],
    [
      [721.25, -33.125, -0],
      [721.25, -33.125, -0],
    ],
  ];
  for (const [from, to] of intervals) {
    const left = { lng: from[0], lat: from[1], z: from[2] };
    const right = { lng: to[0], lat: to[1], z: to[2] };
    for (const mode of [0, 1])
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        const expected = (
          mode === 0
            ? interpolateLinearTemporalPosition
            : interpolateTemporalPosition
        )(left, right, fraction);
        const { stdout } = await run(executable, [
          'evaluate',
          ...from.map(String),
          ...to.map(String),
          String(fraction),
          String(mode),
        ]);
        const [result, ...actual] = stdout.trim().split(/\s+/).map(Number);
        if (expected === null) expect(result).toBe(0);
        else {
          expect(result).toBe(1);
          for (const [axis, value] of [
            expected.lng,
            expected.lat,
            expected.z,
          ].entries()) {
            const difference = actual[axis] - value;
            // The dateline has two equivalent longitude representations; libm and
            // JavaScript may round the tiny tangent on opposite sides of zero.
            const distance =
              mode === 1 && axis === 0 && fraction > 0 && fraction < 1
                ? Math.min(
                    Math.abs(difference),
                    Math.abs(difference - 360),
                    Math.abs(difference + 360)
                  )
                : Math.abs(difference);
            expect(
              distance,
              JSON.stringify({ from, to, mode, fraction, axis, actual, value })
            ).toBeLessThanOrEqual(Math.max(1e-12, Math.abs(value) * 1e-14));
          }
        }
      }
  }
});
