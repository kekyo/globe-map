// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { lineCellRanges } from '../src/vector-fragment.ts';

it('keeps every nearby segment in source order and skips distant runs in dense tiles', () => {
  const packet = new Float32Array(64 * 16);
  for (let index = 0; index < 64; index++) {
    const x = (index % 8) / 8,
      y = Math.floor(index / 8) / 8;
    packet.set([x, y, x + 0.06, y + 0.08], index * 16);
  }
  // Crosses the entire tile and ends on a cell edge.
  packet.set([-1, 0.5, 1.25, 0.5], 31 * 16);
  const ranges = lineCellRanges(packet);
  let candidates = 0;
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      const offset = (y * 4 + x) * 2;
      const [start, end] = ranges.subarray(offset, offset + 2);
      candidates += end - start;
      for (let index = 0; index < 64; index++) {
        const [ax, ay, bx, by] = packet.subarray(index * 16, index * 16 + 4);
        if (
          Math.max(ax, bx) < x / 4 - 0.25 ||
          Math.min(ax, bx) > (x + 1) / 4 + 0.25 ||
          Math.max(ay, by) < y / 4 - 0.25 ||
          Math.min(ay, by) > (y + 1) / 4 + 0.25
        )
          continue;
        expect(index).toBeGreaterThanOrEqual(start);
        expect(index).toBeLessThan(end);
      }
    }
  expect(candidates).toBeLessThan(64 * 16 * 0.8);
});
