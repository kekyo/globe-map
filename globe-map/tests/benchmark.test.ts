// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createRecording, createWorkload } from '../src/benchmark-workload';
import { createMeter } from '../src/measurement';

it.each(['scalar', 'simd'] as const)(
  'replays uploaded trajectories inside %s with stable IDs',
  async (variant) => {
    const core = await createCore(variant);
    const store = createPointStore(core);
    store.add([
      { id: 'moving', lng: 179.99, lat: 0, z: 20 },
      { id: 'still', lng: 10, lat: 10, z: 0 },
    ]);
    const motion = store.createMotion(
      [{ id: 'moving', lng: 180.03, lat: 0.04, z: 60 }],
      4
    );
    const batches = store.statistics().batches;
    motion.step(1);
    expect(store.get('moving')?.lng).toBeCloseTo(180.01, 12);
    expect(store.get('moving')?.lat).toBeCloseTo(0.02, 12);
    expect(store.get('moving')?.z).toBe(40);
    motion.step(2);
    expect(store.get('moving')).toEqual({
      id: 'moving',
      lng: 180.03,
      lat: 0.04,
      z: 60,
    });
    motion.step(4);
    expect(store.get('moving')).toEqual({
      id: 'moving',
      lng: 179.99,
      lat: 0,
      z: 20,
    });
    expect(store.get('still')).toEqual({ id: 'still', lng: 10, lat: 10, z: 0 });
    expect(store.statistics().batches - batches).toBe(3);
    expect(store.size()).toBe(2);
    expect(() => motion.step(-1)).toThrow(RangeError);
    expect(() =>
      store.createMotion([{ id: 'unknown', lng: 0, lat: 0, z: 0 }], 4)
    ).toThrow(RangeError);
    motion.dispose();
    motion.dispose();
    expect(() => motion.step(1)).toThrow();
    const empty = store.createMotion([], 4);
    empty.step(1);
    expect(store.statistics().batches - batches).toBe(3);
    store.dispose();
    expect(() => empty.step(2)).toThrow();
    empty.dispose();
  }
);

it('generates the same input from a seed and only moves the requested subset', () => {
  const a = createWorkload(8, 3, 42);
  expect(a).toEqual(createWorkload(8, 3, 42));
  expect(a.points).toEqual(createWorkload(8, 0, 42).points);
  expect(a.points).not.toEqual(createWorkload(8, 3, 43).points);
  expect(a.targets.map((point) => point.id)).toEqual([0, 1, 2]);
  expect(createWorkload(0, 0, 42)).toEqual({ points: [], targets: [] });
  for (const values of [
    [2, 3, 42],
    [-1, 0, 42],
    [2, 1, 0],
    [100001, 0, 42],
  ])
    expect(() => createWorkload(values[0], values[1], values[2])).toThrow(
      RangeError
    );
});

it('waits for manual start, excludes warmup, and retains invalid partial runs', () => {
  // Synthetic clock only: this test never measures real execution time.
  const meter = createMeter(() => 0);
  meter.enabled = true;
  const native = {
    pointCount: 2,
    transformedPoints: 0,
    interpolationEvaluations: 0,
    memoryGrowths: 0,
    memoryBytes: 65536,
  };
  const recording = createRecording(2, 3);
  expect(recording.state()).toBe('ready');
  expect(recording.result()).toBeUndefined();
  recording.start();
  for (let frame = 0; frame < 5; frame++) {
    expect(recording.frame()).toBe(frame + 1);
    meter.begin(frame * 16, native);
    recording.push(meter.end(native)!);
  }
  expect(recording.state()).toBe('completed');
  expect(recording.result()).toMatchObject({
    valid: true,
    reason: null,
    frames: [{ timestamp: 32 }, { timestamp: 48 }, { timestamp: 64 }],
  });
  expect(() => recording.start()).toThrow();
  const interrupted = createRecording(0, 3);
  interrupted.start();
  meter.begin(0, native);
  interrupted.push(meter.end(native)!);
  interrupted.cancel('Context lost');
  expect(interrupted.result()).toMatchObject({
    valid: false,
    reason: 'Context lost',
  });
  expect(interrupted.result()!.frames).toHaveLength(1);
  expect(() => createRecording(1, 0)).toThrow(RangeError);
});
