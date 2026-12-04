// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { ResidentGeometryBytes } from './terrain-resident-geometry.ts';
import type { ReferenceVector } from './terrain-quality-picking-oracle.ts';

/** One decoded patch with separately named ground and drawing representations. */
export interface ResidentReferencePatch {
  /** Committed descriptor order; never sorted by identity or tile. */
  readonly index: number;
  /** Owner-local patch identity, unrelated to an allocation address. */
  readonly identity: number;
  /** Tile z/x/y and dyadic grid, copied in original order. */
  readonly tuple: readonly number[];
  /** Native double origin in world metres. */
  readonly origin: ReferenceVector;
  /** Descriptor west/north/east/south geographic bounds. */
  readonly bounds: readonly [number, number, number, number];
  /** Ground-query world vertices: double origin plus local Float32 xyz. */
  readonly groundWorld: readonly ReferenceVector[];
  /** Drawing world vertices: canonical Float32 high plus low, without origin. */
  readonly drawingWorld: readonly ReferenceVector[];
  /** Original Float32 high xyz then low xyz, separately owned for shared-component checks. */
  readonly drawingHighLow: readonly (readonly [
    number,
    number,
    number,
    number,
    number,
    number,
  ])[];
  /** Native normal planes5..7, retained for independent shared-vertex checks. */
  readonly normals: readonly ReferenceVector[];
  /** Canonical geographic keys derived from tile and UV, including wrap/poles. */
  readonly keys: readonly string[];
  /** Original vertex indices; every consecutive triple is one original triangle. */
  readonly indices: readonly number[];
}

/** Owned numerical inputs for independent geometry references; no native views. */
export interface ResidentGeometryReference {
  /** Copied counts and limited state; selected and resident counts stay distinct. */
  readonly metadata: ResidentGeometryBytes['metadata'];
  /** Committed patch sequence with owned number arrays. */
  readonly patches: readonly ResidentReferencePatch[];
}

const count = (value: number, minimum: number, maximum: number): void => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new RangeError('Invalid resident reference count.');
};
const finite = (values: readonly number[]): void => {
  if (!values.every(Number.isFinite))
    throw new RangeError('Nonfinite resident reference coordinate.');
};
const view = (bytes: Uint8Array<ArrayBuffer>): DataView<ArrayBuffer> =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Decodes a synchronous resident copy for independent quality references.
 * @param source JS-owned copy produced by copyResidentGeometry; never a native descriptor.
 * @returns Owned number arrays independent of source buffers and native lifetimes.
 * @throws RangeError for inconsistent counts, byte lengths, indices or nonfinite coordinates.
 * @remarks The normalized descriptor is84 bytes, with double origin at offset28.
 * DataView reads explicit little-endian values and supports unaligned byte views.
 * No native API, allocation, camera metadata or production geometry formula is
 * consulted. Ground and drawing coordinates are two representations, not exact
 * truths of each other. This decoder does not classify hits, certify numerical
 * tolerances, prove continuity, or turn limited geometry into target compliance.
 * Subsequent callers feed drawingWorld to the nadir mesh-quality oracle and
 * groundWorld to the explicit-ray triangle reference. All returned arrays are
 * detached numerical copies; readonly is a TypeScript contract, not a freeze.
 */
export const decodeResidentGeometry = (
  source: ResidentGeometryBytes
): ResidentGeometryReference => {
  const m = source.metadata;
  count(m.patches, 1, 256);
  count(m.vertices, 1, 262144);
  count(m.indices, 3, 3145728);
  count(m.triangles, 1, 1048576);
  count(m.selected, 1, 256);
  count(m.splits, 0, 5632);
  if (
    m.indices !== m.triangles * 3 ||
    m.selected !== m.patches ||
    source.patches.length !== m.patches ||
    typeof m.limited !== 'boolean'
  )
    throw new RangeError('Inconsistent resident reference metadata.');
  const identities = new Set<number>();
  const patches: ResidentReferencePatch[] = [];
  let vertices = 0,
    indices = 0,
    totalBytes = 0;
  for (const [index, patch] of source.patches.entries()) {
    count(patch.identity, 1, 0xffffffff);
    count(patch.vertexCount, 1, 262144);
    count(patch.indexCount, 3, 3145728);
    if (
      patch.index !== index ||
      identities.has(patch.identity) ||
      patch.indexCount % 3 ||
      patch.tuple.length !== 4 ||
      patch.descriptor.byteLength !== 84 ||
      patch.vertices.byteLength !== patch.vertexCount * 14 * 4 ||
      patch.indices.byteLength !== patch.indexCount * 4
    )
      throw new RangeError('Inconsistent resident reference patch.');
    identities.add(patch.identity);
    for (const value of patch.tuple) count(value, 0, 0xffffffff);
    count(patch.tuple[0], 0, 22);
    const descriptor = view(patch.descriptor);
    const expected = [
      patch.identity,
      ...patch.tuple,
      patch.vertexCount,
      patch.indexCount,
    ];
    if (
      !expected.every(
        (value, word) => descriptor.getUint32(word * 4, true) === value
      )
    )
      throw new RangeError(
        'Descriptor values disagree with resident metadata.'
      );
    const origin: ReferenceVector = [
      descriptor.getFloat64(28, true),
      descriptor.getFloat64(36, true),
      descriptor.getFloat64(44, true),
    ];
    const bounds: readonly [number, number, number, number] = [
      descriptor.getFloat64(52, true),
      descriptor.getFloat64(60, true),
      descriptor.getFloat64(68, true),
      descriptor.getFloat64(76, true),
    ];
    finite(origin);
    finite(bounds);
    const payload = view(patch.vertices),
      connectivity = view(patch.indices);
    const groundWorld: ReferenceVector[] = [],
      drawingWorld: ReferenceVector[] = [],
      normals: ReferenceVector[] = [],
      keys: string[] = [],
      order: number[] = [];
    const drawingHighLow: (readonly [
      number,
      number,
      number,
      number,
      number,
      number,
    ])[] = [];
    const n = patch.vertexCount,
      scale = 2 ** patch.tuple[0];
    for (let vertex = 0; vertex < n; vertex++) {
      const planes = Array.from({ length: 14 }, (_, plane) =>
        payload.getFloat32((plane * n + vertex) * 4, true)
      );
      finite(planes);
      const ground: ReferenceVector = [
        origin[0] + planes[0],
        origin[1] + planes[1],
        origin[2] + planes[2],
      ];
      const drawing: ReferenceVector = [
        planes[8] + planes[11],
        planes[9] + planes[12],
        planes[10] + planes[13],
      ];
      finite(ground);
      finite(drawing);
      groundWorld.push(ground);
      drawingWorld.push(drawing);
      drawingHighLow.push([
        planes[8],
        planes[9],
        planes[10],
        planes[11],
        planes[12],
        planes[13],
      ]);
      normals.push([planes[5], planes[6], planes[7]]);
      const u = (patch.tuple[1] + planes[3]) / scale;
      const v = (patch.tuple[2] + planes[4]) / scale;
      keys.push(v === 0 || v === 1 ? 'pole:' + v : (u % 2) + ':' + v);
    }
    for (let index = 0; index < patch.indexCount; index++) {
      const vertex = connectivity.getUint32(index * 4, true);
      count(vertex, 0, n - 1);
      order.push(vertex);
    }
    patches.push({
      index,
      identity: patch.identity,
      tuple: [...patch.tuple],
      origin,
      bounds,
      groundWorld,
      drawingWorld,
      drawingHighLow,
      normals,
      keys,
      indices: order,
    });
    vertices += n;
    indices += patch.indexCount;
    totalBytes += 84 + patch.vertices.byteLength + patch.indices.byteLength;
    if (vertices > m.vertices || indices > m.indices)
      throw new RangeError('Resident reference totals exceed metadata.');
  }
  if (
    vertices !== m.vertices ||
    indices !== m.indices ||
    totalBytes !== source.byteLength
  )
    throw new RangeError('Resident reference totals differ from metadata.');
  return { metadata: { ...m }, patches };
};
