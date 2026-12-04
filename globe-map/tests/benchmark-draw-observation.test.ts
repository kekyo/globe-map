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
  'records %s frame work explicitly without changing output or ownership',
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
    const frame = core.api.gm_draw_frame_create();
    try {
      const prepare = () =>
        core.api.gm_draw_frame_prepare(
          frame,
          camera.pointer,
          1,
          -0.3,
          0.5,
          1,
          0,
          0.2,
          0.3
        );
      const initial = observed.drawStatistics();
      expect(observed.measureInput(prepare).measurement).toBeUndefined();
      expect(observed.drawStatistics()).toEqual(initial);
      const values = [...core.floats(core.api.gm_draw_frame_data(frame), 41)];
      const memory = observed.resources().draw;
      expect(memory.frameOwners).toBe(1);
      expect(memory.frameBytes).toBe(168);
      observed.setRecording(true);
      const result = observed.measureInput(prepare);
      expect(result.measurement?.operations.gm_draw_frame_prepare.calls).toBe(
        1
      );
      expect(
        observed.drawStatistics().framePrepares - initial.framePrepares
      ).toBe(1);
      expect(observed.resources().draw).toEqual(memory);
      expect([...core.floats(core.api.gm_draw_frame_data(frame), 41)]).toEqual(
        values
      );
      expect(
        observed.measureInput(() => {
          observed.drawStatistics();
          observed.resources();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      const measured = observed.drawStatistics();
      observed.setRecording(false);
      prepare();
      expect(observed.drawStatistics()).toEqual(measured);
      expect(observed.resources().draw).toEqual(memory);
      expect([...core.floats(core.api.gm_draw_frame_data(frame), 41)]).toEqual(
        values
      );
    } finally {
      core.api.gm_draw_frame_destroy(frame);
      camera.dispose();
      observed.map.release();
    }
    expect(Object.values(observed.resources().draw)).toEqual([0, 0]);
  }
);
