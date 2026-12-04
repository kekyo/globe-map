// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createLayerEngine } from '../src/layer-engine';
import { createViewState } from '../src/view-state';
import type { InterpolationOptions } from '../src/types';

const limits = { minAltitude: 100, maxAltitude: 50_000_000 };
const initial = { pitch: 0, lng: 0, lat: 0, z: 1_000_000, bearing: 0 };
const arc = {
  mode: 'feedback',
  durationMs: 1000,
  path: { type: 'arc', height: 2_000_000 },
} as const;

it.each(['scalar', 'simd'] as const)(
  'evaluates equal-altitude arcs and retargets at command time in %s',
  async (variant) => {
    const core = await createCore(variant),
      engine = createLayerEngine(
        core,
        {} as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
    const view = createViewState(
      core,
      engine.clock,
      initial,
      limits,
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      view.setView(
        {
          lng: {
            value: 20,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
          z: { value: initial.z, interpolation: arc },
        },
        0
      );
      expect(view.moving()).toBe(true);
      for (const time of [0, 250, 500, 750, 1000])
        expect(view.read(time).z.current).toBe(
          initial.z + 4 * arc.path.height * (time / 1000) * (1 - time / 1000)
        );
      expect(view.read(undefined).z.configuration).toMatchObject({
        path: arc.path,
      });
      view.setView({ z: { value: 4_000_000, interpolation: arc } }, 250);
      expect(view.read(undefined).z.interpolation?.from).toBe(2_500_000);
      expect(view.read(750).z.current).toBe(5_250_000);
      view.scaleAltitude(0.5, 750);
      expect(view.getView()).toMatchObject({ lng: 15, z: 2_625_000 });
      expect(view.read(undefined).z.configuration).toBeUndefined();
      engine.advance(1250);
      expect(view.getView()).toMatchObject({ lng: 20, z: 2_625_000 });
      // Restoring the saved target and then its settings must not replay the arc.
      view.setView({ z: { value: 1_000_000, interpolation: null } }, 1250);
      view.setView({ z: { interpolation: arc } }, 1250);
      expect(view.moving()).toBe(false);
      expect(view.read(1750).z.current).toBe(1_000_000);
      view.setView({ z: 1_000_000 }, 1250);
      expect(view.read(1750).z.current).toBe(3_000_000);
      engine.advance(2250);
      expect(view.getView().z).toBe(1_000_000);
      expect(view.read(undefined).z.interpolation).toBeUndefined();
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'constrains arc samples, preserves zero-lift interpolation and rejects invalid paths atomically in %s',
  async (variant) => {
    const core = await createCore(variant),
      engine = createLayerEngine(
        core,
        {} as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
    const view = createViewState(
      core,
      engine.clock,
      { ...initial, z: 49_000_000 },
      limits,
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      view.setView({ z: { value: 49_000_000, interpolation: arc } }, 0);
      expect(view.read(500).z.current).toBe(limits.maxAltitude);
      view.scaleAltitude(1, 500); // A direct command at a clamped apex also stops the arc.
      expect(view.read(1000).z.current).toBe(limits.maxAltitude);
      expect(view.moving()).toBe(false);
      for (const path of [
        { type: 'arc', height: -1 },
        { type: 'arc', height: NaN },
        { type: 'arc', height: Infinity },
        { type: 'bad', height: 1 },
        { type: 'arc' },
        { type: 'arc', height: 1, extra: true },
      ]) {
        const before = view.read(undefined);
        expect(() =>
          view.setView(
            {
              lng: 123,
              z: {
                value: 1_000_000,
                interpolation: { ...arc, path } as InterpolationOptions,
              },
            },
            500
          )
        ).toThrow(RangeError);
        expect(view.read(undefined)).toEqual(before);
      }
      view.setView(
        {
          z: {
            value: 10_000_000,
            interpolation: {
              ...arc,
              path: { type: 'arc', height: 0 },
              easing: { type: 'quadratic', mode: 'in' },
            },
          },
        },
        500
      );
      expect(view.read(1000).z.current).toBe(40_000_000);
      expect(view.read(undefined).z.configuration?.path).toEqual({
        type: 'arc',
        height: 0,
      });
      engine.advance(1500);
      view.setView(
        {
          z: {
            value: 10_000_000,
            interpolation: { ...arc, easing: { type: 'back', overshoot: 10 } },
          },
        },
        1500
      );
      for (let at = 1500; at <= 2500; at += 10)
        expect(view.read(at).z.current).toBeGreaterThanOrEqual(10_000_000);
    } finally {
      engine.dispose();
    }
  }
);
