// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';

// Deterministic geographic fixtures: NW red, NE green, SW blue, SE gold.
// PNG encoding uses built-in Node APIs; the output is raster input, not a
// screenshot baseline. Bright gridlines mark the XYZ tile borders.
const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
for (let z = 0; z <= 2; z++) {
  const count = 2 ** z;
  for (let x = 0; x < count; x++) {
    await mkdir(`tests/fixtures/public/tiles/${z}/${x}`, { recursive: true });
    for (let y = 0; y < count; y++) {
      const pixels = Buffer.alloc(256 * (1 + 256 * 3));
      for (let row = 0; row < 256; row++) {
        for (let col = 0; col < 256; col++) {
          const east = (x + col / 256) / count >= 0.5;
          const south = (y + row / 256) / count >= 0.5;
          const rgb =
            col < 2 || row < 2
              ? [235, 240, 235]
              : south
                ? east
                  ? [229, 193, 92]
                  : [90, 140, 210]
                : east
                  ? [112, 184, 120]
                  : [219, 105, 79];
          const offset = row * 769 + 1 + col * 3;
          pixels.set(rgb, offset);
        }
      }
      const header = Buffer.alloc(13);
      header.writeUInt32BE(256, 0);
      header.writeUInt32BE(256, 4);
      header[8] = 8;
      header[9] = 2;
      const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
      ]);
      await writeFile(`tests/fixtures/public/tiles/${z}/${x}/${y}.png`, png);
    }
  }
}
