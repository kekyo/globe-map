// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/**
 * Independent legacy JavaScript canonical grid-digest oracle.
 * Source: chronical-decade/src/height-resource.ts at commit c7df8e5.
 * Only the public function name and independent grid type/import differ.
 * Metadata order, Float32 serialization, masks and existing comments are kept.
 * No product helper, observation hook or native API is imported.
 */
import type { LegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

/** SHA-256 of all grid metadata, samples and masks; no source observation is rewritten.
 * @param grid Decoded private grid. @returns A content identity for runtime model revisions.
 * @remarks Web Crypto digest copies BufferSource before processing:
 * https://www.w3.org/TR/webcrypto/#SubtleCrypto-method-digest */
export const legacyHeightGridDigest = async (
  grid: LegacyElevationGrid
): Promise<string> => {
  const metadata = new TextEncoder().encode(
    JSON.stringify([
      grid.verticalReference,
      grid.unit,
      grid.tilingScheme,
      grid.width,
      grid.height,
      grid.sampleLocation,
      grid.halo,
      grid.bounds.west,
      grid.bounds.north,
      grid.bounds.east,
      grid.bounds.south,
    ])
  );
  const bytes = new Uint8Array(
      4 + metadata.length + grid.values.byteLength + grid.validity.byteLength
    ),
    view = new DataView(bytes.buffer);
  view.setUint32(0, metadata.length, true);
  bytes.set(metadata, 4);
  const offset = 4 + metadata.length;
  for (let i = 0; i < grid.values.length; i++)
    view.setFloat32(offset + i * 4, grid.values[i], true);
  bytes.set(grid.validity, offset + grid.values.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
};
