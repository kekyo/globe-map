// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { deflateSync, inflateSync } from 'node:zlib';
import { decodeLegacyElevationPng } from './elevation-png-legacy-fixture.ts';

const run = promisify(execFile);
let directory: string;
let executable: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-elevation-png-'));
  executable = join(directory, 'elevation-png');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'elevation-png',
    `OUT=${executable}`,
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'lifecycle',
  'filters',
  'encodings',
  'container',
  'idat',
  'phases',
  'priority',
  'budgets',
  'cancellation',
  'allocation',
  'observation',
  'limits',
  'wide',
])('preserves native PNG %s semantics', async (scenario) => {
  const { stdout, stderr } = await run(executable, [scenario], {
    env: { ...process.env, GM_PNG_REPORT: '1' },
  });
  expect(stderr).toBe('');
  const report = JSON.parse(stdout);
  expect(report).toMatchObject({ scenario, finalBytes: 0 });
  expect(report.accountingChecks).toBeGreaterThan(0);
  if (scenario === 'allocation') {
    expect(report.allocationSites).toBeGreaterThan(0);
    expect(report.injectedFailures).toBe(report.allocationSites);
  }
});

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const bytes = new Uint8Array(data.length + 12),
    view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, bytes.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(bytes.length - 4, (crc ^ 0xffffffff) >>> 0);
  return bytes;
};
const png = (
  rows: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4
): Uint8Array => {
  const header = new Uint8Array(13),
    view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  // Standard Node zlib is only the host-side deflate fixture, never the C decoder.
  // https://nodejs.org/api/zlib.html#zlibdeflatesyncbuffer-options
  const compressed = deflateSync(rows);
  return new Uint8Array(
    Buffer.concat([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('sRGB', new Uint8Array([0])),
      chunk('IDAT', new Uint8Array()),
      chunk('IDAT', compressed.subarray(0, 3)),
      chunk('IDAT', compressed.subarray(3)),
      chunk('IEND', new Uint8Array()),
    ])
  );
};
const inflate = (encoded: Uint8Array): Uint8Array => {
  const view = new DataView(
      encoded.buffer,
      encoded.byteOffset,
      encoded.byteLength
    ),
    parts: Uint8Array[] = [];
  for (let offset = 8; offset < encoded.length;) {
    const length = view.getUint32(offset),
      type = new TextDecoder().decode(encoded.subarray(offset + 4, offset + 8));
    if (type === 'IDAT')
      parts.push(encoded.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  // https://nodejs.org/api/zlib.html#zlibinflatesyncbuffer-options
  return inflateSync(Buffer.concat(parts));
};
const compare = async (
  encoded: Uint8Array,
  rows: Uint8Array,
  width: number,
  height: number,
  encoding: number,
  budgets: readonly [number, number, number]
) => {
  const input = join(directory, 'input.png'),
    expanded = join(directory, 'expanded.bin');
  await writeFile(input, encoded);
  await writeFile(expanded, rows);
  const { stdout, stderr } = await run(
    executable,
    [
      'compare',
      input,
      expanded,
      String(width),
      String(height),
      String(encoding),
      ...budgets.map(String),
    ],
    { maxBuffer: 8 * 1024 * 1024 }
  );
  expect(stderr).toBe('');
  return JSON.parse(stdout) as {
    status: number;
    error: number;
    bits: number[];
    mask: number[];
  };
};
it('matches existing JS RGB and RGBA decoding across every filter, IDAT split, encoding and byte/cell budget', async () => {
  for (const channels of [3, 4] as const) {
    const width = 7,
      height = 10,
      stride = width * channels;
    const pixels = new Uint8Array(stride * height),
      rows = new Uint8Array((stride + 1) * height);
    let seed = 0x1964;
    for (let i = 0; i < width * height; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const code = i % 13 === 0 ? 0x800000 : seed & 0xffffff;
      pixels[i * channels] = code >>> 16;
      pixels[i * channels + 1] = code >>> 8;
      pixels[i * channels + 2] = code;
      if (channels === 4) pixels[i * channels + 3] = i % 9 ? 255 : 0;
    }
    for (let y = 0; y < height; y++) {
      const filter = y % 5;
      rows[y * (stride + 1)] = filter;
      for (let x = 0; x < stride; x++) {
        const left = x >= channels ? pixels[y * stride + x - channels] : 0;
        const up = y ? pixels[(y - 1) * stride + x] : 0;
        const corner =
          y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
        const p = left + up - corner,
          a = Math.abs(p - left),
          b = Math.abs(p - up),
          c = Math.abs(p - corner);
        const predictor =
          filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? Math.floor((left + up) / 2)
                : filter === 4
                  ? a <= b && a <= c
                    ? left
                    : b <= c
                      ? up
                      : corner
                  : 0;
        rows[y * (stride + 1) + x + 1] = pixels[y * stride + x] - predictor;
      }
    }
    const encoded = png(rows, width, height, channels),
      expanded = inflate(encoded);
    expect(expanded).toEqual(Buffer.from(rows));
    const encodings = ['gsi-png', 'terrain-rgb', 'terrarium'] as const;
    for (let mode = 0; mode < encodings.length; mode++) {
      const expected = await decodeLegacyElevationPng(
        encoded,
        encodings[mode],
        width,
        height,
        undefined
      );
      for (const budgets of [
        [1, 1, 1],
        [7, 3, 11],
        [65536, 16384, 4096],
      ] as const) {
        const actual = await compare(
          encoded,
          expanded,
          width,
          height,
          mode,
          budgets
        );
        expect(
          actual,
          `${channels} channels, ${encodings[mode]}, ${budgets}`
        ).toEqual({
          status: 1,
          error: 0,
          bits: [...new Uint32Array(expected.values.buffer)],
          mask: [...expected.validity],
        });
      }
    }
  }
});
it('matches the fixed Fuji GSI image without using the native output as its oracle', async () => {
  const encoded = new Uint8Array(
    await readFile('tests/fixtures/elevation/gsi-fuji.png')
  );
  const expected = await decodeLegacyElevationPng(
    encoded,
    'gsi-png',
    256,
    256,
    undefined
  );
  const actual = await compare(
    encoded,
    inflate(encoded),
    256,
    256,
    0,
    [65536, 16384, 4096]
  );
  expect(actual).toEqual({
    status: 1,
    error: 0,
    bits: [...new Uint32Array(expected.values.buffer)],
    mask: [...expected.validity],
  });
});
it('preserves filter and EOF precedence over deferred alpha errors', async () => {
  const alpha = new Uint8Array([0, 1, 2, 3, 128, 0, 0, 0, 0, 255]);
  const fixtures = [
    { rows: alpha, error: 4, message: /CRC/ },
    { rows: alpha, error: 14, message: /alpha/ },
    {
      rows: new Uint8Array([0, 1, 2, 3, 128, 5, 0, 0, 0, 255]),
      error: 13,
      message: /filter/,
    },
    { rows: alpha.subarray(0, 5), error: 12, message: /shorter/ },
    {
      rows: new Uint8Array([5, ...new Uint8Array(10)]),
      error: 12,
      message: /exceeds/,
    },
  ];
  for (const { rows, error, message } of fixtures) {
    const encoded = png(rows, 1, 2, 4);
    if (error === 4) encoded[encoded.length - 1] ^= 1;
    await expect(
      decodeLegacyElevationPng(encoded, 'gsi-png', 1, 2, undefined)
    ).rejects.toThrow(message);
    const actual = await compare(
      encoded,
      inflate(encoded),
      1,
      2,
      0,
      [1, 1, 100]
    );
    expect(actual).toEqual({ status: -1, error, bits: [], mask: [] });
  }
});
