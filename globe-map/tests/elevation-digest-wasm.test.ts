// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  createCore,
  createCoreFacade,
  type CoordinateCore,
} from '../src/core.ts';
import {
  createElevationTxt,
  withElevationSamples,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import {
  createElevationDigest,
  type ElevationDigest,
} from '../src/elevation-digest.ts';
import { createMeter } from '../src/measurement.ts';

it.each(['scalar', 'simd'] as const)(
  'hashes %s immutable samples without retaining the caller lease',
  async (variant) => {
    const core = await createCore(variant);
    const decoder = createElevationTxt(core, 1, 1, 2);
    decoder.write(new Uint8Array([52, 50]));
    expect(decoder.step(4, 1)).toBe(true);
    const samples = decoder.take();
    decoder.dispose();
    const job = createElevationDigest(core, samples, 2);
    try {
      job.write(new Uint8Array([123, 125]));
      samples.dispose();
      while (!job.step(1)) {}
      const expected = Buffer.from([2, 0, 0, 0, 123, 125, 0, 0, 40, 66, 1]);
      const result = job.read();
      expect(Buffer.from(result).toString('hex')).toBe(
        createHash('sha256').update(expected).digest('hex')
      );
      expect(result.buffer).not.toBe(core.memory.buffer);
    } finally {
      job.release();
      samples.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

// Node's independent oracle follows the existing canonical segments; it never
// obtains sample arrays from the native owner under test.
// https://nodejs.org/api/crypto.html#hashupdatedata-inputencoding
// https://nodejs.org/api/crypto.html#hashdigestencoding
const expectedDigest = (
  metadata: Uint8Array,
  values: readonly number[],
  validity: readonly number[]
): Uint8Array<ArrayBuffer> => {
  const prefix = Buffer.alloc(4),
    floats = Buffer.alloc(values.length * 4);
  prefix.writeUInt32LE(metadata.length);
  values.forEach((value, index) => floats.writeFloatLE(value, index * 4));
  return new Uint8Array(
    createHash('sha256')
      .update(prefix)
      .update(metadata)
      .update(floats)
      .update(new Uint8Array(validity))
      .digest()
  );
};
const decoded = (
  core: CoordinateCore,
  text: string,
  width: number,
  height: number
): ElevationSamples => {
  const bytes = new TextEncoder().encode(text),
    job = createElevationTxt(core, width, height, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(262144, 65536)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};
const finish = (job: ElevationDigest, budget: number): void => {
  let complete = false;
  while (!complete) {
    const before = job.info();
    complete = job.step(budget);
    const next = job.info();
    expect(next.processedBytes - before.processedBytes).toBeLessThanOrEqual(
      budget
    );
    if (!before.status)
      expect(next.processedBytes).toBeGreaterThan(before.processedBytes);
    expect(next.processedBytes).toBeLessThanOrEqual(next.totalBytes);
  }
  const snapshot = job.info();
  expect(job.step(budget)).toBe(true);
  expect(job.info()).toEqual(snapshot);
};
afterEach(() => vi.restoreAllMocks());

it.each(['scalar', 'simd'] as const)(
  'matches %s canonical values and masks across zero metadata, opaque bytes and split budgets without sample readback',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const raw = decoded(core, '-0,e,42,.1\n-1.25,0,12.5,3', 4, 2);
    const forbid = vi.spyOn(raw, 'read').mockImplementation(() => {
      throw new Error('Unexpected sample read');
    });
    const values = vi.spyOn(core.api, 'gm_elevation_samples_values');
    const mask = vi.spyOn(core.api, 'gm_elevation_samples_mask');
    const metadataCases = [
      new Uint8Array(),
      new Uint8Array([0, 255, 192, 128, 0]),
      new TextEncoder().encode(
        JSON.stringify(['標高🌏\ud800', -0, 'meters', 4, 2])
      ),
    ];
    try {
      for (const metadata of metadataCases)
        for (const budget of [1, 3, 0xffffffff]) {
          const job = createElevationDigest(core, raw, metadata.length);
          try {
            job.write(metadata);
            finish(job, budget);
            expect(job.info()).toEqual({
              metadataLength: metadata.length,
              sampleCount: 8,
              totalBytes: metadata.length + 44,
              processedBytes: metadata.length + 44,
              metadataBytes: metadata.length,
              valueBytes: 32,
              maskBytes: 8,
              status: 1,
            });
            const expected = expectedDigest(
              metadata,
              [-0, 0, 42, Math.fround(0.1), -1.25, 0, 12.5, 3],
              [1, 0, 1, 1, 1, 1, 1, 1]
            );
            const first = job.read(),
              second = job.read();
            expect(first).toEqual(expected);
            expect(second).toEqual(expected);
            expect(first.buffer).not.toBe(second.buffer);
            first.fill(0);
            expect(job.read()).toEqual(expected);
            const info = job.info();
            Reflect.set(info, 'status', 99);
            expect(job.info().status).toBe(1);
          } finally {
            job.release();
          }
        }
      expect(forbid).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(mask).not.toHaveBeenCalled();
      expect(raw.info().references).toBe(1);
    } finally {
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s invalid lengths, foreign/forged/busy samples and unavailable operations without losing the source',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const other = await createCore(variant),
      raw = decoded(core, '42', 1, 1);
    const create = vi.spyOn(core.api, 'gm_elevation_digest_create');
    try {
      for (const length of [-1, NaN, Infinity, 1.5, 0x100000000])
        expect(() => createElevationDigest(core, raw, length)).toThrow(
          RangeError
        );
      expect(create).not.toHaveBeenCalled();
      expect(() => createElevationDigest(other, raw, 1)).toThrow(/heap/i);
      expect(() => createElevationDigest(core, { ...raw }, 1)).toThrow(
        /owner/i
      );
      withElevationSamples(core, raw, () => {
        expect(() => createElevationDigest(core, raw, 1)).toThrow(/busy/i);
        return 0;
      });
      const closed = raw.retain();
      closed.dispose();
      expect(() => createElevationDigest(core, closed, 1)).toThrow(/disposed/i);
      expect(raw.info().references).toBe(1);
      const job = createElevationDigest(core, raw, 2);
      try {
        expect(() => job.step(1)).toThrow(Error);
        expect(() => job.read()).toThrow(Error);
        expect(() => job.write(new Uint8Array(1))).toThrow(RangeError);
        expect(() => job.write([1, 2] as unknown as Uint8Array)).toThrow(
          RangeError
        );
        const initial = job.info();
        job.write(new Uint8Array([1, 2]));
        for (const budget of [0, -1, NaN, Infinity, 0.5, 0x100000000])
          expect(() => job.step(budget)).toThrow(RangeError);
        expect(job.info()).toEqual(initial);
        expect(() => job.write(new Uint8Array([1, 2]))).toThrow(Error);
        finish(job, 3);
        const final = job.info();
        expect(() => job.step(0)).toThrow(RangeError);
        expect(job.info()).toEqual(final);
        job.release();
        job.release();
        for (const call of [
          () => job.info(),
          () => job.read(),
          () => job.write(new Uint8Array(2)),
          () => job.step(1),
        ])
          expect(call).toThrow(/disposed/i);
      } finally {
        job.release();
      }
      expect(raw.info().references).toBe(1);
    } finally {
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(other.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s immutable Samples across facades and accepts fresh same-heap metadata after growth',
  async (variant) => {
    const core = await createCore(variant),
      facade = createCoreFacade(
        core,
        createMeter(() => 0)
      );
    const raw = decoded(core, '-0,e,42', 3, 1),
      extra = raw.retain(),
      metadata = new Uint8Array([1, 2, 3, 4]);
    const pointer = core.allocate(metadata.length);
    const job = createElevationDigest(facade, raw, metadata.length);
    try {
      core.memory.grow(1);
      const input = new Uint8Array(
        core.memory.buffer,
        pointer,
        metadata.length
      );
      input.set(metadata);
      job.write(input);
      input.fill(0);
      expect(raw.info().references).toBe(3);
      raw.dispose();
      finish(job, 3);
      core.memory.grow(1);
      const result = job.read();
      expect(result).toEqual(expectedDigest(metadata, [-0, 0, 42], [1, 0, 1]));
      job.release();
      expect(extra.info()).toMatchObject({
        references: 1,
        minimum: -0,
        maximum: 42,
      });
      expect(result).toEqual(expectedDigest(metadata, [-0, 0, 42], [1, 0, 1]));
    } finally {
      job.release();
      extra.dispose();
      raw.dispose();
      core.api.free(pointer);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'recovers %s native admission refusal and releases candidates when a create callback closes the source',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const raw = decoded(core, '42', 1, 1),
      baseline = core.getElevationMemory();
    const refuse = vi
      .spyOn(core.api, 'gm_elevation_digest_create')
      .mockReturnValueOnce(0);
    expect(() => createElevationDigest(core, raw, 1)).toThrow(Error);
    refuse.mockRestore();
    expect(core.getElevationMemory()).toEqual(baseline);
    // WASM32 rejects this legitimate uint32 length before malloc because the
    // existing Samples and owner already consume part of SIZE_MAX accounting.
    expect(() => createElevationDigest(core, raw, 0xffffffff)).toThrow(
      /reference|allocation/i
    );
    expect(core.getElevationMemory()).toEqual(baseline);
    expect(raw.info().references).toBe(1);
    const accepted = createElevationDigest(core, raw, 0);
    accepted.write(new Uint8Array());
    finish(accepted, 1);
    accepted.release();
    raw.dispose();
    expect(core.getElevationMemory().currentBytes).toBe(0);
    for (const when of ['before', 'after'] as const) {
      const source = decoded(core, '42', 1, 1),
        original = core.api.gm_elevation_digest_create;
      const destroy = vi.spyOn(core.api, 'gm_elevation_digest_destroy');
      let candidate = 0,
        live = 0;
      const spy = vi
        .spyOn(core.api, 'gm_elevation_digest_create')
        .mockImplementation((pointer, length) => {
          if (when === 'before') source.dispose();
          candidate = original(pointer, length);
          if (when === 'after') source.dispose();
          live = core.getElevationMemory().currentBytes;
          return candidate;
        });
      try {
        expect(() => createElevationDigest(core, source, 1)).toThrow(
          /disposed/i
        );
      } finally {
        spy.mockRestore();
        source.dispose();
      }
      expect(candidate).toBeGreaterThan(0);
      expect(live).toBeGreaterThan(0);
      expect(destroy).toHaveBeenCalledExactlyOnceWith(candidate);
      destroy.mockRestore();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses fresh %s views when native create/input/info/result callbacks grow memory',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const raw = decoded(core, '42', 1, 1),
      metadata = new Uint8Array([3, 4]);
    for (const name of [
      'gm_elevation_digest_create',
      'gm_elevation_digest_input',
      'gm_elevation_digest_info',
      'gm_elevation_digest_result',
    ] as const) {
      const original = core.api[name];
      let grows = 0;
      const spy = vi
        .spyOn(core.api, name)
        .mockImplementation((pointer: number, length?: number) => {
          const result = original(pointer, length!);
          if (!grows++) core.memory.grow(1);
          return result;
        });
      let job: ElevationDigest | undefined;
      try {
        job = createElevationDigest(core, raw, metadata.length);
        job.write(metadata);
        finish(job, 3);
        expect(job.read()).toEqual(expectedDigest(metadata, [42], [1]));
        expect(grows).toBeGreaterThan(0);
      } finally {
        job?.release();
        spy.mockRestore();
      }
      expect(raw.info().references).toBe(1);
    }
    raw.dispose();
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s borrowed input/result storage alive until copy hooks return and permits failure retry',
  async (variant) => {
    const core = await createCore(variant),
      metadata = new Uint8Array([10, 20, 30]);
    for (const operation of ['write', 'read'] as const)
      for (const action of [
        'throw-before',
        'throw-after',
        'grow-before',
        'grow-after',
        'dispose-before',
      ] as const) {
        const raw = decoded(core, '42', 1, 1),
          job = createElevationDigest(core, raw, metadata.length);
        raw.dispose();
        if (operation === 'read') {
          job.write(metadata);
          finish(job, 3);
        }
        const original = Uint8Array.prototype.set,
          failure = new Error('copy refused');
        let invoked = false,
          live = 0;
        const spy = vi
          .spyOn(Uint8Array.prototype, 'set')
          .mockImplementation(function (this: Uint8Array, source, offset) {
            if (
              !invoked &&
              (operation === 'write'
                ? source === metadata
                : source instanceof Uint8Array &&
                  source.buffer === core.memory.buffer)
            ) {
              invoked = true;
              for (const call of [
                () => job.info(),
                () => job.read(),
                () => job.write(metadata),
                () => job.step(1),
              ])
                expect(call).toThrow(/busy/i);
              if (action === 'throw-before') throw failure;
              if (action === 'grow-before') core.memory.grow(1);
              if (action === 'dispose-before') {
                job.release();
                live = core.getElevationMemory().currentBytes;
              }
              original.call(this, source, offset);
              if (action === 'grow-after') core.memory.grow(1);
              if (action === 'throw-after') throw failure;
              return;
            }
            original.call(this, source, offset);
          });
        try {
          expect(() =>
            operation === 'write' ? job.write(metadata) : job.read()
          ).toThrow(Error);
        } finally {
          spy.mockRestore();
        }
        try {
          expect(invoked).toBe(true);
          if (action === 'dispose-before') {
            expect(live).toBeGreaterThan(0);
            expect(core.getElevationMemory().currentBytes).toBe(0);
          } else {
            if (operation === 'write') job.write(metadata);
            finish(job, 3);
            expect(job.read()).toEqual(expectedDigest(metadata, [42], [1]));
          }
        } finally {
          job.release();
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s publication when native operation callbacks dispose the active job',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      ),
      metadata = new Uint8Array([1]);
    for (const operation of ['input', 'step', 'info', 'result'] as const) {
      const raw = decoded(core, '42', 1, 1),
        job = createElevationDigest(core, raw, 1);
      raw.dispose();
      if (operation !== 'input') job.write(metadata);
      if (operation === 'result') finish(job, 1);
      const name = `gm_elevation_digest_${operation}` as const,
        original = core.api[name];
      let live = 0,
        invoked = 0;
      const destroy = vi.spyOn(core.api, 'gm_elevation_digest_destroy');
      const spy = vi
        .spyOn(core.api, name)
        .mockImplementation((pointer: number, budget?: number) => {
          const result = original(pointer, budget!);
          invoked++;
          job.release();
          live = core.getElevationMemory().currentBytes;
          expect(destroy).not.toHaveBeenCalled();
          return result;
        });
      try {
        const call =
          operation === 'input'
            ? () => job.write(metadata)
            : operation === 'step'
              ? () => job.step(1)
              : operation === 'info'
                ? () => job.info()
                : () => job.read();
        expect(call).toThrow(/disposed/i);
      } finally {
        spy.mockRestore();
        job.release();
      }
      expect(invoked).toBe(1);
      expect(live).toBeGreaterThan(0);
      expect(destroy).toHaveBeenCalledTimes(1);
      destroy.mockRestore();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'recovers %s unavailable native info/result pointers and rejected native steps without partial publication',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const raw = decoded(core, '42', 1, 1),
      job = createElevationDigest(core, raw, 1);
    raw.dispose();
    try {
      const input = vi
        .spyOn(core.api, 'gm_elevation_digest_input')
        .mockReturnValueOnce(0);
      expect(() => job.write(new Uint8Array([1]))).toThrow(Error);
      input.mockRestore();
      job.write(new Uint8Array([1]));
      const step = vi
        .spyOn(core.api, 'gm_elevation_digest_step')
        .mockReturnValueOnce(-4);
      expect(() => job.step(1)).toThrow(Error);
      step.mockRestore();
      expect(job.info().processedBytes).toBe(0);
      const info = vi
        .spyOn(core.api, 'gm_elevation_digest_info')
        .mockReturnValueOnce(0);
      expect(() => job.info()).toThrow(Error);
      info.mockRestore();
      finish(job, 3);
      const result = vi
        .spyOn(core.api, 'gm_elevation_digest_result')
        .mockReturnValueOnce(0);
      expect(() => job.read()).toThrow(Error);
      result.mockRestore();
      expect(job.read()).toEqual(
        expectedDigest(new Uint8Array([1]), [42], [1])
      );
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'counts %s only successful logical copies and preserves observation-off results without sample work',
  async (variant) => {
    const meter = createMeter(() => 0),
      base = await createCore(variant),
      core = createCoreFacade(base, meter);
    const raw = decoded(core, '42', 1, 1),
      metadata = new Uint8Array([1, 2, 3]),
      expected = expectedDigest(metadata, [42], [1]);
    try {
      for (const enabled of [false, true]) {
        meter.enabled = enabled;
        core.setElevationObservation(enabled);
        const work = core.getElevationStatistics(),
          job = createElevationDigest(core, raw, metadata.length);
        const set = Uint8Array.prototype.set;
        let copies = 0;
        const spy = vi
          .spyOn(Uint8Array.prototype, 'set')
          .mockImplementation(function (this: Uint8Array, source, offset) {
            if (source === metadata) copies++;
            set.call(this, source, offset);
          });
        try {
          const write = meter.measureInput(() => job.write(metadata));
          expect(copies).toBe(1);
          expect(metadata).toEqual(new Uint8Array([1, 2, 3]));
          finish(job, 3);
          const read = meter.measureInput(() => job.read());
          expect(read.value).toEqual(expected);
          if (enabled) {
            expect(write.measurement!.work.elevationDigestInputBytes).toBe(3);
            expect(read.measurement!.work.elevationDigestResultBytes).toBe(32);
            expect(read.measurement!.work.elevationReadBytes ?? 0).toBe(0);
          } else {
            expect(write.measurement).toBeUndefined();
            expect(read.measurement).toBeUndefined();
          }
        } finally {
          spy.mockRestore();
          job.release();
        }
        const after = core.getElevationStatistics();
        for (const key of Object.keys(work) as (keyof typeof work)[]) {
          const delta = after[key] - work[key];
          expect(delta).toBe(
            enabled
              ? key === 'allocations'
                ? 2
                : key === 'retains' || key === 'releases'
                  ? 1
                  : 0
              : 0
          );
        }
        expect(raw.info().references).toBe(1);
      }
    } finally {
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s copy observation failures and rejects disposal at the meter boundary',
  async (variant) => {
    const meter = createMeter(() => 0),
      core = await createCore(variant, meter);
    meter.enabled = true;
    for (const operation of ['write', 'read'] as const)
      for (const action of ['throw', 'dispose'] as const) {
        const raw = decoded(core, '42', 1, 1),
          job = createElevationDigest(core, raw, 1),
          metadata = new Uint8Array([9]);
        raw.dispose();
        if (operation === 'read') {
          job.write(metadata);
          finish(job, 3);
        }
        const original = meter.work,
          failure = new Error('meter refused');
        let invoked = 0;
        const spy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            original(name, count);
            if (
              name ===
              (operation === 'write'
                ? 'elevationDigestInputBytes'
                : 'elevationDigestResultBytes')
            ) {
              invoked++;
              if (action === 'throw') throw failure;
              else job.release();
            }
          });
        try {
          expect(() =>
            meter.measureInput(() =>
              operation === 'write' ? job.write(metadata) : job.read()
            )
          ).toThrow(Error);
        } finally {
          spy.mockRestore();
        }
        try {
          expect(invoked).toBe(1);
          if (action === 'throw') {
            if (operation === 'write') job.write(metadata);
            finish(job, 3);
            expect(job.read()).toEqual(expectedDigest(metadata, [42], [1]));
          }
        } finally {
          job.release();
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts %s metadata beyond the decoder input limit and the maximum completed sample grid',
  async (variant) => {
    const core = await createCore(variant),
      metadata = new Uint8Array(16777217);
    metadata[0] = 255;
    metadata[metadata.length - 1] = 128;
    const raw = decoded(core, '42', 1, 1),
      job = createElevationDigest(core, raw, metadata.length);
    raw.dispose();
    try {
      job.write(metadata);
      finish(job, 262143);
      expect(job.read()).toEqual(expectedDigest(metadata, [42], [1]));
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    const width = 1024,
      height = 1024,
      count = width * height;
    const row = 'e,'.repeat(width - 1) + 'e';
    const maximum = decoded(
      core,
      (row + '\n').repeat(height - 1) + row,
      width,
      height
    );
    const digest = createElevationDigest(core, maximum, 0);
    maximum.dispose();
    try {
      digest.write(new Uint8Array());
      core.memory.grow(1);
      finish(digest, 262143);
      expect(digest.info()).toMatchObject({
        sampleCount: count,
        totalBytes: 4 + count * 5,
        processedBytes: 4 + count * 5,
        valueBytes: count * 4,
        maskBytes: count,
        status: 1,
      });
      // All missing samples have positive-zero values and zero masks. Stream a
      // fixed oracle window instead of asking the owner to read back the grid.
      const hash = createHash('sha256'),
        zeros = new Uint8Array(4096);
      for (let remaining = 4 + count * 5; remaining;) {
        const size = Math.min(remaining, zeros.length);
        hash.update(zeros.subarray(0, size));
        remaining -= size;
      }
      expect(Buffer.from(digest.read()).toString('hex')).toBe(
        hash.digest('hex')
      );
    } finally {
      digest.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
