// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createIndependentCameraRay,
  intersectReferenceSphere,
  intersectReferenceTriangle,
  nearestReferenceTriangle,
} from './terrain-quality-picking-oracle.ts';
import type {
  ExplicitPickingView,
  ReferenceTriangle,
  ReferenceVector,
} from './terrain-quality-picking-oracle.ts';

const view: ExplicitPickingView = {
  lng: 0,
  lat: 0,
  z: 2,
  bearing: 0,
  pitch: 0,
  width: 4,
  height: 4,
  fov: 90,
  radius: 10,
  near: 1,
  far: 30,
};
const plane: ReferenceTriangle = [
  [10, -2, -2],
  [10, 2, -2],
  [10, 0, 2],
];

it('derives the equatorial center ray and distance limits from explicit inputs', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  expect(ray.origin).toEqual([12, 0, 0]);
  expect(ray.direction).toEqual([-1, 0, 0]);
  expect(ray.depthToDistance).toBe(1);
  expect(ray.minimumDistance).toBe(1);
  expect(ray.maximumDistance).toBe(30);
});

it('rotates cardinal longitude and pole center rays without native metadata', () => {
  const cases: readonly (readonly [number, number, ReferenceVector])[] = [
    [90, 0, [0, 1, 0]],
    [-180, 0, [-1, 0, 0]],
    [0, 90, [0, 0, 1]],
    [0, -90, [0, 0, -1]],
  ];
  for (const [lng, lat, outward] of cases) {
    const ray = createIndependentCameraRay({ ...view, lng, lat }, 2, 2)!;
    for (let axis = 0; axis < 3; ++axis) {
      expect(ray.origin[axis]).toBeCloseTo(12 * outward[axis], 12);
      expect(ray.direction[axis]).toBeCloseTo(-outward[axis], 12);
    }
  }
});

it('tilts the center ray toward north and then toward the east heading', () => {
  const north = createIndependentCameraRay({ ...view, pitch: 30 }, 2, 2)!;
  const east = createIndependentCameraRay(
    { ...view, pitch: 30, bearing: 90 },
    2,
    2
  )!;
  expect(north.direction[0]).toBeCloseTo(-Math.sqrt(3) / 2, 12);
  expect(north.direction[1]).toBe(0);
  expect(north.direction[2]).toBeCloseTo(0.5, 12);
  expect(east.direction[0]).toBeCloseTo(-Math.sqrt(3) / 2, 12);
  expect(east.direction[1]).toBeCloseTo(0.5, 12);
  expect(east.direction[2]).toBeCloseTo(0, 12);
});

it('uses CSS up/right slopes and converts off-center depth limits to ray distances', () => {
  const ray = createIndependentCameraRay(view, 4, 0)!;
  for (let axis = 0; axis < 3; ++axis)
    expect(ray.direction[axis]).toBeCloseTo(
      (axis === 0 ? -1 : 1) / Math.sqrt(3),
      12
    );
  expect(ray.depthToDistance).toBeCloseTo(Math.sqrt(3), 12);
  expect(ray.minimumDistance).toBeCloseTo(Math.sqrt(3), 12);
  expect(ray.maximumDistance).toBeCloseTo(30 * Math.sqrt(3), 12);
});

it('uses vertical FOV for a rectangular CSS viewport and rotates horizontal bearing', () => {
  const ray = createIndependentCameraRay(
    { ...view, width: 8, bearing: 90 },
    6,
    2
  )!;
  expect(ray.direction[0]).toBeCloseTo(-1 / Math.sqrt(2), 12);
  expect(ray.direction[1]).toBeCloseTo(0, 12);
  expect(ray.direction[2]).toBeCloseTo(-1 / Math.sqrt(2), 12);
});

it('accepts closed viewport edges and rejects nonfinite or outside CSS coordinates', () => {
  expect(createIndependentCameraRay(view, 0, 0)).not.toBeNull();
  expect(createIndependentCameraRay(view, 4, 4)).not.toBeNull();
  for (const [x, y] of [
    [-1, 2],
    [5, 2],
    [2, -1],
    [2, 5],
    [NaN, 2],
    [2, Infinity],
  ])
    expect(createIndependentCameraRay(view, x, y)).toBeNull();
});

it('rejects invalid explicit views instead of inventing altitude or pitch corrections', () => {
  const invalid: readonly Partial<ExplicitPickingView>[] = [
    { radius: 0 },
    { z: -10 },
    { lat: 91 },
    { pitch: -1 },
    { pitch: 90 },
    { width: 0 },
    { height: 0 },
    { fov: 0 },
    { fov: 180 },
    { near: 0 },
    { far: 1 },
    { bearing: NaN },
  ];
  for (const change of invalid)
    expect(() =>
      createIndependentCameraRay({ ...view, ...change }, 2, 2)
    ).toThrow(RangeError);
  // Negative altitude itself is valid when the caller's effective datum permits it.
  expect(createIndependentCameraRay({ ...view, z: -1 }, 2, 2)!.origin[0]).toBe(
    9
  );
});

it('intersects a planar interior with independent signed-area coordinates', () => {
  const hit = intersectReferenceTriangle(
    createIndependentCameraRay(view, 2, 2)!,
    plane
  );
  expect(hit).toEqual({
    kind: 'hit',
    location: 'interior',
    distance: 2,
    point: [10, 0, 0],
    barycentric: [0.25, 0.25, 0.5],
    incidenceCosine: 1,
    areaToLongestEdgeSquared: 0.8,
  });
});

it('accepts both triangle windings without backface culling', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  const reversed = intersectReferenceTriangle(ray, [
    plane[2],
    plane[1],
    plane[0],
  ]);
  expect(reversed).toMatchObject({
    kind: 'hit',
    location: 'interior',
    distance: 2,
    point: [10, 0, 0],
    barycentric: [0.5, 0.25, 0.25],
  });
});

it('rejects plane intersections outside a triangle or behind the eye', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  expect(
    intersectReferenceTriangle(ray, [
      [10, 1, 1],
      [10, 2, 1],
      [10, 1, 2],
    ])
  ).toEqual({ kind: 'miss' });
  expect(
    intersectReferenceTriangle(ray, [
      [13, -2, -2],
      [13, 2, -2],
      [13, 0, 2],
    ])
  ).toEqual({ kind: 'miss' });
});

it('clips triangle intersections at the closed near/far interval', () => {
  for (const clip of [
    { near: 3, far: 4 },
    { near: 1, far: 1.5 },
  ])
    expect(
      intersectReferenceTriangle(
        createIndependentCameraRay({ ...view, ...clip }, 2, 2)!,
        plane
      )
    ).toEqual({ kind: 'miss' });
  for (const clip of [
    { near: 2, far: 3 },
    { near: 1, far: 2 },
  ])
    expect(
      intersectReferenceTriangle(
        createIndependentCameraRay({ ...view, ...clip }, 2, 2)!,
        plane
      )
    ).toMatchObject({ kind: 'hit', distance: 2 });
});

it('classifies exact degenerate and parallel triangles separately', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  expect(
    intersectReferenceTriangle(ray, [
      [10, 0, 0],
      [10, 1, 0],
      [10, 2, 0],
    ])
  ).toEqual({ kind: 'degenerate' });
  expect(
    intersectReferenceTriangle(ray, [
      [9, 1, -1],
      [11, 1, -1],
      [10, 1, 1],
    ])
  ).toEqual({ kind: 'parallel' });
});

it('exposes exact edge and vertex hits as boundary results', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  for (const triangle of [
    [
      [10, 0, -2],
      [10, 2, 0],
      [10, 0, 2],
    ],
    [
      [10, 0, 0],
      [10, 2, 0],
      [10, 0, 2],
    ],
  ] as const)
    expect(intersectReferenceTriangle(ray, triangle)).toMatchObject({
      kind: 'hit',
      location: 'boundary',
      distance: 2,
    });
});

it('selects the nearest triangle independently of input order', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  const farther: ReferenceTriangle = [
    [8, -2, -2],
    [8, 2, -2],
    [8, 0, 2],
  ];
  const middle: ReferenceTriangle = [
    [9, -2, -2],
    [9, 2, -2],
    [9, 0, 2],
  ];
  expect(nearestReferenceTriangle(ray, [farther, plane, middle])).toMatchObject(
    { hit: { distance: 2, point: [10, 0, 0] }, triangleIndices: [1] }
  );
  expect(nearestReferenceTriangle(ray, [middle, farther, plane])).toMatchObject(
    { hit: { distance: 2 }, triangleIndices: [2] }
  );
  expect(nearestReferenceTriangle(ray, [])).toEqual({
    hit: null,
    triangleIndices: [],
  });
});

it('retains exact nearest ties and a nearer boundary instead of hiding either', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  const boundary: ReferenceTriangle = [
    [11, 0, -2],
    [11, 2, 0],
    [11, 0, 2],
  ];
  expect(nearestReferenceTriangle(ray, [plane, boundary])).toMatchObject({
    hit: { distance: 1, location: 'boundary' },
    triangleIndices: [1],
  });
  expect(
    nearestReferenceTriangle(ray, [plane, [plane[2], plane[1], plane[0]]])
  ).toMatchObject({ hit: { distance: 2 }, triangleIndices: [0, 1] });
});

it('uses ray distance rather than view depth when clipping an off-center triangle', () => {
  const triangle: ReferenceTriangle = [
    [10, 0, -2],
    [10, 4, -2],
    [10, 2, 2],
  ];
  const hit = intersectReferenceTriangle(
    createIndependentCameraRay({ ...view, near: 1.9, far: 2.1 }, 4, 2)!,
    triangle
  );
  expect(hit.kind).toBe('hit');
  if (hit.kind !== 'hit') throw new Error('Expected the planar interior.');
  expect(hit.distance).toBeCloseTo(2 * Math.sqrt(2), 12);
  expect(hit.point[0]).toBeCloseTo(10, 12);
  expect(hit.point[1]).toBeCloseTo(2, 12);
  expect(hit.point[2]).toBe(0);
  expect(
    intersectReferenceTriangle(
      createIndependentCameraRay({ ...view, near: 2.1, far: 3 }, 4, 2)!,
      triangle
    )
  ).toEqual({ kind: 'miss' });
});

it('hits a plane from a hand-computable tilted camera', () => {
  const ray = createIndependentCameraRay({ ...view, pitch: 30 }, 2, 2)!;
  const hit = intersectReferenceTriangle(ray, [
    [10, -4, -4],
    [10, 4, -4],
    [10, 0, 4],
  ]);
  expect(hit.kind).toBe('hit');
  if (hit.kind !== 'hit') throw new Error('Expected a tilted-camera interior.');
  expect(hit.location).toBe('interior');
  expect(hit.distance).toBeCloseTo(4 / Math.sqrt(3), 12);
  expect(hit.point[2]).toBeCloseTo(2 / Math.sqrt(3), 12);
  expect(hit.incidenceCosine).toBeCloseTo(Math.sqrt(3) / 2, 12);
});

it('preserves a tilted plane interior after an Earth-scale translation', () => {
  const offset = 6378137;
  for (const radius of [10, offset]) {
    const ray = createIndependentCameraRay({ ...view, radius, z: 10 }, 2, 2)!;
    const hit = intersectReferenceTriangle(ray, [
      [radius, -2, -2],
      [radius + 2, 2, -2],
      [radius - 2, 0, 2],
    ]);
    expect(hit).toMatchObject({
      kind: 'hit',
      location: 'interior',
      distance: 10.5,
      point: [radius - 0.5, 0, 0],
      barycentric: [0.25, 0.25, 0.5],
    });
  }
});

it('rejects nonfinite triangle coordinates instead of returning a false hit', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  expect(() =>
    intersectReferenceTriangle(ray, [[NaN, 0, 0], plane[1], plane[2]])
  ).toThrow(RangeError);
});

it('finds analytic sphere entry and exit roots within explicit clipping', () => {
  const near = intersectReferenceSphere(
    createIndependentCameraRay(view, 2, 2)!,
    10
  );
  expect(near).toEqual({
    kind: 'hit',
    distance: 2,
    point: [10, 0, 0],
    incidenceCosine: 1,
  });
  const far = intersectReferenceSphere(
    createIndependentCameraRay({ ...view, near: 3 }, 2, 2)!,
    10
  );
  expect(far).toEqual({
    kind: 'hit',
    distance: 22,
    point: [-10, 0, 0],
    incidenceCosine: 1,
  });
  expect(
    intersectReferenceSphere(
      createIndependentCameraRay({ ...view, near: 3, far: 21 }, 2, 2)!,
      10
    )
  ).toBeNull();
});

it('finds the positive exit when the eye starts inside a constant-radius sphere', () => {
  const hit = intersectReferenceSphere(
    createIndependentCameraRay(view, 2, 2)!,
    13
  );
  expect(hit).toEqual({
    kind: 'hit',
    distance: 25,
    point: [-13, 0, 0],
    incidenceCosine: 1,
  });
});

it('finds both roots of an off-center sphere ray with a 3-4-5 direction', () => {
  const oblique = {
    ...view,
    radius: 4,
    z: 1,
    fov: (2 * Math.atan(3 / 4) * 180) / Math.PI,
    near: 0.1,
    far: 20,
  };
  const entry = intersectReferenceSphere(
    createIndependentCameraRay(oblique, 4, 2)!,
    4
  )!;
  const exit = intersectReferenceSphere(
    createIndependentCameraRay({ ...oblique, near: 2 }, 4, 2)!,
    4
  )!;
  expect(entry.distance).toBeCloseTo(4 - Math.sqrt(7), 12);
  expect(exit.distance).toBeCloseTo(4 + Math.sqrt(7), 12);
  expect(entry.point[0]).toBeCloseTo(5 - (4 / 5) * (4 - Math.sqrt(7)), 12);
  expect(entry.point[1]).toBeCloseTo((3 / 5) * (4 - Math.sqrt(7)), 12);
  expect(entry.incidenceCosine).toBeCloseTo(Math.sqrt(7) / 4, 12);
});

it('supports closed sphere clip endpoints and rejects misses and nonpositive radii', () => {
  for (const clip of [
    { near: 2, far: 3 },
    { near: 1, far: 2 },
  ])
    expect(
      intersectReferenceSphere(
        createIndependentCameraRay({ ...view, ...clip }, 2, 2)!,
        10
      )
    ).toMatchObject({ kind: 'hit', distance: 2 });
  const wide = createIndependentCameraRay({ ...view, fov: 120 }, 4, 2)!;
  expect(intersectReferenceSphere(wide, 10)).toBeNull();
  expect(() => intersectReferenceSphere(wide, 0)).toThrow(RangeError);
  expect(() => intersectReferenceSphere(wide, NaN)).toThrow(RangeError);
});

it('reports exact sphere tangency without an epsilon-expanded intersection', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  const translated = { ...ray, origin: [12, 10, 0] as const };
  expect(intersectReferenceSphere(translated, 10)).toEqual({
    kind: 'tangent',
    distance: 12,
    point: [0, 10, 0],
    incidenceCosine: 0,
  });
  expect(
    intersectReferenceSphere({ ...ray, origin: [12, 11, 0] }, 10)
  ).toBeNull();
});

it('preserves a small Earth-radius sphere entry using the factored root product', () => {
  const radius = 6378137,
    z = 2 ** -10;
  const ray = createIndependentCameraRay(
    { ...view, radius, z, near: z / 2 },
    2,
    2
  )!;
  const hit = intersectReferenceSphere(ray, radius);
  expect(hit).toMatchObject({ kind: 'hit', point: [radius, 0, 0] });
  expect(hit!.distance).toBe(z);
});

it('separates sphere position/radial-height error from a selected planar approximation', () => {
  const ray = createIndependentCameraRay(view, 2, 2)!;
  const sphere = intersectReferenceSphere(ray, 10)!;
  const selected = nearestReferenceTriangle(ray, [
    [
      [9, -2, -2],
      [9, 2, -2],
      [9, 0, 2],
    ],
  ]).hit!;
  expect(
    Math.hypot(
      selected.point[0] - sphere.point[0],
      selected.point[1] - sphere.point[1],
      selected.point[2] - sphere.point[2]
    )
  ).toBe(1);
  expect(Math.hypot(...selected.point) - 10).toBe(-1);
  expect(Math.hypot(...sphere.point) - 10).toBe(0);
});
