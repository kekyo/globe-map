// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Contracts for the independently preserved legacy comparison fixture.
import { expect, it } from 'vitest';
import { createLegacyElevationNormalizer } from './elevation-datum-legacy-fixture.ts';
import type { LegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const grid: LegacyElevationGrid = {
  verticalReference: 'local-msl',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
  values: new Float32Array([100, 100, 100, 100, -5, 0]),
  validity: new Uint8Array([1, 1, 1, 1, 1, 0]),
};
const source = {
  interpretation: { mode: 'direct' as const },
  verticalReference: 'local-msl',
  minimumMeters: -10,
  maximumMeters: 100,
};

it('requires matching datums or an explicitly named approximation, preserving raw heights', () => {
  expect(() =>
    createLegacyElevationNormalizer(source, 'sphere', undefined)
  ).toThrow(/reference/);
  expect(() =>
    createLegacyElevationNormalizer(
      { ...source, verticalReference: 'unknown' },
      'unknown',
      undefined
    )
  ).toThrow();
  const direct = createLegacyElevationNormalizer(
    source,
    'local-msl',
    undefined
  ).normalize(grid);
  expect(direct.values).toEqual(grid.values);
  expect(direct.values).not.toBe(grid.values);
  const approximate = createLegacyElevationNormalizer(
    {
      ...source,
      interpretation: { mode: 'approximate', targetReference: 'sphere' },
    },
    'sphere',
    undefined
  ).normalize(grid);
  expect(approximate.verticalReference).toBe('sphere');
  expect(approximate.values).toEqual(grid.values);
  expect(grid.verticalReference).toBe('local-msl');
  expect(() =>
    createLegacyElevationNormalizer(
      {
        ...source,
        interpretation: { mode: 'approximate', targetReference: 'another' },
      },
      'sphere',
      undefined
    )
  ).toThrow();
});

it('adds a location-dependent correction, including the dateline, without inventing missing heights', () => {
  const correction = {
    id: 'geoid',
    revision: '1',
    fromReference: 'local-msl',
    toReference: 'wgs84-ellipsoid',
    grid: {
      ...grid,
      verticalReference: 'wgs84-ellipsoid',
      width: 2,
      values: new Float32Array([20, 40, 10, 30]),
      validity: new Uint8Array([1, 1, 1, 1]),
    },
  };
  const normalizer = createLegacyElevationNormalizer(
    { ...source, interpretation: { mode: 'grid', modelId: 'geoid' } },
    'wgs84-ellipsoid',
    correction
  );
  expect(normalizer.minimumMeters).toBe(0);
  expect(normalizer.maximumMeters).toBe(140);
  const normalized = normalizer.normalize(grid);
  expect(Array.from(normalized.values)).toEqual([120, 130, 140, 110, 15, 0]);
  expect(normalized.validity).toEqual(grid.validity);
  expect(grid.values[1]).toBe(100);
  const absent = {
    ...correction,
    grid: { ...correction.grid, validity: new Uint8Array([1, 0, 1, 1]) },
  };
  expect(() =>
    createLegacyElevationNormalizer(
      { ...source, interpretation: { mode: 'grid', modelId: 'geoid' } },
      'wgs84-ellipsoid',
      absent
    ).normalize(grid)
  ).toThrow(/correction/);
  expect(() =>
    normalizer.normalize({
      ...grid,
      bounds: { west: 150, north: 10, east: 170, south: 0 },
    })
  ).toThrow(/correction/);
});

it('checks raw guarantees, local metadata and correction model identity before accepting heights', () => {
  const normalize = createLegacyElevationNormalizer(
    source,
    'local-msl',
    undefined
  ).normalize;
  expect(() => normalize({ ...grid, verticalReference: 'other' })).toThrow();
  expect(() =>
    normalize({
      ...grid,
      values: new Float32Array([101, 100, 100, 100, -5, 0]),
    })
  ).toThrow();
  expect(() =>
    createLegacyElevationNormalizer(
      { ...source, interpretation: { mode: 'grid', modelId: 'absent' } },
      'sphere',
      undefined
    )
  ).toThrow();
});
