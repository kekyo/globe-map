// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { createCamera } from '../src/camera.ts';
import { createValueStore } from '../src/value-store.ts';

const runtime = vi.hoisted(() => ({
  core: undefined as CoordinateCore | undefined,
}));

// Exercise actual Wasm ownership and recording without browser scheduling.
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
  'observes %s pointer commands without changing camera results or ownership',
  async (wasm) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm, view: { lng: 10, lat: 20, z: 10_000, bearing: 30 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    expect(observed.controlsStatistics).toBeTypeOf('function');
    const clock = core.api.gm_clock_create();
    const values = createValueStore(
      core,
      clock,
      [10, 20, 10_000, 30, 20],
      [
        [-Number.MAX_VALUE, Number.MAX_VALUE],
        [-85.0511287798066, 85.0511287798066],
        [100, 50_000_000],
        [-Number.MAX_VALUE, Number.MAX_VALUE],
        [0, 90],
      ],
      [0, 1, 1, 2, 1],
      [0, 0, 0, 0, 0]
    );
    const camera = createCamera(
      core,
      { lng: 10, lat: 20, z: 10_000, bearing: 30, pitch: 20 },
      800,
      600,
      45
    );
    values.attachCamera(camera.pointer);
    const owner = core.api.gm_controls_create(values.nativeOwner());
    try {
      const command = () => core.api.gm_controls_wheel(owner, 0, 0, 1, 1);
      const initial = observed.controlsStatistics(),
        state = values.current();
      expect(observed.measureInput(command).measurement).toBeUndefined();
      expect(observed.controlsStatistics()).toEqual(initial);
      const memory = observed.resources().controls;
      expect(memory.owners).toBe(1);
      expect(memory.exclusiveBytes).toBeGreaterThanOrEqual(96);
      observed.setRecording(true);
      const measurement = observed.measureInput(command).measurement!;
      expect(measurement.operations.gm_controls_wheel.calls).toBe(1);
      const measured = observed.controlsStatistics();
      expect(measured.wheels - initial.wheels).toBe(1);
      expect(measured.gestures - initial.gestures).toBe(1);
      expect(measured.allocations - initial.allocations).toBe(0);
      expect(values.current()).toEqual(state);
      expect(observed.resources().controls).toEqual(memory);
      expect(
        observed.measureInput(() => {
          observed.controlsStatistics();
          observed.resources();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      observed.setRecording(false);
      command();
      expect(observed.controlsStatistics()).toEqual(measured);
      expect(values.current()).toEqual(state);
    } finally {
      core.api.gm_controls_destroy(owner);
      values.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
      observed.map.release();
    }
    expect(observed.resources().controls).toEqual({
      owners: 0,
      exclusiveBytes: 0,
    });
  }
);
