// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { inspectMvtFrames } from './manual/mvt-transition-video.ts';

it('allows a ground-only startup, requires motion and detects gaps and a stale viewport during the transition', () => {
  const ground = Buffer.from([255, 0, 255]);
  const a = Buffer.from([111, 95, 99]);
  const b = Buffer.from([66, 92, 190]);
  const c = Buffer.from([35, 78, 122]);
  const frame = (...middle: Buffer[]) =>
    inspectMvtFrames([ground, a, a, a, a, ...middle, c, c, c]);
  expect(frame(b)).toMatchObject({ intermediate: 1, initial: a, final: c });
  const encoded = Buffer.from([114, 98, 102]);
  expect(inspectMvtFrames([a, a, a, encoded, b, c, c, c]).intermediate).toBe(1);
  expect(() => frame()).toThrow(/intermediate/);
  expect(() => frame(b, ground, b)).toThrow(/ground/);
  expect(() => frame(b, a, b)).toThrow(/returned/);
});
