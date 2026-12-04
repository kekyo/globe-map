// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { copyResidentGeometry } from './terrain-resident-geometry.ts';

// Explicit WASM32 fixture layout from geometry.h/raster.h. Addresses can change
// without changing the observable geometry payload or selected tuple order.
const fixture = (offset: number, count: number) => {
  const memory = { buffer: new ArrayBuffer(32768) };
  const info = 64 + offset,
    descriptor = 128 + offset;
  new Float64Array(memory.buffer, info, 8).set([
    count,
    count * 3,
    count * 3,
    count,
    0,
    0,
    1234,
    5678,
  ]);
  const origins = [-0, 6378137.25, -0.125];
  const bounds = [-180, 90, 0, -90];
  const vertex = Float32Array.from({ length: 42 }, (_, at) =>
    at === 0 ? -0 : at + 0.25
  );
  const indices = new Uint32Array([0, 2, 1]);
  const expected = [];
  for (let index = 0; index < count; index++) {
    const record = descriptor + index * 96,
      mesh = offset + 512 + index * 2048;
    const vertices = mesh + 256,
      connectivity = mesh + 512;
    new Uint32Array(memory.buffer, record, 10).set([
      index + 7,
      mesh,
      2,
      index + 1,
      1,
      5,
      3,
      3,
      vertices,
      connectivity,
    ]);
    new Float64Array(memory.buffer, record + 40, 7).set([
      ...origins,
      ...bounds,
    ]);
    new Float64Array(memory.buffer, mesh, 3).set(origins);
    new Uint32Array(memory.buffer, mesh + 24, 4).set([
      3,
      3,
      vertices,
      connectivity,
    ]);
    new Float32Array(memory.buffer, vertices, 42).set(vertex);
    new Uint32Array(memory.buffer, connectivity, 3).set(indices);
    const normalized = new ArrayBuffer(84);
    new Uint32Array(normalized, 0, 7).set([
      index + 7,
      2,
      index + 1,
      1,
      5,
      3,
      3,
    ]);
    // Offset28 is deliberately not Float64-aligned. Copy the seven doubles as bytes.
    new Uint8Array(normalized, 28, 56).set(
      new Uint8Array(Float64Array.from([...origins, ...bounds]).buffer)
    );
    expected.push({
      descriptor: new Uint8Array(normalized),
      vertices: new Uint8Array(vertex.buffer).slice(),
      indices: new Uint8Array(indices.buffer).slice(),
    });
  }
  const core = {
    memory,
    api: {
      gm_geometry_info: (_owner: number) => info,
      gm_geometry_patches: (_owner: number) => descriptor,
    },
  };
  return { core, info, descriptor, expected };
};

it('copies every descriptor value, all14 vertex planes and connectivity bits', () => {
  const value = fixture(0, 1),
    result = copyResidentGeometry(value.core, 1);
  expect(result.metadata).toEqual({
    patches: 1,
    vertices: 3,
    indices: 3,
    triangles: 1,
    selected: 1,
    splits: 0,
    limited: false,
  });
  expect(result.byteLength).toBe(84 + 42 * 4 + 3 * 4);
  expect(result.patches[0]).toMatchObject({
    index: 0,
    identity: 7,
    tuple: [2, 1, 1, 5],
    vertexCount: 3,
    indexCount: 3,
  });
  for (const part of ['descriptor', 'vertices', 'indices'] as const)
    expect(result.patches[0][part]).toEqual(value.expected[0][part]);
});

it('compares geometry independently of native addresses and acceleration charge', () => {
  const a = fixture(0, 1),
    b = fixture(8192, 1);
  new Float64Array(b.core.memory.buffer, b.info, 8)[7] += 24;
  expect(copyResidentGeometry(a.core, 1)).toEqual(
    copyResidentGeometry(b.core, 1)
  );
});

it('owns its copied bytes after native storage changes or its buffer is replaced', () => {
  const value = fixture(0, 1),
    result = copyResidentGeometry(value.core, 1);
  const old = value.core.memory.buffer;
  new Uint8Array(old).fill(0);
  value.core.memory.buffer = new ArrayBuffer(65536);
  for (const part of ['descriptor', 'vertices', 'indices'] as const) {
    expect(result.patches[0][part]).toEqual(value.expected[0][part]);
    expect(result.patches[0][part].buffer).not.toBe(old);
  }
});

it('preserves committed tuple and patch order without sorting', () => {
  const value = fixture(0, 2),
    bytes = new Uint8Array(value.core.memory.buffer, value.descriptor, 192);
  const first = bytes.slice(0, 96);
  bytes.copyWithin(0, 96, 192);
  bytes.set(first, 96);
  new Float64Array(value.core.memory.buffer, value.info, 8)[5] = 1;
  const result = copyResidentGeometry(value.core, 1);
  expect(result.metadata.limited).toBe(true);
  expect(result.patches.map((patch) => patch.identity)).toEqual([8, 7]);
  expect(result.patches.map((patch) => patch.tuple)).toEqual([
    [2, 2, 1, 5],
    [2, 1, 1, 5],
  ]);
  expect(result.patches[0].descriptor).toEqual(value.expected[1].descriptor);
});

it('rejects out-of-contract totals, pointer ranges and descriptor/mesh disagreement', () => {
  const oversized = fixture(0, 1);
  new Float64Array(oversized.core.memory.buffer, oversized.info, 8)[1] = 262145;
  expect(() => copyResidentGeometry(oversized.core, 1)).toThrow(RangeError);
  const pointer = fixture(0, 1);
  new Uint32Array(pointer.core.memory.buffer, pointer.descriptor, 10)[1] =
    32768;
  expect(() => copyResidentGeometry(pointer.core, 1)).toThrow(RangeError);
  const mismatch = fixture(0, 1);
  new Uint32Array(mismatch.core.memory.buffer, mismatch.descriptor, 10)[6] = 2;
  expect(() => copyResidentGeometry(mismatch.core, 1)).toThrow(RangeError);
});

it('rejects a heap replacement between borrowed getter calls', () => {
  const value = fixture(0, 1);
  value.core.api.gm_geometry_patches = () => {
    value.core.memory.buffer = new ArrayBuffer(65536);
    return value.descriptor;
  };
  expect(() => copyResidentGeometry(value.core, 1)).toThrow(
    'Geometry heap changed during discovery.'
  );
});
