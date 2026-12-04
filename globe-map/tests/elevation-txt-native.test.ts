// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decodeLegacyElevationTxt } from './elevation-txt-legacy-fixture.ts';

const run = promisify(execFile);
let directory: string;
let executable: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-elevation-txt-'));
  executable = join(directory, 'elevation-txt');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'elevation-txt',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'lifecycle',
  'grammar',
  'utf8',
  'precision',
  'schedules',
  'limits',
  'cancellation',
  'allocation',
  'observation',
  'admission',
])('preserves native TXT %s semantics', async (scenario) => {
  const { stdout, stderr } = await run(executable, [scenario]);
  expect(stdout.trim()).toBe('ok');
  expect(stderr).toBe('');
});
it('matches the existing decoder for signed centimetres, missing samples and Float32 rounding', async () => {
  let seed = 0x1964;
  const tokens = Array.from({ length: 10000 }, (_, index) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return index % 19 === 0
      ? 'e'
      : index % 17 === 0
        ? '-0'
        : `${seed & 1 ? '-' : '+'}000${((seed % 1000000) / 100).toFixed(2)}`;
  });
  const bytes = new TextEncoder().encode(`\ufeff${tokens.join(',')}\r\n`);
  const path = join(directory, 'comparison.txt');
  await writeFile(path, bytes);
  const expected = await decodeLegacyElevationTxt(
    bytes,
    tokens.length,
    1,
    undefined
  );
  const { stdout, stderr } = await run(
    executable,
    ['compare', path, String(tokens.length), '1'],
    { maxBuffer: 1024 * 1024 }
  );
  expect(stderr).toBe('');
  expect(JSON.parse(stdout)).toEqual({
    status: 1,
    bits: [...new Uint32Array(expected.values.buffer)],
    mask: [...expected.validity],
  });
});
it('preserves acceptance and exception categories around drawing and precision limits', async () => {
  const cases: Uint8Array[] = [];
  const encode = (text: string): void => {
    cases.push(new TextEncoder().encode(text));
  };
  for (const base of [
    -6378137, -6378136.5, -1000000, -131072, 0, 32768, 65536, 131072, 1000000,
    16777216,
  ])
    for (const offset of [-0.02, -0.01, 0, 0.01, 0.02])
      encode((base + offset).toFixed(2));
  for (const exponent of [25, 53, 64, 96, 126, 127]) {
    const value = 1n << BigInt(exponent);
    for (const offset of [-100n, -1n, 0n, 1n, 100n])
      encode(String(value + offset));
  }
  for (const text of [
    '\ufeff-0.00',
    '\ufeff\ufeff0',
    '0\n\n',
    '\ufeffe\r\n',
    '-.00',
    '+.00',
    '00000.12',
    '1e2',
    '1.',
    'e ',
    '0\u0000',
    'é',
    '😀',
  ])
    encode(text);
  cases.push(
    new Uint8Array([0x78, 0xff]),
    new Uint8Array([0xe0, 0x80, 0x80]),
    new Uint8Array([0xef, 0xbb])
  );
  for (let i = 0; i < cases.length; i++) {
    const bytes = cases[i];
    let expected: { status: number; bits: number[]; mask: number[] };
    try {
      const grid = await decodeLegacyElevationTxt(bytes, 1, 1, undefined);
      expected = {
        status: 1,
        bits: [...new Uint32Array(grid.values.buffer)],
        mask: [...grid.validity],
      };
    } catch (error) {
      expect(error instanceof TypeError || error instanceof RangeError).toBe(
        true
      );
      expected = {
        status: error instanceof TypeError ? -2 : -1,
        bits: [],
        mask: [],
      };
    }
    const path = join(directory, `boundary-${i}.txt`);
    await writeFile(path, bytes);
    const { stdout, stderr } = await run(executable, [
      'compare',
      path,
      '1',
      '1',
    ]);
    expect(stderr).toBe('');
    expect(
      JSON.parse(stdout),
      `input ${i}: ${new TextDecoder().decode(bytes)}`
    ).toEqual(expected);
  }
});
