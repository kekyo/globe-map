// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Encodes an attribute tree, preserving BigInt IDs and escaped strings.
 * @param value JSON-compatible attributes or geometry metadata. @returns Detached UTF-8 bytes. */
export const encodeAttributes = (value: unknown): Uint8Array =>
  encoder.encode(
    JSON.stringify(value, (_key, entry: unknown) => {
      if (typeof entry === 'bigint') return '\u0000i' + entry;
      if (typeof entry === 'string' && entry.startsWith('\u0000'))
        return '\u0000s' + entry;
      if (
        entry === undefined ||
        typeof entry === 'function' ||
        typeof entry === 'symbol' ||
        (typeof entry === 'number' && !Number.isFinite(entry))
      )
        throw new RangeError('Invalid vector attribute.');
      return entry;
    })
  );
/** Decodes a vector metadata tree and restores the original attribute types.
 * @param bytes Encoded metadata in the current heap. @returns Decoded attributes. */
export const decodeAttributes = <T>(bytes: Uint8Array): T => {
  const json = decoder.decode(bytes);
  // JSON.stringify escapes the NUL prefix of every tagged value. Most tiles
  // contain only ordinary JSON and can be parsed without a callback per field.
  if (!json.includes('\\u0000')) return JSON.parse(json);
  return JSON.parse(json, (_key, value: unknown) => {
    if (typeof value !== 'string' || !value.startsWith('\u0000')) return value;
    return value[1] === 'i' ? BigInt(value.slice(2)) : value.slice(2);
  });
};
