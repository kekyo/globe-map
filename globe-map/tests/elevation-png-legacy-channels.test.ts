// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { decodeLegacyPngChannels } from './elevation-png-legacy-fixture.ts';

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const result = new Uint8Array(data.length + 12),
    view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(new TextEncoder().encode(type), 4);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, result.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
};
const png = (
  rows: number[],
  width = 2,
  height = 1,
  color = 2,
  ancillary: Uint8Array[] = [],
  split = false
) => {
  const header = new Uint8Array(13),
    view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = color;
  const compressed = deflateSync(new Uint8Array(rows));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...ancillary,
    ...(split
      ? [
          chunk('IDAT', compressed.subarray(0, 3)),
          chunk('IDAT', compressed.subarray(3)),
        ]
      : [chunk('IDAT', compressed)]),
    chunk('IEND', new Uint8Array()),
  ];
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0)
  );
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
};

it('preserves integer RGB through all five PNG row filters and consecutive IDAT chunks', async () => {
  const result = await decodeLegacyPngChannels(
    png(
      [
        0, 1, 2, 3, 250, 251, 252, 1, 4, 5, 6, 3, 3, 3, 2, 6, 6, 6, 6, 6, 6, 3,
        15, 16, 16, 7, 7, 7, 4, 10, 10, 10, 3, 3, 3,
      ],
      2,
      5,
      2,
      [],
      true
    ),
    2,
    5,
    undefined
  );
  expect(result.channels).toBe(3);
  expect([...result.pixels]).toEqual([
    1, 2, 3, 250, 251, 252, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 21,
    22, 23, 24, 25, 30, 31, 32, 33, 34, 35,
  ]);
});

it('uses the upper-left Paeth predictor and preserves hidden RGB without color conversion', async () => {
  const gamma = new Uint8Array([0, 0, 177, 143]);
  const rgb = await decodeLegacyPngChannels(
    png([0, 100, 100, 100, 10, 10, 10, 4, 90, 90, 90, 105, 105, 105], 2, 2, 2, [
      chunk('gAMA', gamma),
      chunk('sRGB', new Uint8Array([0])),
    ]),
    2,
    2,
    undefined
  );
  expect([...rgb.pixels]).toEqual([
    100, 100, 100, 10, 10, 10, 190, 190, 190, 205, 205, 205,
  ]);
  const rgba = await decodeLegacyPngChannels(
    png([0, 128, 0, 1, 0, 0, 1, 2, 255], 2, 1, 6),
    2,
    1,
    undefined
  );
  expect(rgba.channels).toBe(4);
  expect([...rgba.pixels]).toEqual([128, 0, 1, 0, 0, 1, 2, 255]);
});

it('rejects corrupt CRC, unsupported layouts, transparency keys, dimensions and invalid rows', async () => {
  const valid = png([0, 0, 0, 0, 1, 2, 3]);
  const corrupt = valid.slice();
  corrupt[29] ^= 1;
  const unsupported = valid.slice();
  unsupported[24] = 16;
  for (const bytes of [
    corrupt,
    unsupported,
    valid.subarray(0, valid.length - 1),
    png([0, 0, 0, 0, 1, 2, 3], 2, 1, 2, [chunk('tRNS', new Uint8Array(6))]),
    png([5, 0, 0, 0, 1, 2, 3]),
    png([0, 0, 0, 0]),
    png([0, 0, 0, 0, 1, 2, 3, 4]),
    png([0, 0, 0, 0, 1, 2, 3], 2, 1, 0),
    png([0, 0, 0, 0, 1, 2, 3], 2, 1, 2, [chunk('acTL', new Uint8Array(8))]),
    new Uint8Array([...valid, 0]),
  ])
    await expect(
      decodeLegacyPngChannels(bytes, 2, 1, undefined)
    ).rejects.toThrow();
  await expect(decodeLegacyPngChannels(valid, 3, 1, undefined)).rejects.toThrow(
    /dimension/i
  );
  await expect(
    decodeLegacyPngChannels(valid, 1048577, 1, undefined)
  ).rejects.toThrow(/sample|dimension/i);
});

it('rejects non-consecutive IDAT data and incomplete zlib streams', async () => {
  const bytes = png([0, 0, 0, 0, 1, 2, 3], 2, 1, 2, [], true);
  const split = 33 + 15,
    text = chunk('tEXt', new Uint8Array([65, 0, 66]));
  const separated = new Uint8Array(bytes.length + text.length);
  separated.set(bytes.subarray(0, split));
  separated.set(text, split);
  separated.set(bytes.subarray(split), split + text.length);
  await expect(
    decodeLegacyPngChannels(separated, 2, 1, undefined)
  ).rejects.toThrow(/IDAT/i);
  const invalid = new Uint8Array([
    ...bytes.subarray(0, 33),
    ...chunk('IDAT', new Uint8Array([0x78, 0x9c])),
    ...chunk('IEND', new Uint8Array()),
  ]);
  await expect(
    decodeLegacyPngChannels(invalid, 2, 1, undefined)
  ).rejects.toThrow();
});

it('rejects unsupported IHDR and critical chunks even with valid CRCs', async () => {
  const bytes = png([0, 0, 0, 0, 1, 2, 3]);
  for (const [offset, value] of [
    [8, 16],
    [9, 3],
    [10, 1],
    [11, 1],
    [12, 1],
  ]) {
    const header = bytes.slice(16, 29);
    header[offset] = value;
    const changed = new Uint8Array([
      ...bytes.subarray(0, 8),
      ...chunk('IHDR', header),
      ...bytes.subarray(33),
    ]);
    await expect(
      decodeLegacyPngChannels(changed, 2, 1, undefined)
    ).rejects.toThrow(/RGB|interlac/i);
  }
  await expect(
    decodeLegacyPngChannels(
      png([0, 0, 0, 0, 1, 2, 3], 2, 1, 2, [chunk('ABCD', new Uint8Array())]),
      2,
      1,
      undefined
    )
  ).rejects.toThrow(/Unsupported/i);
  await expect(
    decodeLegacyPngChannels(
      png(
        [0, 0, 0, 0, 1, 2, 3],
        2,
        1,
        2,
        new Array(4096).fill(chunk('tEXt', new Uint8Array()))
      ),
      2,
      1,
      undefined
    )
  ).rejects.toThrow(/chunk count/i);
});

it('checks zlib checksums and rejects compressed bytes after the first stream', async () => {
  const bytes = png([0, 0, 0, 0, 1, 2, 3]),
    compressed = deflateSync(new Uint8Array([0, 0, 0, 0, 1, 2, 3]));
  const invalidChecksum = compressed.slice();
  invalidChecksum[invalidChecksum.length - 1] ^= 1;
  for (const input of [
    invalidChecksum,
    new Uint8Array([...compressed, 0]),
    new Uint8Array([...compressed, ...compressed]),
  ]) {
    const changed = new Uint8Array([
      ...bytes.subarray(0, 33),
      ...chunk('IDAT', input),
      ...chunk('IEND', new Uint8Array()),
    ]);
    await expect(
      decodeLegacyPngChannels(changed, 2, 1, undefined)
    ).rejects.toThrow();
  }
});

it('cancels pre-aborted and in-flight decoding and bounds expanded scanlines', async () => {
  const bytes = png([0, 0, 0, 0, 1, 2, 3]),
    abort = new AbortController();
  abort.abort();
  await expect(
    decodeLegacyPngChannels(bytes, 2, 1, abort.signal)
  ).rejects.toMatchObject({ name: 'AbortError' });
  const current = new AbortController(),
    pending = decodeLegacyPngChannels(bytes, 2, 1, current.signal);
  current.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect(
    decodeLegacyPngChannels(png(new Array(1000000).fill(0)), 2, 1, undefined)
  ).rejects.toThrow(/scanline|length/i);
});
