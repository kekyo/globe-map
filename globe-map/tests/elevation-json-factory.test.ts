// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
  heightSamplesPointer,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridGeometry,
  HeightGridSamples,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

afterEach(() => vi.restoreAllMocks());

const input = (): Uint8Array =>
  new TextEncoder().encode(
    '{"format":"chronical-elevation-grid","version":1,"verticalReference":"datum-\\ud800-😀","unit":"meters","tilingScheme":"equirectangular","width":1,"height":1,"sampleLocation":"cell-centers","halo":-0,"bounds":{"west":-0,"north":1,"east":1,"south":-0},"values":[42]}'
  );

const decode = (factory: HeightGridFactory): HeightGridSamples => {
  const bytes = input(),
    job = factory.createJson(bytes.length);
  try {
    job.write(bytes);
    while (!job.step(31, 1)) {}
    return job.take();
  } finally {
    job.release();
  }
};

const geometry: HeightGridGeometry = {
  width: 1,
  height: 1,
  tilingScheme: 'equirectangular',
  sampleLocation: 'cell-centers',
  halo: 0,
  bounds: { west: 0, north: 1, east: 1, south: 0 },
};

it.each(['scalar', 'simd'] as const)(
  'publishes independently owned %s JSON samples and UTF16 reference chunks',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, wasm, undefined);
    try {
      const bytes = input();
      const job = factory.createJson(bytes.length);
      try {
        job.write(bytes);
        while (!job.step(7, 1)) {}
        expect(job.info()).toMatchObject({
          count: 1,
          halo: -0,
          west: -0,
          south: -0,
          status: 1,
        });
        const reference = job.readReference(0, 4096);
        expect([...reference]).toEqual([
          100, 97, 116, 117, 109, 45, 0xd800, 45, 0xd83d, 0xde00,
        ]);
        const samples = job.take();
        try {
          job.release();
          expect(reference[6]).toBe(0xd800);
          expect(samples.read()).toEqual({
            values: new Float32Array([42]),
            validity: new Uint8Array([1]),
          });
        } finally {
          samples.release();
        }
      } finally {
        job.release();
      }
    } finally {
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'continues existing %s map jobs after root closure and closes each scope independently',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      first = attachHeightGridFactory(root, wasm, undefined),
      second = attachHeightGridFactory(root, wasm, undefined),
      bytes = input(),
      external = decode(root),
      a = first.factory.createJson(bytes.length),
      b = second.factory.createJson(bytes.length);
    try {
      a.write(bytes);
      a.step(1, 1);
      root.release();
      expect(() => external.info()).toThrow(/disposed/i);
      for (const factory of [root, first.factory, second.factory])
        expect(() => factory.createJson(bytes.length)).toThrow(
          /closed|disposed/i
        );
      expect(() => attachHeightGridFactory(root, wasm, undefined)).toThrow(
        /closed|disposed/i
      );
      while (!a.step(7, 1)) {}
      const reference = a.readReference(0, 4096),
        samples = a.take(),
        retained = samples.retain();
      a.release();
      samples.release();
      expect(retained.info()).toMatchObject({ minimum: 42, references: 1 });
      first.dispose();
      expect(() => retained.info()).toThrow(/disposed/i);
      expect(reference[6]).toBe(0xd800);
      // This job was registered before root closure but receives its bytes afterwards.
      b.write(bytes);
      while (!b.step(31, 1)) {}
      const remaining = b.take();
      expect(remaining.info().minimum).toBe(42);
      b.release();
      expect(second.core.getElevationMemory()).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
      });
      second.dispose();
      expect(() => remaining.info()).toThrow(/disposed/i);
    } finally {
      a.release();
      b.release();
      first.dispose();
      second.dispose();
      root.release();
    }
    expect(first.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s JSON payloads with normalization and descriptors without sample readback',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      map = attachHeightGridFactory(root, wasm, undefined),
      other = await createHeightGridFactory({ wasm }),
      foreign = attachHeightGridFactory(other, wasm, undefined),
      raw = decode(root),
      alien = decode(other);
    const read = vi.spyOn(raw, 'read').mockImplementation(() => {
      throw new Error('Unexpected sample readback');
    });
    try {
      for (const invalid of [alien, { ...raw }]) {
        expect(() => map.factory.createNormalize(invalid, 42, 42)).toThrow(
          /heap|Invalid/i
        );
        expect(() => map.factory.createGrid(invalid, geometry)).toThrow(
          /heap|Invalid/i
        );
      }
      const job = map.factory.createNormalize(raw, 42, 42);
      while (!job.step(1)) {}
      expect(job.info().shared).toBe(true);
      const normalized = job.take();
      job.release();
      const normalizedRead = vi
        .spyOn(normalized, 'read')
        .mockImplementation(() => {
          throw new Error('Unexpected normalized readback');
        });
      const descriptor = map.factory.createGrid(normalized, geometry);
      expect(heightSamplesPointer(map.core, normalized)).toBe(
        heightSamplesPointer(map.core, raw)
      );
      normalized.release();
      expect(descriptor.info()).toMatchObject({
        minimum: 42,
        maximum: 42,
        count: 1,
      });
      expect(map.core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleBytes: 5,
        sampleReferences: 2,
      });
      expect(map.core.getHeightGridMemory()).toMatchObject({
        descriptors: 1,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 5,
      });
      expect(read).not.toHaveBeenCalled();
      expect(normalizedRead).not.toHaveBeenCalled();
      map.dispose();
      expect(() => descriptor.info()).toThrow(/disposed/i);
      expect(raw.info()).toMatchObject({ minimum: 42, references: 1 });
      expect(map.core.getHeightGridMemory().descriptors).toBe(0);
      const closed = raw.retain();
      closed.release();
      const reattached = attachHeightGridFactory(root, wasm, undefined);
      try {
        expect(() =>
          reattached.factory.createNormalize(closed, 42, 42)
        ).toThrow(/disposed/i);
        expect(heightSamplesPointer(reattached.core, raw)).toBeGreaterThan(0);
      } finally {
        reattached.dispose();
      }
    } finally {
      map.dispose();
      root.release();
      foreign.dispose();
      other.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(foreign.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s JSON job registry rejection and reentrant closure before or after insertion',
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
          accepted = decode(keeper.factory),
          before = scope.core.getElevationMemory().currentBytes,
          failure = new Error('JSON job registration refused'),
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
            'readReference' in key &&
            'write' in key &&
            'release' in key &&
            typeof key.release === 'function'
          ) {
            invoked = true;
            Map.prototype.set = set;
            if (after) set.call(this, key, value);
            if (action === 'throw') throw failure;
            if (action === 'self-dispose') key.release();
            else if (action === 'scope-close') scope.dispose();
            else root.release();
            if (!after) set.call(this, key, value);
            return this;
          }
          return set.call(this, key, value);
        };
        try {
          try {
            scope.factory.createJson(input().length);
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
          expect(scope.core.getElevationMemory().currentBytes).toBe(before);
          expect(accepted.info()).toMatchObject({ minimum: 42, references: 1 });
          if (action === 'throw' || action === 'self-dispose') {
            const retry = decode(scope.factory);
            expect(retry.info().minimum).toBe(42);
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
  'does not publish %s JSON samples after public registry refusal, self-disposal or scope closure',
  async (wasm) => {
    for (const registry of ['weak', 'owned'] as const)
      for (const action of ['throw', 'self-dispose', 'scope-close'] as const)
        for (const after of [false, true]) {
          const root = await createHeightGridFactory({ wasm }),
            scope = attachHeightGridFactory(root, wasm, undefined),
            accepted = decode(root),
            baseline = scope.core.getElevationMemory().currentBytes,
            bytes = input(),
            job = scope.factory.createJson(bytes.length),
            failure = new Error('JSON samples registration refused'),
            weak = WeakMap.prototype.set,
            map = Map.prototype.set;
          job.write(bytes);
          while (!job.step(31, 1)) {}
          let invoked = false,
            rejected: unknown;
          if (registry === 'weak')
            WeakMap.prototype.set = function (
              this: WeakMap<object, unknown>,
              key,
              value
            ) {
              // A public sample registry stores the native lease, not a native pointer handle.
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
                if (action === 'throw') throw failure;
                if (action === 'self-dispose')
                  (key as { dispose: () => void }).dispose();
                else scope.dispose();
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
                'release' in key &&
                typeof key.release === 'function'
              ) {
                invoked = true;
                Map.prototype.set = map;
                if (after) map.call(this, key, value);
                if (action === 'throw') throw failure;
                if (action === 'self-dispose') key.release();
                else scope.dispose();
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
            if (action === 'throw') expect(rejected).toBe(failure);
            else expect(rejected).toBeInstanceOf(Error);
            job.release();
            expect(accepted.info()).toMatchObject({
              minimum: 42,
              references: 1,
            });
            expect(scope.core.getElevationMemory().currentBytes).toBe(baseline);
            if (action !== 'scope-close') {
              const retry = decode(scope.factory);
              expect(retry.info().minimum).toBe(42);
              retry.release();
            }
          } finally {
            job.release();
            scope.dispose();
            root.release();
          }
          expect(scope.core.getElevationMemory().currentBytes).toBe(0);
        }
  }
);

it.each(['scalar', 'simd'] as const)(
  'attributes %s JSON copies to their creating scope and keeps off-mode values unchanged',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      meterA = createMeter(() => 0),
      meterB = createMeter(() => 0),
      a = attachHeightGridFactory(root, wasm, meterA),
      b = attachHeightGridFactory(root, wasm, meterB),
      bytes = input();
    meterA.enabled = true;
    meterB.enabled = true;
    a.core.setElevationObservation(true);
    try {
      const measured = meterB.measureInput(() =>
        meterA.measureInput(() => {
          const job = a.factory.createJson(bytes.length);
          try {
            job.write(bytes);
            while (!job.step(31, 1)) {}
            const reference = job.readReference(0, 4096),
              samples = job.take();
            return { reference, samples };
          } finally {
            job.release();
          }
        })
      );
      expect(measured.measurement!.work.elevationJsonInputBytes ?? 0).toBe(0);
      expect(
        measured.measurement!.operations.gm_elevation_json_create
      ).toBeUndefined();
      expect(measured.value.measurement!.work).toMatchObject({
        elevationJsonInputBytes: bytes.length,
        elevationJsonReferenceBytes: 20,
      });
      expect(measured.value.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(
        measured.value.measurement!.operations.gm_elevation_json_create.calls
      ).toBe(1);
      expect(measured.value.value.samples.info().minimum).toBe(42);
      expect(b.core.getElevationStatistics()).toMatchObject({
        completedGrids: 1,
        acceptedInputBytes: bytes.length,
      });
      const rootCall = meterA.measureInput(() => decode(root));
      expect(rootCall.measurement!.work.elevationJsonInputBytes ?? 0).toBe(0);
      expect(
        rootCall.measurement!.operations.gm_elevation_json_create
      ).toBeUndefined();
      meterB.enabled = false;
      b.core.setElevationObservation(false);
      const counters = b.core.getElevationStatistics();
      const off = meterB.measureInput(() => decode(b.factory));
      expect(off.measurement).toBeUndefined();
      expect(off.value.info().minimum).toBe(rootCall.value.info().minimum);
      expect(b.core.getElevationStatistics()).toEqual(counters);
      // The root's unobserved call and the other map do not inherit map A's meter.
      expect(measured.value.value.reference[6]).toBe(0xd800);
    } finally {
      a.dispose();
      b.dispose();
      root.release();
    }
    expect(a.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s existing JSON samples when malformed candidates fail and permits a new job',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, wasm, undefined),
      accepted = decode(root),
      baseline = scope.core.getElevationMemory().currentBytes;
    try {
      for (const [bytes, type] of [
        [new Uint8Array([255]), TypeError],
        [new TextEncoder().encode('{'), SyntaxError],
        [new TextEncoder().encode('{}'), RangeError],
      ] as const) {
        const job = scope.factory.createJson(bytes.length);
        try {
          job.write(bytes);
          expect(() => {
            while (!job.step(7, 1)) {}
          }).toThrow(type);
          expect(() => job.take()).toThrow(Error);
        } finally {
          job.release();
        }
        expect(scope.core.getElevationMemory().currentBytes).toBe(baseline);
        expect(accepted.info().minimum).toBe(42);
      }
      const retry = decode(scope.factory);
      expect(retry.info().minimum).toBe(42);
    } finally {
      scope.dispose();
      root.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
  }
);
