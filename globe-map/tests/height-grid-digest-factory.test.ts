// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridSamples,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

afterEach(() => vi.restoreAllMocks());
const decoded = (factory: HeightGridFactory): HeightGridSamples => {
  const job = factory.createTxt(1, 1, 2);
  try {
    job.write(new Uint8Array([52, 50]));
    job.step(4, 1);
    return job.take();
  } finally {
    job.release();
  }
};
const expected = createHash('sha256')
  .update(new Uint8Array([2, 0, 0, 0, 123, 125, 0, 0, 40, 66, 1]))
  .digest('hex');

it.each(['scalar', 'simd'] as const)(
  'publishes an independent %s digest result after its source lease closes',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(root, wasm, undefined);
    try {
      const decoder = root.createTxt(1, 1, 2);
      decoder.write(new Uint8Array([52, 50]));
      decoder.step(4, 1);
      const samples = decoder.take();
      decoder.release();
      const job = scope.factory.createDigest(samples, 2);
      job.write(new Uint8Array([123, 125]));
      samples.release();
      while (!job.step(1)) {}
      const result = job.read();
      job.release();
      expect(result.buffer).not.toBe(scope.core.memory.buffer);
      expect(Buffer.from(result).toString('hex')).toBe(
        createHash('sha256')
          .update(new Uint8Array([2, 0, 0, 0, 123, 125, 0, 0, 40, 66, 1]))
          .digest('hex')
      );
    } finally {
      scope.dispose();
      root.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps existing %s map digest jobs after root closure and closes only their own scope',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      a = attachHeightGridFactory(root, wasm, undefined),
      b = attachHeightGridFactory(root, wasm, undefined),
      raw = decoded(root),
      first = a.factory.createDigest(raw, 2),
      second = b.factory.createDigest(raw, 2),
      own = root.createDigest(raw, 0);
    try {
      first.write(new Uint8Array([123, 125]));
      first.step(1);
      root.release();
      expect(() => raw.info()).toThrow(/disposed/i);
      expect(() => own.info()).toThrow(/disposed/i);
      for (const factory of [root, a.factory, b.factory])
        expect(() => factory.createDigest(raw, 2)).toThrow(/closed|disposed/i);
      expect(() => attachHeightGridFactory(root, wasm, undefined)).toThrow(
        /closed|disposed/i
      );
      while (!first.step(3)) {}
      const bytes = first.read();
      expect(Buffer.from(bytes).toString('hex')).toBe(expected);
      a.dispose();
      expect(() => first.info()).toThrow(/disposed/i);
      second.write(new Uint8Array([123, 125]));
      while (!second.step(3)) {}
      expect(Buffer.from(second.read()).toString('hex')).toBe(expected);
      b.dispose();
      expect(() => second.read()).toThrow(/disposed/i);
      expect(Buffer.from(bytes).toString('hex')).toBe(expected);
    } finally {
      first.release();
      second.release();
      own.release();
      a.dispose();
      b.dispose();
      root.release();
    }
    expect(a.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s normalized payloads across scopes without trusting public metadata or reading samples',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      other = await createHeightGridFactory({ wasm }),
      a = attachHeightGridFactory(root, wasm, undefined),
      b = attachHeightGridFactory(root, wasm, undefined),
      foreign = attachHeightGridFactory(other, wasm, undefined),
      raw = decoded(root),
      alien = decoded(other);
    const read = vi.spyOn(raw, 'read').mockImplementation(() => {
      throw new Error('Unexpected readback');
    });
    try {
      for (const invalid of [alien, { ...raw }])
        expect(() => a.factory.createDigest(invalid, 2)).toThrow(
          /heap|Invalid/i
        );
      const closed = raw.retain();
      closed.release();
      expect(() => a.factory.createDigest(closed, 2)).toThrow(/disposed/i);
      const normalize = a.factory.createNormalize(raw, 42, 42);
      while (!normalize.step(1)) {}
      const normalized = normalize.take();
      normalize.release();
      const normalizedRead = vi
        .spyOn(normalized, 'read')
        .mockImplementation(() => {
          throw new Error('Unexpected normalized readback');
        });
      const descriptor = b.factory.createGrid(normalized, {
        width: 1,
        height: 1,
        tilingScheme: 'equirectangular',
        sampleLocation: 'cell-centers',
        halo: 0,
        bounds: { west: 0, north: 1, east: 1, south: 0 },
      });
      const info = vi.spyOn(normalized, 'info').mockImplementation(() => {
        throw new Error('Untrusted public method');
      });
      const job = b.factory.createDigest(normalized, 2);
      info.mockRestore();
      a.dispose();
      expect(() => normalized.info()).toThrow(/disposed/i);
      job.write(new Uint8Array([123, 125]));
      while (!job.step(3)) {}
      expect(Buffer.from(job.read()).toString('hex')).toBe(expected);
      expect(descriptor.info().minimum).toBe(42);
      expect(read).not.toHaveBeenCalled();
      expect(normalizedRead).not.toHaveBeenCalled();
      expect(b.core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleBytes: 5,
        sampleReferences: 3,
      });
      b.dispose();
      expect(raw.info()).toMatchObject({ minimum: 42, references: 1 });
      expect(b.core.getHeightGridMemory().descriptors).toBe(0);
    } finally {
      a.dispose();
      b.dispose();
      foreign.dispose();
      other.release();
      root.release();
    }
    expect(a.core.getElevationMemory().currentBytes).toBe(0);
    expect(foreign.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s digest scope registration refusal or reentrant closure before and after insertion',
  async (wasm) => {
    for (const action of [
      'throw',
      'self-dispose',
      'scope-close',
      'root-close',
    ] as const)
      for (const after of [false, true]) {
        const root = await createHeightGridFactory({ wasm }),
          scope = attachHeightGridFactory(root, wasm, undefined),
          keeper = attachHeightGridFactory(root, wasm, undefined),
          raw = decoded(keeper.factory),
          baseline = scope.core.getElevationMemory().currentBytes,
          original = Map.prototype.set,
          failure = new Error('digest registration refused');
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
            'write' in key &&
            'step' in key &&
            'read' in key &&
            'release' in key &&
            typeof key.release === 'function'
          ) {
            invoked = true;
            Map.prototype.set = original;
            if (after) original.call(this, key, value);
            if (action === 'throw') throw failure;
            if (action === 'self-dispose') key.release();
            else if (action === 'scope-close') scope.dispose();
            else root.release();
            if (!after) original.call(this, key, value);
            return this;
          }
          return original.call(this, key, value);
        };
        try {
          try {
            scope.factory.createDigest(raw, 2);
          } catch (error) {
            rejected = error;
          }
        } finally {
          Map.prototype.set = original;
        }
        try {
          expect(invoked).toBe(true);
          if (action === 'throw') expect(rejected).toBe(failure);
          else expect(rejected).toBeInstanceOf(Error);
          expect(scope.core.getElevationMemory().currentBytes).toBe(baseline);
          expect(raw.info()).toMatchObject({ minimum: 42, references: 1 });
          if (action === 'throw' || action === 'self-dispose') {
            const retry = scope.factory.createDigest(raw, 2);
            retry.write(new Uint8Array([123, 125]));
            while (!retry.step(3)) {}
            expect(Buffer.from(retry.read()).toString('hex')).toBe(expected);
            retry.release();
          }
        } finally {
          scope.dispose();
          keeper.dispose();
          root.release();
        }
        expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s native admission callbacks that close the destination or root while preserving another scope',
  async (wasm) => {
    for (const action of ['scope', 'root'] as const) {
      const root = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(
          root,
          wasm,
          createMeter(() => 0)
        ),
        keeper = attachHeightGridFactory(root, wasm, undefined),
        raw = decoded(keeper.factory),
        baseline = scope.core.getElevationMemory().currentBytes,
        original = scope.core.api.gm_elevation_digest_create;
      const destroy = vi.spyOn(scope.core.api, 'gm_elevation_digest_destroy');
      let candidate = 0;
      const spy = vi
        .spyOn(scope.core.api, 'gm_elevation_digest_create')
        .mockImplementation((pointer, length) => {
          candidate = original(pointer, length);
          if (action === 'scope') scope.dispose();
          else root.release();
          return candidate;
        });
      try {
        expect(() => scope.factory.createDigest(raw, 2)).toThrow(
          /closed|disposed/i
        );
        expect(candidate).toBeGreaterThan(0);
        expect(destroy).toHaveBeenCalledExactlyOnceWith(candidate);
        expect(scope.core.getElevationMemory().currentBytes).toBe(baseline);
        expect(raw.info().references).toBe(1);
      } finally {
        spy.mockRestore();
        destroy.mockRestore();
        scope.dispose();
        keeper.dispose();
        root.release();
      }
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'attributes %s digest copies and ABI work only to the creating map while observation-off output is unchanged',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      meterA = createMeter(() => 0),
      meterB = createMeter(() => 0),
      a = attachHeightGridFactory(root, wasm, meterA),
      b = attachHeightGridFactory(root, wasm, meterB),
      raw = decoded(root);
    meterA.enabled = meterB.enabled = true;
    const digest = (factory: HeightGridFactory): Uint8Array => {
      const job = factory.createDigest(raw, 2);
      try {
        job.write(new Uint8Array([123, 125]));
        while (!job.step(3)) {}
        return job.read();
      } finally {
        job.release();
      }
    };
    try {
      const measured = meterB.measureInput(() =>
        meterA.measureInput(() => digest(a.factory))
      );
      expect(
        measured.measurement!.operations.gm_elevation_digest_create
      ).toBeUndefined();
      expect(measured.measurement!.work.elevationDigestInputBytes ?? 0).toBe(0);
      expect(
        measured.value.measurement!.operations.gm_elevation_digest_create.calls
      ).toBe(1);
      expect(measured.value.measurement!.work).toMatchObject({
        elevationDigestInputBytes: 2,
        elevationDigestResultBytes: 32,
      });
      expect(measured.value.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      const external = meterA.measureInput(() => digest(root));
      expect(
        external.measurement!.operations.gm_elevation_digest_create
      ).toBeUndefined();
      expect(external.measurement!.work.elevationDigestInputBytes ?? 0).toBe(0);
      meterB.enabled = false;
      const off = meterB.measureInput(() => digest(b.factory));
      expect(off.measurement).toBeUndefined();
      expect(off.value).toEqual(measured.value.value);
      expect(external.value).toEqual(off.value);
      expect(Buffer.from(off.value).toString('hex')).toBe(expected);
      expect(raw.info().references).toBe(1);
    } finally {
      a.dispose();
      b.dispose();
      root.release();
    }
    expect(a.core.getElevationMemory().currentBytes).toBe(0);
  }
);
