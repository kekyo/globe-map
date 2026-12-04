// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
let directory: string;
let executable: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-json-size-'));
  executable = join(directory, 'json-size');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'json-size',
    `OUT=${executable}`,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each(['numbers', 'strings', 'invalid', 'allocation'])(
  'counts JSON bytes with the native %s contract',
  async (scenario) => {
    const { stdout } = await run(executable, [scenario]);
    expect(stdout.trim()).toBe('ok');
  }
);

it('matches JSON.stringify for binary64 boundaries and one million deterministic bit patterns', () => {
  const values = [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
    0.1,
    0.3,
    1e-6,
    1e-7,
    1e20,
    1e21,
  ];
  const scratch = Buffer.alloc(8);
  const addBoundary = (value: number) => {
    if (!(value > 0) || !Number.isFinite(value)) return;
    scratch.writeDoubleLE(value);
    const bits = scratch.readBigUInt64LE();
    for (const offset of [-1n, 0n, 1n]) {
      scratch.writeBigUInt64LE(bits + offset);
      const nearby = scratch.readDoubleLE();
      values.push(nearby, -nearby);
    }
  };
  for (let power = -1074; power <= 1023; ++power) addBoundary(2 ** power);
  for (let power = -324; power <= 308; ++power) addBoundary(10 ** power);
  let seed = 0x1c95b432ea007937n;
  for (let index = 0; index < 1_000_000; ++index) {
    seed = BigInt.asUintN(64, seed ^ (seed << 13n));
    seed ^= seed >> 7n;
    seed = BigInt.asUintN(64, seed ^ (seed << 17n));
    scratch.writeBigUInt64LE(seed);
    values.push(scratch.readDoubleLE());
  }
  expect(values).toHaveLength(1_016_395);
  const input = Buffer.alloc(values.length * 8);
  for (let index = 0; index < values.length; ++index)
    input.writeDoubleLE(values[index], index * 8);
  const output = execFileSync(executable, ['number-stream'], {
    input,
    maxBuffer: values.length + 1024,
  });
  expect(output).toHaveLength(values.length);
  // Number JSON consists of ASCII only, so byte length equals string length.
  for (let index = 0; index < values.length; ++index) {
    const expected = JSON.stringify(values[index]).length;
    if (output[index] !== expected) {
      expect(output[index], `binary64 sample ${index}: ${values[index]}`).toBe(
        expected
      );
    }
  }
}, 30_000);

const compareStrings = (strings: string[], utf16: boolean) => {
  const packets = strings.map((value) => {
    const encoded = Buffer.from(value, utf16 ? 'utf16le' : 'utf8');
    const packet = Buffer.alloc(4 + encoded.length);
    packet.writeUInt32LE(utf16 ? value.length : encoded.length);
    encoded.copy(packet, 4);
    return packet;
  });
  const output = execFileSync(
    executable,
    [utf16 ? 'utf16-stream' : 'utf8-stream'],
    {
      input: Buffer.concat(packets),
      maxBuffer: strings.length * 8 + 1024,
    }
  );
  expect(output).toHaveLength(strings.length * 8);
  const encoder = new TextEncoder();
  for (let index = 0; index < strings.length; ++index) {
    const expected = BigInt(
      encoder.encode(JSON.stringify(strings[index])).length
    );
    const actual = output.readBigUInt64LE(index * 8);
    if (actual !== expected)
      expect(
        actual,
        `string sample ${index}: ${JSON.stringify(strings[index])}`
      ).toBe(expected);
  }
};

it('matches quoted UTF-8 byte lengths for controls, Unicode boundaries and random scalar sequences', () => {
  const strings = ['', '\\"/\b\t\n\f\r', '\u2028\u2029\ufeff', '日本語 😀 é'];
  for (let value = 0; value <= 0x7ff; ++value)
    strings.push(String.fromCodePoint(value));
  for (const value of [0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff])
    strings.push(String.fromCodePoint(value));
  let seed = 0xa53854fe;
  for (let index = 0; index < 10_000; ++index) {
    let value = '';
    for (let item = 0; item < index % 65; ++item) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const code = seed % 0x110000;
      value += String.fromCodePoint(
        code >= 0xd800 && code <= 0xdfff ? code - 0xd800 : code
      );
    }
    strings.push(value);
  }
  compareStrings(strings, false);
});

it('matches well-formed JSON bytes for every UTF-16 code unit and random surrogate sequences', () => {
  const strings = [''];
  for (let value = 0; value <= 0xffff; ++value)
    strings.push(String.fromCharCode(value));
  const boundary = [
    0, 0x1f, 0x22, 0x5c, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff,
    0xdc00, 0xdfff, 0xe000, 0xffff,
  ];
  for (const left of boundary)
    for (const right of boundary)
      strings.push(String.fromCharCode(left, right));
  let seed = 0xa53854fe;
  for (let index = 0; index < 10_000; ++index) {
    let value = '';
    for (let item = 0; item < index % 65; ++item) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const code = seed >>> 16;
      // Mix arbitrary code units with dense surrogate sequences to exercise
      // paired and isolated units, without TextEncoder's replacement step.
      value += String.fromCharCode(index % 2 ? code : 0xd800 + (code % 2048));
    }
    strings.push(value);
  }
  compareStrings(strings, true);
});
