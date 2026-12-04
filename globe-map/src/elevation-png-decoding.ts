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

/** Numeric interpretation of unchanged PNG channels. */
export type ElevationPngEncoding = 'gsi-png' | 'terrain-rgb' | 'terrarium';

/** Independent fixed-size progress of a PNG decoding candidate. */
export interface ElevationPngInfo {
  /** Grid columns. */
  readonly width: number;
  /** Grid rows. */
  readonly height: number;
  /** Complete encoded input length. */
  readonly inputLength: number;
  /** Container bytes examined, including headers and CRC fields. */
  readonly containerBytes: number;
  /** Type/data bytes included in CRC validation. */
  readonly crcBytes: number;
  /** Validated IDAT chunks, including empty chunks. */
  readonly idatCount: number;
  /** Total compressed IDAT bytes. */
  readonly compressedBytes: number;
  /** RGB or RGBA channels; zero before IHDR validation. */
  readonly channels: number;
  /** Whole host chunks admitted before filtering. */
  readonly admittedBytes: number;
  /** Expanded bytes examined, including row markers. */
  readonly filteredBytes: number;
  /** Reconstructed cells, including deferred numeric failures. */
  readonly completedSamples: number;
  /** Zero pending, one complete, -1 validation or -3 allocation failure. */
  readonly status: number;
  /** Zero container, one expanded input, two completed. */
  readonly phase: number;
  /** Whether completed samples have been transferred. */
  readonly taken: boolean;
  /** Unconsumed bytes in the admitted host chunk. */
  readonly chunkRemaining: number;
  /** Native terminal validation code; deferred numeric errors stay private. */
  readonly error: number;
  /** Allocated reconstruction row bytes. */
  readonly rowBytes: number;
  /** Reserved IDAT span metadata bytes. */
  readonly idatCapacityBytes: number;
  /** Bytes consumed by the last valid filter call. */
  readonly lastConsumed: number;
  /** Reusable expanded-input buffer bytes, included in native ownership. */
  readonly scratchBytes: number;
}

/** Bounded PNG validation and filtering with host-owned deflate processing.
 * @remarks No Wasm view escapes this owner. All operations reject reentry or
 * disposal; dispose defers native release until the active borrow ends. */
export interface ElevationPng extends Disposable {
  /** Copies the complete encoded input once; failed copies may be retried.
   * @param bytes Input matching the declared length, without conversion. */
  readonly write: (bytes: Uint8Array) => void;
  /** @param maxBytes Positive uint32 encoded-byte budget.
   * @returns Whether the complete container is validated and ready for deflate.
   * @throws RangeError for malformed input/budgets; Error for allocation/state. */
  readonly parse: (maxBytes: number) => boolean;
  /** @returns The next at-most-4,096 compressed bytes in independent JS storage,
   * or null after every IDAT. Available only after successful container parsing.
   * @remarks Safe to enqueue across awaits and heap growth. A failed copy does
   * not advance the cursor. Empty IDAT chunks are skipped. */
  readonly readCompressed: () => Uint8Array<ArrayBuffer> | null;
  /** Admit one whole decompressor output before any subdivision or filtering.
   * @param length Original host chunk length; zero is allowed.
   * @throws RangeError if total length exceeds the image, before filter errors. */
  readonly beginChunk: (length: number) => void;
  /** Copy and consume a bounded prefix of the current host chunk's remaining bytes.
   * @param bytes Unconsumed suffix, at most the admitted remaining length.
   * @param maxBytes Positive uint32 byte budget. @param maxSamples Positive uint32 cell budget.
   * @returns Bytes consumed; pass the unconsumed suffix on the next call.
   * @remarks At most 65,536 bytes are copied to reusable native scratch. No input
   * is retained. Numeric errors remain private until successful host EOF. */
  readonly filter: (
    bytes: Uint8Array,
    maxBytes: number,
    maxSamples: number
  ) => number;
  /** Report successful host deflate EOF, then validate length and numeric errors.
   * @throws RangeError for invalid final data; Error for unfinished/wrong state.
   * @remarks Host decompression failures must dispose the job without finishing. */
  readonly finish: () => void;
  /** @returns Completed immutable samples once, without copying their payload. */
  readonly take: () => ElevationSamples;
  /** @returns A small independent snapshot; never exposes candidate samples. */
  readonly info: () => ElevationPngInfo;
  /** Releases the input, scratch and untransferred candidate. Idempotent. */
  readonly release: () => void;
}

const uint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const encodings = ['gsi-png', 'terrain-rgb', 'terrarium'] as const;
const errors = [
  '',
  'Invalid elevation PNG signature.',
  'Invalid elevation PNG chunk count or length.',
  'Invalid elevation PNG chunk type.',
  'Elevation PNG CRC mismatch.',
  'Invalid elevation PNG IHDR.',
  'Elevation PNG dimensions do not match the expected grid.',
  'Elevation PNG needs RGB/RGBA8 without interlacing.',
  'Elevation PNG IDAT chunks must be consecutive.',
  'Invalid or missing elevation PNG IEND.',
  'Invalid elevation PNG palette.',
  'Unsupported elevation PNG chunk.',
  'Elevation PNG scanline length is shorter than or exceeds the expected grid.',
  'Invalid elevation PNG row filter.',
  'Elevation PNG alpha must be zero or 255.',
  'Elevation PNG value exceeds the Float32 precision or range.',
];

/** Allocates one bounded PNG job without borrowing input yet.
 * @param core Shared Wasm heap/facade. @param width Positive columns.
 * @param height Positive rows. @param length Encoded bytes, at most 16 MiB.
 * @param encoding Numeric interpretation of RGB.
 * @returns Owned job, with at most 1,048,576 cells.
 * @throws RangeError for invalid inputs; Error for native allocation failure. */
export const createElevationPng = (
  core: CoordinateCore,
  width: number,
  height: number,
  length: number,
  encoding: ElevationPngEncoding
): ElevationPng => {
  if (
    !uint32(width) ||
    !uint32(height) ||
    !width ||
    !height ||
    width * height > 1048576 ||
    !uint32(length) ||
    length > 16 * 1024 * 1024 ||
    !encodings.includes(encoding)
  )
    throw new RangeError(
      'Invalid elevation PNG dimensions, length or encoding.'
    );
  const pointer = core.api.gm_elevation_png_create(
    width,
    height,
    length,
    encodings.indexOf(encoding)
  );
  if (!pointer) throw new Error('Elevation PNG allocation failed.');
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_png_destroy(current)
  );
  let written = false,
    taken = false,
    part = 0,
    position = 0;
  const progress = (current: number, check: () => number): ElevationPngInfo => {
    const address = core.api.gm_elevation_png_info(current);
    check();
    if (!address) throw new Error('Elevation PNG progress is unavailable.');
    const d = new Float64Array(core.memory.buffer, address, 20);
    return {
      width: d[0],
      height: d[1],
      inputLength: d[2],
      containerBytes: d[3],
      crcBytes: d[4],
      idatCount: d[5],
      compressedBytes: d[6],
      channels: d[7],
      admittedBytes: d[8],
      filteredBytes: d[9],
      completedSamples: d[10],
      status: d[11],
      phase: d[12],
      taken: !!d[13],
      chunkRemaining: d[14],
      error: d[15],
      rowBytes: d[16],
      idatCapacityBytes: d[17],
      lastConsumed: d[18],
      scratchBytes: d[19],
    };
  };
  const status = (
    value: number,
    current: number,
    check: () => number
  ): number => {
    check();
    if (value >= 0) return value;
    if (value === -1)
      throw new RangeError(
        errors[progress(current, check).error] ?? 'Invalid elevation PNG.'
      );
    if (value === -3)
      throw new Error('Elevation PNG sample allocation failed.');
    throw new Error('Invalid elevation PNG call state.');
  };
  const mutable = (): void => {
    if (!written)
      throw new Error('Write elevation PNG input before processing.');
    if (taken)
      throw new Error('Elevation PNG samples have already been taken.');
  };
  return {
    write: (bytes) =>
      owner.run((current, check) => {
        if (written)
          throw new Error('Elevation PNG input has already been written.');
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
          throw new RangeError('Invalid elevation PNG input length.');
        const address = core.api.gm_elevation_png_input(current);
        check();
        if (!address)
          throw new Error('Elevation PNG input is no longer writable.');
        const target = new Uint8Array(core.memory.buffer, address, length);
        target.set(bytes);
        check();
        if (target.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during the input copy.');
        core.meter?.work('elevationPngInputBytes', length);
        check();
        written = true;
      }),
    parse: (maxBytes) =>
      owner.run((current, check) => {
        mutable();
        if (!uint32(maxBytes) || !maxBytes)
          throw new RangeError('Invalid elevation PNG byte budget.');
        return (
          status(
            core.api.gm_elevation_png_parse_step(current, maxBytes),
            current,
            check
          ) === 1
        );
      }),
    readCompressed: () =>
      owner.run((current, check) => {
        mutable();
        const info = progress(current, check);
        status(info.status, current, check);
        if (info.phase !== 1)
          throw new Error(
            'Elevation PNG container is not ready for compressed input.'
          );
        // Advance only local cursors until the copy and its observation both succeed.
        let nextPart = part,
          nextPosition = position;
        while (nextPart < info.idatCount) {
          const span = core.api.gm_elevation_png_idat(current, nextPart);
          check();
          if (!span) throw new Error('Elevation PNG IDAT is unavailable.');
          const data = new Uint32Array(core.memory.buffer, span, 2),
            offset = data[0],
            size = data[1];
          if (nextPosition === size) {
            ++nextPart;
            nextPosition = 0;
            continue;
          }
          const input = core.api.gm_elevation_png_encoded(current);
          check();
          if (!input) throw new Error('Elevation PNG input is unavailable.');
          const count = Math.min(4096, size - nextPosition),
            source = new Uint8Array(
              core.memory.buffer,
              input + offset + nextPosition,
              count
            );
          const copy = new Uint8Array(count);
          copy.set(source);
          check();
          if (source.buffer !== core.memory.buffer)
            throw new Error(
              'Elevation heap changed during the compressed copy.'
            );
          core.meter?.work('elevationPngCompressedBytes', count);
          check();
          part = nextPart;
          position = nextPosition + count;
          return copy;
        }
        part = nextPart;
        position = nextPosition;
        return null;
      }),
    beginChunk: (length) =>
      owner.run((current, check) => {
        mutable();
        if (!uint32(length))
          throw new RangeError('Invalid elevation PNG expanded chunk length.');
        status(
          core.api.gm_elevation_png_begin_chunk(current, length),
          current,
          check
        );
      }),
    filter: (bytes, maxBytes, maxSamples) =>
      owner.run((current, check) => {
        mutable();
        if (
          !(bytes instanceof Uint8Array) ||
          !uint32(maxBytes) ||
          !maxBytes ||
          !uint32(maxSamples) ||
          !maxSamples
        )
          throw new RangeError(
            'Invalid elevation PNG filter input or budgets.'
          );
        const info = progress(current, check);
        status(info.status, current, check);
        if (info.phase !== 1)
          throw new Error('Invalid elevation PNG filter state.');
        if (bytes.byteLength > info.chunkRemaining)
          throw new RangeError(
            'Elevation PNG input exceeds its admitted chunk.'
          );
        const address = core.api.gm_elevation_png_scratch(current);
        check();
        if (!address) throw new Error('Elevation PNG scratch is unavailable.');
        const count = Math.min(
          bytes.byteLength,
          maxBytes,
          maxSamples * (info.channels + 1),
          65536
        );
        const target = new Uint8Array(core.memory.buffer, address, count);
        target.set(bytes.subarray(0, count));
        check();
        if (target.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during the expanded copy.');
        core.meter?.work('elevationPngExpandedBytes', count);
        check();
        status(
          core.api.gm_elevation_png_filter_step(
            current,
            address,
            count,
            maxBytes,
            maxSamples
          ),
          current,
          check
        );
        return progress(current, check).lastConsumed;
      }),
    finish: () =>
      owner.run((current, check) => {
        mutable();
        status(core.api.gm_elevation_png_finish(current), current, check);
      }),
    take: () =>
      owner.run((current, check) => {
        mutable();
        const samples = core.api.gm_elevation_png_take(current);
        if (!samples) {
          check();
          throw new Error('Elevation PNG samples are not complete.');
        }
        taken = true;
        return adoptSamples(core, samples, check);
      }),
    info: () => owner.run(progress),
    ...releaseMethods(owner.dispose),
  };
};
