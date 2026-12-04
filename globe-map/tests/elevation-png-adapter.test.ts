// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';

import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
afterEach(() => vi.restoreAllMocks());

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const bytes = new Uint8Array(data.length + 12),
    view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, bytes.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(bytes.length - 4, (crc ^ 0xffffffff) >>> 0);
  return bytes;
};
const png = (
  rows: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4
): Uint8Array => {
  const header = new Uint8Array(13),
    view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  // Standard zlib generates fixtures only; the adapter uses real DecompressionStream.
  // https://nodejs.org/api/zlib.html#zlibdeflatesyncbuffer-options
  const compressed = new Uint8Array(deflateSync(rows));
  return new Uint8Array(
    Buffer.concat([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('IDAT', compressed.subarray(0, compressed.length - 4)),
      chunk('IDAT', compressed.subarray(compressed.length - 4)),
      chunk('IEND', new Uint8Array()),
    ])
  );
};
it.each(['scalar', 'simd'] as const)(
  'keeps %s pending map jobs independent of root closure and releases their sample leases with the map scope',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, undefined, undefined),
      expanded = new Uint8Array([0, 0, 0, 100]),
      encoded = png(expanded, 1, 1, 3);
    const job = scope.factory.createPng(1, 1, encoded.length, 'gsi-png');
    try {
      job.write(encoded);
      root.release();
      expect(() =>
        scope.factory.createPng(1, 1, encoded.length, 'gsi-png')
      ).toThrow(/closed/i);
      while (!job.parse(3)) {}
      job.beginChunk(expanded.length);
      expect(job.filter(expanded, 4, 1)).toBe(4);
      job.finish();
      const samples = job.take();
      job.release();
      expect(samples.read().values).toEqual(new Float32Array([1]));
      expect(scope.core.getElevationMemory()).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
      });
      scope.dispose();
      expect(() => samples.info()).toThrow(/disposed/i);
    } finally {
      job.release();
      scope.dispose();
      root.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s factory registration failures and rejects a job disposed during registration',
  async (wasm) => {
    for (const action of ['throw', 'self-dispose', 'scope-dispose'] as const)
      for (const after of [false, true]) {
        const root = await createHeightGridFactory({ wasm }),
          scope = attachHeightGridFactory(root, undefined, undefined),
          failure = new Error('PNG registration refused'),
          set = Map.prototype.set;
        let invoked = false,
          rejected: unknown;
        Map.prototype.set = function (
          this: Map<unknown, unknown>,
          key: unknown,
          value: unknown
        ) {
          if (
            !invoked &&
            typeof key === 'object' &&
            key !== null &&
            'parse' in key &&
            'release' in key
          ) {
            invoked = true;
            Map.prototype.set = set;
            if (after) set.call(this, key, value);
            if (action === 'throw') throw failure;
            if (action === 'self-dispose')
              (key as { release: () => void }).release();
            else scope.dispose();
            if (!after) set.call(this, key, value);
            return this;
          }
          return set.call(this, key, value);
        };
        try {
          try {
            scope.factory.createPng(1, 1, 0, 'gsi-png');
          } catch (error) {
            rejected = error;
          }
        } finally {
          Map.prototype.set = set;
        }
        try {
          expect(invoked).toBe(true);
          if (action === 'throw') expect(rejected).toBe(failure);
          else expect(rejected).toBeInstanceOf(Error);
          expect(scope.core.getElevationMemory().currentBytes).toBe(0);
          if (action !== 'scope-dispose') {
            const retry = scope.factory.createPng(1, 1, 0, 'gsi-png');
            retry.release();
          }
        } finally {
          scope.dispose();
          root.release();
        }
        expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'does not publish %s samples when public WeakMap registration fails before or after insertion',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, undefined, undefined),
      expanded = new Uint8Array([0, 0, 0, 100]),
      encoded = png(expanded, 1, 1, 3),
      failure = new Error('public sample registration refused');
    try {
      for (const after of [false, true]) {
        const job = scope.factory.createPng(1, 1, encoded.length, 'gsi-png');
        job.write(encoded);
        while (!job.parse(65536)) {}
        job.beginChunk(4);
        job.filter(expanded, 4, 1);
        job.finish();
        const set = WeakMap.prototype.set;
        let error: unknown,
          invoked = false;
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          key,
          value
        ) {
          // The public samples map stores the native lease, unlike the internal pointer handle.
          if (
            !invoked &&
            typeof value === 'object' &&
            value !== null &&
            'retain' in value &&
            'read' in value
          ) {
            invoked = true;
            if (after) set.call(this, key, value);
            throw failure;
          }
          return set.call(this, key, value);
        };
        try {
          try {
            job.take();
          } catch (caught) {
            error = caught;
          }
        } finally {
          WeakMap.prototype.set = set;
        }
        expect(invoked).toBe(true);
        expect(error).toBe(failure);
        job.release();
        expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      }
    } finally {
      scope.dispose();
      root.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s sample self-disposal during public registry insertion',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, undefined, undefined),
      expanded = new Uint8Array([0, 0, 0, 100]),
      encoded = png(expanded, 1, 1, 3);
    try {
      for (const registry of ['weak', 'owned'] as const)
        for (const after of [false, true]) {
          const job = scope.factory.createPng(1, 1, encoded.length, 'gsi-png');
          job.write(encoded);
          while (!job.parse(65536)) {}
          job.beginChunk(4);
          job.filter(expanded, 4, 1);
          job.finish();
          const weak = WeakMap.prototype.set,
            map = Map.prototype.set;
          let invoked = false,
            rejected: unknown;
          if (registry === 'weak')
            WeakMap.prototype.set = function (
              this: WeakMap<object, unknown>,
              key,
              value
            ) {
              if (
                !invoked &&
                typeof value === 'object' &&
                value !== null &&
                'read' in value &&
                'retain' in value
              ) {
                invoked = true;
                WeakMap.prototype.set = weak;
                if (after) weak.call(this, key, value);
                (key as { release: () => void }).release();
                if (!after) weak.call(this, key, value);
                return this;
              }
              return weak.call(this, key, value);
            };
          else
            Map.prototype.set = function (
              this: Map<unknown, unknown>,
              key: unknown,
              value: unknown
            ) {
              if (
                !invoked &&
                typeof key === 'object' &&
                key !== null &&
                'read' in key &&
                'retain' in key &&
                'release' in key
              ) {
                invoked = true;
                Map.prototype.set = map;
                if (after) map.call(this, key, value);
                (key as { release: () => void }).release();
                if (!after) map.call(this, key, value);
                return this;
              }
              return map.call(this, key, value);
            };
          try {
            try {
              job.take();
            } catch (error) {
              rejected = error;
            }
          } finally {
            WeakMap.prototype.set = weak;
            Map.prototype.set = map;
          }
          try {
            expect(invoked).toBe(true);
            expect(rejected).toBeInstanceOf(Error);
            expect(scope.core.getElevationMemory().sampleBlocks).toBe(0);
          } finally {
            job.release();
          }
          expect(scope.core.getElevationMemory().currentBytes).toBe(0);
        }
    } finally {
      scope.dispose();
      root.release();
    }
  }
);
