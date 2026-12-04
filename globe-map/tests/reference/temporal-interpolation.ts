// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobePoint, PointHeight } from 'globe-map';

const compatiblePointHeights = (
  left: PointHeight | undefined,
  right: PointHeight | undefined
): boolean =>
  left === undefined || right === undefined
    ? left === right
    : left.unit === right.unit &&
      left.reference === right.reference &&
      left.placement === right.placement &&
      (left.value === null) === (right.value === null);

/** Opt-in coordinate interpolation between recorded observations. */
export interface TemporalInterpolationSettings {
  /** Inclusive maximum endpoint separation in integer milliseconds; zero holds all values. */
  readonly maxGapMs: number;
}

/** Recorded instants used to evaluate a position between observations. */
export interface TemporalInterpolationSpan {
  /** Earlier sample or selected membership-clock instant. */
  readonly startUtcTimeMs: number;
  /** Later sample or selected membership-clock instant. */
  readonly endUtcTimeMs: number;
}

/** Geographic position, independent of identity, attributes and renderer clocks. */
export type TemporalPosition = Pick<GlobePoint, 'lng' | 'lat' | 'z'> & {
  /** Original input height; separate from the current drawing height in z. */
  readonly height?: PointHeight;
};

const originalHeight = (
  from: PointHeight | undefined,
  to: PointHeight | undefined,
  fraction: number
): { readonly height?: PointHeight } =>
  from === undefined
    ? {}
    : {
        height: Object.freeze({
          ...from,
          value:
            from.value === null || from.value === to!.value
              ? from.value
              : from.value * (1 - fraction) + to!.value! * fraction,
        }),
      };
const endpoint = (point: TemporalPosition): TemporalPosition =>
  Object.freeze({
    lng: point.lng,
    lat: point.lat,
    z: point.z,
    ...(point.height === undefined ? {} : { height: point.height }),
  });

/** Validates an explicit interpolation policy without modifying it.
 * @param settings Maximum gap, or null for last-value holding.
 * @throws RangeError for malformed, unknown or noninteger settings. */
export const validateTemporalInterpolation = (
  settings: TemporalInterpolationSettings | null
): void => {
  if (settings === null) return;
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    Object.keys(settings).some((key) => key !== 'maxGapMs') ||
    !Number.isSafeInteger(settings.maxGapMs) ||
    settings.maxGapMs < 0
  )
    throw new RangeError(
      'Interpolation requires a nonnegative safe-integer maximum gap.'
    );
};

const radians = Math.PI / 180;
const vector = (point: TemporalPosition): readonly [number, number, number] => {
  const lng = (point.lng % 360) * radians,
    lat = point.lat * radians;
  const horizontal = Math.cos(lat);
  return [
    horizontal * Math.cos(lng),
    horizontal * Math.sin(lng),
    Math.sin(lat),
  ];
};
const validatePosition = (point: TemporalPosition): void => {
  if (
    !point ||
    ![point.lng, point.lat, point.z].every(Number.isFinite) ||
    Math.abs(point.lat) > 90
  )
    throw new RangeError('Interpolation requires finite valid coordinates.');
};

/** Evaluates source-declared linear movement in the supplied geographic coordinate axes.
 * @param from Earlier validated position. @param to Later validated position.
 * @param fraction Position within [0,1]; extrapolation is rejected.
 * @returns Immutable coordinate-wise interpolation, or null across incompatible height meanings.
 * @remarks This preserves the coordinate-axis Linear semantics of MF-JSON. */
export const interpolateLinearTemporalPosition = (
  from: TemporalPosition,
  to: TemporalPosition,
  fraction: number
): TemporalPosition | null => {
  validatePosition(from);
  validatePosition(to);
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new RangeError('Interpolation fraction must be within [0,1].');
  if (fraction === 0) return endpoint(from);
  if (fraction === 1) return endpoint(to);
  if (!compatiblePointHeights(from.height, to.height)) return null;
  return Object.freeze({
    lng: from.lng * (1 - fraction) + to.lng * fraction,
    lat: from.lat * (1 - fraction) + to.lat * fraction,
    z: from.z * (1 - fraction) + to.z * fraction,
    ...originalHeight(from.height, to.height, fraction),
  });
};

/** Evaluates the shorter great-circle arc and a linear height.
 * @param from Earlier validated geographic position.
 * @param to Later validated geographic position.
 * @param fraction Position within [0,1]; extrapolation is rejected.
 * @returns Immutable coordinates, or null when antipodal endpoints do not define
 * a unique path or original heights have incompatible meanings. Exact endpoints
 * preserve their original longitude representation and height provenance.
 * @remarks Antipodes indistinguishable within 1e-12 in unit-vector cross magnitude
 * return null; callers hold the earlier observation and report no interpolation.
 * Nearly coincident positions use a normalized linear blend to avoid division by zero.
 * This helper does not decide membership, gaps, age, identity or attribute semantics. */
export const interpolateTemporalPosition = (
  from: TemporalPosition,
  to: TemporalPosition,
  fraction: number
): TemporalPosition | null => {
  validatePosition(from);
  validatePosition(to);
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new RangeError('Interpolation fraction must be within [0,1].');
  if (fraction === 0) return endpoint(from);
  if (fraction === 1) return endpoint(to);
  if (!compatiblePointHeights(from.height, to.height)) return null;
  const provenance = originalHeight(from.height, to.height, fraction);
  const height =
    from.z === to.z ? from.z : from.z * (1 - fraction) + to.z * fraction;
  // Unchanged coordinates must remain exactly unchanged: round-tripping through
  // trigonometry would otherwise trigger source replacements for stationary points.
  if (from.lng === to.lng && from.lat === to.lat)
    return Object.freeze({
      lng: from.lng,
      lat: from.lat,
      z: height,
      ...provenance,
    });
  const a = vector(from),
    b = vector(to);
  const cross = [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const sine = Math.hypot(...cross);
  const cosine = Math.max(
    -1,
    Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])
  );
  if (sine <= 1e-12 && cosine < 0) return null;
  let x: number, y: number, z: number;
  if (sine <= 1e-12) {
    x = a[0] * (1 - fraction) + b[0] * fraction;
    y = a[1] * (1 - fraction) + b[1] * fraction;
    z = a[2] * (1 - fraction) + b[2] * fraction;
  } else {
    const angle = Math.atan2(sine, cosine) * fraction;
    const start = Math.cos(angle),
      tangent = Math.sin(angle) / sine;
    // cross(a,b) × a is the tangent toward b. Unlike acos, atan2 keeps
    // meaningful precision near both coincident and nearly antipodal endpoints.
    x = a[0] * start + (cross[1] * a[2] - cross[2] * a[1]) * tangent;
    y = a[1] * start + (cross[2] * a[0] - cross[0] * a[2]) * tangent;
    z = a[2] * start + (cross[0] * a[1] - cross[1] * a[0]) * tangent;
  }
  return Object.freeze({
    lng: Math.atan2(y, x) / radians,
    lat: Math.atan2(z, Math.hypot(x, y)) / radians,
    z: height,
    ...provenance,
  });
};
