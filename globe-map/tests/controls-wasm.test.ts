// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createValueStore } from '../src/value-store.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps native %s drag geometry across heap growth and rejected moves',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_controls_create).toBeTypeOf('function');
    const clock = api.gm_clock_create();
    const values = createValueStore(
      core,
      clock,
      [899.7, 35.7, 1_000_000, 37, 20],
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
      { lng: 899.7, lat: 35.7, z: 1_000_000, bearing: 37, pitch: 20 },
      800,
      600,
      45
    );
    values.attachCamera(camera.pointer);
    const owner = api.gm_controls_create(values.nativeOwner());
    expect(owner).toBeGreaterThan(0);
    try {
      const origin = { x: 450, y: 350 },
        anchor = camera.unproject(origin)!;
      expect(anchor).not.toBeNull();
      core
        .doubles(api.gm_controls_input(owner), 12)
        .set([
          25 + 450 * 1.5,
          75 + 350 * 1.5,
          25,
          75,
          1200,
          900,
          800,
          600,
          0,
          0,
          800,
          600,
        ]);
      expect(api.gm_controls_begin(owner, 1)).toBe(0);
      core.memory.grow(1);
      const input = core.doubles(api.gm_controls_input(owner), 12);
      input[0] = 25 + 600 * 1.5;
      input[1] = 75 + 310 * 1.5;
      expect(api.gm_controls_move(owner, 10)).toBe(1);
      expect(values.current()[4]).toBe(30);
      const projected = camera.project(anchor)!;
      expect(projected.x).toBeCloseTo(origin.x, 5);
      expect(projected.y).toBeCloseTo(310, 5);
      const before = values.current();
      input[1] = 75 + 300 * 1.5;
      expect(api.gm_controls_move(owner, 9)).toBe(-1);
      expect(values.current()).toEqual(before);
      input[4] = 0;
      expect(api.gm_controls_move(owner, 20)).toBe(-1);
      expect(values.current()).toEqual(before);
      input[4] = 1200;
      expect(api.gm_controls_move(owner, 20)).toBe(1);
      expect(values.current()[4]).toBe(32.5);
      expect(camera.project(anchor)!.y).toBeCloseTo(300, 5);
      api.gm_controls_cancel(owner);
      input[1] = 100;
      expect(api.gm_controls_move(owner, 30)).toBe(0);
      expect(values.current()[4]).toBe(32.5);
    } finally {
      api.gm_controls_destroy(owner);
      values.dispose();
      camera.dispose();
      api.gm_clock_destroy(clock);
    }
    expect([...core.doubles(api.gm_controls_memory(), 2)]).toEqual([0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s altitude wheel independent of coordinates and observation',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_controls_create).toBeTypeOf('function');
    const clock = api.gm_clock_create();
    const values = createValueStore(
      core,
      clock,
      [10, 20, 10_000, 37, 20],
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
      { lng: 10, lat: 20, z: 10_000, bearing: 37, pitch: 20 },
      800,
      600,
      45
    );
    values.attachCamera(camera.pointer);
    api.gm_controls_observe(1);
    const owner = api.gm_controls_create(values.nativeOwner());
    expect(owner).toBeGreaterThan(0);
    try {
      const input = core.doubles(api.gm_controls_input(owner), 12);
      input.fill(NaN);
      input[11] = 600;
      for (const mode of [0, 1, 2]) {
        const before = values.current();
        expect(api.gm_controls_wheel(owner, 1, mode, 1, mode + 1)).toBe(1);
        const after = values.current(),
          pixels = mode === 1 ? 16 : mode === 2 ? 600 : 1;
        expect(after[2]).toBeCloseTo(before[2] * Math.exp(pixels * 0.0015), 8);
        expect([after[0], after[1], after[3], after[4]]).toEqual([
          before[0],
          before[1],
          before[3],
          before[4],
        ]);
      }
      const measured = [...core.doubles(api.gm_controls_observe(0), 6)];
      expect(measured).toEqual([0, 0, 3, 0, 3, 1]);
      const before = values.current();
      expect(api.gm_controls_wheel(owner, -1, 0, 1, 4)).toBe(1);
      expect(values.current()[2]).toBeCloseTo(before[2] * Math.exp(-0.0015), 8);
      expect([...core.doubles(api.gm_controls_observe(0), 6)]).toEqual(
        measured
      );
      const memory = [...core.doubles(api.gm_controls_memory(), 2)];
      expect(memory[0]).toBe(1);
      expect(memory[1]).toBeGreaterThanOrEqual(96);
    } finally {
      api.gm_controls_destroy(owner);
      values.dispose();
      camera.dispose();
      api.gm_clock_destroy(clock);
    }
    expect([...core.doubles(api.gm_controls_memory(), 2)]).toEqual([0, 0]);
  }
);
