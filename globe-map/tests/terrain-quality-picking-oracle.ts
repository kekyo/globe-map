// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Independent test geometry: no production camera, surface, mesh or metadata imports.

/** A world-space vector in metres, or a unit direction when explicitly stated. */
export type ReferenceVector = readonly [number, number, number];

/** Three explicitly supplied world vertices; winding does not cull a face. */
export type ReferenceTriangle = readonly [
  ReferenceVector,
  ReferenceVector,
  ReferenceVector,
];

/** Explicit effective camera inputs, independent of production camera metadata. */
export interface ExplicitPickingView {
  /** Continuous longitude in degrees. */
  readonly lng: number;
  /** Latitude in degrees, between -90 and 90. */
  readonly lat: number;
  /** Radial height above the datum sphere in metres. */
  readonly z: number;
  /** Heading clockwise from local north, in degrees. */
  readonly bearing: number;
  /** Tilt from nadir toward the heading, in degrees from 0 up to 90 exclusive. */
  readonly pitch: number;
  /** CSS viewport width; device-pixel ratio does not enter the ray. */
  readonly width: number;
  /** CSS viewport height. */
  readonly height: number;
  /** Vertical field of view in degrees, strictly between 0 and 180. */
  readonly fov: number;
  /** Positive datum sphere radius in metres. */
  readonly radius: number;
  /** Positive near clipping depth along the camera forward axis, in metres. */
  readonly near: number;
  /** Far clipping depth, strictly greater than near, in metres. */
  readonly far: number;
}

/** A normalized world ray with a closed clipping interval in ray distance. */
export interface ReferenceRay {
  /** Eye position in world metres. */
  readonly origin: ReferenceVector;
  /** Unit world direction. */
  readonly direction: ReferenceVector;
  /** Minimum accepted distance from the eye, in metres. */
  readonly minimumDistance: number;
  /** Maximum accepted distance from the eye, in metres. */
  readonly maximumDistance: number;
  /** Factor converting view depth to distance along this ray. */
  readonly depthToDistance: number;
}

/** A computed planar hit; exact classification is not a floating-point error bound. */
export interface ReferenceTriangleHit {
  /** Successful geometric intersection. */
  readonly kind: 'hit';
  /** Exact-zero area coordinates identify a boundary, not a trusted interior. */
  readonly location: 'interior' | 'boundary';
  /** Distance from the eye in metres. */
  readonly distance: number;
  /** World hit point in metres. */
  readonly point: ReferenceVector;
  /** Signed-area weights in input vertex order. */
  readonly barycentric: ReferenceVector;
  /** Absolute ray/normal cosine; small values flag grazing conditioning. */
  readonly incidenceCosine: number;
  /** Twice triangle area divided by the largest squared edge length. */
  readonly areaToLongestEdgeSquared: number;
}

/** A hit, a clipped/outside miss, or an exact degeneracy/parallel classification. */
export type ReferenceTriangleResult =
  | ReferenceTriangleHit
  | {
      /** Reason no isolated triangle hit was returned. */
      readonly kind: 'miss' | 'parallel' | 'degenerate';
    };

/** Nearest closed-triangle result; multiple indices expose an exact distance tie. */
export interface NearestReferenceTriangle {
  /** First hit at the minimum distance, or null when no triangle intersects. */
  readonly hit: ReferenceTriangleHit | null;
  /** Input indices at that exact minimum distance, in input order. */
  readonly triangleIndices: readonly number[];
}

/** A constant-radius sphere intersection with no terrain interpolation assumption. */
export interface ReferenceSphereHit {
  /** Exact zero discriminant is reported separately as tangent. */
  readonly kind: 'hit' | 'tangent';
  /** Nearest sphere intersection inside the ray's clipping interval. */
  readonly distance: number;
  /** World point on the sphere, in metres. */
  readonly point: ReferenceVector;
  /** Absolute incidence cosine; small values flag near-tangent conditioning. */
  readonly incidenceCosine: number;
}

const radians = Math.PI / 180;
const dot = (a: ReferenceVector, b: ReferenceVector): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const difference = (
  a: ReferenceVector,
  b: ReferenceVector
): ReferenceVector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: ReferenceVector, b: ReferenceVector): ReferenceVector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const atDistance = (ray: ReferenceRay, distance: number): ReferenceVector => [
  ray.origin[0] + ray.direction[0] * distance,
  ray.origin[1] + ray.direction[1] * distance,
  ray.origin[2] + ray.direction[2] * distance,
];
const finite = (values: readonly number[]): void => {
  if (!values.every(Number.isFinite))
    throw new RangeError(
      'Reference geometry requires finite inputs and arithmetic.'
    );
};
const angle = (degrees: number): number => (degrees % 360) * radians;

/** Derives a CSS screen ray only from explicit effective inputs.
 * @param view Fixed effective view, viewport, datum and clipping depths.
 * @param x Canvas-local CSS x coordinate, including viewport edges.
 * @param y Canvas-local CSS y coordinate, increasing downward.
 * @returns A normalized ray, or null for nonfinite/outside viewport coordinates.
 * @throws RangeError for invalid view inputs or nonfinite arithmetic.
 * @remarks The caller must independently assert that the production effective view,
 * viewport, FOV and clip depths match after binding/updating a surface. This helper
 * does not implement altitude clearance, pitch limiting or camera state mutation. */
export const createIndependentCameraRay = (
  view: ExplicitPickingView,
  x: number,
  y: number
): ReferenceRay | null => {
  finite([
    view.lng,
    view.lat,
    view.z,
    view.bearing,
    view.pitch,
    view.width,
    view.height,
    view.fov,
    view.radius,
    view.near,
    view.far,
  ]);
  if (
    Math.abs(view.lat) > 90 ||
    view.radius <= 0 ||
    view.radius + view.z <= 0 ||
    view.pitch < 0 ||
    view.pitch >= 90 ||
    view.width <= 0 ||
    view.height <= 0 ||
    view.fov <= 0 ||
    view.fov >= 180 ||
    view.near <= 0 ||
    view.far <= view.near
  )
    throw new RangeError('Invalid explicit effective view.');
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0 ||
    x > view.width ||
    y > view.height
  )
    return null;

  const tangent = Math.tan((view.fov * radians) / 2);
  const horizontal = ((2 * x - view.width) * tangent) / view.height;
  const vertical = ((view.height - 2 * y) * tangent) / view.height;
  const depthToDistance = Math.hypot(horizontal, vertical, 1);
  const pitch = angle(view.pitch),
    bearing = angle(view.bearing);
  // First rotate the local screen ray about east, then turn its heading.
  const tiltedNorth = vertical * Math.cos(pitch) + Math.sin(pitch);
  const outward = vertical * Math.sin(pitch) - Math.cos(pitch);
  const east = horizontal * Math.cos(bearing) + tiltedNorth * Math.sin(bearing);
  const north =
    tiltedNorth * Math.cos(bearing) - horizontal * Math.sin(bearing);
  const longitude = angle(view.lng),
    latitude = view.lat * radians;
  const radial = view.radius + view.z;
  const equatorial = outward * Math.cos(latitude) - north * Math.sin(latitude);
  // Rotate east/north/outward components into Earth-centered Cartesian axes.
  const direction: ReferenceVector = [
    (equatorial * Math.cos(longitude) - east * Math.sin(longitude)) /
      depthToDistance,
    (equatorial * Math.sin(longitude) + east * Math.cos(longitude)) /
      depthToDistance,
    (outward * Math.sin(latitude) + north * Math.cos(latitude)) /
      depthToDistance,
  ];
  const origin: ReferenceVector = [
    radial * Math.cos(latitude) * Math.cos(longitude),
    radial * Math.cos(latitude) * Math.sin(longitude),
    radial * Math.sin(latitude),
  ];
  const minimumDistance = view.near * depthToDistance;
  const maximumDistance = view.far * depthToDistance;
  finite([...origin, ...direction, minimumDistance, maximumDistance]);
  return {
    origin,
    direction,
    minimumDistance,
    maximumDistance,
    depthToDistance,
  };
};

/** Intersects a two-sided world triangle using its plane and projected signed areas.
 * @param ray Normalized finite ray from createIndependentCameraRay, or a rigidly
 * translated equivalent with the same unit direction and positive clip interval.
 * @param triangle Explicit finite world vertices in a caller-declared representation.
 * @returns A hit, an outside/clipped miss, or an exact degeneracy/parallel result.
 * @throws RangeError for nonfinite vertices or nonfinite arithmetic.
 * @remarks Nondegenerate, well-conditioned interior samples are the reference domain.
 * There is no epsilon expansion and no reproduction of native shared-edge tolerance.
 * Exact boundaries and ties need separate interpretation; small area ratios, small
 * barycentric weights or grazing incidence require separate numerical verification.
 * These diagnostics do not certify an error bound. World-coordinate quantization
 * already present in the input cannot be recovered by this helper. */
export const intersectReferenceTriangle = (
  ray: ReferenceRay,
  triangle: ReferenceTriangle
): ReferenceTriangleResult => {
  for (const vertex of triangle) finite(vertex);
  const [a, b, c] = triangle;
  const ab = difference(b, a),
    ac = difference(c, a),
    normal = cross(ab, ac);
  const area = Math.hypot(...normal);
  finite([area]);
  if (area === 0) return { kind: 'degenerate' };
  const denominator = dot(normal, ray.direction);
  finite([denominator]);
  if (denominator === 0) return { kind: 'parallel' };
  // Differences avoid subtracting Earth-sized absolute plane constants.
  const fromOrigin = difference(a, ray.origin);
  const distance = dot(normal, fromOrigin) / denominator;
  finite([distance]);
  if (distance < ray.minimumDistance || distance > ray.maximumDistance)
    return { kind: 'miss' };
  const fromA: ReferenceVector = [
    ray.direction[0] * distance - fromOrigin[0],
    ray.direction[1] * distance - fromOrigin[1],
    ray.direction[2] * distance - fromOrigin[2],
  ];
  const largest =
    Math.abs(normal[0]) >= Math.abs(normal[1])
      ? Math.abs(normal[0]) >= Math.abs(normal[2])
        ? 0
        : 2
      : Math.abs(normal[1]) >= Math.abs(normal[2])
        ? 1
        : 2;
  const first = (largest + 1) % 3,
    second = (largest + 2) % 3;
  const signedArea = ab[first] * ac[second] - ab[second] * ac[first];
  const weightB =
    (fromA[first] * ac[second] - fromA[second] * ac[first]) / signedArea;
  const weightC =
    (ab[first] * fromA[second] - ab[second] * fromA[first]) / signedArea;
  const weightA = 1 - weightB - weightC;
  finite([weightA, weightB, weightC]);
  if (weightA < 0 || weightB < 0 || weightC < 0) return { kind: 'miss' };
  const bc = difference(c, b);
  const longestSquared = Math.max(dot(ab, ab), dot(ac, ac), dot(bc, bc));
  const point = atDistance(ray, distance);
  finite([...point, longestSquared]);
  return {
    kind: 'hit',
    location:
      weightA === 0 || weightB === 0 || weightC === 0 ? 'boundary' : 'interior',
    distance,
    point,
    barycentric: [weightA, weightB, weightC],
    incidenceCosine: Math.abs(denominator) / area,
    areaToLongestEdgeSquared: area / longestSquared,
  };
};

/** Finds the nearest hit over exactly the caller's selected world triangles.
 * @param ray Independent normalized ray with an explicit clip interval.
 * @param triangles The complete selected triangle set for this comparison.
 * @returns The nearest result and every input index at the same exact distance.
 * @remarks Both windings participate. Exact boundary/tie results are retained and
 * exposed, never silently discarded to select a farther interior hit. Near-equal
 * distances still require a separately justified conditioning check. No BVH,
 * production selection, or native tie-break rule is used. */
export const nearestReferenceTriangle = (
  ray: ReferenceRay,
  triangles: readonly ReferenceTriangle[]
): NearestReferenceTriangle => {
  let hit: ReferenceTriangleHit | null = null;
  let triangleIndices: number[] = [];
  for (let index = 0; index < triangles.length; ++index) {
    const candidate = intersectReferenceTriangle(ray, triangles[index]);
    if (candidate.kind !== 'hit') continue;
    if (hit === null || candidate.distance < hit.distance) {
      hit = candidate;
      triangleIndices = [index];
    } else if (candidate.distance === hit.distance) triangleIndices.push(index);
  }
  return { hit, triangleIndices };
};

/** Intersects a sphere centered at the world origin with a constant explicit radius.
 * @param ray Independent normalized ray with positive closed distance limits.
 * @param sphereRadius Positive sphere radius in metres, including any constant height.
 * @returns The nearest clipped near/far intersection, an exact tangent, or null.
 * @throws RangeError for an invalid radius or nonfinite arithmetic.
 * @remarks Supports outside and inside eyes, including an exit root when the entry
 * root is clipped out. The large root and root product preserve a small near distance.
 * Near-tangent conditioning is reported but not repaired by an epsilon. This is an
 * analytic constant-radius reference; it is not a nearest-hit solution for arbitrary
 * nonlinear or missing DEM data, nor a proof of continuous mesh/GPU accuracy. */
export const intersectReferenceSphere = (
  ray: ReferenceRay,
  sphereRadius: number
): ReferenceSphereHit | null => {
  finite([sphereRadius]);
  if (sphereRadius <= 0)
    throw new RangeError('Sphere radius must be positive.');
  // Retain the computed squared length instead of assuming rounded unit components
  // sum to exactly one. Distances use the same ray parameter as the plane helper.
  const directionSquared = dot(ray.direction, ray.direction);
  const projection = dot(ray.origin, ray.direction);
  const closest = atDistance(ray, -projection / directionSquared);
  const halfChordSquared = sphereRadius * sphereRadius - dot(closest, closest);
  finite([projection, halfChordSquared]);
  if (halfChordSquared < 0) return null;
  const halfChord = Math.sqrt(halfChordSquared);
  const originRadius = Math.hypot(...ray.origin);
  // The factored product also avoids subtracting two nearly equal squared radii.
  const rootProduct =
    (originRadius - sphereRadius) * (originRadius + sphereRadius);
  const rootDiscriminant = Math.sqrt(directionSquared) * halfChord;
  const largeNumerator =
    -projection - (projection >= 0 ? rootDiscriminant : -rootDiscriminant);
  const roots =
    halfChord === 0
      ? [-projection / directionSquared]
      : [largeNumerator / directionSquared, rootProduct / largeNumerator];
  finite(roots);
  const distances = roots.filter(
    (distance) =>
      distance >= ray.minimumDistance && distance <= ray.maximumDistance
  );
  if (distances.length === 0) return null;
  const distance = Math.min(...distances),
    point = atDistance(ray, distance);
  finite(point);
  return {
    kind: halfChord === 0 ? 'tangent' : 'hit',
    distance,
    point,
    incidenceCosine: halfChord / sphereRadius,
  };
};
