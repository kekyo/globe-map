// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import type {
  ResidentGeometryBytes,
  ResidentPatchBytes,
} from './terrain-resident-geometry.ts';
import { decodeResidentGeometry } from './terrain-resident-quality-reference.ts';
import { createMeshQualityOracle } from './terrain-mesh-quality-oracle.ts';
import {
  createIndependentCameraRay,
  intersectReferenceTriangle,
} from './terrain-quality-picking-oracle.ts';
import type {
  ReferenceTriangle,
  ReferenceVector,
} from './terrain-quality-picking-oracle.ts';

const radius = 6378137;
const byteView = (bytes: Uint8Array<ArrayBuffer>) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
// Deliberately unaligned subarrays ensure the decoder respects every byteOffset.
const storage = (length: number) =>
  new Uint8Array(length + 8).subarray(3, length + 3);
const patch = (
  identity: number,
  tuple: readonly number[],
  origin: ReferenceVector,
  local: readonly ReferenceVector[],
  drawing: readonly ReferenceVector[],
  uv: readonly (readonly [number, number])[],
  indices: readonly number[]
): ResidentPatchBytes => {
  const n = local.length,
    descriptor = storage(84),
    vertices = storage(n * 56),
    connectivity = storage(indices.length * 4);
  const header = byteView(descriptor),
    values = byteView(vertices),
    order = byteView(connectivity);
  [identity, ...tuple, n, indices.length].forEach((value, word) =>
    header.setUint32(word * 4, value, true)
  );
  [...origin, -180, 90, 180, -90].forEach((value, index) =>
    header.setFloat64(28 + index * 8, value, true)
  );
  for (let i = 0; i < n; i++) {
    const high = drawing[i].map(Math.fround),
      low = drawing[i].map((value, axis) => Math.fround(value - high[axis]));
    const planes = [...local[i], ...uv[i], 1, 0, 0, ...high, ...low];
    planes.forEach((value, plane) =>
      values.setFloat32((plane * n + i) * 4, value, true)
    );
  }
  indices.forEach((value, index) => order.setUint32(index * 4, value, true));
  return {
    index: 0,
    identity,
    tuple,
    vertexCount: n,
    indexCount: indices.length,
    descriptor,
    vertices,
    indices: connectivity,
  };
};
const copied = (
  patches: readonly ResidentPatchBytes[],
  limited: boolean
): ResidentGeometryBytes => {
  const vertices = patches.reduce((sum, p) => sum + p.vertexCount, 0);
  const indices = patches.reduce((sum, p) => sum + p.indexCount, 0);
  return {
    metadata: {
      patches: patches.length,
      vertices,
      indices,
      triangles: indices / 3,
      selected: patches.length,
      splits: 0,
      limited,
    },
    patches: patches.map((p, index) => ({ ...p, index })),
    byteLength: patches.reduce(
      (sum, p) =>
        sum +
        p.descriptor.byteLength +
        p.vertices.byteLength +
        p.indices.byteLength,
      0
    ),
  };
};
const sample = () =>
  copied(
    [
      patch(
        19,
        [2, 5, 1, 7],
        [radius + 0.25, -0, -0.125],
        [
          [0.5, -1, 0.25],
          [2, 4, 8],
          [-2, 0.5, 1],
        ],
        [
          [radius + 8.25, 2.5, -7.125],
          [radius - 2, 6, 7],
          [radius + 3, 4, 5],
        ],
        [
          [0, 0.25],
          [0.5, 0.5],
          [1, 0.75],
        ],
        [2, 0, 1]
      ),
    ],
    false
  );
const world = (lng: number, lat: number, height: number): ReferenceVector => {
  const a = (lng * Math.PI) / 180,
    b = (lat * Math.PI) / 180;
  return [
    (radius + height) * Math.cos(b) * Math.cos(a),
    (radius + height) * Math.cos(b) * Math.sin(a),
    (radius + height) * Math.sin(b),
  ];
};
const spherical = (
  coordinates: readonly (readonly [number, number])[],
  indices: readonly number[],
  height: number
) => {
  const points = coordinates.map(([lng, lat]) => world(lng, lat, height));
  return copied(
    [
      patch(
        31,
        [0, 1, 0, 1],
        [radius, 0, 0],
        points.map((p): ReferenceVector => [p[0] - radius, p[1], p[2]]),
        points,
        coordinates.map(([lng, lat]): readonly [number, number] => [
          lng / 180,
          (90 - lat) / 180,
        ]),
        indices
      ),
    ],
    false
  );
};
const feedDrawing = (
  source: ResidentGeometryBytes,
  oracle: ReturnType<typeof createMeshQualityOracle>
): void => {
  for (const p of decodeResidentGeometry(source).patches)
    for (let i = 0; i < p.indices.length; i += 3) {
      const a = p.indices[i],
        b = p.indices[i + 1],
        c = p.indices[i + 2];
      oracle.add(
        [p.drawingWorld[a], p.drawingWorld[b], p.drawingWorld[c]],
        [p.keys[a], p.keys[b], p.keys[c]]
      );
    }
};

it('decodes unaligned normalized bytes into distinct ground/drawing coordinates and original indices', () => {
  const source = sample(),
    result = decodeResidentGeometry(source),
    p = result.patches[0];
  expect(p.identity).toBe(19);
  expect(p.tuple).toEqual([2, 5, 1, 7]);
  expect(p.origin).toEqual([radius + 0.25, -0, -0.125]);
  expect(Object.is(p.origin[1], -0)).toBe(true);
  expect(p.bounds).toEqual([-180, 90, 180, -90]);
  expect(p.groundWorld).toEqual([
    [radius + 0.75, -1, 0.125],
    [radius + 2.25, 4, 7.875],
    [radius - 1.75, 0.5, 0.875],
  ]);
  expect(p.drawingWorld).toEqual([
    [radius + 8.25, 2.5, -7.125],
    [radius - 2, 6, 7],
    [radius + 3, 4, 5],
  ]);
  // At Earth scale Float32 spacing is0.5m; the first x high rounds down at the half-step tie.
  expect(p.drawingHighLow).toEqual([
    [radius + 8, 2.5, -7.125, 0.25, 0, 0],
    [radius - 2, 6, 7, 0, 0, 0],
    [radius + 3, 4, 5, 0, 0, 0],
  ]);
  expect(p.normals).toEqual([
    [1, 0, 0],
    [1, 0, 0],
    [1, 0, 0],
  ]);
  expect(p.indices).toEqual([2, 0, 1]);
  expect(p.keys).toEqual(['1.25:0.3125', '1.375:0.375', '1.5:0.4375']);
  expect(result.metadata).toEqual(source.metadata);
});

it('owns numerical results after copied storage changes and preserves committed order and limited', () => {
  const a = sample().patches[0],
    b = { ...sample().patches[0], identity: 7 };
  byteView(b.descriptor).setUint32(0, 7, true);
  const source = copied([a, b], true),
    result = decodeResidentGeometry(source);
  expect(result.patches.map((p) => p.identity)).toEqual([19, 7]);
  expect(result.patches.map((p) => p.index)).toEqual([0, 1]);
  expect(result.metadata.limited).toBe(true);
  expect(result.metadata).not.toBe(source.metadata);
  for (const p of source.patches) {
    p.descriptor.fill(0);
    p.vertices.fill(0);
    p.indices.fill(0);
  }
  expect(result.patches[0].groundWorld[0]).toEqual([radius + 0.75, -1, 0.125]);
  expect(result.patches[1].drawingWorld[0]).toEqual([
    radius + 8.25,
    2.5,
    -7.125,
  ]);
  expect(result.patches[1].drawingHighLow[0]).toEqual([
    radius + 8,
    2.5,
    -7.125,
    0.25,
    0,
    0,
  ]);
  expect(result.patches[1].indices).toEqual([2, 0, 1]);
});

it('rejects broken aggregate/header counts, payload lengths, connectivity and nonfinite values', () => {
  const total = sample();
  expect(() =>
    decodeResidentGeometry({
      ...total,
      metadata: { ...total.metadata, vertices: 4 },
    })
  ).toThrow(RangeError);
  const header = sample();
  byteView(header.patches[0].descriptor).setUint32(20, 4, true);
  expect(() => decodeResidentGeometry(header)).toThrow(RangeError);
  const short = sample();
  expect(() =>
    decodeResidentGeometry({
      ...short,
      patches: [
        { ...short.patches[0], vertices: short.patches[0].vertices.slice(4) },
      ],
    })
  ).toThrow(RangeError);
  const index = sample();
  byteView(index.patches[0].indices).setUint32(0, 3, true);
  expect(() => decodeResidentGeometry(index)).toThrow(RangeError);
  const invalid = sample();
  byteView(invalid.patches[0].vertices).setFloat32(0, Infinity, true);
  expect(() => decodeResidentGeometry(invalid)).toThrow(RangeError);
});

it('uses the same geographic keys at longitude wrap and both poles', () => {
  const local: readonly ReferenceVector[] = [
    [0, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const drawing: readonly ReferenceVector[] = [
    [radius, 0, 0],
    [radius, 1, 0],
    [radius, 0, 1],
  ];
  const source = copied(
    [
      patch(
        8,
        [0, 1, 0, 1],
        [radius, 0, 0],
        local,
        drawing,
        [
          [1, 0.5],
          [0.25, 0],
          [0.25, 1],
        ],
        [0, 1, 2]
      ),
      patch(
        9,
        [0, 0, 0, 1],
        [radius, 0, 0],
        local,
        drawing,
        [
          [0, 0.5],
          [0.75, 0],
          [0.75, 1],
        ],
        [0, 1, 2]
      ),
    ],
    false
  );
  const [a, b] = decodeResidentGeometry(source).patches;
  expect(a.keys).toEqual(['0:0.5', 'pole:0', 'pole:1']);
  expect(b.keys).toEqual(a.keys);
});

it('feeds the existing continuity oracle so an unmatched split edge is detected', () => {
  // Rotated version of the established edge-control fixture; outer edges stay outside the viewport.
  const coordinates = [
    [0.8, -0.2],
    [1.02, -0.2],
    [1.02, 0.2],
    [0.8, 0.2],
    [1.2, -0.2],
    [1.2, 0.2],
    [1.02, 0],
  ] as const;
  for (const stitched of [false, true]) {
    const indices = [
      ...(stitched ? [0, 1, 6, 0, 6, 3, 6, 2, 3] : [0, 1, 2, 0, 2, 3]),
      1,
      4,
      6,
      4,
      5,
      6,
      5,
      2,
      6,
    ];
    const oracle = createMeshQualityOracle(
      { lng: 1, lat: 0, z: 20000, width: 1000, height: 800, fov: 45, dpr: 1 },
      () => 0
    );
    feedDrawing(spherical(coordinates, indices, 0), oracle);
    expect(oracle.topology().unpairedVisibleEdges).toBe(stitched ? 0 : 3);
    expect(oracle.topology().nonManifoldVisibleEdges).toBe(0);
  }
});

it('feeds the independent drawing oracle so a displaced triangle is not treated as exact terrain', () => {
  // Existing oracle control separates an undisplaced sphere sample from a100m displacement.
  // The0.075 threshold is this established negative control, never a new picking tolerance.
  for (const height of [0, 100]) {
    const oracle = createMeshQualityOracle(
      { lng: 0, lat: 0, z: 20000, width: 1000, height: 800, fov: 45, dpr: 1 },
      () => 0
    );
    feedDrawing(
      spherical(
        [
          [0.03, 0],
          [0.04, 0],
          [0.03, 0.01],
        ],
        [0, 1, 2],
        height
      ),
      oracle
    );
    oracle.dense(8);
    oracle.probe(0.033, 0.003);
    expect(oracle.statistics.uncoveredProbes).toBe(0);
    expect(oracle.statistics.referenceProbes).toBe(1);
    expect(oracle.statistics.triangleProbes).toBe(45);
    if (height === 0)
      expect(oracle.statistics.maximumPixels).toBeLessThan(0.075);
    else expect(oracle.statistics.maximumPixels).toBeGreaterThan(0.075);
  }
});

it('feeds explicit camera rays the ground triangle without substituting drawing coordinates', () => {
  const local: readonly ReferenceVector[] = [
    [0, -1, -1],
    [0, 1, -1],
    [0, 0, 1],
  ];
  const drawing: readonly ReferenceVector[] = local.map(
    (p): ReferenceVector => [radius + 2, p[1], p[2]]
  );
  const source = copied(
    [
      patch(
        2,
        [0, 1, 0, 1],
        [radius, 0, 0],
        local,
        drawing,
        [
          [0, 0.25],
          [0.5, 0.25],
          [0.25, 0.75],
        ],
        [0, 1, 2]
      ),
    ],
    false
  );
  const p = decodeResidentGeometry(source).patches[0];
  const ray = createIndependentCameraRay(
    {
      lng: 0,
      lat: 0,
      z: 10,
      bearing: 0,
      pitch: 0,
      width: 100,
      height: 100,
      fov: 90,
      radius,
      near: 1,
      far: 20,
    },
    50,
    50
  );
  expect(ray).not.toBeNull();
  if (!ray) throw new Error('The explicit center ray must exist.');
  const triangle = (
    positions: readonly ReferenceVector[]
  ): ReferenceTriangle => [
    positions[p.indices[0]],
    positions[p.indices[1]],
    positions[p.indices[2]],
  ];
  const ground = intersectReferenceTriangle(ray, triangle(p.groundWorld));
  expect(ground).toMatchObject({
    kind: 'hit',
    location: 'interior',
    distance: 10,
    point: [radius, 0, 0],
    barycentric: [0.25, 0.25, 0.5],
  });
  expect(
    intersectReferenceTriangle(ray, triangle(p.drawingWorld))
  ).toMatchObject({ kind: 'hit', distance: 8, point: [radius + 2, 0, 0] });
});
