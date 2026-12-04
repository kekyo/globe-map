// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { createCamera } from './camera-fixture.ts';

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
  'records %s composition work explicitly without changing clip or ownership',
  async (variant) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm: variant, view: { lng: 23, lat: -47, z: 9000, bearing: 42 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    const camera = createCamera(
      core,
      { lng: 23, lat: -47, z: 9000, bearing: 42, pitch: 27 },
      800,
      600,
      45
    );
    const frame = core.api.gm_composition_create();
    try {
      const prepare = () =>
        core.api.gm_composition_clip(frame, camera.pointer, 0);
      const initial = observed.compositionStatistics();
      expect(observed.measureInput(prepare).measurement).toBeUndefined();
      expect(observed.compositionStatistics()).toEqual(initial);
      const values = [camera.near, camera.far];
      const memory = observed.resources().composition;
      expect(memory.owners).toBe(1);
      expect(memory.exclusiveBytes).toBeGreaterThan(40);
      expect(memory.sources).toBe(0);
      expect(memory.layers).toBe(0);
      observed.setRecording(true);
      const result = observed.measureInput(prepare);
      expect(result.measurement?.operations.gm_composition_clip.calls).toBe(1);
      expect(
        observed.compositionStatistics().clipCalls - initial.clipCalls
      ).toBe(1);
      expect(observed.resources().composition).toEqual(memory);
      expect([camera.near, camera.far]).toEqual(values);
      expect(
        observed.measureInput(() => {
          observed.compositionStatistics();
          observed.resources();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      const measured = observed.compositionStatistics();
      observed.setRecording(false);
      prepare();
      expect(observed.compositionStatistics()).toEqual(measured);
      expect(observed.resources().composition).toEqual(memory);
      expect([camera.near, camera.far]).toEqual(values);
    } finally {
      core.api.gm_composition_destroy(frame);
      camera.dispose();
      observed.map.release();
    }
    expect(Object.values(observed.resources().composition)).toEqual([
      0, 0, 0, 0,
    ]);
  }
);
