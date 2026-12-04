// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Frozen independent TXT oracle from commit bb1834b:
// chronical-decade/src/elevation-decoder.ts and elevation-grid.ts.
// Keep the original parsing/rounding/limits/cancellation semantics independent
// of production helpers, native decoding, PNG handling and observation hooks.

/** Bounds for one decoded elevation input, independent of scene cache limits. */
const elevationLimits = Object.freeze({
  /** Maximum complete input bytes before decoding. */
  maxInputBytes: 16 * 1024 * 1024,
  /** Maximum samples, including a local grid's halo. */
  maxSamples: 1024 * 1024,
});

/** @param signal Optional cancellation. @throws AbortError if cancelled. */
const checkElevationAbort = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted)
    throw new DOMException('Elevation decoding cancelled.', 'AbortError');
};

/** @param bytes Complete encoded input. @throws RangeError for oversized input. */
const validateElevationBytes = (bytes: Uint8Array): void => {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > elevationLimits.maxInputBytes
  )
    throw new RangeError('Elevation input size must not exceed 16 MiB.');
};

/** @param width Stored samples per row. @param height Stored rows.
 * @returns Bounded sample count, with no allocation. */
const elevationSampleCount = (width: number, height: number): number => {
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
 * @returns Float32 value with a positive drawing radius. */
const elevationFloat = (value: number, toleranceMeters: number): number => {
  const result = Math.fround(value);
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
const yieldElevationWork = async (
  signal: AbortSignal | undefined
): Promise<void> => {
  checkElevationAbort(signal);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  checkElevationAbort(signal);
};

/** Decoded metre samples before bounds, datum and runtime identity are assigned. */
export interface LegacyDecodedElevation {
  /** Samples per row. */
  readonly width: number;
  /** Number of rows. */
  readonly height: number;
  /** Owned Float32 metre values, north to south and west to east. */
  readonly values: Float32Array;
  /** One for valid measurements, including zero; zero for missing samples. */
  readonly validity: Uint8Array;
}

/** Decodes legacy GSI TXT for independent native comparisons and historical drivers.
 * @param bytes Complete UTF-8 TXT bytes, at most 16 MiB.
 * @param width Expected samples per row. @param height Expected row count.
 * @param signal Optional cancellation. @returns Owned Float32 samples and validity.
 * @remarks This is the frozen JavaScript oracle, not the current application path.
 */
export const decodeLegacyElevationTxt = async (
  bytes: Uint8Array,
  width: number,
  height: number,
  signal: AbortSignal | undefined
): Promise<LegacyDecodedElevation> => {
  checkElevationAbort(signal);
  validateElevationBytes(bytes);
  const count = elevationSampleCount(width, height);
  const values = new Float32Array(count),
    validity = new Uint8Array(count);
  // GSI TXT stores 256 rows of comma-separated metres, up to two decimal
  // places; "e" is missing. Smaller expected dimensions support local fixtures.
  // https://maps.gsi.go.jp/development/demtile.html
  const rows = new TextDecoder('utf-8', { fatal: true })
    .decode(bytes)
    // Keep one possible trailing newline and one excess row for validation,
    // without allocating millions of strings for malformed input.
    .split(/\r?\n/, height + 2);
  if (rows.at(-1) === '') rows.pop();
  if (rows.length !== height)
    throw new RangeError(
      'Elevation TXT row count does not match the expected grid.'
    );
  let index = 0;
  for (const row of rows) {
    const cells = row.split(',', width + 1);
    if (cells.length !== width)
      throw new RangeError(
        'Elevation TXT column count does not match the expected grid.'
      );
    for (const cell of cells) {
      if (index % 16384 === 0) await yieldElevationWork(signal);
      if (cell !== 'e') {
        if (!/^[+-]?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(cell))
          throw new RangeError(
            'Elevation TXT requires finite centimetre values or e.'
          );
        values[index] = elevationFloat(Number(cell), 0.005);
        validity[index] = 1;
      }
      index++;
    }
  }

  checkElevationAbort(signal);
  return { width, height, values, validity };
};
