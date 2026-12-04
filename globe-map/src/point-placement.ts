// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointPlacementState } from './point-placement-types.ts';

/** Validate an effective drawing interpretation without changing source provenance.
 * @param value Placement options, or null for direct scene-reference metres.
 * @returns Independent immutable settings with explicit defaults.
 * @throws TypeError for unknown fields, modes or invalid reference/model identities. */
export const validatePointPlacement = (value: unknown): PointPlacementState => {
  if (value === null)
    return Object.freeze({
      mode: 'absolute',
      reference: null,
      correctionId: null,
      heightPresent: true,
    });
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Expected point placement settings.');
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) =>
        !['mode', 'reference', 'correctionId', 'heightPresent'].includes(key)
    ) ||
    !['absolute', 'clamp-to-terrain', 'relative-to-terrain'].includes(
      input.mode as string
    )
  )
    throw new TypeError('Invalid point placement settings.');
  const name = (key: string): string | null => {
    if (!Object.hasOwn(input, key) || input[key] === null) return null;
    const result = input[key];
    if (typeof result !== 'string' || !result || result !== result.trim())
      throw new TypeError(
        'A nonempty height reference or model identity is required.'
      );
    return result;
  };
  const reference = name('reference'),
    correctionId = name('correctionId');
  if (correctionId !== null && input.mode !== 'absolute')
    throw new TypeError('Only absolute heights use a vertical correction.');
  if (
    Object.hasOwn(input, 'heightPresent') &&
    typeof input.heightPresent !== 'boolean'
  )
    throw new TypeError('Height presence must be boolean.');
  return Object.freeze({
    mode: input.mode as PointPlacementState['mode'],
    reference,
    correctionId,
    heightPresent: Object.hasOwn(input, 'heightPresent')
      ? (input.heightPresent as boolean)
      : true,
  });
};
