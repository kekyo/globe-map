// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointHeightContext } from './height-context.ts';
import type { PointHistoryHeightPolicy } from './point-history-types.ts';

const placements = [
  'source',
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const units = ['source', 'meters', 'feet'] as const;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === 'string' && value.length > 0 && value === value.trim());

const validatePolicy = (policy: PointHistoryHeightPolicy | undefined): void => {
  if (policy === undefined) return;
  if (
    !record(policy) ||
    Object.keys(policy).length !== 3 ||
    typeof policy.absoluteZero !== 'boolean' ||
    typeof policy.relativeZero !== 'boolean' ||
    !record(policy.settings)
  )
    throw new RangeError('Invalid history drawing policy.');
  const settings = policy.settings;
  if (
    Object.keys(settings).length !== 5 ||
    !placements.includes(settings.placement) ||
    !units.includes(settings.unit) ||
    !identifier(settings.reference) ||
    !identifier(settings.correctionId) ||
    !['zero', 'clamp-to-terrain'].includes(settings.missing) ||
    (settings.correctionId !== null &&
      !['source', 'absolute'].includes(settings.placement))
  )
    throw new RangeError('Invalid history height interpretation.');
};

/** Validate a drawing policy and resolve its fixed native interpretation fields.
 * @param context Destination height-reference and correction table.
 * @param policy Original drawing interpretation, or the default behavior.
 * @returns Copied flags, placement, unit and context-owned tokens.
 * @throws RangeError for invalid interpretation fields. */
export const encodePointHeightPolicy = (
  context: PointHeightContext,
  policy: PointHistoryHeightPolicy | undefined
) => {
  validatePolicy(policy);
  const settings = policy?.settings;
  return {
    flags:
      (policy ? 1 : 0) |
      (policy?.absoluteZero ? 2 : 0) |
      (policy?.relativeZero ? 4 : 0) |
      (!settings || settings.missing === 'zero' ? 8 : 0),
    placement: placements.indexOf(settings?.placement ?? 'source') - 1,
    unit: units.indexOf(settings?.unit ?? 'source') - 1,
    reference: context.referenceId(settings?.reference ?? undefined),
    correction: context.modelId(settings?.correctionId ?? null),
  };
};
