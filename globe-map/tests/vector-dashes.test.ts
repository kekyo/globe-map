// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { vectorPaint } from '../src/vector-paint.ts';

it('retains a private stroke pattern and rejects an invisible dash cycle', () => {
  const pattern: [number, number] = [3, 2];
  const paint = vectorPaint('line', { dash: pattern });
  pattern[0] = 12;
  expect(paint.dash).toEqual([3, 2]);
  expect(() => vectorPaint('line', { dash: [0, 0] })).toThrow();
  expect(() => vectorPaint('fill', { dash: [1, 2] })).toThrow();
});

it('carries stroke distance through bends and patch clipping, including a supplied tile offset', async () => {
  const core = await createCore('scalar');
  const store = createVectorStore(core);
  const output = core.api.gm_vector_output_create();
  try {
    store.commit(
      store.prepare({
        features: [{ id: 'border', properties: {} }],
        paths: [
          {
            feature: 0,
            kind: 'line',
            start: 0,
            count: 3,
            distanceOffsetMeters: 500,
          },
        ],
        coordinates: Float64Array.of(-1, 0, NaN, 0, 0, NaN, 0, 1, NaN),
      })
    );
    const count = core.api.gm_vector_select(
      store.pointer(),
      output,
      -0.2,
      0.8,
      0.5,
      0,
      4
    );
    expect(count).toBe(1);
    const row = core.floats(core.api.gm_vector_packet(output), 16);
    // This patch intersects only the northbound second leg, from latitude .2995.
    const metersPerDegree = (Math.PI * 6378137) / 180;
    expect(row[4]).toBeCloseTo(500 + 1.2995 * metersPerDegree, 1);
    expect(row[5]).toBeCloseTo(0.501 * metersPerDegree, 1);
  } finally {
    core.api.gm_vector_output_destroy(output);
    store.dispose();
  }
});

it.each([
  [80, 160, 0],
  [80, 160, 10],
  [160, 80, 10],
])(
  'preserves the ground length and clipped prefix of a high-latitude Mercator line (%i, %i, %i)',
  async (startY, endY, deltaLng) => {
    const core = await createCore('scalar'),
      store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    const radians = Math.PI / 180,
      radius = 6378137;
    const latitude = (y: number) => Math.atan(Math.sinh(y * radians));
    // A straight Mercator segment makes a constant angle with the meridian.
    const distance = (y: number) =>
      radius *
      Math.abs(latitude(y) - latitude(startY)) *
      Math.hypot(1, deltaLng / (endY - startY));
    const x = (y: number) =>
      -deltaLng / 2 + (deltaLng * (y - startY)) / (endY - startY);
    const part = (fromY: number) => {
      store.commit(
        store.prepare({
          space: {
            projection: 'web-mercator',
            z: 0,
            x: 0,
            y: 0,
            extent: 360000,
          },
          features: [{ id: 'border', properties: {} }],
          paths: [
            {
              feature: 0,
              kind: 'line',
              start: 0,
              count: 2,
              distanceOffsetMeters: distance(fromY),
            },
          ],
          coordinates: Float64Array.from(
            [fromY, endY].flatMap((y) => [
              (180 + x(y)) * 1000,
              (180 - y) * 1000,
              NaN,
            ])
          ),
        })
      );
    };
    const select = (west: number, north: number, span: number) => {
      expect(
        core.api.gm_vector_select(
          store.pointer(),
          output,
          west,
          north,
          span,
          0,
          4
        )
      ).toBe(1);
      const row = core.floats(core.api.gm_vector_packet(output), 16);
      const northY = Math.asinh(Math.tan(north * radians)) / radians;
      return {
        start: northY - row[1] * span,
        end: northY - row[3] * span,
        prefix: row[4],
        length: row[5],
      };
    };
    try {
      part(startY);
      expect(select(-20, 85, 45).length).toBeCloseTo(distance(endY), 0);
      const clipped = select(-1.5, 76, 2);
      expect(clipped.prefix).toBeCloseTo(distance(clipped.start), 0);
      expect(clipped.length).toBeCloseTo(
        distance(clipped.end) - distance(clipped.start),
        0
      );
      part(startY < endY ? 100 : 140);
      const split = select(-1.5, 76, 2);
      expect(split.prefix).toEqual(clipped.prefix);
      expect(split.length).toEqual(clipped.length);
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);
