// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { LabelLayout } from './icon-types.ts';

/** Copies and validates the two independent placement choices.
 * @param value Per-label or layer settings. @param defaultPlacement Default for the kind of label.
 * @returns A detached settings snapshot. */
export const resolveLabelLayout = (
  value: LabelLayout,
  defaultPlacement: Required<LabelLayout>['placement']
): Required<LabelLayout> => {
  if (!value || typeof value !== 'object')
    throw new RangeError('Invalid label layout.');
  const { rotation = 'auto', placement = defaultPlacement } = value;
  if (
    !['auto', 'map', 'viewport'].includes(rotation) ||
    !['visible', 'fixed'].includes(placement)
  )
    throw new RangeError('Invalid label layout.');
  return { rotation, placement };
};
