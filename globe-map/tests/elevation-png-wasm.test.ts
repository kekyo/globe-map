// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import {
  createElevationPng,
  type ElevationPng,
} from '../src/elevation-png-decoding.ts';
import { decodeLegacyElevationPng } from './elevation-png-legacy-fixture.ts';

afterEach(() => vi.restoreAllMocks());

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const result = new Uint8Array(data.length + 12),
    view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(new TextEncoder().encode(type), 4);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, result.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
};
const png = (
  rows: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4
) => {
  const header = new Uint8Array(13),
    view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  // The host fixture uses standard zlib; native filtering receives the original rows.
  // https://nodejs.org/api/zlib.html#zlibdeflatesyncbuffer-options
  const compressed = new Uint8Array(deflateSync(rows));
  const encoded = new Uint8Array(
    Buffer.concat([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('IDAT', new Uint8Array()),
      chunk('IDAT', compressed.subarray(0, 3)),
      chunk('IDAT', compressed.subarray(3)),
      chunk('IEND', new Uint8Array()),
    ])
  );
  return { encoded, compressed };
};
const parse = (job: ElevationPng, budget = 7): void => {
  let done = false;
  while (!done) {
    const before = job.info();
    done = job.parse(budget);
    const after = job.info();
    expect(after.containerBytes - before.containerBytes).toBeLessThanOrEqual(
      budget
    );
    if (!done)
      expect(after.containerBytes).toBeGreaterThan(before.containerBytes);
  }
};
const filter = (
  job: ElevationPng,
  rows: Uint8Array,
  bytes = 11,
  cells = 2
): void => {
  job.beginChunk(rows.length);
  let offset = 0;
  while (offset < rows.length) {
    const before = job.info();
    const consumed = job.filter(rows.subarray(offset), bytes, cells);
    const after = job.info();
    expect(consumed).toBeGreaterThan(0);
    expect(consumed).toBeLessThanOrEqual(Math.min(bytes, 65536));
    expect(after.filteredBytes - before.filteredBytes).toBe(consumed);
    expect(
      after.completedSamples - before.completedSamples
    ).toBeLessThanOrEqual(cells);
    expect(after.lastConsumed).toBe(consumed);
    offset += consumed;
  }
  expect(job.info().chunkRemaining).toBe(0);
};

it.each(['scalar', 'simd'] as const)(
  'matches %s RGB/RGBA filters and all numeric encodings without exposing partial samples',
  async (variant) => {
    const core = await createCore(variant);
    core.setElevationObservation(true);
    for (const channels of [3, 4] as const) {
      const width = 5,
        height = 5,
        stride = width * channels,
        pixels = new Uint8Array(stride * height),
        rows = new Uint8Array((stride + 1) * height);
      for (let i = 0; i < width * height; i++) {
        const code = i % 7 === 0 ? 0x800000 : 10000 + i * 7919;
        pixels[i * channels] = code >>> 16;
        pixels[i * channels + 1] = code >>> 8;
        pixels[i * channels + 2] = code;
        if (channels === 4) pixels[i * channels + 3] = i % 6 ? 255 : 0;
      }
      for (let y = 0; y < height; y++) {
        rows[y * (stride + 1)] = y;
        for (let x = 0; x < stride; x++) {
          const left = x >= channels ? pixels[y * stride + x - channels] : 0,
            up = y ? pixels[(y - 1) * stride + x] : 0,
            corner =
              y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
          const p = left + up - corner,
            a = Math.abs(p - left),
            b = Math.abs(p - up),
            c = Math.abs(p - corner);
          const predictor =
            y === 1
              ? left
              : y === 2
                ? up
                : y === 3
                  ? Math.floor((left + up) / 2)
                  : y === 4
                    ? a <= b && a <= c
                      ? left
                      : b <= c
                        ? up
                        : corner
                    : 0;
          rows[y * (stride + 1) + x + 1] = pixels[y * stride + x] - predictor;
        }
      }
      const { encoded, compressed } = png(rows, width, height, channels),
        original = encoded.slice();
      for (const encoding of ['gsi-png', 'terrain-rgb', 'terrarium'] as const) {
        const expected = await decodeLegacyElevationPng(
            encoded,
            encoding,
            width,
            height,
            undefined
          ),
          job = createElevationPng(
            core,
            width,
            height,
            encoded.length,
            encoding
          );
        try {
          expect(() => job.parse(1)).toThrow(/write/i);
          job.write(encoded);
          expect(() => job.take()).toThrow(/complete/i);
          parse(job, 1);
          const copies: Uint8Array[] = [];
          let copy;
          while ((copy = job.readCompressed()) !== null) {
            expect(copy.length).toBeLessThanOrEqual(4096);
            copies.push(copy);
          }
          expect(new Uint8Array(Buffer.concat(copies))).toEqual(compressed);
          expect(job.info()).toMatchObject({
            phase: 1,
            status: 0,
            idatCount: 3,
            channels,
            scratchBytes: 65536,
          });
          filter(job, rows, 3, 1);
          job.finish();
          const samples = job.take();
          const retained = samples.retain();
          try {
            job.release();
            samples.dispose();
            const actual = retained.read();
            expect(new Uint32Array(actual.values.buffer)).toEqual(
              new Uint32Array(expected.values.buffer)
            );
            expect(actual.validity).toEqual(expected.validity);
            actual.values.fill(999);
            expect(retained.read().values).toEqual(expected.values);
            expect(retained.info().references).toBe(1);
          } finally {
            retained.dispose();
            samples.dispose();
          }
        } finally {
          job.release();
        }
        expect(encoded).toEqual(original);
        expect(core.getElevationMemory().currentBytes).toBe(0);
      }
    }
    const work = core.getElevationStatistics();
    expect(work.pngContainerBytes).toBeGreaterThan(0);
    expect(work.pngFilterBytes).toBeGreaterThan(0);
    expect(work.pngCrcBytes).toBeGreaterThan(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies %s compressed chunks into independent storage across heap growth and owner disposal',
  async (variant) => {
    const core = await createCore(variant),
      rows = new Uint8Array(30001);
    let seed = 7;
    for (let i = 1; i < rows.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      rows[i] = seed >>> 24;
    }
    const { encoded, compressed } = png(rows, 10000, 1, 3),
      job = createElevationPng(core, 10000, 1, encoded.length, 'terrain-rgb');
    const copies: Uint8Array[] = [];
    try {
      job.write(encoded);
      parse(job, 65536);
      copies.push(job.readCompressed()!);
      const first = copies[0].slice();
      core.memory.grow(1);
      expect(copies[0]).toEqual(first);
      let next;
      while ((next = job.readCompressed()) !== null) {
        expect(next.byteLength).toBeLessThanOrEqual(4096);
        copies.push(next);
        core.memory.grow(1);
      }
      expect(copies.some((value) => value.length === 4096)).toBe(true);
    } finally {
      job.release();
    }
    expect(new Uint8Array(Buffer.concat(copies))).toEqual(compressed);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'bounds %s expanded copies with one native scratch and preserves retry after heap growth',
  async (variant) => {
    const core = await createCore(variant),
      rows = new Uint8Array(90001);
    rows.fill(1, 1);
    const { encoded } = png(rows, 30000, 1, 3),
      job = createElevationPng(core, 30000, 1, encoded.length, 'gsi-png');
    try {
      job.write(encoded);
      parse(job, 65536);
      job.beginChunk(rows.length);
      const before = job.info(),
        set = Uint8Array.prototype.set;
      const spy = vi
        .spyOn(Uint8Array.prototype, 'set')
        .mockImplementation(function (this: Uint8Array, source, offset) {
          if (this.buffer === core.memory.buffer) {
            spy.mockRestore();
            core.memory.grow(1);
          }
          set.call(this, source, offset);
        });
      try {
        expect(() => job.filter(rows, 65536, 16384)).toThrow();
      } finally {
        spy.mockRestore();
      }
      expect(job.info()).toEqual(before);
      let position = 0,
        calls = 0;
      while (position < rows.length) {
        const n = job.filter(rows.subarray(position), 65536, 16384);
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThanOrEqual(65536);
        position += n;
        calls++;
      }
      expect(calls).toBeGreaterThan(1);
      job.finish();
      const result = job.take();
      try {
        expect(result.info()).toMatchObject({
          count: 30000,
          validCount: 30000,
        });
        expect(result.read().values[29999]).toBe(Math.fround(657.93));
      } finally {
        result.dispose();
      }
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s failed input/compressed copies without advancing and measures successful logical input copies',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter),
      rows = new Uint8Array([0, 0, 0, 100]),
      { encoded, compressed } = png(rows, 1, 1, 3),
      job = createElevationPng(core, 1, 1, encoded.length, 'gsi-png'),
      failure = new Error('copy refused');
    try {
      const set = Uint8Array.prototype.set;
      let spy = vi
        .spyOn(Uint8Array.prototype, 'set')
        .mockImplementation(function (this: Uint8Array, source, offset) {
          if (source === encoded) throw failure;
          set.call(this, source, offset);
        });
      try {
        expect(() => job.write(encoded)).toThrow(failure);
      } finally {
        spy.mockRestore();
      }
      const measured = meter.measureInput(() => job.write(encoded));
      expect(measured.measurement!.work.elevationPngInputBytes).toBe(
        encoded.length
      );
      expect(() => job.write(encoded)).toThrow(/written/i);
      parse(job);
      spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (
        this: Uint8Array,
        source,
        offset
      ) {
        if (
          source instanceof Uint8Array &&
          source.buffer === core.memory.buffer
        )
          throw failure;
        set.call(this, source, offset);
      });
      try {
        expect(() => job.readCompressed()).toThrow(failure);
      } finally {
        spy.mockRestore();
      }
      expect(job.readCompressed()).toEqual(compressed.subarray(0, 3));
      core.memory.grow(1);
      expect(job.readCompressed()).toEqual(compressed.subarray(3));
      expect(job.readCompressed()).toBeNull();
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s borrowed input/compressed/expanded bytes alive until reentrant disposal returns',
  async (variant) => {
    const core = await createCore(variant),
      rows = new Uint8Array([0, 0, 0, 100]),
      { encoded } = png(rows, 1, 1, 3);
    for (const phase of ['input', 'compressed', 'expanded'] as const) {
      const job = createElevationPng(core, 1, 1, encoded.length, 'gsi-png');
      if (phase !== 'input') {
        job.write(encoded);
        parse(job);
        if (phase === 'expanded') job.beginChunk(rows.length);
      }
      const set = Uint8Array.prototype.set;
      let invoked = false,
        live = 0;
      const spy = vi
        .spyOn(Uint8Array.prototype, 'set')
        .mockImplementation(function (this: Uint8Array, source, offset) {
          if (
            !invoked &&
            (this.buffer === core.memory.buffer ||
              (source instanceof Uint8Array &&
                source.buffer === core.memory.buffer))
          ) {
            invoked = true;
            job.release();
            live = core.getElevationMemory().currentBytes;
            expect(() => job.info()).toThrow(/disposed/i);
          }
          set.call(this, source, offset);
        });
      try {
        expect(() =>
          phase === 'input'
            ? job.write(encoded)
            : phase === 'compressed'
              ? job.readCompressed()
              : job.filter(rows, 4, 1)
        ).toThrow(/disposed/i);
      } finally {
        spy.mockRestore();
        job.release();
      }
      expect(invoked).toBe(true);
      expect(live).toBeGreaterThan(0);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s completed data only when transferred sample registration succeeds',
  async (variant) => {
    const core = await createCore(variant),
      rows = new Uint8Array([0, 0, 0, 100]),
      { encoded } = png(rows, 1, 1, 3),
      failure = new Error('sample registration refused');
    for (const after of [false, true]) {
      const job = createElevationPng(core, 1, 1, encoded.length, 'gsi-png');
      job.write(encoded);
      parse(job);
      filter(job, rows);
      job.finish();
      const set = WeakMap.prototype.set;
      let rejected: unknown;
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        if (after) set.call(this, key, value);
        throw failure;
      };
      try {
        try {
          job.take();
        } catch (error) {
          rejected = error;
        }
      } finally {
        WeakMap.prototype.set = set;
      }
      expect(rejected).toBe(failure);
      expect(job.info().taken).toBe(true);
      expect(core.getElevationMemory().sampleBlocks).toBe(0);
      job.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s invalid call budgets atomic and defers alpha until normal EOF validation',
  async (variant) => {
    const core = await createCore(variant),
      rows = new Uint8Array([0, 128, 0, 0, 128, 0, 0, 0, 100, 255]),
      { encoded } = png(rows, 1, 2, 4),
      job = createElevationPng(core, 1, 2, encoded.length, 'gsi-png');
    try {
      job.write(encoded);
      const initial = job.info();
      expect(() => job.parse(0)).toThrow(RangeError);
      expect(job.info()).toEqual(initial);
      parse(job);
      expect(() => job.finish()).toThrow(/shorter|length/i);
      expect(job.info()).toMatchObject({ status: -1, error: 12 });
    } finally {
      job.release();
    }
    for (const invalidFilter of [false, true]) {
      const expanded = rows.slice();
      if (invalidFilter) expanded[5] = 5;
      const input = png(expanded, 1, 2, 4).encoded,
        current = createElevationPng(core, 1, 2, input.length, 'gsi-png');
      try {
        current.write(input);
        parse(current);
        const before = current.info();
        expect(() => current.beginChunk(-1)).toThrow(RangeError);
        expect(current.info()).toEqual(before);
        if (invalidFilter) {
          expect(() => filter(current, expanded, 5, 1)).toThrow(/filter/i);
          expect(current.info().error).toBe(13);
        } else {
          current.beginChunk(expanded.length);
          const ready = current.info();
          expect(() => current.filter(expanded, 0, 1)).toThrow(RangeError);
          expect(current.info()).toEqual(ready);
          current.filter(expanded, 5, 1);
          expect(current.info()).toMatchObject({ status: 0, error: 0 });
          current.filter(expanded.subarray(5), 5, 1);
          expect(() => current.finish()).toThrow(/alpha/i);
          expect(current.info().error).toBe(14);
        }
        expect(() => current.take()).toThrow();
      } finally {
        current.release();
      }
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects an empty %s PNG without publishing samples',
  async (variant) => {
    const core = await createCore(variant),
      job = createElevationPng(core, 1, 1, 0, 'gsi-png');
    try {
      job.write(new Uint8Array());
      expect(() => job.parse(1)).toThrow(RangeError);
      expect(() => job.take()).toThrow();
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
