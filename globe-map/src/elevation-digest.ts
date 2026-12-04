// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import {
  borrowedOwner,
  withElevationSamples,
  type ElevationSamples,
} from './elevation-decoding.ts';

/** Independent fixed-size progress snapshot for a native content digest. */
export interface ElevationDigestInfo {
  /** Complete metadata byte length, excluding its four-byte length prefix. */
  readonly metadataLength: number;
  /** Stored sample count, including missing values and halo cells. */
  readonly sampleCount: number;
  /** Total canonical bytes: four-byte prefix, metadata, values and masks. */
  readonly totalBytes: number;
  /** Canonical input bytes already hashed; padding is excluded. */
  readonly processedBytes: number;
  /** Metadata bytes already hashed. */
  readonly metadataBytes: number;
  /** Little-endian Float32 bytes already hashed. */
  readonly valueBytes: number;
  /** Validity bytes already hashed, after all value bytes. */
  readonly maskBytes: number;
  /** Native status: zero pending, one complete. */
  readonly status: number;
}

/** Owned metadata and a digest job retaining immutable native Samples.
 * @remarks Operations are synchronous and reject reentry except disposal.
 * Native views never escape; no sample array is read back to JavaScript. */
export interface ElevationDigest extends Disposable {
  /** Copies the entire metadata input exactly once after a successful write.
   * @param bytes Opaque bytes matching the declared length, including zero.
   * @remarks Failed copies may be retried. Borrow same-heap input after job
   * creation; write makes no native allocation before the copy. Successful
   * copies count their logical length as elevationDigestInputBytes. */
  readonly write: (bytes: Uint8Array) => void;
  /** Advances hashing within a combined canonical-input byte budget.
   * @param maxBytes Positive uint32 byte budget, including metadata and samples.
   * @returns Whether hashing completed; repeated completion returns true.
   * @throws RangeError for an invalid budget; Error before write or on invalid
   * native state. Final padding adds at most two fixed SHA-256 blocks. */
  readonly step: (maxBytes: number) => boolean;
  /** @returns Small independent progress metadata; no input or result is copied. */
  readonly info: () => ElevationDigestInfo;
  /** Copies the completed 32-byte SHA-256 result without consuming it.
   * @returns Independent bytes, valid after job disposal and later heap growth.
   * @throws Error before completion, during reentry or after disposal, or when
   * the heap grows during the copy. A failed copy may be retried.
   * @remarks Successful copies count as elevationDigestResultBytes, separately
   * from sample readback. Native Samples remain retained until job disposal. */
  readonly read: () => Uint8Array<ArrayBuffer>;
  /** Closes the job immediately; repeated disposal is harmless.
   * @remarks Native destruction waits for any active borrow to return. Other
   * sample leases and earlier independent result copies remain valid. */
  readonly release: () => void;
}

const uint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** Creates a digest job on the sample owner's heap without copying its payload.
 * @param core Consumer's WASM instance or a measurement facade on the same heap.
 * @param samples Original live immutable Samples lease, including halo cells.
 * @param length Complete metadata length as uint32; zero is permitted.
 * @returns Owned job; input metadata is written separately and remains opaque.
 * @throws RangeError for length, Error for invalid/foreign/disposed/busy Samples
 * or native allocation/reference refusal.
 * @remarks Hash order is LE32 metadata length, metadata, all Float32 LE values,
 * then all masks. Canonical metadata encoding is the caller's responsibility.
 * No JSON input cap applies here. The native job retains its own Samples
 * reference; disposing the original lease does not cancel the job. */
export const createElevationDigest = (
  core: CoordinateCore,
  samples: ElevationSamples,
  length: number
): ElevationDigest => {
  if (!uint32(length))
    throw new RangeError('Invalid elevation digest metadata length.');
  let pointer = 0;
  try {
    withElevationSamples(core, samples, (raw, check) => {
      pointer = core.api.gm_elevation_digest_create(raw, length);
      check();
      if (!pointer)
        throw new Error('Elevation digest reference or allocation rejected.');
    });
    const owner = borrowedOwner(pointer, (current) =>
      core.api.gm_elevation_digest_destroy(current)
    );
    let written = false;
    return {
      write: (bytes) =>
        owner.run((current, check) => {
          if (written)
            throw new Error(
              'Elevation digest metadata has already been written.'
            );
          if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
            throw new RangeError('Invalid elevation digest metadata length.');
          const address = core.api.gm_elevation_digest_input(current);
          check();
          if (!address)
            throw new Error('Elevation digest metadata is no longer writable.');
          const target = new Uint8Array(core.memory.buffer, address, length);
          target.set(bytes);
          check();
          if (target.buffer !== core.memory.buffer)
            throw new Error('Elevation heap changed during the metadata copy.');
          core.meter?.work('elevationDigestInputBytes', length);
          check();
          written = true;
        }),
      step: (maxBytes) =>
        owner.run((current, check) => {
          if (!written)
            throw new Error('Write elevation digest metadata before stepping.');
          if (!uint32(maxBytes) || !maxBytes)
            throw new RangeError('Invalid elevation digest step budget.');
          const status = core.api.gm_elevation_digest_step(current, maxBytes);
          check();
          if (status !== 0 && status !== 1)
            throw new Error('Invalid elevation digest call state.');
          return status === 1;
        }),
      info: () =>
        owner.run((current, check) => {
          const address = core.api.gm_elevation_digest_info(current);
          check();
          if (!address)
            throw new Error('Elevation digest progress is unavailable.');
          const data = new Float64Array(core.memory.buffer, address, 8);
          return {
            metadataLength: data[0],
            sampleCount: data[1],
            totalBytes: data[2],
            processedBytes: data[3],
            metadataBytes: data[4],
            valueBytes: data[5],
            maskBytes: data[6],
            status: data[7],
          };
        }),
      read: () =>
        owner.run((current, check) => {
          const address = core.api.gm_elevation_digest_result(current);
          check();
          if (!address)
            throw new Error('Elevation digest result is not complete.');
          const source = new Uint8Array(core.memory.buffer, address, 32),
            result = new Uint8Array(32);
          result.set(source);
          check();
          if (source.buffer !== core.memory.buffer)
            throw new Error('Elevation heap changed during the digest copy.');
          core.meter?.work('elevationDigestResultBytes', 32);
          check();
          return result;
        }),
      ...releaseMethods(owner.dispose),
    };
  } catch (error) {
    if (pointer) core.api.gm_elevation_digest_destroy(pointer);
    throw error;
  }
};
