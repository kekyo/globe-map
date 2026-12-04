// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
  heightSamplesPointer,
} from '../src/height-grid-factory.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps %s factory inputs separate from attached map lifetimes on one heap',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, 'auto', undefined);
    expect(factory.variant).toBe(wasm);
    expect(map.core.variant).toBe(wasm);
    const first = factory.createTxt(2, 1, 4);
    first.write(new TextEncoder().encode('42,e'));
    expect(first.step(8, 2)).toBe(true);
    const original = first.take();
    first.release();
    const mapJob = map.factory.createTxt(1, 1, 2);
    mapJob.write(new TextEncoder().encode('-0'));
    expect(mapJob.step(4, 1)).toBe(true);
    const local = mapJob.take();
    const pointer = heightSamplesPointer(map.core, local);
    const kept = local.retain();
    expect(heightSamplesPointer(map.core, kept)).toBe(pointer);
    expect(map.core.getElevationMemory()).toMatchObject({
      sampleBlocks: 2,
      sampleReferences: 3,
      sampleBytes: 15,
    });
    factory.release();
    expect(() => original.read()).toThrow(/disposed/);
    expect(() => factory.createTxt(1, 1, 1)).toThrow(/disposed|closed/);
    expect(() => attachHeightGridFactory(factory, wasm, undefined)).toThrow(
      /disposed|closed/
    );
    expect(() => map.factory.createTxt(1, 1, 1)).toThrow(/disposed|closed/);
    expect(kept.read()).toEqual({
      values: new Float32Array([-0]),
      validity: new Uint8Array([1]),
    });
    expect(mapJob.info().taken).toBe(true);
    expect(map.core.getElevationMemory()).toMatchObject({
      sampleBlocks: 1,
      sampleReferences: 2,
    });
    map.dispose();
    map.dispose();
    factory.release();
    expect(() => kept.info()).toThrow(/disposed/);
    expect(() => heightSamplesPointer(map.core, local)).toThrow(/disposed/);
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves external %s samples across detach/re-attach and rejects fake or foreign inputs',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const first = attachHeightGridFactory(factory, undefined, undefined);
    const job = factory.createTxt(1, 1, 2);
    job.write(new TextEncoder().encode('42'));
    job.step(4, 1);
    const samples = job.take();
    job.release();
    const pointer = heightSamplesPointer(first.core, samples);
    first.dispose();
    expect(samples.read().values[0]).toBe(42);
    const second = attachHeightGridFactory(factory, wasm, undefined);
    expect(second.core.memory).toBe(first.core.memory);
    expect(heightSamplesPointer(second.core, samples)).toBe(pointer);
    expect(() => heightSamplesPointer(second.core, { ...samples })).toThrow();
    expect(() =>
      attachHeightGridFactory(
        { ...factory } as HeightGridFactory,
        wasm,
        undefined
      )
    ).toThrow();
    expect(() =>
      attachHeightGridFactory(
        factory,
        wasm === 'scalar' ? 'simd' : 'scalar',
        undefined
      )
    ).toThrow(RangeError);
    const other = await createHeightGridFactory({ wasm });
    const foreign = attachHeightGridFactory(other, wasm, undefined);
    try {
      expect(() => heightSamplesPointer(foreign.core, samples)).toThrow(/heap/);
    } finally {
      foreign.dispose();
      other.release();
    }
    second.dispose();
    factory.release();
    expect(first.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'records %s input with the attached map meter after a factory was created without observation',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const map = attachHeightGridFactory(factory, wasm, meter);
    map.core.setElevationObservation(true);
    const other = attachHeightGridFactory(factory, wasm, undefined);
    const input = meter.measureInput(() => {
      const job = map.factory.createTxt(1, 1, 2);
      try {
        job.write(new TextEncoder().encode('42'));
        expect(job.step(4, 1)).toBe(true);
        return job.take();
      } finally {
        job.release();
      }
    });
    expect(input.measurement).toMatchObject({
      work: { elevationInputBytes: 2 },
      operations: {
        gm_elevation_txt_create: { calls: 1 },
        gm_elevation_txt_step: { calls: 1 },
        gm_elevation_txt_take: { calls: 1 },
      },
    });
    expect(other.core.getElevationStatistics()).toMatchObject({
      completedGrids: 1,
      decodedSamples: 1,
    });
    expect(
      meter.measureInput(() => input.value.read()).measurement!.work
    ).toEqual({ elevationReadBytes: 5 });
    other.dispose();
    map.dispose();
    factory.release();
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it('releases native TXT samples when their factory closes and creates an independent heap', async () => {
  const first = await createHeightGridFactory({ wasm: 'scalar' });
  const scope = attachHeightGridFactory(first, undefined, undefined);
  const job = first.createTxt(1, 1, 2);
  job.write(new TextEncoder().encode('42'));
  expect(job.step(4, 1)).toBe(true);
  const samples = job.take();
  job.release();
  expect(samples.read().values[0]).toBe(42);
  scope.dispose();
  expect(scope.core.getElevationMemory().currentBytes).toBeGreaterThan(0);
  first.release();
  expect(() => samples.read()).toThrow(/disposed/);
  expect(scope.core.getElevationMemory().currentBytes).toBe(0);
  const next = await createHeightGridFactory({ wasm: 'scalar' });
  const other = attachHeightGridFactory(next, undefined, undefined);
  expect(other.core.memory).not.toBe(scope.core.memory);
  other.dispose();
  next.release();
  expect(other.core.getElevationMemory().currentBytes).toBe(0);
});
