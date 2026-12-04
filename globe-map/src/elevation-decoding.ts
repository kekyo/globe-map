// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';

/** A copied progress snapshot of a bounded TXT decoder. */
export interface ElevationTxtInfo {
  /** Grid columns. */
  readonly width: number;
  /** Grid rows. */
  readonly height: number;
  /** Encoded bytes, excluding the native sentinel. */
  readonly inputLength: number;
  /** Bytes examined by UTF-8 validation. */
  readonly utf8Bytes: number;
  /** Bytes examined by numeric parsing. */
  readonly txtBytes: number;
  /** Cells completed so far, including missing cells. */
  readonly completedSamples: number;
  /** Native status: 0 pending, 1 complete, or a negative decoding failure. */
  readonly status: number;
  /** Whether the completed reference has been transferred. */
  readonly taken: boolean;
}

/** A copied metadata snapshot of immutable elevation samples. */
export interface ElevationSamplesInfo {
  /** Grid columns. */
  readonly width: number;
  /** Grid rows. */
  readonly height: number;
  /** Total cells, including missing cells. */
  readonly count: number;
  /** Cells with a measured value. */
  readonly validCount: number;
  /** Smallest valid Float32 value, or zero when all cells are missing. */
  readonly minimum: number;
  /** Largest valid Float32 value, or zero when all cells are missing. */
  readonly maximum: number;
  /** Native values and validity bytes; shared references do not duplicate them. */
  readonly payloadBytes: number;
  /** Current native reference count, including other leases. */
  readonly references: number;
}

/** One independently disposable reference to immutable native metre samples.
 * @remarks All operations except dispose reject during another operation or
 * after disposal. No sample arrays are cached in JavaScript. */
export interface ElevationSamples {
  /** @returns A small independent metadata object. */
  readonly info: () => ElevationSamplesInfo;
  /** @returns Independent row-major copies, from north to south.
   * @remarks Missing values are positive zero; valid negative zero is preserved.
   * elevationReadBytes counts complete returned copies, not partial physical
   * copies made by an operation that throws. Heap growth inside a copy rejects
   * that read; the same live lease can be read again. */
  readonly read: () => {
    readonly values: Float32Array;
    readonly validity: Uint8Array;
  };
  /** @returns Another independent lease without copying the payload.
   * @throws Error if the native reference limit or JS registration is rejected. */
  readonly retain: () => ElevationSamples;
  /** Makes this lease unavailable immediately; repeated disposal is harmless.
   * @remarks Native release waits for the current borrowed operation's finally
   * block when dispose is called reentrantly. Other leases remain valid. */
  readonly dispose: () => void;
}

/** An encoded TXT input and its unpublished native decoding candidate. */
export interface ElevationTxt {
  /** Copies the complete input exactly once, without changing its bytes.
   * @param bytes UTF-8 bytes matching the declared length; zero length is allowed.
   * @remarks A failed copy may be retried. Borrow same-heap input after creating
   * the job; write itself performs no native allocation before the copy.
   * Successful writes count their logical length as elevationInputBytes. */
  readonly write: (bytes: Uint8Array) => void;
  /** Advances UTF-8 validation and parsing within both budgets.
   * @param maxBytes Positive uint32 combined UTF-8 and TXT byte budget.
   * @param maxSamples Positive uint32 completed-cell budget, including missing cells.
   * @returns Whether the candidate is complete; repeated completion returns true.
   * @throws TypeError for invalid UTF-8, RangeError for malformed/range input or
   * invalid budgets, and Error for allocation or invalid call state. */
  readonly step: (maxBytes: number, maxSamples: number) => boolean;
  /** @returns The completed samples, transferring ownership exactly once.
   * @throws Error before completion or after an earlier transfer.
   * @remarks JS registration failure releases the transferred reference; the
   * decoder remains taken. No partial sample owner is exposed. */
  readonly take: () => ElevationSamples;
  /** @returns A small independent progress object; never exposes partial samples. */
  readonly info: () => ElevationTxtInfo;
  /** Makes the job unavailable immediately and releases its input and candidate.
   * @remarks Repeated disposal is harmless. Native release waits for an active
   * operation's finally block, keeping borrowed copies alive. Taken leases are
   * independent. All other methods reject during reentry or after disposal. */
  readonly dispose: () => void;
}

// Disposal closes the public lease immediately, while the outer synchronous
// borrow keeps its native allocation alive until no copy can still use it.
/** Protects an owned native reference during synchronous borrowed operations.
 * @param pointer Newly adopted native reference. @param release Its finalizer.
 * @returns Internal availability, scoped borrowing and idempotent disposal.
 * @remarks No retain is added. Disposal closes the public owner immediately,
 * but finalization waits until its active operation has returned. */
export const borrowedOwner = (
  pointer: number,
  release: (pointer: number) => void
) => {
  let owner = pointer;
  let busy = false;
  let deferred = 0;
  const active = (): number => {
    if (!owner) throw new Error('Elevation owner has been disposed.');
    return owner;
  };
  const available = (): number => {
    const current = active();
    if (busy) throw new Error('Elevation owner is busy.');
    return current;
  };
  return {
    available,
    run: <T>(operation: (pointer: number, check: () => number) => T): T => {
      const current = available();
      busy = true;
      try {
        const result = operation(current, active);
        active();
        return result;
      } finally {
        busy = false;
        if (deferred) {
          const previous = deferred;
          deferred = 0;
          release(previous);
        }
      }
    },
    dispose: () => {
      const previous = owner;
      owner = 0;
      if (previous) {
        if (busy) deferred = previous;
        else release(previous);
      }
    },
  };
};

const sampleHandles = new WeakMap<
  ElevationSamples,
  {
    memory: WebAssembly.Memory;
    pointer: () => number;
    run: ReturnType<typeof borrowedOwner>['run'];
  }
>();

/** Borrows a sample pointer for an immediate internal C call on the same heap.
 * @param core Consumer's WASM facade; memory identity determines membership.
 * @param samples An original, live sample lease from this module.
 * @returns A borrowed native pointer. @throws Error for a clone, foreign heap,
 * disposed lease, or a lease currently executing another operation.
 * @remarks This check does not retain the pointer. Consumers must keep the
 * lease alive and must not keep this pointer across callbacks or disposal. */
export const elevationSamplesPointer = (
  core: CoordinateCore,
  samples: ElevationSamples
): number => {
  const handle = sampleHandles.get(samples);
  if (!handle) throw new Error('Invalid elevation samples owner.');
  if (handle.memory !== core.memory)
    throw new Error('Elevation samples belong to another heap.');
  return handle.pointer();
};

/** Borrows samples while protecting their allocation through a synchronous call.
 * @param core Consumer's facade on the same memory.
 * @param samples Exact live sample lease, not a structural clone.
 * @param operation Immediate consumer; check detects reentrant disposal.
 * @returns The consumer's result, if the lease remains live.
 * @remarks No extra native reference is taken. A native consumer must retain
 * before storing the pointer. If check rejects after native adoption, that
 * consumer must release its unpublished candidate. Never return a borrowed view. */
export const withElevationSamples = <T>(
  core: CoordinateCore,
  samples: ElevationSamples,
  operation: (pointer: number, check: () => number) => T
): T => {
  const handle = sampleHandles.get(samples);
  if (!handle) throw new Error('Invalid elevation samples owner.');
  if (handle.memory !== core.memory)
    throw new Error('Elevation samples belong to another heap.');
  return handle.run(operation);
};

/** Adopts exactly one completed reference transferred by an internal native call.
 * @param core Reference's heap and instrumentation facade.
 * @param pointer Owned completed sample pointer.
 * @param checkCaller Checks the borrowing caller before publishing this lease.
 * @returns An independently disposable sample lease.
 * @remarks Registration failure releases this reference, including when a
 * registration callback closes the caller. The caller must not release it again. */
export const adoptSamples = (
  core: CoordinateCore,
  pointer: number,
  checkCaller: () => number
): ElevationSamples => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_samples_release(current)
  );
  const metadata = (
    current: number,
    check: () => number
  ): ElevationSamplesInfo => {
    const address = core.api.gm_elevation_samples_info(current);
    check();
    if (!address) throw new Error('Elevation sample metadata is unavailable.');
    const data = new Float64Array(core.memory.buffer, address, 8);
    return {
      width: data[0],
      height: data[1],
      count: data[2],
      validCount: data[3],
      minimum: data[4],
      maximum: data[5],
      payloadBytes: data[6],
      references: data[7],
    };
  };
  const samples: ElevationSamples = {
    info: () => owner.run(metadata),
    read: () =>
      owner.run((current, check) => {
        const info = metadata(current, check);
        const valuesPointer = core.api.gm_elevation_samples_values(current);
        check();
        if (!valuesPointer)
          throw new Error('Elevation sample values are unavailable.');
        const values = new Float32Array(info.count);
        const source = new Float32Array(
          core.memory.buffer,
          valuesPointer,
          info.count
        );
        values.set(source);
        check();
        if (source.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during a sample copy.');
        // The first copy or a callback can grow the heap. Fetch validity afresh,
        // rather than retaining a second view alongside the values view.
        const maskPointer = core.api.gm_elevation_samples_mask(current);
        check();
        if (!maskPointer)
          throw new Error('Elevation sample validity is unavailable.');
        const validity = new Uint8Array(info.count);
        const mask = new Uint8Array(
          core.memory.buffer,
          maskPointer,
          info.count
        );
        validity.set(mask);
        check();
        if (mask.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during a validity copy.');
        core.meter?.work('elevationReadBytes', info.payloadBytes);
        check();
        return { values, validity };
      }),
    retain: () =>
      owner.run((current, check) => {
        if (!core.api.gm_elevation_samples_retain(current)) {
          check();
          throw new Error('Elevation sample reference could not be retained.');
        }
        return adoptSamples(core, current, check);
      }),
    dispose: owner.dispose,
  };
  try {
    checkCaller();
    sampleHandles.set(samples, {
      memory: core.memory,
      pointer: owner.available,
      run: owner.run,
    });
    checkCaller();
    owner.available();
    return samples;
  } catch (error) {
    // take/retain already transferred one reference; registration failure must
    // release only that reference, even if WeakMap.set stored before throwing.
    sampleHandles.delete(samples);
    owner.dispose();
    throw error;
  }
};

const uint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** Allocates a bounded TXT job without borrowing or copying input bytes yet.
 * @param core Shared WASM instance or a facade over its memory.
 * @param width Positive columns. @param height Positive rows.
 * @param length Encoded length, from zero through 16 MiB.
 * @returns An independently disposable decoder, with at most 1,048,576 cells.
 * @throws RangeError for invalid dimensions/length; Error for allocation failure.
 * @remarks The input buffer has a native sentinel. A zero-length write succeeds,
 * then step rejects the empty text as malformed. */
export const createElevationTxt = (
  core: CoordinateCore,
  width: number,
  height: number,
  length: number
): ElevationTxt => {
  if (
    !uint32(width) ||
    !uint32(height) ||
    !width ||
    !height ||
    width * height > 1048576 ||
    !uint32(length) ||
    length > 16 * 1024 * 1024
  )
    throw new RangeError('Invalid elevation TXT dimensions or length.');
  const pointer = core.api.gm_elevation_txt_create(width, height, length);
  if (!pointer) throw new Error('Elevation TXT allocation failed.');
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_txt_destroy(current)
  );
  let written = false;
  let taken = false;
  return {
    write: (bytes) =>
      owner.run((current, check) => {
        if (written)
          throw new Error('Elevation TXT input has already been written.');
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
          throw new RangeError('Invalid elevation TXT input length.');
        const input = core.api.gm_elevation_txt_input(current);
        check();
        if (!input)
          throw new Error('Elevation TXT input is no longer writable.');
        const target = new Uint8Array(core.memory.buffer, input, length);
        target.set(bytes);
        check();
        if (target.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during the input copy.');
        core.meter?.work('elevationInputBytes', length);
        check();
        written = true;
      }),
    step: (maxBytes, maxSamples) =>
      owner.run((current, check) => {
        if (!written)
          throw new Error('Write elevation TXT input before stepping.');
        if (taken)
          throw new Error('Elevation TXT samples have already been taken.');
        if (
          !uint32(maxBytes) ||
          !uint32(maxSamples) ||
          !maxBytes ||
          !maxSamples
        )
          throw new RangeError('Invalid elevation TXT step budgets.');
        const status = core.api.gm_elevation_txt_step(
          current,
          maxBytes,
          maxSamples
        );
        check();
        if (status === 0 || status === 1) return status === 1;
        if (status === -1)
          throw new RangeError('Invalid elevation TXT format or value range.');
        if (status === -2) throw new TypeError('Invalid elevation TXT UTF-8.');
        if (status === -3)
          throw new Error('Elevation TXT sample allocation failed.');
        throw new Error('Invalid elevation TXT call state.');
      }),
    take: () =>
      owner.run((current, check) => {
        if (taken)
          throw new Error('Elevation TXT samples have already been taken.');
        const samples = core.api.gm_elevation_txt_take(current);
        if (!samples) {
          check();
          throw new Error('Elevation TXT samples are not complete.');
        }
        taken = true;
        return adoptSamples(core, samples, check);
      }),
    info: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_txt_info(current);
        check();
        if (!address) throw new Error('Elevation TXT progress is unavailable.');
        const data = new Float64Array(core.memory.buffer, address, 8);
        return {
          width: data[0],
          height: data[1],
          inputLength: data[2],
          utf8Bytes: data[3],
          txtBytes: data[4],
          completedSamples: data[5],
          status: data[6],
          taken: !!data[7],
        };
      }),
    dispose: owner.dispose,
  };
};
