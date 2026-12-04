// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  decodeLegacyElevationPng,
  type LegacyPngElevationEncoding,
} from './elevation-png-legacy-fixture.ts';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const png = (
  pixels: number[],
  width: number,
  height: number,
  alpha = false
): Uint8Array => {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const bytes = new Uint8Array(data.length + 12),
      view = new DataView(bytes.buffer);
    view.setUint32(0, data.length);
    bytes.set(text(type), 4);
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
  const header = new Uint8Array(13),
    view = new DataView(header.buffer),
    channels = alpha ? 4 : 3;
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  const rows = new Uint8Array((width * channels + 1) * height);
  for (let y = 0; y < height; y++)
    rows.set(
      pixels.slice(y * width * channels, (y + 1) * width * channels),
      y * (width * channels + 1) + 1
    );
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', new Uint8Array()),
  ];
  return new Uint8Array(parts.flatMap((part) => [...part]));
};

it('decodes fixed GSI PNG into signed heights and a missing mask', async () => {
  const encoded = png([0, 0, 0, 0, 0, 123, 255, 255, 255, 128, 0, 0], 2, 2);
  const fromPng = await decodeLegacyElevationPng(
    encoded,
    'gsi-png',
    2,
    2,
    undefined
  );
  expect([...fromPng.values]).toEqual([
    0,
    Math.fround(1.23),
    Math.fround(-0.01),
    0,
  ]);
  expect([...fromPng.validity]).toEqual([1, 1, 1, 0]);
});

it('keeps Terrarium fractional heights and distinguishes its zero code from the GSI missing code', async () => {
  const result = await decodeLegacyElevationPng(
    png([0, 0, 0, 128, 0, 0, 137, 219, 68, 128, 0, 255], 4, 1),
    'terrarium',
    4,
    1,
    undefined
  );
  expect([...result.values]).toEqual([-32768, 0, 2523.265625, 255 / 256]);
  expect([...result.validity]).toEqual([1, 1, 1, 1]);
});

it('decodes Terrain-RGB with its 0.1 metre scale and -10000 metre offset', async () => {
  const result = await decodeLegacyElevationPng(
    png([0, 0, 0, 1, 150, 136, 1, 134, 160], 3, 1),
    'terrain-rgb',
    3,
    1,
    undefined
  );
  expect([...result.values]).toEqual([-10000, Math.fround(407.2), 0]);
  expect([...result.validity]).toEqual([1, 1, 1]);
});

it('uses only transparent or opaque alpha and never converts hidden RGB into valid zero', async () => {
  for (const encoding of ['gsi-png', 'terrain-rgb', 'terrarium'] as const) {
    const result = await decodeLegacyElevationPng(
      png([128, 0, 1, 0, 0, 0, 0, 255], 2, 1, true),
      encoding,
      2,
      1,
      undefined
    );
    expect([...result.validity]).toEqual([0, 1]);
    expect(result.values[0]).toBe(0);
    await expect(
      decodeLegacyElevationPng(
        png([0, 0, 0, 128], 1, 1, true),
        encoding,
        1,
        1,
        undefined
      )
    ).rejects.toThrow(/alpha|opaque/i);
  }
});

it('requires declared PNG formats, bounded dimensions and bounded input', async () => {
  const valid = png([0, 0, 0], 1, 1);
  await expect(
    decodeLegacyElevationPng(
      valid,
      'other' as LegacyPngElevationEncoding,
      1,
      1,
      undefined
    )
  ).rejects.toThrow(/encoding/i);
  for (const width of [0, 1048577])
    await expect(
      decodeLegacyElevationPng(valid, 'gsi-png', width, 1, undefined)
    ).rejects.toThrow(/dimension|sample/i);
  await expect(
    decodeLegacyElevationPng(
      new Uint8Array(16 * 1024 * 1024 + 1),
      'gsi-png',
      1,
      1,
      undefined
    )
  ).rejects.toThrow(/size|16 MiB/i);
  await expect(
    decodeLegacyElevationPng(new Uint8Array([0xff]), 'gsi-png', 1, 1, undefined)
  ).rejects.toThrow();
});

it('preserves the highest Terrain-RGB height within its Float32 precision', async () => {
  const upper = await decodeLegacyElevationPng(
    png([255, 255, 255], 1, 1),
    'terrain-rgb',
    1,
    1,
    undefined
  );
  expect(upper.values[0]).toBe(1667721.5);
});

it('cancels every PNG elevation format before or during conversion', async () => {
  for (const encoding of ['gsi-png', 'terrain-rgb', 'terrarium'] as const) {
    const bytes = png([0, 0, 0], 1, 1);
    const abort = new AbortController();
    abort.abort();
    await expect(
      decodeLegacyElevationPng(bytes, encoding, 1, 1, abort.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    const current = new AbortController(),
      pending = decodeLegacyElevationPng(bytes, encoding, 1, 1, current.signal);
    current.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  }
});
