// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createExtrusionFeatureIndices,
  createExtrusionFeatureTexture,
} from '../src/extrusion-feature-texture.ts';

it.each([
  [256, 1],
  [257, 2],
  [65536, 2],
  [65537, 4],
])(
  'keeps %i solid feature slots distinguishable with a vertex stride of %i',
  (size, bytes) => {
    const gl = {
      UNSIGNED_BYTE: 1,
      UNSIGNED_SHORT: 2,
      UNSIGNED_INT: 4,
    } as unknown as WebGL2RenderingContext;
    const slots = new Map<number, number>();
    for (let i = 0; i < size; i++) slots.set(2 * i, i);
    const last = size - 1;
    const id = vi.fn((index: number) => index * 2);
    const { indices, type } = createExtrusionFeatureIndices(
      gl,
      [last, last, 0, last],
      id,
      slots
    );
    expect(Array.from(indices)).toEqual(
      [last, last, 0, last].flatMap((value) => [value, value, value])
    );
    expect(indices.byteLength).toBe(12 * bytes);
    expect(type).toBe(bytes);
    expect(id).toHaveBeenCalledTimes(3);
  }
);

it('updates only the changed feature values across rows and restores a cleared height multiplier', () => {
  const writes: { x: number; y: number; values: number[] }[] = [];
  const resource = () => ({}),
    noop = () => {};
  const gl = {
    createTexture: resource,
    createBuffer: resource,
    createVertexArray: resource,
    deleteTexture: noop,
    deleteBuffer: noop,
    deleteVertexArray: noop,
    bindVertexArray: noop,
    bindBuffer: noop,
    bufferData: noop,
    enableVertexAttribArray: noop,
    vertexAttribIPointer: noop,
    getParameter: () => 4,
    activeTexture: noop,
    bindTexture: noop,
    texParameteri: noop,
    texStorage2D: noop,
    texSubImage2D: (
      _target: number,
      _level: number,
      x: number,
      y: number,
      _w: number,
      _h: number,
      _format: number,
      _type: number,
      values: Float32Array
    ) => {
      writes.push({ x, y, values: [...values] });
    },
  } as unknown as WebGL2RenderingContext;
  const ids = Array.from({ length: 8 }, (_, i) => i);
  const table = createExtrusionFeatureTexture(
    gl,
    ids,
    (index) => ids[index],
    new Map(ids.map((id) => [id, id])),
    noop,
    undefined
  );
  try {
    table.set(0, 0);
    table.flush();
    expect(writes.flatMap((w) => w.values)).toEqual([0, 1, 1, 1, 1, 1, 1, 1]);
    writes.length = 0;
    table.set(0, 0.25);
    table.set(7, 2);
    table.flush();
    table.flush();
    expect(writes).toEqual([
      { x: 0, y: 0, values: [0.25] },
      { x: 3, y: 1, values: [2] },
    ]);
    writes.length = 0;
    table.set(7, undefined);
    table.flush();
    expect(writes).toEqual([{ x: 3, y: 1, values: [1] }]);
  } finally {
    table.dispose();
  }
});
