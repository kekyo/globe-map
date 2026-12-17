// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { filterMvtTile, compileMvtFilter } from '../src/mvt-filter.ts';
import { decodeMvtLayer, indexMvtTile } from '../src/mvt-decoding.ts';
import { mvtTheme } from '../src/mvt-theme.ts';

it('orders custom grade attributes only at the requested zoom', () => {
  const style = mvtTheme({
    layers: {
      paths: {
        bridgeFilter: ['==', ['get', 'grade'], 1],
        tunnelFilter: [
          'all',
          ['>=', ['zoom'], 14],
          ['==', ['get', 'grade'], -1],
        ],
      },
    },
  });
  expect(style.structure('paths', { grade: -1 }, 14)).toBe(-1);
  expect(style.structure('paths', { grade: 1 }, 14)).toBe(1);
  expect(style.structure('paths', { grade: -1 }, 13)).toBe(0);
});
it('separates transportation classes without changing the original feature', () => {
  const names = ['rail', 'transit'];
  const rail = compileMvtFilter([
    'all',
    ['==', ['geometry-type'], 'line'],
    ['in', ['get', 'class'], ['literal', names]],
    ['>', ['zoom'], 10],
  ]);
  names.length = 0;
  expect(rail({ class: 'rail' }, 'line', 11)).toBe(true);
  expect(rail({ class: 'rail' }, 'line', 10)).toBe(false);
  expect(rail({ class: 'rail' }, 'polygon', 11)).toBe(false);
  expect(rail({ class: 'ferry' }, 'line', 11)).toBe(false);
  expect(rail({}, 'line', 11)).toBe(false);
  for (const invalid of [
    ['unknown'],
    ['==', 1],
    ['get', 3],
    ['in', 1, []],
    ['!', 12],
  ])
    expect(() => compileMvtFilter(invalid)).toThrow();
});
it('preserves multi-point membership and both exteriors when filtering a mixed tile', async () => {
  const bytes = await readFile(
    new URL('./fixtures/mvt/survey.mvt', import.meta.url)
  );
  const tile = decodeMvtLayer(
    indexMvtTile(bytes).get('survey areas'),
    { x: 0, y: 0, z: 0 },
    'survey areas'
  );
  const selected = filterMvtTile(
    tile,
    compileMvtFilter(['!=', ['geometry-type'], 'line']),
    0
  );
  expect(selected.points).toHaveLength(2);
  expect(selected.part.data.paths.map((p) => [p.kind, p.feature])).toEqual([
    ['outer', 1],
    ['hole', 1],
    ['outer', 1],
  ]);
  expect(tile.part.data.features).toHaveLength(3);
});
it('applies the same rule and zoom width after serializing the worker theme', () => {
  const theme = mvtTheme({
    layers: {
      streets: {
        filter: ['==', ['coalesce', ['get', 'kind'], 'road'], 'road'],
        lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
      },
    },
  });
  for (const style of [theme, mvtTheme(structuredClone(theme.source))]) {
    expect(style.accepts('streets', { kind: 'rail' }, 'line', 12)).toBe(false);
    expect(style.accepts('streets', {}, 'line', 12)).toBe(true);
    expect(style.style('streets', {}, 12).lineWidth).toBe(4);
  }
});
