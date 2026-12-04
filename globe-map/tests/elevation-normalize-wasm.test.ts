// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import type { CoordinateCore } from '../src/core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
} from '../src/elevation-decoding.ts';
import { createLegacyElevationNormalizer } from './elevation-datum-legacy-fixture.ts';
import type { LegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const decode = (
  core: CoordinateCore,
  text: string,
  width: number,
  height: number
) => {
  const bytes = new TextEncoder().encode(text);
  const job = createElevationTxt(core, width, height, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(65536, 16384)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};

const grid = (
  values: Float32Array,
  validity: Uint8Array
): LegacyElevationGrid => ({
  verticalReference: 'local-msl',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 170, north: 10, east: 190, south: 0 },
  values,
  validity,
});

it.each(['scalar', 'simd'] as const)(
  '%s direct and approximate normalization agrees with the JS oracle',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    core.setElevationObservation(true);
    for (const text of [
      '100,0,e\n1.25,-5,42',
      '100,-0,e\n1.25,-5,42',
      'e,e,e\ne,e,e',
    ]) {
      for (const budget of [1, 2, 5, 0xffffffff]) {
        const raw = decode(core, text, 3, 2),
          original = raw.read();
        const rawPointer = elevationSamplesPointer(core, raw);
        const before = core.getElevationStatistics();
        const job = api.gm_elevation_normalize_create(rawPointer, -10, 100);
        let result = 0,
          jobLive = true;
        try {
          expect(job).toBeGreaterThan(0);
          expect(raw.info().references).toBe(2);
          expect(api.gm_elevation_normalize_take(job)).toBe(0);
          const initial = [
            ...core.doubles(api.gm_elevation_normalize_info(job), 10),
          ];
          expect(api.gm_elevation_normalize_step(job, 0)).toBe(-4);
          expect([
            ...core.doubles(api.gm_elevation_normalize_info(job), 10),
          ]).toEqual(initial);
          let processed = 0,
            status = 0;
          while (!status) {
            status = api.gm_elevation_normalize_step(job, budget);
            const info = core.doubles(api.gm_elevation_normalize_info(job), 10);
            expect(info[3] + info[4] - processed).toBeGreaterThan(0);
            expect(info[3] + info[4] - processed).toBeLessThanOrEqual(budget);
            processed = info[3] + info[4];
            if (!status) expect(api.gm_elevation_normalize_take(job)).toBe(0);
          }
          expect(status).toBe(1);
          const shared = !text.includes('-0');
          expect([
            ...core.doubles(api.gm_elevation_normalize_info(job), 10),
          ]).toEqual([
            3,
            2,
            6,
            6,
            shared ? 0 : 6,
            1,
            0,
            Number(shared),
            -10,
            100,
          ]);
          expect(api.gm_elevation_normalize_step(job, 1)).toBe(1);
          result = api.gm_elevation_normalize_take(job);
          expect(result).toBeGreaterThan(0);
          expect(result === rawPointer).toBe(shared);
          expect(api.gm_elevation_normalize_take(job)).toBe(0);
          expect(api.gm_elevation_normalize_step(job, 1)).toBe(-4);
          const actual = new Float32Array(
            core.memory.buffer,
            api.gm_elevation_samples_values(result),
            6
          );
          const mask = new Uint8Array(
            core.memory.buffer,
            api.gm_elevation_samples_mask(result),
            6
          );
          for (const mode of ['direct', 'approximate'] as const) {
            const target = mode === 'direct' ? 'local-msl' : 'sphere';
            const normalizer = createLegacyElevationNormalizer(
              {
                verticalReference: 'local-msl',
                minimumMeters: -10,
                maximumMeters: 100,
                interpretation:
                  mode === 'direct'
                    ? { mode }
                    : { mode, targetReference: target },
              },
              target,
              undefined
            );
            const expected = normalizer.normalize(
              grid(original.values, original.validity)
            );
            expect([...actual]).toEqual([...expected.values]);
            expect([...mask]).toEqual([...expected.validity]);
          }
          expect(raw.read()).toEqual(original);
          expect(core.getElevationStatistics().decodedSamples).toBe(
            before.decodedSamples
          );
          if (shared)
            expect(
              core.getElevationStatistics().allocations - before.allocations
            ).toBe(1);
          else
            expect(
              core.getElevationStatistics().allocations - before.allocations
            ).toBe(4);
          raw.dispose();
          api.gm_elevation_normalize_destroy(job);
          jobLive = false;
          // The transferred result owns the payload even after both input and job close.
          expect(
            core.doubles(api.gm_elevation_samples_info(result), 8)[7]
          ).toBe(1);
          expect([
            ...new Uint8Array(
              core.memory.buffer,
              api.gm_elevation_samples_mask(result),
              6
            ),
          ]).toEqual([...original.validity]);
        } finally {
          raw.dispose();
          if (jobLive) api.gm_elevation_normalize_destroy(job);
          api.gm_elevation_samples_release(result);
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
      }
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s cancels either pass without publishing or retaining candidates',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    for (const budget of [1, 6, 7, 11]) {
      const raw = decode(core, '-0,1,e\n2,3,4', 3, 2);
      const job = api.gm_elevation_normalize_create(
        elevationSamplesPointer(core, raw),
        0,
        4
      );
      expect(job).toBeGreaterThan(0);
      expect(api.gm_elevation_normalize_step(job, budget)).toBe(0);
      expect(api.gm_elevation_normalize_take(job)).toBe(0);
      raw.dispose();
      expect(core.getElevationMemory().currentBytes).toBeGreaterThan(0);
      api.gm_elevation_normalize_destroy(job);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s rejects invalid bounds and out-of-range raw values atomically',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const raw = decode(core, '100,0,e\n1.25,-5,42', 3, 2);
    const pointer = elevationSamplesPointer(core, raw);
    const before = core.getElevationMemory().currentBytes;
    try {
      for (const [minimum, maximum] of [
        [NaN, 100],
        [0, Infinity],
        [1, 0],
        [-6378136.9, 100],
        [0, 3.5e38],
        [0, Math.fround(3.4028234663852886e38) + 2 ** 103],
      ]) {
        expect(
          api.gm_elevation_normalize_create(pointer, minimum, maximum)
        ).toBe(0);
        expect(raw.info().references).toBe(1);
        expect(core.getElevationMemory().currentBytes).toBe(before);
      }
      for (const [minimum, maximum] of [
        [-4, 100],
        [-10, 99],
      ]) {
        const job = api.gm_elevation_normalize_create(
          pointer,
          minimum,
          maximum
        );
        try {
          expect(job).toBeGreaterThan(0);
          let status = 0;
          while (!status) status = api.gm_elevation_normalize_step(job, 1);
          expect(status).toBe(-1);
          expect(api.gm_elevation_normalize_step(job, 20)).toBe(-1);
          expect(api.gm_elevation_normalize_take(job)).toBe(0);
        } finally {
          api.gm_elevation_normalize_destroy(job);
        }
        expect(raw.info().references).toBe(1);
        expect(core.getElevationMemory().currentBytes).toBe(before);
      }
    } finally {
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s preserves conservative bounds and ownership across heap growth',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const raw = decode(core, 'e,e,e\ne,e,e', 3, 2);
    try {
      for (const [minimum, maximum] of [
        [-0, 0],
        [0.1, 0.3],
        [-6378136.5, 1.7014117331926443e38],
        [0, Math.fround(3.4028234663852886e38) + 2 ** 102],
      ]) {
        const normalizer = createLegacyElevationNormalizer(
          {
            interpretation: { mode: 'direct' as const },
            verticalReference: 'local-msl',
            minimumMeters: minimum,
            maximumMeters: maximum,
          },
          'local-msl',
          undefined
        );
        const job = api.gm_elevation_normalize_create(
          elevationSamplesPointer(core, raw),
          minimum,
          maximum
        );
        let result = 0;
        try {
          expect(job).toBeGreaterThan(0);
          const previousBuffer = core.memory.buffer;
          core.memory.grow(1);
          expect(core.memory.buffer).not.toBe(previousBuffer);
          expect(api.gm_elevation_normalize_step(job, 6)).toBe(1);
          const info = core.doubles(api.gm_elevation_normalize_info(job), 10);
          expect(info[8]).toBe(normalizer.minimumMeters);
          expect(info[9]).toBe(normalizer.maximumMeters);
          result = api.gm_elevation_normalize_take(job);
          expect(result).toBe(elevationSamplesPointer(core, raw));
        } finally {
          api.gm_elevation_samples_release(result);
          api.gm_elevation_normalize_destroy(job);
        }
      }
    } finally {
      raw.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  '%s samples normalized TXT terrain after decoding and normalization owners close',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const raw = decode(core, '-0,42\n42,42', 2, 2);
    const job = api.gm_elevation_normalize_create(
      elevationSamplesPointer(core, raw),
      0,
      42
    );
    const storage = core.allocate(72),
      terrain = api.gm_terrain_create();
    let result = 0,
      descriptor = 0,
      jobLive = true;
    try {
      expect(job).toBeGreaterThan(0);
      while (api.gm_elevation_normalize_step(job, 3) === 0) {}
      result = api.gm_elevation_normalize_take(job);
      expect(result).toBeGreaterThan(0);
      raw.dispose();
      api.gm_elevation_normalize_destroy(job);
      jobLive = false;
      core.doubles(storage, 4).set([170, 10, 190, 0]);
      descriptor = api.gm_height_grid_from_samples(
        result,
        2,
        2,
        1,
        0,
        0,
        storage
      );
      expect(descriptor).toBeGreaterThan(0);
      api.gm_elevation_samples_release(result);
      result = 0;
      expect(api.gm_terrain_replace(terrain, descriptor)).toBe(1);
      descriptor = 0;
      core.doubles(storage + 32, 2).set([-180, 5]);
      expect(
        api.gm_terrain_sample_many(
          terrain,
          storage + 32,
          1,
          storage + 48,
          storage + 64
        )
      ).toBe(1);
      expect(core.doubles(storage + 48, 1)[0]).toBe(31.5);
      expect(new Uint8Array(core.memory.buffer, storage + 64, 1)[0]).toBe(1);
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 1,
        sampleBytes: 20,
      });
      expect(core.getHeightGridMemory()).toMatchObject({
        descriptors: 1,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 20,
      });
    } finally {
      raw.dispose();
      if (jobLive) api.gm_elevation_normalize_destroy(job);
      api.gm_elevation_samples_release(result);
      api.gm_height_grid_destroy(descriptor);
      api.gm_terrain_destroy(terrain);
      api.free(storage);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
