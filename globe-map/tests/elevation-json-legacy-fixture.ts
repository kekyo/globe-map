// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/**
 * Independent legacy JavaScript oracle for native local-grid decoding.
 * Source: chronical-decade/src/elevation-grid.ts at commit 7410684.
 * This snapshot includes the documented typeof-before-Math.fround validation.
 * Only result naming/types and observation hooks differ; helpers, validation
 * order, cancellation/yield behavior and existing explanatory comments remain.
 * No product helper, observation hook or native API is imported.
 */

/** Bounds for one decoded elevation input, independent of scene cache limits. */
export const elevationLimits = Object.freeze({
  /** Maximum complete input bytes before decoding. */
  maxInputBytes: 16 * 1024 * 1024,
  /** Maximum samples, including a local grid's halo. */
  maxSamples: 1024 * 1024,
});

/** Independent local-grid result from the preserved JavaScript decoder. */
export interface LegacyElevationGrid {
  /** Declared datum, without runtime resolution. */
  readonly verticalReference: string;
  /** Metre values. */
  readonly unit: 'meters';
  /** Geographic projection. */
  readonly tilingScheme: 'equirectangular' | 'web-mercator';
  /** Interior columns. */
  readonly width: number;
  /** Interior rows. */
  readonly height: number;
  /** Location of each stored sample. */
  readonly sampleLocation: 'nodes' | 'cell-centers';
  /** Stored border width; the declared bounds do not expand. */
  readonly halo: 0 | 1;
  /** Geographic coverage, preserving signed zero. */
  readonly bounds: Readonly<{
    west: number;
    north: number;
    east: number;
    south: number;
  }>;
  /** Independent north-to-south Float32 payload. */
  readonly values: Float32Array;
  /** One for valid cells; zero for missing cells. */
  readonly validity: Uint8Array;
}

/** @param signal Optional cancellation. @throws AbortError if cancelled. */
export const checkElevationAbort = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted)
    throw new DOMException('Elevation decoding cancelled.', 'AbortError');
};

/** @param bytes Complete encoded input. @throws RangeError for oversized input. */
export const validateElevationBytes = (bytes: Uint8Array): void => {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > elevationLimits.maxInputBytes
  )
    throw new RangeError('Elevation input size must not exceed 16 MiB.');
};

/** @param width Stored samples per row. @param height Stored rows.
 * @returns Bounded sample count, with no allocation. */
export const elevationSampleCount = (width: number, height: number): number => {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > elevationLimits.maxSamples ||
    height > elevationLimits.maxSamples ||
    width * height > elevationLimits.maxSamples
  )
    throw new RangeError(
      'Elevation dimensions must contain at most 1,048,576 samples.'
    );
  return width * height;
};

/** Rounds one metre value without silently losing the input precision.
 * @param value Original finite height. @param toleranceMeters Accepted rounding error.
 * @returns Float32 value with a positive drawing radius.
 * @remarks Nonnumeric input is rejected without invoking object coercion. */
export const elevationFloat = (
  value: number,
  toleranceMeters: number
): number => {
  const result = typeof value === 'number' ? Math.fround(value) : NaN;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isFinite(result) ||
    result <= -6378137 ||
    result > 1.7014117331926443e38 ||
    Math.abs(result - value) >
      toleranceMeters + Math.abs(value) * Number.EPSILON * 4
  )
    throw new RangeError(
      'Elevation height is outside the drawing range or loses metre precision.'
    );
  return result;
};

/** Allows rendering and cancellation between bounded conversion batches.
 * @param signal Optional cancellation. */
export const yieldElevationWork = async (
  signal: AbortSignal | undefined
): Promise<void> => {
  checkElevationAbort(signal);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  checkElevationAbort(signal);
};

const record = (
  value: unknown,
  keys: readonly string[]
): Record<string, unknown> => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    throw new RangeError('Invalid local elevation grid fields.');
  return value as Record<string, unknown>;
};

/** Decodes a version-one local JSON grid without assigning source identity.
 * @param bytes UTF-8 JSON, at most 16 MiB. @param signal Optional cancellation.
 * @returns Owned metre values and mask, retaining the declared vertical reference.
 * @remarks The envelope has format "chronical-elevation-grid", version 1,
 * verticalReference, unit "meters", tilingScheme, width, height, sampleLocation,
 * halo, bounds and values. Values are numbers or null; only null is missing.
 * Width/height exclude the halo. Float32 rounding must stay within 0.01 metres.
 * The runtime supplies sourceId/id/revision and resolves the datum separately. */
export const decodeLegacyElevationGrid = async (
  bytes: Uint8Array,
  signal: AbortSignal | undefined
): Promise<LegacyElevationGrid> => {
  checkElevationAbort(signal);
  validateElevationBytes(bytes);
  const data = record(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    [
      'format',
      'version',
      'verticalReference',
      'unit',
      'tilingScheme',
      'width',
      'height',
      'sampleLocation',
      'halo',
      'bounds',
      'values',
    ]
  );
  if (
    data.format !== 'chronical-elevation-grid' ||
    data.version !== 1 ||
    data.unit !== 'meters' ||
    typeof data.verticalReference !== 'string' ||
    !data.verticalReference.trim() ||
    data.verticalReference !== data.verticalReference.trim() ||
    /[\u0000-\u001f\u007f]/.test(data.verticalReference) ||
    (data.tilingScheme !== 'equirectangular' &&
      data.tilingScheme !== 'web-mercator') ||
    (data.sampleLocation !== 'nodes' &&
      data.sampleLocation !== 'cell-centers') ||
    (data.halo !== 0 && data.halo !== 1)
  )
    throw new RangeError('Invalid local elevation grid metadata.');
  const width = data.width as number,
    height = data.height as number,
    halo = data.halo;
  elevationSampleCount(width, height);
  if (data.sampleLocation === 'nodes' && (width < 2 || height < 2))
    throw new RangeError('Node grids need at least two samples on each axis.');
  const count = elevationSampleCount(width + 2 * halo, height + 2 * halo);
  if (!Array.isArray(data.values) || data.values.length !== count)
    throw new RangeError(
      'Local elevation values must match the dimensions and halo.'
    );
  const box = record(data.bounds, ['west', 'north', 'east', 'south']);
  const west = box.west as number,
    north = box.north as number,
    east = box.east as number,
    south = box.south as number;
  const limit = data.tilingScheme === 'web-mercator' ? 85.0511287798066 : 90;
  if (
    ![west, north, east, south].every(
      (value) => typeof value === 'number' && Number.isFinite(value)
    ) ||
    west < -180 ||
    west >= 180 ||
    east <= west ||
    east > west + 360 ||
    north <= south ||
    north > limit ||
    south < -limit
  )
    throw new RangeError('Invalid local elevation geographic bounds.');
  const values = new Float32Array(count),
    validity = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (i % 16384 === 0) await yieldElevationWork(signal);
    if (data.values[i] === null) continue;
    values[i] = elevationFloat(data.values[i], 0.01);
    validity[i] = 1;
  }
  checkElevationAbort(signal);
  return Object.freeze({
    verticalReference: data.verticalReference,
    unit: 'meters',
    tilingScheme: data.tilingScheme,
    width,
    height,
    sampleLocation: data.sampleLocation,
    halo,
    bounds: Object.freeze({ west, north, east, south }),
    values,
    validity,
  });
};
