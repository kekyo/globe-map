// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { placeSymbols, insideSymbol } from '../src/symbols.ts';
import { expect, it, vi } from 'vitest';
import { layoutMvtCaptions } from '../src/mvt-cartography.ts';
import { mvtTheme } from '../src/mvt-theme.ts';

it('keeps the station name in a crowded stop cluster and shows both names when they fit', () => {
  const theme = mvtTheme('light');
  const tiles = [
    {
      captions: ['bus_stop', 'station'].map((kind, id) => {
        const style = theme.style('public_transport', { kind });
        return {
          text: id ? '名古屋駅' : '駅前',
          style,
          source: { sourceLayer: 'public_transport', id },
          at: { lng: id, lat: 0 },
          priority: style.priority,
          marker: true,
          length: Infinity,
        };
      }),
    },
  ];
  const ctx = {
    measureText: () => ({ width: 32 }),
  } as unknown as CanvasRenderingContext2D;
  const labels = (distance: number) =>
    layoutMvtCaptions(
      ctx,
      tiles,
      ({ lng }) => ({ x: 50 + lng * distance, y: 40, inverseDepth: 1 }),
      200,
      100,
      { placement: 'fixed', rotation: 'auto' },
      null
    )
      .filter((p) => p.kind === 'text')
      .map((p) => p.text);
  expect(labels(2)).toEqual(['名古屋駅']);
  expect(labels(90)).toEqual(['名古屋駅', '駅前']);
});

it('scales city and town names with zoom and honors the layer text size', () => {
  const theme = mvtTheme('light');
  for (const layer of ['place_labels', 'place']) {
    const size = (kind: string, z: number) =>
      theme.style(layer, { class: kind }, z).textSize;
    expect(size('city', 13)).toBeGreaterThan(size('town', 13));
    expect(size('town', 13)).toBeGreaterThan(size('quarter', 13));
    expect(size('city', 16)).toBeGreaterThan(size('city', 13));
    expect(size('town', 16)).toBeGreaterThan(size('town', 13));
    const custom = mvtTheme({ layers: { [layer]: { textSize: 20 } } });
    expect(custom.style(layer, { kind: 'city' }, 16).textSize).toBe(20);
  }
});

it('retains placement priority across camera changes until the resident captions change', () => {
  const style = mvtTheme('light').style('place', {});
  const priority = vi.fn(() => 4);
  const caption = (text: string, rank: number) => ({
    text,
    style,
    source: { sourceLayer: 'place', id: text },
    at: { lng: 0, lat: 0 },
    get priority() {
      return rank || priority();
    },
    marker: false,
    length: Infinity,
  });
  const tiles = [
    {
      captions: [caption('Lower', 0), caption('First', 1), caption('Tied', 1)],
    },
  ];
  const ctx = {
    measureText: () => ({ width: 22 }),
  } as unknown as CanvasRenderingContext2D;
  const draw = (x: number) =>
    layoutMvtCaptions(
      ctx,
      tiles,
      () => ({ x, y: 50, inverseDepth: 1 }),
      200,
      100,
      { placement: 'fixed', rotation: 'viewport' },
      null
    ).map((p) => p.text);
  expect(draw(80)).toEqual(['First']);
  priority.mockClear();
  expect(draw(85)).toEqual(['First']);
  expect(priority).not.toHaveBeenCalled();
});

it('repositions resident labels without measuring their text again when the camera moves', () => {
  const measureText = vi.fn(() => ({ width: 40 }));
  const ctx = { measureText } as unknown as CanvasRenderingContext2D;
  const style = mvtTheme('light').style('place', {});
  const tiles = [
    {
      captions: [
        {
          text: '名古屋',
          style,
          source: { sourceLayer: 'place', id: 1 },
          at: { lng: 0, lat: 0 },
          priority: 0,
          marker: false,
          length: Infinity,
        },
      ],
    },
  ];
  const place = (context: CanvasRenderingContext2D, x: number) =>
    layoutMvtCaptions(
      context,
      tiles,
      () => ({ x, y: 50, inverseDepth: 1 }),
      200,
      100,
      { placement: 'fixed', rotation: 'auto' },
      null
    );
  expect(place(ctx, 80)[0]).toMatchObject({ text: '名古屋', x: 80, width: 46 });
  expect(place(ctx, 120)[0]).toMatchObject({
    text: '名古屋',
    x: 120,
    width: 46,
  });
  expect(measureText).toHaveBeenCalledTimes(1);
  const other = {
    measureText: () => ({ width: 54 }),
  } as unknown as CanvasRenderingContext2D;
  expect(place(other, 80)[0].width).toBe(60);
});

it('measures matching text once per size when different tiles enter the view together', () => {
  const style = mvtTheme('light').style('place', {});
  const caption = (id: number, text: string, textSize: number) => ({
    at: { lng: id, lat: 0 },
    text,
    style: { ...style, textSize },
    source: { sourceLayer: 'place', id },
    priority: 0,
    marker: false,
    length: Infinity,
  });
  const ctx = {
    font: '',
    measureText: vi.fn((text: string) => ({
      width: parseFloat(ctx.font) * text.length,
    })),
  };
  const placed = layoutMvtCaptions(
    ctx as unknown as CanvasRenderingContext2D,
    [
      { captions: [caption(0, '駅前', 10), caption(1, '名古屋', 10)] },
      { captions: [caption(2, '駅前', 10), caption(3, '駅前', 20)] },
    ],
    ({ lng }) => ({ x: 50 + lng * 100, y: 60, inverseDepth: 1 }),
    400,
    100,
    { placement: 'fixed', rotation: 'auto' },
    null
  );
  expect(placed.map((p) => p.width)).toEqual([26, 36, 26, 46]);
  expect(ctx.measureText).toHaveBeenCalledTimes(3);
});

it('defers measuring a covered name until its center clears another label', () => {
  const style = mvtTheme('light').style('place', {});
  const tiles = [
    {
      captions: ['駅前', '名古屋'].map((text, id) => ({
        text,
        style,
        source: { sourceLayer: 'place', id },
        at: { lng: id, lat: 0 },
        priority: id,
        marker: false,
        length: Infinity,
      })),
    },
  ];
  const measureText = vi.fn(() => ({ width: 40 }));
  const ctx = { measureText } as unknown as CanvasRenderingContext2D;
  const draw = (distance: number) =>
    layoutMvtCaptions(
      ctx,
      tiles,
      ({ lng }) => ({ x: 60 + lng * distance, y: 60, inverseDepth: 1 }),
      200,
      100,
      { placement: 'fixed', rotation: 'auto' },
      null
    ).map((p) => p.text);
  expect(draw(8)).toEqual(['駅前']);
  expect(measureText).toHaveBeenCalledTimes(1);
  expect(draw(46)).toEqual(['駅前', '名古屋']);
  expect(measureText).toHaveBeenCalledTimes(2);
});

it('skips measuring names whose padding or rotated height alone overlaps a higher priority label', () => {
  const style = { ...mvtTheme('light').style('place', {}), textSize: 14 };
  const caption = (id: number, x: number, y: number, vertical: boolean) => ({
    text: String(id),
    style,
    at: { lng: x, lat: y },
    along: { lng: x + Number(!vertical), lat: y + Number(vertical) },
    source: { sourceLayer: 'place', id },
    priority: id,
    marker: false,
    length: 100,
  });
  const measureText = vi.fn(() => ({ width: 14 }));
  const placed = layoutMvtCaptions(
    { measureText } as unknown as CanvasRenderingContext2D,
    [
      {
        captions: [
          caption(0, 32, 32, false),
          caption(1, 44, 32, false),
          caption(2, 32, 51, false),
          caption(3, 51, 32, true),
          caption(4, 52, 32, true),
        ],
      },
    ],
    ({ lng, lat }) => ({ x: lng, y: lat, inverseDepth: 1 }),
    100,
    100,
    { placement: 'fixed', rotation: 'auto' },
    null
  );
  // The last label just touches the first and must still be measured and drawn.
  expect(placed.map((p) => p.text)).toEqual(['0', '4']);
  expect(measureText.mock.calls).toEqual([['0'], ['4']]);
});

it('reports work for overlapping captions in an observed placement', () => {
  const style = mvtTheme('light').style('place', {});
  const caption = {
    text: '',
    style,
    source: { sourceLayer: 'poi', id: 1 },
    at: { lng: 10, lat: 10 },
    priority: 0,
    marker: true,
    length: Infinity,
  };
  const work = { candidates: 0, comparisons: 0 };
  const placed = layoutMvtCaptions(
    {} as CanvasRenderingContext2D,
    [{ captions: [caption, caption] }],
    ({ lng, lat }) => ({ x: lng, y: lat, inverseDepth: 1 }),
    100,
    100,
    { placement: 'fixed', rotation: 'auto' },
    null,
    work
  );
  expect(placed).toHaveLength(1);
  expect(work).toEqual({ candidates: 2, comparisons: 1 });
});

it('keeps labels touching across cell boundaries and limits testing to nearby occupied space', () => {
  const style = mvtTheme('light').style('poi', {});
  const captions = Array.from({ length: 480 }, (_, id) => ({
    at: { lng: 40 * (id % 24) + 7, lat: 40 * Math.floor(id / 24) + 10 },
    text: '',
    style,
    source: { sourceLayer: 'poi', id },
    priority: 0,
    marker: true,
    length: Infinity,
  }));
  for (const [id, x] of [
    [480, 20],
    [481, 21],
    [482, 59],
  ]) {
    captions.push({
      ...captions[0],
      source: { sourceLayer: 'poi', id },
      at: { lng: x, lat: 10 },
    });
  }
  const work = { candidates: 0, comparisons: 0 };
  const placed = layoutMvtCaptions(
    {} as CanvasRenderingContext2D,
    [{ captions }],
    ({ lng, lat }) => ({ x: lng, y: lat, inverseDepth: 1 }),
    960,
    800,
    { placement: 'fixed', rotation: 'auto' },
    null,
    work
  );
  expect(placed.map((p) => p.source.id)).toEqual([
    ...Array.from({ length: 480 }, (_, id) => id),
    481,
  ]);
  expect(work.comparisons).toBeLessThan(480 * 8);
});

it('lets a preferred town reclaim space from a city, road and water label until deselected', () => {
  const corners = [
    { x: 10, y: 0 },
    { x: 20, y: 10 },
    { x: 0, y: 10 },
    { x: 10, y: 20 },
  ];
  const items = ['city', 'lake', 'road', 'town'].map((id, i) => ({
    id,
    corners,
    layout: { group: 'names', priority: 4 - i, preferredId: '' },
  }));
  const hidden = placeSymbols(items);
  expect(items.filter((s) => !hidden.has(s)).map((s) => s.id)).toEqual([
    'city',
  ]);
  items[3].layout.preferredId = 'town';
  const selected = placeSymbols(items);
  expect(items.filter((s) => !selected.has(s)).map((s) => s.id)).toEqual([
    'town',
  ]);
  expect(placeSymbols(items.slice(0, 3)).has(items[0])).toBe(false);
  expect(insideSymbol(corners, { x: 10, y: 10 })).toBe(true);
  expect(insideSymbol(corners, { x: 1, y: 1 })).toBe(false);
});
