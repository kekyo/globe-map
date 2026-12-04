// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { readVectorFixture } from './vector-fixture.ts';

it.each([
  [11, 1818, 807],
  [0, 0, 0],
])(
  'renders the quantized coastline from %s/%s/%s, including rings touching at tile precision',
  async (z, x, y) => {
    const [data] = await readVectorFixture([z, x, y, 'water'].join('-'));
    const core = await createCore('scalar'),
      store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    try {
      store.commit(store.prepare(data));
      const n = 2 ** z,
        span = 360 / n;
      expect(
        core.api.gm_vector_select(
          store.pointer(),
          output,
          x * span - 180,
          (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
          span,
          0,
          3
        )
      ).toBeGreaterThan(0);
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);

it.each([
  { z: 6, x: 55, y: 25, layer: 'water', filled: [true, true, true, false] },
  {
    z: 13,
    x: 7274,
    y: 3224,
    layer: 'building',
    filled: [true, false, true, true],
  },
] as const)(
  'keeps the filled areas and gaps of the detailed $layer tile $z/$x/$y',
  async ({ z, x, y, layer, filled }) => {
    const [data] = await readVectorFixture([z, x, y, layer].join('-'));
    const core = await createCore('scalar'),
      store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    try {
      store.commit(store.prepare(data));
      const span = 360 / 2 ** z;
      const north =
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) /
        Math.PI;
      const count = core.api.gm_vector_select(
        store.pointer(),
        output,
        x * span - 180,
        north,
        span,
        0,
        3
      );
      const triangles = core.floats(
        core.api.gm_vector_packet(output),
        count * 16
      );
      const coverage = [512.3, 1536.3, 2048.3, 3584.3].map((column) => {
        const px = column / 4096,
          py = 1024.4 / 4096;
        for (let i = 0; i < triangles.length; i += 16) {
          const signs = [0, 2, 4].map((a) => {
            const b = (a + 2) % 6;
            return (
              (triangles[i + b] - triangles[i + a]) *
                (py - triangles[i + a + 1]) -
              (triangles[i + b + 1] - triangles[i + a + 1]) *
                (px - triangles[i + a])
            );
          });
          if (signs.every((s) => s >= 0) || signs.every((s) => s <= 0))
            return true;
        }
        return false;
      });
      expect(coverage).toEqual(filled);
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);
