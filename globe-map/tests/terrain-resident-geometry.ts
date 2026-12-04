// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from '../src/core.ts';

/** Terrain probes temporarily wrap two functions on the metered facade. */
export type TerrainProbeCore = CoordinateCore & {
  /** Only the geometry and camera probes need to replace calls. */
  readonly api: {
    /** Records the geometry owner used by the map. */
    gm_geometry_info: CoordinateCore['api']['gm_geometry_info'];
    /** Tracks the surface bound to the active camera. */
    gm_camera_bind_surface: CoordinateCore['api']['gm_camera_bind_surface'];
  };
};

/** Existing, read-only WASM32 geometry access used by this test fixture. */
export interface ResidentGeometryReader {
  /** Current non-shared linear memory; no borrowed view survives this call. */
  readonly memory: Pick<WebAssembly.Memory, 'buffer'>;
  /** Existing getters; both return borrowed storage without native allocation. */
  readonly api: Pick<
    CoordinateCore['api'],
    'gm_geometry_info' | 'gm_geometry_patches'
  >;
}

/** One resident patch, copied into JavaScript-owned bytes. */
export interface ResidentPatchBytes {
  /** Descriptor order, preserved without sorting. */
  readonly index: number;
  /** Owner-local identity. */
  readonly identity: number;
  /** Native selected tile and dyadic grid tuple. */
  readonly tuple: readonly number[];
  /** Initialized vertex count, also the stride of each Float32 plane. */
  readonly vertexCount: number;
  /** Initialized Uint32 connectivity count. */
  readonly indexCount: number;
  /** 84 bytes: identity, z/x/y/grid, counts, origin and bounds; no pointers. */
  readonly descriptor: Uint8Array<ArrayBuffer>;
  /** All14 native Float32 planes in existing plane order, preserving exact bits. */
  readonly vertices: Uint8Array<ArrayBuffer>;
  /** All initialized native Uint32 indices, preserving exact bits and order. */
  readonly indices: Uint8Array<ArrayBuffer>;
}

/** Full synchronous resident copy, bounded by the existing scene admission caps. */
export interface ResidentGeometryBytes {
  /** Common geometry metadata; intentionally excludes charge and pointer values. */
  readonly metadata: {
    readonly patches: number;
    readonly vertices: number;
    readonly indices: number;
    readonly triangles: number;
    readonly selected: number;
    readonly splits: number;
    readonly limited: boolean;
  };
  /** Descriptors and payloads in committed selection order. */
  readonly patches: readonly ResidentPatchBytes[];
  /** Exact JS-owned payload bytes, excluding JS object overhead. */
  readonly byteLength: number;
}

const integer = (value: number, maximum: number): number => {
  if (!Number.isInteger(value) || value < 0 || value > maximum)
    throw new RangeError(
      'Geometry metadata exceeds the existing admission bounds.'
    );
  return value;
};
const range = (
  buffer: ArrayBuffer,
  pointer: number,
  length: number,
  alignment: number
): void => {
  if (
    !Number.isSafeInteger(pointer) ||
    pointer <= 0 ||
    pointer % alignment ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    pointer + length > buffer.byteLength
  )
    throw new RangeError('Geometry pointer range is outside the current heap.');
};

/** Copies the currently committed geometry without retaining or mutating it.
 * @param core Matching fixed facade and WASM module.
 * @param owner Live geometry owner discovered by the harness after frame settling.
 * @returns Independent bytes suitable for later asynchronous chunk saving.
 * @remarks Call synchronously, outside timing and before owner disposal. No await,
 * native allocation, geometry preparation or other native mutator occurs here.
 * geometry.h fixes the WASM32 descriptor stride/offsets; mesh.ts uses the same
 * mesh count/pointer offsets. The three native pointer fields are validated but
 * excluded from cross-version equality. All float bytes, including signed zero,
 * are copied rather than serialized as decimal numbers.
 * Planes0..2 are local xyz for native surface queries. Planes8..13 are canonical
 * high/low world coordinates used for drawing; these representations are not
 * interchangeable truth. Original geographic location arrays, image UV packets,
 * private selection split addresses, BVH data and GPU buffers are outside scope.
 */
export const copyResidentGeometry = (
  core: ResidentGeometryReader,
  owner: number
): ResidentGeometryBytes => {
  const infoPointer = core.api.gm_geometry_info(owner);
  const buffer = core.memory.buffer;
  range(buffer, infoPointer, 8 * 8, 8);
  const info = new Float64Array(buffer, infoPointer, 8).slice();
  const count = integer(info[0], 256),
    vertexCount = integer(info[1], 262144);
  const indexCount = integer(info[2], 3 * 1048576),
    selected = integer(info[3], 256);
  const splits = integer(info[4], 5632),
    limited = integer(info[5], 1);
  if (!count || selected !== count || indexCount % 3)
    throw new RangeError('Expected a nonempty committed selection.');
  const descriptorPointer = core.api.gm_geometry_patches(owner);
  if (core.memory.buffer !== buffer)
    throw new Error('Geometry heap changed during discovery.');
  range(buffer, descriptorPointer, count * 96, 8);
  const patches: ResidentPatchBytes[] = [];
  let vertices = 0,
    indices = 0,
    byteLength = 0;
  for (let index = 0; index < count; index++) {
    const pointer = descriptorPointer + index * 96;
    const words = new Uint32Array(buffer, pointer, 10);
    const identity = words[0],
      mesh = words[1],
      n = words[6],
      m = words[7];
    if (!identity || !n || !m || m % 3)
      throw new RangeError('Invalid resident patch counts.');
    vertices += n;
    indices += m;
    if (vertices > vertexCount || indices > indexCount)
      throw new RangeError('Resident patch totals exceed metadata.');
    range(buffer, mesh, 40, 8);
    const meshWords = new Uint32Array(buffer, mesh + 24, 4);
    if (
      meshWords[0] !== n ||
      meshWords[1] !== m ||
      meshWords[2] !== words[8] ||
      meshWords[3] !== words[9]
    )
      throw new RangeError('Descriptor and mesh ownership disagree.');
    const source = new Uint8Array(buffer, pointer, 96);
    const origin = new Uint8Array(buffer, mesh, 24);
    if (!origin.every((value, at) => value === source[40 + at]))
      throw new RangeError('Descriptor and native mesh origins disagree.');
    range(buffer, words[8], n * 14 * 4, 4);
    range(buffer, words[9], m * 4, 4);
    const descriptor = new Uint8Array(84);
    descriptor.set(source.subarray(0, 4));
    descriptor.set(source.subarray(8, 32), 4);
    descriptor.set(source.subarray(40, 96), 28);
    const vertexBytes = new Uint8Array(buffer, words[8], n * 14 * 4).slice();
    const indexBytes = new Uint8Array(buffer, words[9], m * 4).slice();
    patches.push({
      index,
      identity,
      tuple: Array.from(words.subarray(2, 6)),
      vertexCount: n,
      indexCount: m,
      descriptor,
      vertices: vertexBytes,
      indices: indexBytes,
    });
    byteLength +=
      descriptor.byteLength + vertexBytes.byteLength + indexBytes.byteLength;
  }
  if (vertices !== vertexCount || indices !== indexCount)
    throw new RangeError('Resident patch totals differ from metadata.');
  if (core.memory.buffer !== buffer)
    throw new Error('Geometry heap changed while copying.');
  return {
    metadata: {
      patches: count,
      vertices,
      indices,
      triangles: indices / 3,
      selected,
      splits,
      limited: Boolean(limited),
    },
    patches,
    byteLength,
  };
};
