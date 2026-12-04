// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createGlobeData } from '../src/index.ts';

it('releases owned resources explicitly and at the end of a using scope', async () => {
  using data = await createGlobeData();
  expect(data[Symbol.dispose]).toBe(data.release);
  for (const explicit of [false, true]) {
    let notifications = 0;
    {
      using points = data.addSource({ id: 'observations', type: 'points' });
      expect(points[Symbol.dispose]).toBe(points.release);
      points.observeState().subscribe(() => {
        if (points.getState().disposed) notifications++;
      });
      if (explicit) points.release();
    }
    expect(notifications).toBe(1);
  }
});
