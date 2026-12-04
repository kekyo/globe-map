// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createValueStore } from '../src/value-store.ts';
import { createCamera } from '../src/camera.ts';
import { createPointerInput } from '../src/pointer-input.ts';

it.each(['scalar', 'simd'] as const)(
  'owns %s pointer input independently and retries rejected native commands',
  async (variant) => {
    const core = { ...(await createCore(variant)) },
      clock = core.api.gm_clock_create();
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
    const raw = core.api;
    core.api = { ...raw, gm_controls_create: () => 0 };
    expect(() => createPointerInput(core, values.nativeOwner())).toThrow();
    core.api = raw;
    const input = createPointerInput(core, values.nativeOwner());
    const box = {
      width: 800,
      height: 600,
      outerWidth: 824,
      outerHeight: 620,
      left: 12,
      top: 10,
    };
    const rect = { left: 25, top: 75, width: 1236, height: 930 };
    try {
      input.write(25 + 412 * 1.5, 75 + 310 * 1.5, box, rect);
      input.begin(1);
      core.memory.grow(1);
      input.write(25 + 512 * 1.5, 75 + 270 * 1.5, box, rect);
      core.api = { ...raw, gm_controls_move: () => -1 };
      expect(() => input.move(10)).toThrow(RangeError);
      expect(values.current()[4]).toBe(20);
      core.api = raw;
      expect(input.move(10)).toBe(true);
      expect(values.current()[4]).toBe(30);
      expect(input.move(11)).toBe(false);
      input.cancel();
      expect(input.move(12)).toBe(false);
      const before = values.current();
      expect(input.wheel(1, 2, true, 600, 13)).toBe(true);
      expect(values.current()[2]).toBeCloseTo(before[2] * Math.exp(0.9), 8);
      const destroyed = vi.fn(raw.gm_controls_destroy);
      core.api = { ...raw, gm_controls_destroy: destroyed };
      input.dispose();
      input.cancel();
      input.dispose();
      expect(destroyed).toHaveBeenCalledTimes(1);
      expect(() => input.move(14)).toThrow();
      expect(() => input.write(0, 0, box, rect)).toThrow();
      expect([...core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      expect(values.current()[2]).toBeGreaterThan(10_000);
    } finally {
      core.api = raw;
      input.dispose();
      values.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
