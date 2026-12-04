// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { analyzeMvtImageReuse } from './manual/mvt-image-reuse.ts';

it('distinguishes drawn, cached, discarded and recreated bitmaps at the same address', () => {
  const result = analyzeMvtImageReuse([
    { kind: 'admit', id: 1, tile: 'a', bytes: 16, t: 1 },
    { kind: 'frame', ids: [1], t: 2 },
    { kind: 'admit', id: 2, tile: 'b', bytes: 8, t: 3 },
    { kind: 'frame', ids: [1, 2], t: 4 },
    { kind: 'release', id: 1, reason: 'planner', t: 5 },
    { kind: 'admit', id: 3, tile: 'c', bytes: 4, t: 6 },
    { kind: 'frame', ids: [2, 3], t: 7 },
    { kind: 'frame', ids: [2], t: 8 },
    { kind: 'paint', tile: 'a', t: 9 },
    { kind: 'release', id: 2, reason: 'dispose', t: 10 },
    { kind: 'release', id: 3, reason: 'dispose', t: 10 },
  ]);
  expect(result.repaints).toEqual([
    {
      tile: 'a',
      at: 9,
      admitted: 1,
      lastDrawn: 4,
      released: 5,
      reason: 'planner',
      interveningTiles: 2,
    },
  ]);
  expect(result.peakBytes).toBe(24);
  expect(result.finalBytes).toBe(0);
});
