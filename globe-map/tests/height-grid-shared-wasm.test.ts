// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
} from '../src/elevation-decoding.ts';
import { createMeter } from '../src/measurement.ts';

it.each(['scalar', 'simd'] as const)(
  'shares %s decoded payload across independent terrain descriptors',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const input = new TextEncoder().encode('42,42\n42,42');
    const job = createElevationTxt(core, 2, 2, input.length);
    const storage = core.allocate(96);
    const a = api.gm_terrain_create(),
      b = api.gm_terrain_create();
    let first = 0,
      second = 0;
    try {
      job.write(input);
      while (!job.step(8, 2)) {}
      const samples = job.take();
      job.dispose();
      try {
        core.doubles(storage, 4).set([-180, 90, 180, -90]);
        first = api.gm_height_grid_from_samples(
          elevationSamplesPointer(core, samples),
          2,
          2,
          1,
          0,
          0,
          storage
        );
        expect(first).toBeGreaterThan(0);
        second = api.gm_height_grid_clone_shared(first);
        expect(second).toBeGreaterThan(0);
        expect(second).not.toBe(first);
        expect(core.getHeightGridMemory()).toMatchObject({
          descriptors: 2,
          ownedPayloadBytes: 0,
          sharedPayloadReferenceBytes: 40,
        });
        expect(core.getElevationMemory()).toMatchObject({
          sampleBlocks: 1,
          sampleReferences: 3,
          sampleBytes: 20,
        });
        expect(api.gm_terrain_replace(a, first)).toBe(1);
        first = 0;
        expect(api.gm_terrain_replace(b, second)).toBe(1);
        second = 0;
      } finally {
        samples.dispose();
      }
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 2,
        sampleBytes: 20,
      });
      core.doubles(storage + 32, 2).set([139, 35]);
      expect(
        api.gm_terrain_sample_many(
          a,
          storage + 32,
          1,
          storage + 48,
          storage + 64
        )
      ).toBe(1);
      expect(core.doubles(storage + 48, 1)[0]).toBe(42);
      api.gm_terrain_clear(a);
      expect(core.getHeightGridMemory().descriptors).toBe(1);
      expect(
        api.gm_terrain_sample_many(
          b,
          storage + 32,
          1,
          storage + 48,
          storage + 64
        )
      ).toBe(1);
      expect(core.doubles(storage + 48, 1)[0]).toBe(42);
      expect(new Uint8Array(core.memory.buffer, storage + 64, 1)[0]).toBe(1);
    } finally {
      job.dispose();
      api.gm_height_grid_destroy(first);
      api.gm_height_grid_destroy(second);
      api.gm_terrain_destroy(a);
      api.gm_terrain_destroy(b);
      api.free(storage);
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains exactly one previous %s grid generation without duplicating payload ownership',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const storage = core.allocate(128),
      terrain = api.gm_terrain_create();
    try {
      core.doubles(storage, 4).set([-180, 90, 180, -90]);
      for (const [index, text] of [
        '42,42\n42,42',
        '7,e\ne,e',
        'e,e\ne,e',
      ].entries()) {
        const bytes = new TextEncoder().encode(text),
          job = createElevationTxt(core, 2, 2, bytes.length);
        let grid = 0;
        try {
          job.write(bytes);
          while (!job.step(8, 2)) {}
          const samples = job.take();
          try {
            grid = api.gm_height_grid_from_samples(
              elevationSamplesPointer(core, samples),
              2,
              2,
              1,
              0,
              0,
              storage
            );
            expect(grid).toBeGreaterThan(0);
          } finally {
            samples.dispose();
          }
          new Uint32Array(core.memory.buffer, storage + 32, 4).set([
            1,
            0,
            0,
            grid,
          ]);
          expect(
            api.gm_terrain_replace_set(
              terrain,
              storage + 32,
              storage,
              1,
              1,
              0,
              50
            )
          ).toBe(1);
          grid = 0;
        } finally {
          job.dispose();
          api.gm_height_grid_destroy(grid);
        }
        expect(core.getHeightGridMemory().descriptors).toBe(
          index === 0 ? 1 : 2
        );
        expect(core.getElevationMemory().sampleReferences).toBe(
          index === 0 ? 1 : 2
        );
        core.doubles(storage + 48, 4).set([-180, 0, 90, -45]);
        expect(
          api.gm_terrain_sample_many(
            terrain,
            storage + 48,
            2,
            storage + 80,
            storage + 96
          )
        ).toBe(1);
        const values = Array.from(core.doubles(storage + 80, 2));
        const statuses = Array.from(
          new Uint8Array(core.memory.buffer, storage + 96, 2)
        );
        expect(values).toEqual(
          index === 0 ? [42, 42] : index === 1 ? [7, 42] : [7, 0]
        );
        expect(statuses).toEqual(
          index === 0 ? [1, 1] : index === 1 ? [1, 4] : [4, 2]
        );
      }
    } finally {
      api.gm_terrain_destroy(terrain);
      api.free(storage);
    }
    expect(core.getHeightGridMemory().descriptorBytes).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps the 64 MiB %s terrain charge when thirteen descriptors share a single payload',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const row = Array(1024).fill('0').join(','),
      bytes = new TextEncoder().encode(Array(1024).fill(row).join('\n'));
    const job = createElevationTxt(core, 1024, 1024, bytes.length);
    const storage = core.allocate(13 * 48),
      terrain = api.gm_terrain_create();
    const candidates: number[] = [];
    let base = 0;
    try {
      job.write(bytes);
      while (!job.step(65536, 16384)) {}
      const samples = job.take();
      job.dispose();
      try {
        core.doubles(storage, 4).set([-180, 90, 180, -90]);
        base = api.gm_height_grid_from_samples(
          elevationSamplesPointer(core, samples),
          1024,
          1024,
          1,
          1,
          0,
          storage
        );
        expect(base).toBeGreaterThan(0);
      } finally {
        samples.dispose();
      }
      const recordPointer = storage + 13 * 32;
      for (let i = 0; i < 12; i++) {
        const grid = api.gm_height_grid_clone_shared(base);
        expect(grid).toBeGreaterThan(0);
        candidates.push(grid);
        core.doubles(storage + i * 32, 4).set([-180, 90, 180, -90]);
        new Uint32Array(core.memory.buffer, recordPointer + i * 16, 4).set([
          i + 1,
          i,
          i,
          grid,
        ]);
      }
      expect(
        api.gm_terrain_replace_set(terrain, recordPointer, storage, 12, 0, 0, 0)
      ).toBe(1);
      candidates.length = 0;
      const before = Array.from(core.doubles(api.gm_terrain_info(terrain), 10));
      expect(before[5]).toBeGreaterThan(60 * 1024 * 1024);
      expect(before[5]).toBeLessThan(64 * 1024 * 1024);
      for (let i = 0; i < 13; i++) {
        const grid = api.gm_height_grid_clone_shared(base);
        expect(grid).toBeGreaterThan(0);
        candidates.push(grid);
        core.doubles(storage + i * 32, 4).set([-180, 90, 180, -90]);
        new Uint32Array(core.memory.buffer, recordPointer + i * 16, 4).set([
          i + 1,
          i,
          i,
          grid,
        ]);
      }
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleBytes: 5 * 1024 * 1024,
        sampleReferences: 26,
      });
      expect(core.getHeightGridMemory()).toMatchObject({
        descriptors: 26,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 130 * 1024 * 1024,
      });
      expect(
        api.gm_terrain_replace_set(terrain, recordPointer, storage, 13, 0, 0, 0)
      ).toBe(0);
      expect(
        Array.from(core.doubles(api.gm_terrain_info(terrain), 10))
      ).toEqual(before);
      expect(core.getElevationMemory().sampleReferences).toBe(26);
    } finally {
      job.dispose();
      for (const grid of candidates) api.gm_height_grid_destroy(grid);
      api.gm_height_grid_destroy(base);
      api.gm_terrain_destroy(terrain);
      api.free(storage);
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s shared grid interpretation and preserves the sample reference',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const bytes = new TextEncoder().encode('0,1\n2,3'),
      job = createElevationTxt(core, 2, 2, bytes.length);
    const storage = core.allocate(32);
    try {
      job.write(bytes);
      while (!job.step(8, 2)) {}
      const samples = job.take();
      job.dispose();
      try {
        const pointer = elevationSamplesPointer(core, samples),
          before = core.getElevationMemory();
        for (const [width, height, scheme, location, halo, bounds] of [
          [2, 2, 1, 0, 1, [-180, 90, 180, -90]],
          [1, 4, 1, 1, 0, [-180, 90, 180, -90]],
          [2, 2, 0, 0, 0, [-180, 90, 180, -90]],
          [2, 2, 1, 2, 0, [-180, 90, 180, -90]],
          [2, 2, 1, 0, 0, [0, 1, Number.MIN_VALUE, 0]],
          [2, 2, 1, 0, 0, [180, 1, 181, 0]],
        ] as const) {
          core.doubles(storage, 4).set(bounds);
          expect(
            api.gm_height_grid_from_samples(
              pointer,
              width,
              height,
              scheme,
              location,
              halo,
              storage
            )
          ).toBe(0);
          expect(core.getHeightGridMemory().descriptors).toBe(0);
          expect(core.getElevationMemory()).toEqual(before);
        }
        expect(api.gm_height_grid_clone_shared(0)).toBe(0);
        core.doubles(storage, 4).set([170, 80, 190, -80]);
        const accepted = api.gm_height_grid_from_samples(
          pointer,
          2,
          2,
          0,
          0,
          0,
          storage
        );
        expect(accepted).toBeGreaterThan(0);
        api.gm_height_grid_destroy(accepted);
        expect(core.getElevationMemory()).toEqual(before);
      } finally {
        samples.dispose();
      }
    } finally {
      job.dispose();
      api.free(storage);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reads %s grid ownership after heap growth without counting observation as input work',
  async (variant) => {
    const meter = createMeter(() => 0),
      core = await createCore(variant, meter),
      api = core.api;
    const storage = core.allocate(64);
    let grid = 0,
      growth = 0;
    try {
      core.doubles(storage, 4).set([-180, 90, 180, -90]);
      core.floats(storage + 32, 4).set([-0, NaN, Infinity, 42]);
      new Uint8Array(core.memory.buffer, storage + 48, 4).set([1, 0, 0, 1]);
      grid = api.gm_height_grid_create(
        2,
        2,
        1,
        0,
        0,
        storage,
        storage + 32,
        storage + 48,
        4,
        0
      );
      expect(grid).toBeGreaterThan(0);
      expect(api.gm_height_grid_clone_shared(grid)).toBe(0);
      const before = core.getHeightGridMemory();
      expect(before).toMatchObject({
        descriptors: 1,
        ownedPayloadBytes: 20,
        sharedPayloadReferenceBytes: 0,
      });
      const oldBuffer = core.memory.buffer;
      growth = core.allocate(oldBuffer.byteLength + 65536);
      expect(core.memory.buffer).not.toBe(oldBuffer);
      meter.enabled = true;
      const measured = meter.measureInput(() => core.getHeightGridMemory());
      expect(measured.value).toEqual(before);
      expect(measured.measurement).toMatchObject({ wasmCalls: 0 });
    } finally {
      api.gm_height_grid_destroy(grid);
      api.free(growth);
      api.free(storage);
    }
    expect(core.getHeightGridMemory()).toEqual({
      descriptors: 0,
      descriptorBytes: 0,
      ownedPayloadBytes: 0,
      sharedPayloadReferenceBytes: 0,
    });
  }
);
