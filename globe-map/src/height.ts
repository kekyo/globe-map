// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Placement relative to the scene's vertical reference or its rendered terrain. */
export type PointPlacement =
  'absolute' | 'clamp-to-terrain' | 'relative-to-terrain';

/** Original height semantics, independent of optional feature attributes.
 * @remarks A null value records an omitted height, never a measured zero.
 * The original unit/reference survive conversion and terrain evaluation. */
export interface PointHeight {
  /** Original finite value, or null when no height was supplied. */
  readonly value: number | null;
  /** Unit of the original value; one foot is exactly 0.3048 metres. */
  readonly unit: 'meters' | 'feet';
  /** Vertical datum identifier; 'unknown' is unresolved, 'sphere' denotes the drawing sphere.
   * @remarks 'wgs84-ellipsoid' denotes WGS84 ellipsoidal height. Other nonempty
   * identifiers must identify the actual source datum, including its relevant epoch. */
  readonly reference: string;
  /** How to interpret the height relative to the reference or terrain. */
  readonly placement: PointPlacement;
}

/** Surface used by one raster display, independently of its shared image source. */
export type RasterPlacement =
  | {
      /** Follow the common terrain; without a DEM the surface is zero metres. */
      readonly mode: 'terrain';
    }
  | {
      /** A shell at a constant height above the scene's vertical reference. */
      readonly mode: 'constant';
      /** Height in metres; zero reproduces the reference sphere. */
      readonly heightMeters: number;
    };

/** Input for one raster display; omitted constant height means zero metres. */
export type RasterPlacementOptions =
  | {
      /** Use the scene's common ground. */
      readonly mode: 'terrain';
    }
  | {
      /** Place imagery on an independent sphere. */
      readonly mode: 'constant';
      /** Height above the scene reference in metres; defaults to zero. */
      readonly heightMeters?: number;
    };

/** Result before a vertical correction model or terrain has been supplied. */
export type PointHeightEvaluation =
  | {
      /** The original and target vertical references agree. */
      readonly status: 'resolved';
      /** Height in metres relative to the requested drawing reference. */
      readonly heightMeters: number;
    }
  | {
      /** A value, correction model or rendered terrain is still needed. */
      readonly status: 'missing' | 'reference-mismatch' | 'terrain-required';
    };

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Expected height settings.');
  return value as Record<string, unknown>;
};

const reference = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim())
    throw new TypeError('A nonempty vertical reference is required.');
  return value;
};

const drawingHeight = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= -6378137)
    throw new RangeError(
      'Height must be finite and keep the sphere radius positive.'
    );
  return value;
};

/** Copies and validates height provenance without applying a coordinate transform.
 * @param value Original height metadata.
 * @returns An immutable, independent copy.
 * @throws TypeError or RangeError for malformed settings or a nonfinite value. */
export const validatePointHeight = (value: unknown): PointHeight => {
  const input = record(value);
  if (
    Object.keys(input).some(
      (key) => !['value', 'unit', 'reference', 'placement'].includes(key)
    )
  )
    throw new TypeError('Unknown point height field.');
  if (
    input.value !== null &&
    (typeof input.value !== 'number' || !Number.isFinite(input.value))
  )
    throw new RangeError('Original height must be finite or null.');
  if (input.unit !== 'meters' && input.unit !== 'feet')
    throw new TypeError('Height unit must be meters or feet.');
  if (
    input.placement !== 'absolute' &&
    input.placement !== 'clamp-to-terrain' &&
    input.placement !== 'relative-to-terrain'
  )
    throw new TypeError('Unknown point placement.');
  return Object.freeze({
    value: input.value,
    unit: input.unit,
    reference: reference(input.reference),
    placement: input.placement,
  });
};

/** Evaluates a height whose datum already matches the scene.
 * @param height Original height metadata; never modified.
 * @param targetReference Scene vertical reference, also used by normalized DEM samples.
 * @returns A resolved metre value or the missing prerequisite. No implicit zero or datum correction is applied.
 * @throws TypeError or RangeError for malformed metadata or an impossible drawing radius.
 * @remarks Terrain placement requires the actual rendered surface. A datum mismatch
 * requires an explicit correction model, evaluated after position interpolation. */
export const evaluatePointHeight = (
  height: PointHeight,
  targetReference: string
): PointHeightEvaluation => {
  const input = validatePointHeight(height),
    target = reference(targetReference);
  if (input.placement === 'clamp-to-terrain')
    return { status: 'terrain-required' };
  if (input.value === null) return { status: 'missing' };
  if (input.placement === 'relative-to-terrain')
    return { status: 'terrain-required' };
  if (
    input.reference === 'unknown' ||
    target === 'unknown' ||
    input.reference !== target
  )
    return { status: 'reference-mismatch' };
  return {
    status: 'resolved',
    heightMeters: drawingHeight(
      input.value * (input.unit === 'feet' ? 0.3048 : 1)
    ),
  };
};

/** Validates one raster placement before changing any display state.
 * @param value Terrain or constant-height settings. A constant height may be omitted at this input boundary.
 * @returns Immutable placement with an explicit zero default for constant height.
 * @throws TypeError or RangeError for unknown fields or an invalid height. */
export const validateRasterPlacement = (value: unknown): RasterPlacement => {
  const input = record(value);
  if (
    input.mode === 'terrain' &&
    Object.keys(input).every((key) => key === 'mode')
  )
    return Object.freeze({ mode: 'terrain' });
  if (
    input.mode === 'constant' &&
    Object.keys(input).every((key) => key === 'mode' || key === 'heightMeters')
  ) {
    const heightMeters = drawingHeight(
      Object.hasOwn(input, 'heightMeters') ? input.heightMeters : 0
    );
    // A patch may span a sphere diameter in its local Float32 position planes.
    if (6378137 + heightMeters > 3.4028234663852886e38 / 2)
      throw new RangeError(
        'Raster height exceeds representable mesh coordinates.'
      );
    return Object.freeze({
      mode: 'constant',
      heightMeters,
    });
  }
  throw new TypeError('Invalid raster placement.');
};
