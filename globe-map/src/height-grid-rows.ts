// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { HeightGrid } from './terrain-types.ts';

/** Metre samples ordered north to south by row and west to east within each row.
 * A null cell denotes a missing measurement. */
export type HeightGridRows = readonly (readonly (number | null)[])[];

/** Maximum number of interior samples in a height grid. */
export const maximumSamples = 1024 * 1024;
/** Maximum number of stored samples, including the halo. */
export const maximumStoredSamples = 1028 * 1028;

/** Prepares the sample fields of a terrain or height-correction grid from geographic rows.
 * @param rows Nonempty rectangular grid of metre values. Use null for missing cells.
 * @param halo Number of extra rows and columns supplied on each edge, default zero.
 * @returns Inferred interior dimensions, halo and independent row-major sample arrays.
 * Spread these fields into the grid passed to registerTerrain or registerHeightCorrection.
 * @throws RangeError for invalid dimensions or measurements outside the finite Float32 range. */
export const heightGridSamplesFromRows = (
  rows: HeightGridRows,
  halo: HeightGrid['halo'] = 0
): Pick<HeightGrid, 'width' | 'height' | 'halo' | 'values' | 'validity'> => {
  if (
    !Array.isArray(rows) ||
    !Array.isArray(rows[0]) ||
    ![0, 1, 2].includes(halo)
  )
    throw new RangeError(
      'Expected height grid rows and a halo of zero, one or two.'
    );
  const storedRows = rows.length;
  const stride = rows[0].length;
  const width = stride - 2 * halo;
  const height = storedRows - 2 * halo;
  const count = stride * storedRows;
  if (
    width < 1 ||
    height < 1 ||
    width * height > maximumSamples ||
    count > maximumStoredSamples
  )
    throw new RangeError('Invalid height grid row dimensions.');
  const values = new Float32Array(count);
  const validity = new Uint8Array(count);
  for (let y = 0; y < storedRows; y++) {
    const row = rows[y];
    if (!Array.isArray(row) || row.length !== stride)
      throw new RangeError('Height grid rows must have equal lengths.');
    for (let x = 0; x < stride; x++) {
      const value = row[x];
      if (value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)))
        throw new RangeError('Expected a finite Float32 height or null.');
      const index = y * stride + x;
      values[index] = value;
      validity[index] = 1;
    }
  }
  return { width, height, halo, values, validity };
};
