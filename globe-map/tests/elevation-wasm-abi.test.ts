// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { decodeLegacyElevationTxt } from './elevation-txt-legacy-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  'decodes %s TXT through owned native bytes and transfers immutable samples without a copy',
  async (variant) => {
    const core = await createCore(variant);
    const bytes = new TextEncoder().encode('\ufeff-0,e,+.5\r\n1.23,-2,0');
    const decoder = core.api.gm_elevation_txt_create(3, 2, bytes.length);
    expect(decoder).toBeGreaterThan(0);
    core.setElevationObservation(true);
    let samples = 0;
    try {
      new Uint8Array(
        core.memory.buffer,
        core.api.gm_elevation_txt_input(decoder),
        bytes.length
      ).set(bytes);
      let status = 0;
      while (status === 0) {
        const before = Array.from(
          core.doubles(core.api.gm_elevation_txt_info(decoder), 8)
        );
        status = core.api.gm_elevation_txt_step(decoder, 1, 1);
        const after = core.doubles(core.api.gm_elevation_txt_info(decoder), 8);
        expect(after[3] + after[4] - before[3] - before[4]).toBeLessThanOrEqual(
          1
        );
        expect(after[5] - before[5]).toBeLessThanOrEqual(1);
      }
      expect(status).toBe(1);
      samples = core.api.gm_elevation_txt_take(decoder);
      expect(samples).toBeGreaterThan(0);
      expect(core.api.gm_elevation_txt_take(decoder)).toBe(0);
      expect(
        core.doubles(core.api.gm_elevation_samples_info(samples), 8)
      ).toEqual(new Float64Array([3, 2, 6, 5, -2, Math.fround(1.23), 30, 1]));
      expect(
        core.floats(core.api.gm_elevation_samples_values(samples), 6)
      ).toEqual(new Float32Array([-0, 0, 0.5, 1.23, -2, 0]));
      expect(
        new Uint8Array(
          core.memory.buffer,
          core.api.gm_elevation_samples_mask(samples),
          6
        )
      ).toEqual(new Uint8Array([1, 0, 1, 1, 1, 1]));
      const values = core.api.gm_elevation_samples_values(samples);
      expect(core.api.gm_elevation_samples_retain(samples)).toBe(1);
      expect(core.api.gm_elevation_samples_values(samples)).toBe(values);
      core.api.gm_elevation_samples_release(samples);
      expect(core.getElevationMemory()).toMatchObject({
        decoders: 1,
        sampleBlocks: 1,
        sampleReferences: 1,
        inputBytes: bytes.length + 1,
        sampleBytes: 30,
      });
      expect(core.getElevationStatistics()).toMatchObject({
        acceptedInputBytes: bytes.length,
        utf8Bytes: bytes.length,
        txtBytes: bytes.length,
        decodedSamples: 6,
        completedGrids: 1,
        retains: 1,
        releases: 1,
      });
    } finally {
      core.api.gm_elevation_txt_destroy(decoder);
      if (samples) core.api.gm_elevation_samples_release(samples);
    }
    expect(core.getElevationMemory()).toMatchObject({
      decoders: 0,
      sampleBlocks: 0,
      sampleReferences: 0,
      inputBytes: 0,
      sampleBytes: 0,
      metadataBytes: 0,
      currentBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s elevation counters outside operation timing and reacquires them after heap growth',
  async (variant) => {
    const meter = createMeter(() => 0);
    const core = await createCore(variant, meter);
    expect(core.getElevationStatistics()).toEqual({
      acceptedInputBytes: 0,
      utf8Bytes: 0,
      txtBytes: 0,
      decodedSamples: 0,
      completedGrids: 0,
      allocations: 0,
      retains: 0,
      releases: 0,
      pngContainerBytes: 0,
      pngCrcBytes: 0,
      pngFilterBytes: 0,
    });
    meter.enabled = true;
    core.setElevationObservation(true);
    const decoder = core.api.gm_elevation_txt_create(1, 1, 1);
    try {
      new Uint8Array(
        core.memory.buffer,
        core.api.gm_elevation_txt_input(decoder),
        1
      ).set([48]);
      const step = meter.measureInput(() =>
        core.api.gm_elevation_txt_step(decoder, 65536, 16384)
      );
      expect(step.value).toBe(1);
      expect(step.measurement).toMatchObject({
        wasmCalls: 1,
        operations: { gm_elevation_txt_step: { calls: 1 } },
      });
      const counters = core.getElevationStatistics();
      const current = core.getElevationMemory();
      expect(current.currentBytes).toBe(
        current.inputBytes + current.sampleBytes + current.metadataBytes
      );
      const oldBuffer = core.memory.buffer;
      const allocation = core.allocate(oldBuffer.byteLength + 65536);
      try {
        expect(core.memory.buffer).not.toBe(oldBuffer);
        expect(core.getElevationStatistics()).toEqual(counters);
        expect(core.getElevationMemory()).toEqual(current);
        expect(
          meter.measureInput(() => {
            core.getElevationStatistics();
            core.getElevationMemory();
            core.resetElevationPeaks();
          }).measurement
        ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
        expect(core.getElevationMemory().peakBytes).toBe(current.currentBytes);
        core.setElevationObservation(false);
        core.api.gm_elevation_txt_step(decoder, 1, 1);
        expect(core.getElevationStatistics()).toEqual(counters);
      } finally {
        core.api.free(allocation);
      }
    } finally {
      core.api.gm_elevation_txt_destroy(decoder);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'matches %s decimal conversion with the existing TXT decoder at Float32 and drawing boundaries',
  async (variant) => {
    const core = await createCore(variant);
    const tokens: string[] = [];
    for (const base of [
      -6378137, -6378136.5, -1000000, -131072, 0, 32768, 65536, 131072, 1000000,
      16777216,
    ])
      for (const offset of [-0.02, -0.01, 0, 0.01, 0.02])
        tokens.push((base + offset).toFixed(2));
    for (const exponent of [25, 53, 64, 96, 126, 127])
      for (const offset of [-100n, -1n, 0n, 1n, 100n])
        tokens.push(String((1n << BigInt(exponent)) + offset));
    tokens.push(
      '-0',
      '\ufeff-0.00',
      '\ufeffe\r\n',
      '\ufeff\ufeff0',
      'e',
      '+.5',
      '1.',
      '1e3',
      '0\n\n',
      '0\0',
      'é',
      '😀'
    );
    for (const token of tokens) {
      const bytes = new TextEncoder().encode(token);
      let expected:
        Awaited<ReturnType<typeof decodeLegacyElevationTxt>> | undefined;
      try {
        expected = await decodeLegacyElevationTxt(bytes, 1, 1, undefined);
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
      }
      const decoder = core.api.gm_elevation_txt_create(1, 1, bytes.length);
      let samples = 0;
      try {
        new Uint8Array(
          core.memory.buffer,
          core.api.gm_elevation_txt_input(decoder),
          bytes.length
        ).set(bytes);
        let result = 0;
        while (result === 0)
          result = core.api.gm_elevation_txt_step(decoder, 3, 1);
        expect(result, token).toBe(expected ? 1 : -1);
        if (expected) {
          samples = core.api.gm_elevation_txt_take(decoder);
          expect(
            core.integers(core.api.gm_elevation_samples_values(samples), 1),
            token
          ).toEqual(new Uint32Array(expected.values.buffer));
          expect(
            new Uint8Array(
              core.memory.buffer,
              core.api.gm_elevation_samples_mask(samples),
              1
            ),
            token
          ).toEqual(expected.validity);
        }
      } finally {
        core.api.gm_elevation_txt_destroy(decoder);
        if (samples) core.api.gm_elevation_samples_release(samples);
      }
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
