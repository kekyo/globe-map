// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliDecompress } from 'node:zlib';
import type { VectorData } from '../src/vector-types.ts';

const decompress = promisify(brotliDecompress);
type StoredVector = Omit<VectorData, 'coordinates' | 'edgeFlags'> & {
  coordinates: (number | null)[];
  edgeFlags?: number[];
};

/** Loads the input presented to the renderer by Chronical Decade at 546b6ee.
 * @param name Recorded tile and layer, or group of adjoining clipped boundaries.
 * @returns The original ordered geometry parts. Null height entries represent NaN.
 * @remarks Cartography © OpenMapTiles (https://openmaptiles.org/). Map data
 * © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).
 */
export const readVectorFixture = async (
  name: string
): Promise<VectorData[]> => {
  const bytes = await readFile(
    new URL('./fixtures/vector/' + name + '.json.br', import.meta.url)
  );
  const parts: StoredVector[] = JSON.parse(
    (await decompress(bytes)).toString('utf8')
  );
  return parts.map(({ coordinates, edgeFlags, ...part }) => ({
    ...part,
    coordinates: Float64Array.from(coordinates, (value) => value ?? NaN),
    ...(edgeFlags === undefined
      ? {}
      : { edgeFlags: Uint8Array.from(edgeFlags) }),
  }));
};
