// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  evaluatePointHeight,
  validatePointHeight,
  validateRasterPlacement,
} from '../src/height.ts';
import type { PointHeight } from '../src/height.ts';

it('distinguishes missing height, explicit zero and an unconverted vertical reference', () => {
  const groundReference = 'test-orthometric';
  const height: PointHeight = {
    value: 0,
    unit: 'meters',
    reference: groundReference,
    placement: 'absolute',
  };
  expect(evaluatePointHeight(height, groundReference)).toEqual({
    status: 'resolved',
    heightMeters: 0,
  });
  expect(
    evaluatePointHeight({ ...height, value: null }, groundReference)
  ).toEqual({ status: 'missing' });
  expect(
    evaluatePointHeight(
      { ...height, value: 5000, reference: 'wgs84-ellipsoid' },
      groundReference
    )
  ).toEqual({ status: 'reference-mismatch' });
  expect(
    evaluatePointHeight({ ...height, reference: 'unknown' }, 'unknown')
  ).toEqual({ status: 'reference-mismatch' });
});

it('normalizes units without mutating original observations or pretending to evaluate terrain', () => {
  const height: PointHeight = Object.freeze({
    value: 10000,
    unit: 'feet',
    reference: 'sphere',
    placement: 'absolute',
  });
  expect(evaluatePointHeight(height, 'sphere')).toEqual({
    status: 'resolved',
    heightMeters: 3048,
  });
  expect(height.value).toBe(10000);
  expect(evaluatePointHeight({ ...height, value: -100 }, 'sphere')).toEqual({
    status: 'resolved',
    heightMeters: -30.48,
  });
  for (const placement of ['clamp-to-terrain', 'relative-to-terrain'] as const)
    expect(evaluatePointHeight({ ...height, placement }, 'sphere')).toEqual({
      status: 'terrain-required',
    });
});

it('rejects invalid height metadata before a display can accept it', () => {
  const height: PointHeight = {
    value: 0,
    unit: 'meters',
    reference: 'sphere',
    placement: 'absolute',
  };
  for (const patch of [
    { value: NaN },
    { value: Infinity },
    { unit: 'yards' },
    { reference: '' },
    { placement: 'ground' },
  ])
    expect(() => validatePointHeight({ ...height, ...patch })).toThrow();
  const copy = validatePointHeight(height);
  expect(copy).toEqual(height);
  expect(copy).not.toBe(height);
  expect(Object.isFrozen(copy)).toBe(true);
  expect(() =>
    evaluatePointHeight({ ...height, value: -6378137 }, 'sphere')
  ).toThrow();
});

it('keeps ground following and a zero-default constant shell as different placements', () => {
  expect(validateRasterPlacement({ mode: 'terrain' })).toEqual({
    mode: 'terrain',
  });
  expect(validateRasterPlacement({ mode: 'constant' })).toEqual({
    mode: 'constant',
    heightMeters: 0,
  });
  expect(
    validateRasterPlacement({ mode: 'constant', heightMeters: 5000 })
  ).toEqual({ mode: 'constant', heightMeters: 5000 });
  for (const heightMeters of [Infinity, NaN, -6378137])
    expect(() =>
      validateRasterPlacement({ mode: 'constant', heightMeters })
    ).toThrow();
  expect(() =>
    validateRasterPlacement({ mode: 'terrain', heightMeters: 5000 })
  ).toThrow();
});
