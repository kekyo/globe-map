// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createMeter, instrumentExports } from '../src/measurement';

it('reports native geometry work independently of export call counts', () => {
  const meter = createMeter(() => 0);
  const sample = {
    pointCount: 0,
    transformedPoints: 0,
    interpolationEvaluations: 0,
    memoryGrowths: 0,
    memoryBytes: 65536,
    geometry: { createdMeshes: 8, reusedMeshes: 12 },
    requests: { selectCalls: 2, selectedLeaves: 14 },
    images: { updates: 3, resolvedRows: 20 },
    packets: { prepareCalls: 5, intersectionTests: 10, uvBuilds: 3 },
    draw: { framePrepares: 5 },
    composition: { clipCalls: 3, shapeComparisons: 7 },
    controls: { moves: 3, gestures: 2 },
    atlas: { commits: 3, premultipliedPixels: 18, descriptorRows: 5 },
    elevation: { decodedSamples: 1000, txtBytes: 4000 },
    elevationModel: { validatedSamples: 1000, comparedSamples: 100 },
    terrainSummary: { builtSamples: 8192, querySamples: 1000, queryBlocks: 2 },
  };
  meter.enabled = true;
  meter.begin(1, sample);
  const frame = meter.end({
    ...sample,
    geometry: { createdMeshes: 10, reusedMeshes: 18 },
    requests: { selectCalls: 3, selectedLeaves: 20 },
    images: { updates: 4, resolvedRows: 27 },
    packets: { prepareCalls: 6, intersectionTests: 14, uvBuilds: 5 },
    draw: { framePrepares: 6 },
    composition: { clipCalls: 7, shapeComparisons: 9 },
    controls: { moves: 8, gestures: 4 },
    atlas: { commits: 3, premultipliedPixels: 18, descriptorRows: 8 },
    elevation: { decodedSamples: 1000, txtBytes: 4000 },
    elevationModel: { validatedSamples: 1004, comparedSamples: 102 },
    terrainSummary: { builtSamples: 8192, querySamples: 5096, queryBlocks: 5 },
  });
  expect(frame).toMatchObject({
    geometry: { createdMeshes: 2, reusedMeshes: 6 },
    requests: { selectCalls: 1, selectedLeaves: 6 },
    images: { updates: 1, resolvedRows: 7 },
    packets: { prepareCalls: 1, intersectionTests: 4, uvBuilds: 2 },
    draw: { framePrepares: 1 },
    composition: { clipCalls: 4, shapeComparisons: 2 },
    controls: { moves: 5, gestures: 2 },
    atlas: { commits: 0, premultipliedPixels: 0, descriptorRows: 3 },
    elevation: { decodedSamples: 0, txtBytes: 0 },
    elevationModel: { validatedSamples: 4, comparedSamples: 2 },
    terrainSummary: { builtSamples: 0, querySamples: 4096, queryBlocks: 3 },
    wasmCalls: 0,
    operations: {},
  });
  meter.begin(2, sample);
  expect(meter.end(sample)?.geometry).toEqual({
    createdMeshes: 0,
    reusedMeshes: 0,
  });
  expect(frame?.geometry).toEqual({ createdMeshes: 2, reusedMeshes: 6 });
  meter.begin(3, sample);
  expect(meter.end(sample)?.packets).toEqual({
    prepareCalls: 0,
    intersectionTests: 0,
    uvBuilds: 0,
  });
  expect(frame?.packets).toEqual({
    prepareCalls: 1,
    intersectionTests: 4,
    uvBuilds: 2,
  });
  meter.begin(4, sample);
  expect(meter.end(sample)?.elevationModel).toEqual({
    validatedSamples: 0,
    comparedSamples: 0,
  });
  meter.begin(5, sample);
  expect(meter.end(sample)?.terrainSummary).toEqual({
    builtSamples: 0,
    querySamples: 0,
    queryBlocks: 0,
  });
  expect(frame?.terrainSummary).toEqual({
    builtSamples: 0,
    querySamples: 4096,
    queryBlocks: 3,
  });
});

it('records frame deltas and ABI times only while explicitly enabled', () => {
  let now = 100;
  let clockReads = 0;
  const meter = createMeter(() => {
    clockReads++;
    return now;
  });
  const raw = {
    add: (a: number, b: number) => {
      now += 3;
      return a + b;
    },
  };
  const api = instrumentExports(raw, meter);
  const initial = {
    pointCount: 20,
    transformedPoints: 30,
    interpolationEvaluations: 40,
    memoryGrowths: 1,
    memoryBytes: 65536,
  };
  meter.begin(10, initial);
  expect(api.add(2, 3)).toBe(5);
  meter.upload('partial', 4);
  expect(meter.end(initial)).toBeUndefined();
  expect(clockReads).toBe(0);
  meter.enabled = true;
  meter.begin(20, initial);
  expect(api.add(3, 4)).toBe(7);
  api.add(4, 5);
  meter.upload('full', 4096);
  meter.upload('partial', 12);
  meter.upload('texture', 64);
  meter.iconWork(3, 1, 2);
  meter.iconDraw();
  meter.iconTransfer('corners', 64);
  meter.iconTransfer('paint', 144);
  meter.iconTransfer('order', 24);
  meter.resource(5);
  meter.imageBytes(3072, 262144);
  now += 2;
  const frame = meter.end({
    ...initial,
    transformedPoints: 32,
    interpolationEvaluations: 48,
    memoryGrowths: 2,
    memoryBytes: 131072,
  });
  expect(frame).toMatchObject({
    cpuMs: 8,
    intervalMs: null,
    pointCount: 20,
    updatedPoints: 2,
    interpolationEvaluations: 8,
    memoryGrowths: 1,
    memoryBytes: 131072,
    wasmCalls: 2,
    wasmMs: 6,
    bufferBytes: 4108,
    textureBytes: 64,
    fullUploads: 1,
    partialUploads: 1,
    operations: { add: { calls: 2, ms: 6 } },
    computedQuads: 3,
    sorts: 1,
    viewRebuilds: 2,
    batches: 1,
    pageSwitches: 1,
    drawCalls: 1,
    copiedVertexBytes: 0,
    cornerBytes: 64,
    paintBytes: 144,
    orderBytes: 24,
    createdGPUResources: 5,
    freedGPUResources: 0,
    imagePixelBytes: 3072,
    imageReservedBytes: 262144,
  });
  meter.begin(36, initial);
  expect(meter.end(initial)).toMatchObject({
    intervalMs: 16,
    wasmCalls: 0,
    bufferBytes: 0,
    fullUploads: 0,
    computedQuads: 0,
    sorts: 0,
    viewRebuilds: 0,
    createdGPUResources: 0,
  });
  expect(frame!.operations.add.calls).toBe(2);
  meter.enabled = false;
  api.add(1, 2);
  meter.enabled = true;
  meter.begin(90, initial);
  expect(meter.end(initial)?.intervalMs).toBeNull();
});

it('preserves Wasm memory and exceptions and excludes observation calls', () => {
  const meter = createMeter(() => 0);
  const memory = new WebAssembly.Memory({ initial: 1 });
  const failure = new Error('native failure');
  const raw = {
    memory,
    fail: () => {
      throw failure;
    },
    gm_points_statistics: () => 24,
  };
  const api = instrumentExports(raw, meter);
  expect(api.memory).toBe(memory);
  expect(api.gm_points_statistics).toBe(raw.gm_points_statistics);
  expect(() => api.fail()).toThrow(failure);
});

it('separates input preparation, encoding and native application from frame work', () => {
  let now = 0;
  let reads = 0;
  const meter = createMeter(() => {
    reads++;
    return now;
  });
  const api = instrumentExports(
    {
      apply: () => {
        now += 5;
        return 7;
      },
    },
    meter
  );
  const action = () => {
    meter.stage('prepare', () => {
      now += 2;
      meter.work('inputPoints', 3);
    });
    meter.stage('encode', () => {
      now += 3;
      meter.work('encodedBytes', 1000);
    });
    return api.apply();
  };
  expect(meter.measureInput(action)).toEqual({
    value: 7,
    measurement: undefined,
  });
  expect(reads).toBe(0);
  meter.enabled = true;
  const input = meter.measureInput(action);
  expect(input).toMatchObject({
    value: 7,
    measurement: {
      cpuMs: 10,
      wasmCalls: 1,
      wasmMs: 5,
      operations: { apply: { calls: 1, ms: 5 } },
      stages: { prepare: { calls: 1, ms: 2 }, encode: { calls: 1, ms: 3 } },
      work: { inputPoints: 3, encodedBytes: 1000 },
    },
  });
  const sample = {
    pointCount: 3,
    transformedPoints: 0,
    interpolationEvaluations: 0,
    memoryGrowths: 0,
    memoryBytes: 65536,
  };
  meter.begin(16, sample);
  expect(meter.end(sample)).toMatchObject({
    wasmCalls: 0,
    wasmMs: 0,
    operations: {},
    stages: {},
    work: {},
  });
  const failure = new Error('invalid input');
  expect(() =>
    meter.measureInput(() => {
      api.apply();
      throw failure;
    })
  ).toThrow(failure);
  expect(meter.measureInput(() => 1).measurement).toMatchObject({
    cpuMs: 0,
    wasmCalls: 0,
    stages: {},
    work: {},
  });
  // Previously returned records are immutable snapshots, not the next scope's counters.
  expect(input.measurement?.operations.apply.calls).toBe(1);
});
