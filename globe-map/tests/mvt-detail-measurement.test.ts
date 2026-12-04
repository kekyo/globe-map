// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { firstMvtDetail } from './manual/mvt-detail.ts';

it('dates central detail from matching final edges, allowing a small color variation', () => {
  const patch = (values: number[]) =>
    Uint8Array.from(values.flatMap((v) => [v, v, v, 255]));
  const blank = patch([100, 100, 100, 100, 100, 100]);
  const partial = patch([100, 180, 180, 100, 100, 100]);
  const reference = patch([100, 180, 180, 100, 180, 180]);
  expect(
    firstMvtDetail(
      [
        { ms: 10, pixels: blank },
        { ms: 20, pixels: partial },
        { ms: 30, pixels: patch([104, 178, 180, 102, 182, 180]) },
        { ms: 40, pixels: reference },
      ],
      3
    )
  ).toBe(30);
  expect(firstMvtDetail([{ ms: 10, pixels: blank }], 3)).toBeUndefined();
});
