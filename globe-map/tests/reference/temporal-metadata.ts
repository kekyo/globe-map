// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Source-defined temporal meaning, separate from receipt and display clocks. */
export interface TemporalMetadata {
  /** A held observation, an isolated instant, or an explicitly bounded validity interval. */
  readonly kind: 'sample' | 'instant' | 'interval';
  /** Whether an explicit validity end belongs to the observation. */
  readonly endInclusive: boolean;
  /** Source movement semantics; application delegates to the source display settings. */
  readonly interpolation: 'application' | 'linear' | 'step' | 'discrete';
  /** Origin of the applied time; timeless observations have no inferred source timestamp. */
  readonly timeBasis: 'source' | 'constant' | 'arrival' | 'timeless';
  /** Explicit publication/version timestamp, or null when the source does not provide one. */
  readonly issuedUtcTimeMs: number | null;
}

/** Validates source temporal meaning without synthesizing missing publication times.
 * @param input Complete metadata object.
 * @returns A detached immutable value.
 * @throws RangeError for unsupported semantics or a noninteger publication timestamp. */
export const validateTemporalMetadata = (input: unknown): TemporalMetadata => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Invalid temporal metadata.');
  const value = input as Record<string, unknown>;
  const fields = [
    'kind',
    'endInclusive',
    'interpolation',
    'timeBasis',
    'issuedUtcTimeMs',
  ];
  if (
    fields.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !fields.includes(key)) ||
    typeof value.kind !== 'string' ||
    !['sample', 'instant', 'interval'].includes(value.kind) ||
    typeof value.endInclusive !== 'boolean' ||
    typeof value.interpolation !== 'string' ||
    !['application', 'linear', 'step', 'discrete'].includes(
      value.interpolation
    ) ||
    typeof value.timeBasis !== 'string' ||
    !['source', 'constant', 'arrival', 'timeless'].includes(value.timeBasis) ||
    (value.issuedUtcTimeMs !== null &&
      (typeof value.issuedUtcTimeMs !== 'number' ||
        !Number.isInteger(value.issuedUtcTimeMs) ||
        Math.abs(value.issuedUtcTimeMs) > 8_640_000_000_000_000))
  )
    throw new RangeError('Invalid temporal metadata or issued timestamp.');
  return Object.freeze({
    kind: value.kind as TemporalMetadata['kind'],
    endInclusive: value.endInclusive,
    interpolation: value.interpolation as TemporalMetadata['interpolation'],
    timeBasis: value.timeBasis as TemporalMetadata['timeBasis'],
    issuedUtcTimeMs: value.issuedUtcTimeMs as number | null,
  });
};
