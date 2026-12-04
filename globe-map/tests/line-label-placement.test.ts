// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { layoutLineLabel } from '../src/line-label-layout.ts';
import type { LineLabel } from '../src/icon-types.ts';

it('keeps the route midpoint and screen orientation independently of viewport clipping', () => {
  const image = {} as LineLabel['image'];
  const projectLine = ({ lng, lat }: { lng: number; lat: number }) => ({
    x: lng * 2 + 10,
    y: 50 - lat,
    inverseDepth: 1,
  });
  const camera = { projectLine, viewport: () => ({ width: 100, height: 100 }) };
  const label = {
    image,
    width: 8,
    height: 2,
    path: [
      { lng: -10, lat: -10 },
      { lng: 90, lat: 10 },
    ],
  } as const;
  const fixed = layoutLineLabel(
    camera,
    { ...label, placement: 'fixed', rotation: 'viewport' },
    null
  );
  expect(fixed[0]).toBeCloseTo(86);
  expect(fixed[1]).toBeCloseTo(49);
  expect(fixed.at(-4)).toBeCloseTo(51);
  const visible = layoutLineLabel(
    camera,
    { ...label, placement: 'visible', rotation: 'viewport' },
    null
  );
  expect(visible[0]).toBeCloseTo(46);
  const curved = layoutLineLabel(
    camera,
    { ...label, placement: 'fixed', rotation: 'map' },
    null
  );
  expect(curved[1]).not.toBeCloseTo(curved.at(-9)!);
  expect(
    layoutLineLabel(
      { ...camera, viewport: () => ({ width: 60, height: 100 }) },
      { ...label, placement: 'fixed' },
      null
    )
  ).toEqual([]);
});
