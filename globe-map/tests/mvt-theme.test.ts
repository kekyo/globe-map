// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { mvtTheme, mvtLayerFilter } from '../src/mvt-theme.ts';
import type { MvtTheme, MvtLayerFilter } from '../src/mvt-types.ts';

it('uses theme data to distinguish road classes, override individual layers and choose label fields', () => {
  const light = mvtTheme('light'),
    dark = mvtTheme('dark');
  expect(
    light.style('streets', { kind: 'motorway' }).lineWidth
  ).toBeGreaterThan(light.style('streets', { kind: 'residential' }).lineWidth);
  expect(dark.style('oceans-survey', {}).fillColor).not.toBe(
    light.style('oceans-survey', {}).fillColor
  );
  const fields = ['name_ja', 'name'];
  const settings = {
    base: 'dark' as const,
    layers: {
      streets: { lineColor: '#121212', lineWidth: 5, labelFields: fields },
    },
  };
  const custom = mvtTheme(settings);
  settings.layers.streets.lineWidth = 6;
  fields.length = 0;
  expect(custom.style('streets', {})).toMatchObject({
    lineColor: '#121212',
    lineWidth: 5,
    labelFields: ['name_ja', 'name'],
  });
  expect(custom.background).toBe(dark.background);
});

it('keeps selections independent of callers and rejects unrecognized filter or theme data before repainting', () => {
  const include = ['new streets', 'sites'],
    exclude = ['sites'];
  const accepts = mvtLayerFilter({ include, exclude });
  include.length = exclude.length = 0;
  expect(['new streets', 'sites', 'other'].filter(accepts)).toEqual([
    'new streets',
  ]);
  expect(mvtLayerFilter(null)('a new layer')).toBe(true);
  expect(mvtLayerFilter({ include: [] })('a new layer')).toBe(false);
  for (const value of [
    { includes: ['water'] },
    { exclude: 'roads' },
    { include: [null] },
  ])
    expect(() => mvtLayerFilter(value as unknown as MvtLayerFilter)).toThrow();
  for (const value of [
    'missing',
    { base: 'sepia' },
    { layers: { roads: { labelFields: null } } },
    { layers: { roads: { lineWidth: -1 } } },
  ])
    expect(() => mvtTheme(value as MvtTheme)).toThrow();
});
