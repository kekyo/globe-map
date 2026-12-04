// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { it, expect } from 'vitest';
import { createTimings } from '../../examples/many-icons/timings.ts';

it('measures slow frames that span reporting windows and excludes time spent switching scenarios', () => {
  const timings = createTimings(0);
  timings.frame(800);
  expect(timings.sample(1000)).toMatchObject({
    frames: 1,
    frameP95Ms: null,
    apiMedianMs: null,
  });
  timings.frame(1800);
  timings.update(5, 30);
  expect(timings.sample(2000)).toMatchObject({
    frames: 1,
    frameP95Ms: 1000,
    apiMedianMs: 30,
    prepareMedianMs: 5,
  });
  timings.reset(5000);
  timings.frame(5100);
  expect(timings.sample(5500)).toBeUndefined();
  expect(timings.sample(6000)).toMatchObject({
    frames: 1,
    frameP95Ms: null,
    updates: 0,
  });
});
