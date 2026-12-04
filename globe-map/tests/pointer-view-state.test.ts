// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createViewState } from '../src/view-state.ts';

const initial = { lng: 0, lat: 0, z: 2000, bearing: 0, pitch: 20 };
const limits = { minAltitude: 100, maxAltitude: 50_000_000 };
const box = {
  width: 800,
  height: 600,
  outerWidth: 800,
  outerHeight: 600,
  left: 0,
  top: 0,
};
const rect = { left: 0, top: 0, width: 800, height: 600 };
const interpolation = { mode: 'feedback' as const, durationMs: 100 };

it('keeps the ground under the viewport centre fixed through a tilted rotation release', async () => {
  const core = await createCore('scalar');
  const clock = core.api.gm_clock_create();
  const view = createViewState(
    core,
    clock,
    { ...initial, pitch: 60 },
    limits,
    800,
    600,
    45,
    {
      durationMs: 0,
      inertia: true,
    }
  );
  try {
    const input = view.createPointerInput();
    const centre = { x: 400, y: 300 };
    input.write(560, 300, box, rect);
    input.begin(2, 0);
    for (let step = 1; step <= 4; step++) {
      const angle = (step * Math.PI) / 8;
      input.write(
        400 + 160 * Math.cos(angle),
        300 + 160 * Math.sin(angle),
        box,
        rect
      );
      expect(input.move(step * 10, step * 10)).toBe(true);
    }
    const ground = view.camera.unproject(centre)!;
    expect(view.getView().bearing).toBeCloseTo(-90);
    expect(input.end(41, 41)).toBe(true);
    expect(view.moving()).toBe(true);
    for (const time of [42, 48, 55, 90, 450]) {
      core.api.gm_scene_tick(clock, time);
      view.advance(time);
      const point = view.camera.project(ground)!;
      expect(Math.hypot(point.x - centre.x, point.y - centre.y)).toBeLessThan(
        0.00001
      );
    }
    expect(view.getView().bearing).toBeCloseTo(-135);
    expect(view.moving()).toBe(false);
  } finally {
    view.dispose();
    core.api.gm_clock_destroy(clock);
  }
});

it.each(['scalar', 'simd'] as const)(
  'synchronizes accepted %s pointer values and motion before explicit notification',
  async (variant) => {
    const core = { ...(await createCore(variant)) },
      clock = core.api.gm_clock_create();
    const view = createViewState(core, clock, initial, limits, 800, 600, 45);
    try {
      const input = view.createPointerInput();
      view.setView({ pitch: { value: 60, interpolation } }, 0);
      view.notify(() => true);
      const notified = vi.fn(),
        detailed = vi.fn();
      view.observeView().subscribe(notified);
      view.observeInterpolation().subscribe(detailed);
      expect(view.moving()).toBe(true);
      input.write(450, 350, box, rect);
      input.begin(1);
      input.write(450, 330, box, rect);
      expect(input.move(50)).toBe(true);
      expect(view.getView().pitch).toBe(25);
      expect(view.moving()).toBe(false);
      expect(view.read(undefined).pitch.interpolation).toBeUndefined();
      expect(notified).not.toHaveBeenCalled();
      expect(detailed).not.toHaveBeenCalled();
      view.notify(() => true);
      expect(notified).toHaveBeenCalledTimes(1);
      expect(detailed).toHaveBeenCalledTimes(1);

      view.setView(
        {
          z: { value: 4000, interpolation },
          bearing: { value: 90, interpolation },
        },
        50
      );
      expect(input.wheel(Math.log(0.5) / 0.0015, 0, true, 600, 100)).toBe(true);
      expect(view.getView()).toMatchObject({ z: 1500, bearing: 45 });
      expect(view.read(undefined).z.interpolation).toBeUndefined();
      expect(view.read(undefined).bearing.interpolation).toBeDefined();
      expect(view.moving()).toBe(true);
      core.api.gm_scene_tick(clock, 150);
      view.advance(150);
      expect(view.getView()).toMatchObject({ z: 1500, bearing: 90 });
      expect(view.moving()).toBe(false);
      input.dispose();
      expect([...core.doubles(core.api.gm_controls_memory(), 2)]).toEqual([
        0, 0,
      ]);
      view.setView({ z: 3000 }, 150);
      expect(view.getView().z).toBe(3000);
    } finally {
      view.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'does not capture skipped or rejected %s pointer commands',
  async (variant) => {
    const core = { ...(await createCore(variant)) },
      clock = core.api.gm_clock_create();
    const view = createViewState(core, clock, initial, limits, 800, 600, 45),
      raw = core.api;
    try {
      const input = view.createPointerInput();
      view.setView({ pitch: { value: 60, interpolation } }, 0);
      view.notify(() => true);
      const moving = vi.fn(raw.gm_values_moving),
        read = vi.fn(raw.gm_values_read),
        notified = vi.fn();
      view.observeView().subscribe(notified);
      core.api = { ...raw, gm_values_moving: moving, gm_values_read: read };
      input.write(450, 350, box, rect);
      input.begin(1);
      input.write(650, 350, box, rect);
      expect(input.move(50)).toBe(false);
      expect(view.getView().pitch).toBe(20);
      expect(view.moving()).toBe(true);
      expect(moving).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      input.write(650, 330, box, rect);
      expect(() => input.move(NaN)).toThrow(RangeError);
      expect(moving).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(input.move(50)).toBe(true);
      expect(view.getView().pitch).toBe(25);
      expect(moving).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
      expect(notified).not.toHaveBeenCalled();
      input.cancel();
      read.mockClear();
      moving.mockClear();
      expect(input.move(51)).toBe(false);
      expect(moving).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      core.api = raw;
      view.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases every %s controller before borrowed camera values and rejects later creation',
  async (variant) => {
    const core = { ...(await createCore(variant)) },
      clock = core.api.gm_clock_create();
    const raw = core.api,
      remaining: number[] = [];
    core.api = {
      ...raw,
      gm_values_destroy: (pointer) => {
        remaining.push(core.doubles(raw.gm_controls_memory(), 2)[0]);
        raw.gm_values_destroy(pointer);
      },
      gm_camera_destroy: (pointer) => {
        remaining.push(core.doubles(raw.gm_controls_memory(), 2)[0]);
        raw.gm_camera_destroy(pointer);
      },
    };
    const view = createViewState(core, clock, initial, limits, 800, 600, 45);
    try {
      const first = view.createPointerInput(),
        second = view.createPointerInput(),
        third = view.createPointerInput();
      expect(core.doubles(raw.gm_controls_memory(), 2)[0]).toBe(3);
      first.dispose();
      first.dispose();
      expect(core.doubles(raw.gm_controls_memory(), 2)[0]).toBe(2);
      const destroyed = vi.fn(raw.gm_controls_destroy);
      core.api = { ...core.api, gm_controls_destroy: destroyed };
      view.dispose();
      expect(destroyed).toHaveBeenCalledTimes(2);
      expect(remaining).toEqual([0, 0]);
      expect([...core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      second.dispose();
      third.cancel();
      third.dispose();
      view.dispose();
      expect(destroyed).toHaveBeenCalledTimes(2);
      expect(() => view.createPointerInput()).toThrow(/disposed/);
      expect(() => second.write(0, 0, box, rect)).toThrow(/disposed/);
      expect(() => third.move(1)).toThrow(/disposed/);
    } finally {
      core.api = raw;
      view.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s controller creation and Set admission failures before retry',
  async (variant) => {
    const core = { ...(await createCore(variant)) },
      clock = core.api.gm_clock_create();
    const view = createViewState(core, clock, initial, limits, 800, 600, 45),
      raw = core.api;
    try {
      core.api = { ...raw, gm_controls_create: () => 0 };
      expect(() => view.createPointerInput()).toThrow();
      expect([...core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      core.api = raw;
      const failure = new Error('controller registration rejected');
      const add = Set.prototype.add;
      let caught: unknown;
      const refused = vi
        .spyOn(Set.prototype, 'add')
        .mockImplementationOnce(function (this: Set<unknown>, value: unknown) {
          add.call(this, value);
          throw failure;
        });
      try {
        view.createPointerInput();
      } catch (error) {
        caught = error;
      } finally {
        refused.mockRestore();
      }
      expect(caught).toBe(failure);
      expect([...core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      const input = view.createPointerInput();
      input.write(400, 300, box, rect);
      input.begin(0);
      input.write(420, 300, box, rect);
      expect(input.move(1)).toBe(true);
      expect(view.getView().lng).not.toBe(0);
      expect(core.doubles(raw.gm_controls_memory(), 2)[0]).toBe(1);
      input.dispose();
      expect([...core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
    } finally {
      core.api = raw;
      view.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
