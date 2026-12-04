// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Frozen JavaScript PNG oracle from commit 7063aa2:
// chronical-decade/src/elevation-png.ts, elevation-decoder.ts and elevation-grid.ts.
// It intentionally keeps the original validation order and arithmetic without
// importing production helpers, observation hooks or native APIs.

/** Bounds for one decoded elevation input, independent of scene cache limits. */
const elevationLimits = Object.freeze({
  /** Maximum complete input bytes before decoding. */
  maxInputBytes: 16 * 1024 * 1024,
  /** Maximum samples, including a local grid's halo. */
  maxSamples: 1024 * 1024,
});

/** @param signal Optional cancellation. @throws AbortError if cancelled. */
const checkElevationAbort = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted)
    throw new DOMException('Elevation decoding cancelled.', 'AbortError');
};

/** @param bytes Complete encoded input. @throws RangeError for oversized input. */
const validateElevationBytes = (bytes: Uint8Array): void => {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > elevationLimits.maxInputBytes
  )
    throw new RangeError('Elevation input size must not exceed 16 MiB.');
};

/** @param width Stored samples per row. @param height Stored rows.
 * @returns Bounded sample count, with no allocation. */
const elevationSampleCount = (width: number, height: number): number => {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > elevationLimits.maxSamples ||
    height > elevationLimits.maxSamples ||
    width * height > elevationLimits.maxSamples
  )
    throw new RangeError(
      'Elevation dimensions must contain at most 1,048,576 samples.'
    );
  return width * height;
};

/** Rounds one metre value without silently losing the input precision.
 * @param value Original finite height. @param toleranceMeters Accepted rounding error.
 * @returns Float32 value with a positive drawing radius. */
const elevationFloat = (value: number, toleranceMeters: number): number => {
  const result = Math.fround(value);
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isFinite(result) ||
    result <= -6378137 ||
    result > 1.7014117331926443e38 ||
    Math.abs(result - value) >
      toleranceMeters + Math.abs(value) * Number.EPSILON * 4
  )
    throw new RangeError(
      'Elevation height is outside the drawing range or loses metre precision.'
    );
  return result;
};

/** Allows rendering and cancellation between bounded conversion batches.
 * @param signal Optional cancellation. */
const yieldElevationWork = async (
  signal: AbortSignal | undefined
): Promise<void> => {
  checkElevationAbort(signal);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  checkElevationAbort(signal);
};

/** Explicit legacy PNG height encoding, independent of a provider's datum or URL. */
export type LegacyPngElevationEncoding =
  'gsi-png' | 'terrain-rgb' | 'terrarium';

/** Decoded metre samples before bounds, datum and runtime identity are assigned. */
export interface LegacyDecodedPngElevation {
  /** Samples per row. */
  readonly width: number;
  /** Number of rows. */
  readonly height: number;
  /** Owned Float32 metre values, north to south and west to east. */
  readonly values: Float32Array;
  /** One for valid measurements, including zero; zero for missing samples. */
  readonly validity: Uint8Array;
}

/** Integer PNG channels before elevation interpretation; RGB is never premultiplied. */
export interface LegacyPngChannels {
  /** Pixels per row. */
  readonly width: number;
  /** Pixel rows. */
  readonly height: number;
  /** Three RGB channels or four RGBA channels. */
  readonly channels: 3 | 4;
  /** Owned bytes, north to south and west to east. */
  readonly pixels: Uint8Array;
}

// PNG CRC covers the chunk type and data, using the reflected CRC-32 polynomial.
// https://www.w3.org/TR/png-3/#5CRC-algorithm
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

const signature = [137, 80, 78, 71, 13, 10, 26, 10];

const paeth = (left: number, up: number, corner: number): number => {
  const p = left + up - corner,
    a = Math.abs(p - left),
    b = Math.abs(p - up),
    c = Math.abs(p - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
};

/** Decodes the bounded numeric PNG subset used by elevation tiles.
 * @param input PNG bytes, at most 16 MiB. @param width Expected width. @param height Expected height.
 * @param signal Optional cancellation. @returns Owned exact RGB/RGBA bytes.
 * @remarks Only 8-bit truecolor RGB/RGBA, non-interlaced images are accepted.
 * CRC, chunk bounds, IHDR/IDAT/IEND ordering, scanline length and filters are checked.
 * tRNS and APNG are rejected; gAMA/iCCP/sRGB never modify the integer channels.
 * At most 4,096 chunks and 1,048,576 pixels are accepted. The output allocation is
 * fixed before decompression; stream implementation scratch storage is host-owned. */
export const decodeLegacyPngChannels = async (
  input: Uint8Array,
  width: number,
  height: number,
  signal: AbortSignal | undefined
): Promise<LegacyPngChannels> => {
  checkElevationAbort(signal);
  validateElevationBytes(input);
  const count = elevationSampleCount(width, height),
    bytes = input.slice();

  if (
    bytes.length < 33 ||
    signature.some((byte, index) => bytes[index] !== byte)
  )
    throw new RangeError('Invalid elevation PNG signature.');
  const view = new DataView(bytes.buffer),
    compressed: Uint8Array<ArrayBuffer>[] = [];
  let channels: 3 | 4 = 3,
    offset = 8,
    phase = 0,
    chunks = 0,
    ended = false,
    palette = false,
    crcWork = 0,
    compressedLength = 0;
  // https://www.w3.org/TR/png-3/#5ChunkOrdering
  while (offset < bytes.length) {
    checkElevationAbort(signal);
    if (++chunks > 4096 || offset + 12 > bytes.length)
      throw new RangeError('Invalid elevation PNG chunk count or length.');
    const length = view.getUint32(offset),
      end = offset + 12 + length;
    if (length > 0x7fffffff || end > bytes.length)
      throw new RangeError('Invalid elevation PNG chunk length.');
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type))
      throw new RangeError('Invalid elevation PNG chunk type.');
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end - 4; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
      if (++crcWork % 65536 === 0) await yieldElevationWork(signal);
    }
    if ((crc ^ 0xffffffff) >>> 0 !== view.getUint32(end - 4))
      throw new RangeError('Elevation PNG CRC mismatch.');
    const start = offset + 8;
    if (offset === 8 && type !== 'IHDR')
      throw new RangeError('Elevation PNG must start with IHDR.');
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13)
        throw new RangeError('Invalid elevation PNG IHDR.');
      if (
        view.getUint32(start) !== width ||
        view.getUint32(start + 4) !== height
      )
        throw new RangeError(
          'Elevation PNG dimensions do not match the expected grid.'
        );
      if (
        bytes[start + 8] !== 8 ||
        ![2, 6].includes(bytes[start + 9]) ||
        bytes[start + 10] !== 0 ||
        bytes[start + 11] !== 0 ||
        bytes[start + 12] !== 0
      )
        throw new RangeError(
          'Elevation PNG needs RGB/RGBA8 without interlacing.'
        );
      channels = bytes[start + 9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      if (phase === 2)
        throw new RangeError('Elevation PNG IDAT chunks must be consecutive.');
      phase = 1;
      compressed.push(bytes.subarray(start, start + length));
      compressedLength += length;
    } else {
      if (phase === 1) phase = 2;
      if (type === 'IEND') {
        if (length !== 0 || !compressedLength || end !== bytes.length)
          throw new RangeError('Invalid elevation PNG IEND.');
        ended = true;
      } else if (type === 'PLTE') {
        if (palette || phase !== 0 || !length || length > 768 || length % 3)
          throw new RangeError('Invalid elevation PNG palette.');
        palette = true;
      } else if (
        type === 'tRNS' ||
        ['acTL', 'fcTL', 'fdAT'].includes(type) ||
        (bytes[offset + 4] & 32) === 0
      )
        throw new RangeError(`Unsupported elevation PNG chunk: ${type}.`);
      // Ancillary metadata is CRC-checked but never interpreted as a color transform.
    }
    offset = end;
  }
  if (!ended) throw new RangeError('Elevation PNG is missing IEND.');
  const stride = width * channels,
    expected = (stride + 1) * height,
    pixels = new Uint8Array(count * channels);
  let part = 0,
    position = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      checkElevationAbort(signal);
      while (part < compressed.length && position === compressed[part].length) {
        part++;
        position = 0;
      }
      if (part === compressed.length) {
        controller.close();
        return;
      }
      const end = Math.min(compressed[part].length, position + 4096);
      controller.enqueue(compressed[part].subarray(position, end));
      position = end;
    },
  });
  // PNG IDAT uses zlib framing, called "deflate" by the standard API. Adler32
  // errors, truncated streams and trailing compressed data also reject decoding.
  // https://compression.spec.whatwg.org/#supported-formats
  const reader = source
    .pipeThrough(new DecompressionStream('deflate'), { signal })
    .getReader();
  let received = 0,
    output = 0,
    column = -1,
    filter = 0,
    complete = false;
  try {
    for (;;) {
      checkElevationAbort(signal);
      const next = await reader.read();
      checkElevationAbort(signal);
      if (next.done) break;
      if (received + next.value.length > expected)
        throw new RangeError(
          'Elevation PNG scanline length exceeds the expected grid.'
        );
      received += next.value.length;
      // Reconstruction uses bytes, including alpha, with arithmetic modulo 256.
      // https://www.w3.org/TR/png-3/#9Filter-types
      for (const byte of next.value) {
        if (column === -1) {
          if (byte > 4)
            throw new RangeError('Invalid elevation PNG row filter.');
          filter = byte;
          column = 0;
          continue;
        }
        const left = column >= channels ? pixels[output - channels] : 0;
        const up = output >= stride ? pixels[output - stride] : 0;
        const corner =
          output >= stride && column >= channels
            ? pixels[output - stride - channels]
            : 0;
        const predictor =
          filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? Math.floor((left + up) / 2)
                : filter === 4
                  ? paeth(left, up, corner)
                  : 0;
        pixels[output++] = byte + predictor;
        if (++column === stride) column = -1;
        if (output % 65536 === 0) await yieldElevationWork(signal);
      }
    }
    if (received !== expected)
      throw new RangeError(
        'Elevation PNG scanline length is shorter than the expected grid.'
      );
    complete = true;

    return { width, height, channels, pixels };
  } catch (error) {
    checkElevationAbort(signal);
    throw error;
  } finally {
    if (!complete) {
      try {
        await reader.cancel();
      } catch {
        /* Preserve the original validation or cancellation error. */
      }
    }
    reader.releaseLock();
  }
};

/** Decodes one bounded elevation PNG without guessing its datum or sample position.
 * @param bytes Complete PNG bytes, at most 16 MiB.
 * @param encoding Explicit numeric interpretation of the input.
 * @param width Expected samples per row. @param height Expected row count.
 * @param signal Optional cancellation. @returns Owned metre samples and validity.
 * @remarks At most 1,048,576 samples are accepted. PNG alpha 0 is missing, 255 is
 * valid, and partial transparency is rejected. GSI's missing RGB codes are
 * interpreted independently of alpha. Float32 rounding may not exceed half the
 * format's height step. Invalid input rejects the entire tile.
 */
export const decodeLegacyElevationPng = async (
  bytes: Uint8Array,
  encoding: LegacyPngElevationEncoding,
  width: number,
  height: number,
  signal: AbortSignal | undefined
): Promise<LegacyDecodedPngElevation> => {
  checkElevationAbort(signal);
  validateElevationBytes(bytes);

  const count = elevationSampleCount(width, height);
  if (!['gsi-png', 'terrain-rgb', 'terrarium'].includes(encoding))
    throw new RangeError('Unsupported elevation encoding.');
  const values = new Float32Array(count),
    validity = new Uint8Array(count);
  const image = await decodeLegacyPngChannels(bytes, width, height, signal);
  const tolerance =
    encoding === 'gsi-png'
      ? 0.005
      : encoding === 'terrain-rgb'
        ? 0.05
        : 1 / 512;
  for (let i = 0; i < count; i++) {
    if (i % 16384 === 0) await yieldElevationWork(signal);
    const at = i * image.channels;
    if (image.channels === 4) {
      const alpha = image.pixels[at + 3];
      if (alpha === 0) continue;
      if (alpha !== 255)
        throw new RangeError(
          'Elevation PNG alpha must be transparent or opaque.'
        );
    }
    const code =
      image.pixels[at] * 65536 +
      image.pixels[at + 1] * 256 +
      image.pixels[at + 2];
    let value: number;
    if (encoding === 'gsi-png') {
      // Signed 24-bit centimetres with 0x800000 reserved for NoData.
      // https://maps.gsi.go.jp/development/demtile.html
      if (code === 0x800000) continue;
      value = (code < 0x800000 ? code : code - 0x1000000) / 100;
    } else if (encoding === 'terrain-rgb') {
      // Terrain-RGB needs the provider's pngraw response to retain RGB codes.
      // https://docs.mapbox.com/data/tilesets/guides/access-elevation-data/
      value = code / 10 - 10000;
    } else {
      // Terrarium: (R * 256 + G + B / 256) - 32768. All RGB codes are valid.
      // https://github.com/tilezen/joerd/blob/master/docs/formats.md
      value = code / 256 - 32768;
    }
    values[i] = elevationFloat(value, tolerance);
    validity[i] = 1;
  }
  checkElevationAbort(signal);

  return { width, height, values, validity };
};
