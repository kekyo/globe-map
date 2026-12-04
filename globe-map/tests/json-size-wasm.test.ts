// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildWasm } from 'emsdk-env';

type JsonSizeExports = Readonly<{
  memory: WebAssembly.Memory;
  _initialize: () => void;
  malloc: (bytes: number) => number;
  free: (pointer: number) => void;
  gm_json_number_size: (value: number) => bigint;
  gm_json_utf8_size: (pointer: number, length: number) => bigint;
  gm_json_utf16_size: (pointer: number, length: number) => bigint;
}>;

let directory: string;
let binaries: Record<string, string>;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-json-size-wasm-'));
  const result = await buildWasm({
    srcDir: resolve('native'),
    outDir: directory,
    rule: {
      common: {
        options: [
          '-std=c99',
          '-O3',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-ffp-contract=off',
        ],
        includeDirs: [resolve('native'), resolve('deps/ryu')],
        linkOptions: ['--no-entry'],
        linkDirectives: {
          STANDALONE_WASM: 1,
          ALLOW_MEMORY_GROWTH: 1,
          INITIAL_MEMORY: 2097152,
          STACK_SIZE: 65536,
          FILESYSTEM: 0,
        },
        exports: [
          '_gm_json_number_size',
          '_gm_json_utf8_size',
          '_gm_json_utf16_size',
          '_malloc',
          '_free',
        ],
      },
      targets: {
        scalar: {
          sources: ['json-size.c'],
          sourceGroups: [
            { sources: ['../deps/ryu/ryu/d2s.c'], defines: { NDEBUG: 1 } },
          ],
        },
        simd: {
          sources: ['json-size.c'],
          sourceGroups: [
            { sources: ['../deps/ryu/ryu/d2s.c'], defines: { NDEBUG: 1 } },
          ],
          options: ['-msimd128'],
          linkOptions: ['-msimd128'],
        },
      },
    },
  });
  binaries = result.outFiles;
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each(['scalar', 'simd'])(
  'matches JavaScript JSON byte lengths in %s WASM',
  async (variant) => {
    const { instance } = await WebAssembly.instantiate(
      await readFile(binaries[variant]),
      {
        env: { emscripten_notify_memory_growth: () => {} },
      }
    );
    const api = instance.exports as unknown as JsonSizeExports;
    api._initialize();
    const values = [
      0,
      -0,
      NaN,
      Infinity,
      -Infinity,
      Number.MIN_VALUE,
      Number.MAX_VALUE,
      Number.MIN_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      0.1,
      0.3,
      1e-6,
      1e-7,
      1e20,
      1e21,
    ];
    const scratch = new DataView(new ArrayBuffer(8));
    for (const base of [2, 10]) {
      for (
        let power = base === 2 ? -1074 : -324;
        power <= (base === 2 ? 1023 : 308);
        power++
      ) {
        const value = base ** power;
        if (!(value > 0) || !Number.isFinite(value)) continue;
        scratch.setFloat64(0, value, true);
        const bits = scratch.getBigUint64(0, true);
        for (const offset of [-1n, 0n, 1n]) {
          scratch.setBigUint64(0, bits + offset, true);
          const nearby = scratch.getFloat64(0, true);
          values.push(nearby, -nearby);
        }
      }
    }
    let seed = 0x7e50a219;
    for (let index = 0; index < 20_000; index++) {
      for (const offset of [0, 4]) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        scratch.setUint32(offset, seed, true);
      }
      values.push(scratch.getFloat64(0, true));
    }
    for (const value of values)
      expect(api.gm_json_number_size(value), String(value)).toBe(
        BigInt(JSON.stringify(value).length)
      );

    const strings = [
      '',
      '\0\b\t\n\f\r\u001f',
      '"/\\',
      '日本語',
      '🙂',
      '\ufeffabc',
      '\u007f\u0080\u07ff\u0800\uffff',
      '\ud800',
      '\udfff',
      '\ud800a\udfff',
      '\ud800\ud800\udfff\udfff',
      '\ud800\udc00',
      '\udbff\udfff',
      'x'.repeat(100_000),
    ];
    for (let index = 0; index < 1000; index++) {
      const units: number[] = [];
      for (let count = 0; count < 31; count++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        units.push(seed & 0xffff);
      }
      strings.push(String.fromCharCode(...units));
    }
    const pointer = api.malloc(400_000),
      encoder = new TextEncoder();
    expect(pointer).not.toBe(0);
    try {
      expect(api.gm_json_utf8_size(0, 0)).toBe(2n);
      expect(api.gm_json_utf16_size(0, 0)).toBe(2n);
      // The raw WebAssembly i64 boundary exposes UINT64_MAX as signed -1n.
      expect(api.gm_json_utf8_size(0, 1)).toBe(-1n);
      expect(api.gm_json_utf16_size(0, 1)).toBe(-1n);
      for (const value of strings) {
        const input = new Uint16Array(api.memory.buffer, pointer, value.length);
        for (let index = 0; index < value.length; index++)
          input[index] = value.charCodeAt(index);
        expect(api.gm_json_utf16_size(pointer, value.length)).toBe(
          BigInt(encoder.encode(JSON.stringify(value)).length)
        );
        const encoded = encoder.encode(value);
        new Uint8Array(api.memory.buffer, pointer, encoded.length).set(encoded);
        // UTF-8 admits Unicode scalar values; TextEncoder replaces isolated surrogates.
        const normalized = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
          encoded
        );
        expect(api.gm_json_utf8_size(pointer, encoded.length)).toBe(
          BigInt(encoder.encode(JSON.stringify(normalized)).length)
        );
      }
      for (const invalid of [
        [0x80],
        [0xc0, 0x80],
        [0xe0, 0x80, 0x80],
        [0xed, 0xa0, 0x80],
        [0xf4, 0x90, 0x80, 0x80],
        [0xf0, 0x90, 0x80],
        [0xff],
      ]) {
        new Uint8Array(api.memory.buffer, pointer, invalid.length).set(invalid);
        expect(api.gm_json_utf8_size(pointer, invalid.length)).toBe(-1n);
      }
    } finally {
      api.free(pointer);
    }
  }
);
