// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import {
  adoptSamples,
  borrowedOwner,
  type ElevationSamples,
} from './elevation-decoding.ts';

/** A fixed-size copy of local JSON decoder progress and completed metadata.
 * @remarks Geometry and reference length are validated only when status is 1.
 * No reference string or sample array is copied by an info query. */
export interface ElevationJsonInfo {
  /** Inner grid columns, excluding the halo. */
  readonly width: number;
  /** Inner grid rows, excluding the halo. */
  readonly height: number;
  /** Stored columns, including the halo. */
  readonly stride: number;
  /** Stored rows, including the halo. */
  readonly rows: number;
  /** Stored cells, including missing values and the halo. */
  readonly count: number;
  /** Complete encoded byte length, excluding the private sentinel. */
  readonly inputLength: number;
  /** Bytes examined by full-input UTF-8 validation. */
  readonly utf8Bytes: number;
  /** Bytes examined by full-input JSON syntax validation. */
  readonly syntaxBytes: number;
  /** Bytes examined while completing reference and bounds metadata. */
  readonly metadataBytes: number;
  /** Bytes examined while decoding the final values array. */
  readonly valueBytes: number;
  /** Stored cells completed so far, including missing cells. */
  readonly completedSamples: number;
  /** Geographic tiling scheme of the completed grid. */
  readonly tilingScheme: 'equirectangular' | 'web-mercator';
  /** Location of the completed grid's samples. */
  readonly sampleLocation: 'nodes' | 'cell-centers';
  /** Zero or one stored border cell; negative zero is preserved. */
  readonly halo: 0 | 1;
  /** Western longitude in degrees; negative zero is preserved. */
  readonly west: number;
  /** Northern latitude in degrees; negative zero is preserved. */
  readonly north: number;
  /** Eastern longitude in degrees; may cross the antimeridian. */
  readonly east: number;
  /** Southern latitude in degrees; negative zero is preserved. */
  readonly south: number;
  /** UTF-16 code units in the completed vertical reference. */
  readonly referenceUnits: number;
  /** Native status: 0 pending, 1 complete, or a negative failure. */
  readonly status: number;
  /** Phase: 0 UTF-8, 1 syntax, 2 reference, 3 bounds, 4 values, 5 complete. */
  readonly phase: number;
  /** Whether ownership of the completed samples was transferred. */
  readonly taken: boolean;
  /** Semantic failure code, or zero for other statuses. */
  readonly error: number;
}

/** Owned encoded JSON and an unpublished native grid candidate.
 * @remarks Operations are synchronous. Reentry, except disposal, is rejected.
 * Native views never escape this owner or survive an asynchronous boundary. */
export interface ElevationJson extends Disposable {
  /** Copies the complete encoded input once after a successful write.
   * @param bytes UTF-8 bytes matching the declared length.
   * @remarks Failed copies can be retried. Borrow same-heap input after creating
   * the job; write makes no native allocation before copying. A successful copy
   * records its logical length as elevationJsonInputBytes. */
  readonly write: (bytes: Uint8Array) => void;
  /** Advances validation and decoding within both budgets.
   * @param maxBytes Positive uint32 combined byte budget across all phases.
   * @param maxSamples Positive uint32 budget for completed cells.
   * @returns Whether decoding is complete; repeated completion returns true.
   * @throws TypeError for UTF-8, SyntaxError for JSON grammar, RangeError for
   * semantic failures or invalid budgets, and Error for allocation/call state. */
  readonly step: (maxBytes: number, maxSamples: number) => boolean;
  /** @returns A small independent progress and metadata object. */
  readonly info: () => ElevationJsonInfo;
  /** Copies a bounded part of the completed reference without normalization.
   * @param offset Integer UTF-16 offset, from zero through referenceUnits.
   * @param maxUnits Integer copy limit, from 1 through 4096 code units.
   * @returns An independent copy, empty at the end; lone surrogates are preserved.
   * @throws Error before completion, on reentry/disposal or copy-time heap growth;
   * RangeError for invalid bounds. A failed copy can be retried at the same offset.
   * @remarks Remains usable after take. Returned bytes count only as
   * elevationJsonReferenceBytes, not sample readback. */
  readonly readReference: (
    offset: number,
    maxUnits: number
  ) => Uint16Array<ArrayBuffer>;
  /** Transfers completed immutable samples exactly once, without payload copies.
   * @returns Independent samples whose dimensions include the halo.
   * @throws Error before completion or after take.
   * @remarks Failed JS registration releases the transferred reference. The
   * decoder remains taken; metadata and reference are still available. */
  readonly take: () => ElevationSamples;
  /** Closes this owner immediately; repeated disposal is harmless.
   * @remarks Native release waits for any active borrow to return. Taken samples
   * and previously copied reference chunks remain independently owned. */
  readonly release: () => void;
}

const uint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

const errors = [
  'Invalid local elevation grid.',
  'Invalid local elevation grid fields.',
  'Invalid local elevation grid metadata.',
  'Elevation dimensions must contain at most 1,048,576 samples.',
  'Node grids need at least two samples on each axis.',
  'Local elevation values must match the dimensions and halo.',
  'Invalid local elevation grid fields.',
  'Invalid local elevation geographic bounds.',
  'Elevation height is outside the drawing range or loses metre precision.',
];

/** Allocates a bounded local JSON decoder without copying its input yet.
 * @param core Shared WASM instance or a measurement facade over that memory.
 * @param length Complete encoded byte length, from zero through 16 MiB.
 * @returns An independently disposable job; completed grids have at most
 * 1,048,576 stored cells including their halo.
 * @throws RangeError for length, Error for native allocation failure.
 * @remarks Empty input can be written but fails JSON syntax on step. UTF-8 is
 * validated before all JSON syntax, followed by schema and value validation. */
export const createElevationJson = (
  core: CoordinateCore,
  length: number
): ElevationJson => {
  if (!uint32(length) || length > 16 * 1024 * 1024)
    throw new RangeError('Invalid elevation JSON input length.');
  const pointer = core.api.gm_elevation_json_create(length);
  if (!pointer) throw new Error('Elevation JSON allocation failed.');
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_json_destroy(current)
  );
  let written = false,
    taken = false;
  const progress = (
    current: number,
    check: () => number
  ): ElevationJsonInfo => {
    const address = core.api.gm_elevation_json_info(current);
    check();
    if (!address) throw new Error('Elevation JSON progress is unavailable.');
    const data = new Float64Array(core.memory.buffer, address, 23);
    return {
      width: data[0],
      height: data[1],
      stride: data[2],
      rows: data[3],
      count: data[4],
      inputLength: data[5],
      utf8Bytes: data[6],
      syntaxBytes: data[7],
      metadataBytes: data[8],
      valueBytes: data[9],
      completedSamples: data[10],
      tilingScheme: data[11] === 1 ? 'web-mercator' : 'equirectangular',
      sampleLocation: data[12] === 1 ? 'cell-centers' : 'nodes',
      halo: data[13] as 0 | 1,
      west: data[14],
      north: data[15],
      east: data[16],
      south: data[17],
      referenceUnits: data[18],
      status: data[19],
      phase: data[20],
      taken: !!data[21],
      error: data[22],
    };
  };
  return {
    write: (bytes) =>
      owner.run((current, check) => {
        if (written)
          throw new Error('Elevation JSON input has already been written.');
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
          throw new RangeError('Invalid elevation JSON input length.');
        const address = core.api.gm_elevation_json_input(current);
        check();
        if (!address)
          throw new Error('Elevation JSON input is no longer writable.');
        const target = new Uint8Array(core.memory.buffer, address, length);
        target.set(bytes);
        check();
        if (target.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during the input copy.');
        core.meter?.work('elevationJsonInputBytes', length);
        check();
        written = true;
      }),
    step: (maxBytes, maxSamples) =>
      owner.run((current, check) => {
        if (!written)
          throw new Error('Write elevation JSON input before stepping.');
        if (taken)
          throw new Error('Elevation JSON samples have already been taken.');
        if (
          !uint32(maxBytes) ||
          !uint32(maxSamples) ||
          !maxBytes ||
          !maxSamples
        )
          throw new RangeError('Invalid elevation JSON step budgets.');
        const status = core.api.gm_elevation_json_step(
          current,
          maxBytes,
          maxSamples
        );
        check();
        if (status === 0 || status === 1) return status === 1;
        if (status === -1)
          throw new RangeError(
            errors[progress(current, check).error] ?? errors[0]
          );
        if (status === -2) throw new TypeError('Invalid elevation JSON UTF-8.');
        if (status === -3) throw new Error('Elevation JSON allocation failed.');
        if (status === -5)
          throw new SyntaxError('Invalid elevation JSON syntax.');
        throw new Error('Invalid elevation JSON call state.');
      }),
    info: () => owner.run(progress),
    readReference: (offset, maxUnits) =>
      owner.run((current, check) => {
        const info = progress(current, check);
        if (info.status !== 1)
          throw new Error('Elevation JSON reference is not complete.');
        if (
          !uint32(offset) ||
          offset > info.referenceUnits ||
          !uint32(maxUnits) ||
          !maxUnits ||
          maxUnits > 4096
        )
          throw new RangeError('Invalid elevation JSON reference copy bounds.');
        const address = core.api.gm_elevation_json_reference(current);
        check();
        if (!address)
          throw new Error('Elevation JSON reference is unavailable.');
        const count = Math.min(maxUnits, info.referenceUnits - offset),
          source = new Uint16Array(
            core.memory.buffer,
            address + offset * 2,
            count
          ),
          copy = new Uint16Array(count);
        copy.set(source);
        check();
        if (source.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during the reference copy.');
        core.meter?.work('elevationJsonReferenceBytes', count * 2);
        check();
        return copy;
      }),
    take: () =>
      owner.run((current, check) => {
        if (taken)
          throw new Error('Elevation JSON samples have already been taken.');
        const samples = core.api.gm_elevation_json_take(current);
        if (!samples) {
          check();
          throw new Error('Elevation JSON samples are not complete.');
        }
        taken = true;
        return adoptSamples(core, samples, check);
      }),
    ...releaseMethods(owner.dispose),
  };
};
