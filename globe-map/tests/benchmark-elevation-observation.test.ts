// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { createElevationTxt } from '../src/elevation-decoding.ts';
import {
  createElevationModel,
  createElevationModelComparison,
  createElevationGridNormalize,
  type ElevationModel,
  type ElevationModelComparison,
} from '../src/elevation-processing.ts';
import type { ElevationSamples } from '../src/elevation-decoding.ts';

const runtime = vi.hoisted(() => ({
  core: undefined as CoordinateCore | undefined,
}));

// Observe real Wasm ownership and counters without requiring browser setup.
vi.mock('../src/globe.ts', () => ({
  createGlobeView: (
    _canvas: unknown,
    _options: unknown,
    _hooks: unknown,
    core: CoordinateCore,
    _state: unknown,
    data: GlobeData,
    release: () => void
  ) => {
    runtime.core = core;
    return { core, map: { data, ...releaseMethods(release) } };
  },
}));

it.each(['scalar', 'simd'] as const)(
  'observes %s elevation input independently of frame work and shared payload references',
  async (wasm) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm, view: { lng: 0, lat: 0, z: 10_000, bearing: 0 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    expect(observed.elevationStatistics).toBeTypeOf('function');
    const bytes = new TextEncoder().encode('-0,e,1.23');
    const decode = () => {
      const job = core.api.gm_elevation_txt_create(3, 1, bytes.length);
      try {
        new Uint8Array(
          core.memory.buffer,
          core.api.gm_elevation_txt_input(job),
          bytes.length
        ).set(bytes);
        expect(core.api.gm_elevation_txt_step(job, 100, 3)).toBe(1);
        return core.api.gm_elevation_txt_take(job);
      } finally {
        core.api.gm_elevation_txt_destroy(job);
      }
    };
    const initial = observed.elevationStatistics();
    const off = observed.measureInput(decode);
    expect(off.measurement).toBeUndefined();
    expect(observed.elevationStatistics()).toEqual(initial);
    const offValues = core
      .floats(core.api.gm_elevation_samples_values(off.value), 3)
      .slice();
    const offMask = new Uint8Array(
      core.memory.buffer,
      core.api.gm_elevation_samples_mask(off.value),
      3
    ).slice();
    core.api.gm_elevation_samples_release(off.value);
    observed.setRecording(true);
    const on = observed.measureInput(decode);
    try {
      expect(on.measurement!.operations).toMatchObject({
        gm_elevation_txt_create: { calls: 1 },
        gm_elevation_txt_step: { calls: 1 },
      });
      expect(
        core.floats(core.api.gm_elevation_samples_values(on.value), 3)
      ).toEqual(offValues);
      expect(
        new Uint8Array(
          core.memory.buffer,
          core.api.gm_elevation_samples_mask(on.value),
          3
        )
      ).toEqual(offMask);
      const work = observed.elevationStatistics();
      expect(work).toMatchObject({
        acceptedInputBytes: bytes.length,
        utf8Bytes: bytes.length,
        txtBytes: bytes.length,
        decodedSamples: 3,
        completedGrids: 1,
        allocations: 5,
      });
      const owned = observed.resources().elevation;
      expect(owned).toMatchObject({
        decoders: 0,
        sampleBlocks: 1,
        sampleReferences: 1,
        inputBytes: 0,
        sampleBytes: 15,
      });
      expect(owned.currentBytes).toBe(owned.metadataBytes + 15);
      expect(owned.peakBytes).toBeGreaterThan(owned.currentBytes);
      expect(core.api.gm_elevation_samples_retain(on.value)).toBe(1);
      expect(observed.resources().elevation).toEqual({
        ...owned,
        sampleReferences: 2,
      });
      core.api.gm_elevation_samples_release(on.value);
      expect(
        observed.measureInput(() => {
          observed.elevationStatistics();
          observed.resources();
          observed.resetElevationPeaks();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, work: {}, operations: {} });
      expect(observed.resources().elevation.peakBytes).toBe(owned.currentBytes);
      const before = observed.elevationStatistics();
      observed.setRecording(false);
      const other = decode();
      core.api.gm_elevation_samples_release(other);
      expect(observed.elevationStatistics()).toEqual(before);
      expect(observed.resources().elevation.currentBytes).toBe(
        owned.currentBytes
      );
    } finally {
      core.api.gm_elevation_samples_release(on.value);
      observed.map.release();
    }
    expect(observed.resources().elevation).toMatchObject({
      decoders: 0,
      sampleBlocks: 0,
      sampleReferences: 0,
      inputBytes: 0,
      sampleBytes: 0,
      metadataBytes: 0,
      currentBytes: 0,
    });
    observed.resetElevationPeaks();
    expect(observed.resources().elevation.peakBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'observes %s correction work and disjoint ownership without changing grid normalization',
  async (wasm) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm, view: { lng: 0, lat: 0, z: 10000, bearing: 0 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    const geometry = {
      width: 2,
      height: 2,
      halo: 0 as const,
      tilingScheme: 'equirectangular' as const,
      sampleLocation: 'nodes' as const,
      bounds: { west: -1, north: 1, east: 1, south: -1 },
    };
    const bytes = new TextEncoder().encode('-0,1\n2,e');
    const pipeline = () => {
      const models: ElevationModel[] = [];
      let comparison: ElevationModelComparison | undefined,
        output: ElevationSamples | undefined;
      const dispose = () => {
        comparison?.release();
        output?.dispose();
        for (const model of models) model.dispose();
      };
      try {
        for (let index = 0; index < 2; index++) {
          const builder = createElevationModel(core, geometry);
          try {
            builder.write(
              new Float32Array([5, 5, 5, 5]),
              new Uint8Array([1, 1, 1, 1])
            );
            expect(builder.step(2)).toBe(false);
            expect(builder.step(2)).toBe(true);
            models.push(builder.take());
          } finally {
            builder.dispose();
          }
        }
        comparison = createElevationModelComparison(core, models[0], models[1]);
        expect(comparison.step(4)).toBe(true);
        expect(comparison.info().status).toBe(1);
        const txt = createElevationTxt(core, 2, 2, bytes.length);
        try {
          txt.write(bytes);
          expect(txt.step(65536, 16384)).toBe(true);
          const raw = txt.take();
          try {
            const normalized = createElevationGridNormalize(
              core,
              raw,
              geometry,
              -10,
              100,
              models[0]
            );
            try {
              while (!normalized.step(3)) {}
              output = normalized.take();
            } finally {
              normalized.dispose();
            }
          } finally {
            raw.dispose();
          }
        } finally {
          txt.dispose();
        }
        return { model: models[0], result: output!, dispose };
      } catch (error) {
        dispose();
        throw error;
      }
    };
    const initial = core.getElevationModelStatistics();
    const off = observed.measureInput(pipeline);
    let on: ReturnType<typeof pipeline> | undefined;
    try {
      expect(off.measurement).toBeUndefined();
      expect(core.getElevationModelStatistics()).toEqual(initial);
      expect(core.getElevationModelMemory()).toMatchObject({
        models: 2,
        modelReferences: 4,
        comparisons: 1,
        payloadBytes: 40,
        peakBytes: 0,
      });
      const expected = off.value.result.read();
      off.value.dispose();
      observed.setRecording(true);
      const measured = observed.measureInput(pipeline);
      on = measured.value;
      expect(core.getElevationModelStatistics()).toMatchObject({
        validatedSamples: 8,
        comparedSamples: 4,
        completedModels: 2,
      });
      expect(observed.elevationModelStatistics()).toEqual(
        core.getElevationModelStatistics()
      );
      expect(measured.measurement!.work).toMatchObject({
        elevationInputBytes: bytes.length,
        elevationModelInputBytes: 40,
      });
      expect(measured.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(measured.measurement!.work.elevationModelReadBytes ?? 0).toBe(0);
      expect(on.result.read()).toEqual(expected);
      expect(expected).toEqual({
        values: new Float32Array([5, 6, 7, 0]),
        validity: new Uint8Array([1, 1, 1, 0]),
      });
      const owned = observed.resources().elevationModel;
      expect(owned).toMatchObject({
        models: 2,
        modelReferences: 4,
        comparisons: 1,
        payloadBytes: 40,
      });
      expect(owned.currentBytes).toBe(owned.ownerBytes + owned.payloadBytes);
      const lease = on.model.retain();
      try {
        expect(observed.resources().elevationModel).toEqual({
          ...owned,
          modelReferences: 5,
        });
      } finally {
        lease.dispose();
      }
      const transient = createElevationModel(core, geometry);
      transient.dispose();
      const peak = observed.resources().elevationModel.peakBytes;
      expect(peak).toBeGreaterThan(owned.currentBytes);
      observed.setRecording(true);
      expect(observed.resources().elevationModel.peakBytes).toBe(peak);
      observed.resetElevationPeaks();
      expect(observed.resources().elevationModel.peakBytes).toBe(peak);
      const samplePeak = observed.resources().elevation.peakBytes;
      const beforeQuery = observed.elevationModelStatistics();
      expect(
        observed.measureInput(() => {
          observed.elevationModelStatistics();
          observed.resources();
          observed.resetElevationModelPeaks();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      expect(observed.elevationModelStatistics()).toEqual(beforeQuery);
      expect(observed.resources().elevationModel.peakBytes).toBe(
        owned.currentBytes
      );
      expect(observed.resources().elevation.peakBytes).toBe(samplePeak);
      observed.setRecording(false);
      const disabled = observed.measureInput(pipeline);
      try {
        expect(disabled.measurement).toBeUndefined();
        expect(disabled.value.result.read()).toEqual(expected);
        expect(observed.resources().elevationModel.models).toBe(4);
        expect(observed.resources().elevationModel.peakBytes).toBe(
          owned.currentBytes
        );
      } finally {
        disabled.value.dispose();
      }
      expect(observed.elevationModelStatistics()).toEqual(beforeQuery);
      expect(observed.resources().elevationModel.currentBytes).toBe(
        owned.currentBytes
      );
      observed.setRecording(true);
      expect(observed.resources().elevationModel.peakBytes).toBe(
        owned.currentBytes
      );
    } finally {
      off.value.dispose();
      on?.dispose();
      observed.map.release();
    }
    expect(observed.resources().elevationModel).toMatchObject({
      models: 0,
      modelReferences: 0,
      comparisons: 0,
      payloadBytes: 0,
      ownerBytes: 0,
      currentBytes: 0,
    });
    expect(observed.resources().elevation.currentBytes).toBe(0);
    observed.resetElevationModelPeaks();
    expect(observed.resources().elevationModel.peakBytes).toBe(0);
  }
);
