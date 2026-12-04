// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointAttribute } from './types.ts';

const maximumBytes = 64 * 1024 * 1024;
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const noBytes = new Uint8Array();
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;

/** Encode a string without Unicode replacement.
 * @param value Original text. @returns Independent UTF-8 bytes.
 * @throws RangeError for an unpaired UTF-16 surrogate. */
export const pointInputTextBytes = (value: string): Uint8Array => {
  const bytes = encoder.encode(value);
  if (decoder.decode(bytes) !== value)
    throw new RangeError('History strings must contain valid Unicode.');
  return bytes;
};

/** Copy complete scalar attributes into the shared native attribute layout.
 * @param input Complete string-keyed scalar attributes.
 * @returns Independent aligned records; an empty object produces empty bytes.
 * @throws RangeError for nonscalar, nonfinite or malformed Unicode values, or
 * an attribute buffer larger than 64 MiB. */
export const encodePointScalarAttributes = (
  input: Readonly<Record<string, PointAttribute>>
): Uint8Array => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('History attributes must be a scalar object.');
  const entries = Object.entries(input).map(([key, value]) => {
    if (
      value !== null &&
      !['boolean', 'number', 'string'].includes(typeof value)
    )
      throw new RangeError('History attributes must be scalar.');
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new RangeError('History numeric attributes must be finite.');
    const name = pointInputTextBytes(key),
      text = typeof value === 'string' ? pointInputTextBytes(value) : noBytes;
    const type =
      value === null
        ? 1
        : typeof value === 'boolean'
          ? 2
          : typeof value === 'number'
            ? 3
            : 4;
    const length = type === 2 ? 1 : type === 3 ? 8 : text.length;
    return {
      name,
      value,
      text,
      type,
      length,
      size: align(16 + name.length + length),
    };
  });
  const length = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (length > maximumBytes)
    throw new RangeError('History attributes exceed the ownership limit.');
  const bytes = new Uint8Array(length),
    view = new DataView(bytes.buffer);
  let at = 0;
  for (const entry of entries) {
    view.setUint32(at, entry.size, true);
    view.setUint32(at + 4, entry.name.length, true);
    view.setUint32(at + 8, entry.type, true);
    view.setUint32(at + 12, entry.length, true);
    bytes.set(entry.name, at + 16);
    const value = at + 16 + entry.name.length;
    if (entry.type === 2) bytes[value] = Number(entry.value);
    else if (entry.type === 3)
      view.setFloat64(value, entry.value as number, true);
    else if (entry.type === 4) bytes.set(entry.text, value);
    at += entry.size;
  }
  return bytes;
};
