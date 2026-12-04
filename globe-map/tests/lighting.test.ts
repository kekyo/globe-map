// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from './camera-fixture.ts';
import { createTileMesh } from './mesh-fixture.ts';
import { createLighting, validateLighting } from '../src/lighting';

it('copies complete lighting settings and rejects invalid updates atomically', async () => {
  const core = await createCore('scalar');
  const light = createLighting(core, { mode: 'none' });
  try {
    const direction = [-0.3, 0.5, 1] as [number, number, number];
    light.set({
      mode: 'fixed',
      directionToLight: direction,
      ambient: 0.12,
      softness: 0.2,
    });
    const before = light.observer.getSnapshot();
    direction[0] = 100;
    expect(before).toEqual({
      mode: 'fixed',
      directionToLight: [-0.3, 0.5, 1],
      ambient: 0.12,
      softness: 0.2,
    });
    expect(Object.isFrozen(before)).toBe(true);
    expect(
      light.set({
        mode: 'fixed',
        directionToLight: [-0.3, 0.5, 1],
        ambient: 0.12,
        softness: 0.2,
      })
    ).toBe(false);
    for (const invalid of [
      null,
      undefined,
      { mode: 'other' },
      { mode: 'none', ambient: 0 },
      { ...before, shadowStrength: NaN },
      { ...before, shadowStrength: -0.1 },
      { ...before, shadowStrength: 1.1 },
      { ...before, extrusionShading: 1 },
      {
        mode: 'fixed',
        directionToLight: [0, 0, 0],
        ambient: 0.12,
        softness: 0.2,
      },
      {
        mode: 'fixed',
        directionToLight: [0, 1, Infinity],
        ambient: 0.12,
        softness: 0.2,
      },
      { mode: 'fixed', directionToLight: [0, 1], ambient: 0.12, softness: 0.2 },
      { mode: 'fixed', directionToLight: [1, ,], ambient: 0.12, softness: 0.2 },
      {
        mode: 'fixed',
        directionToLight: [0, 0, 1],
        ambient: -0.01,
        softness: 0.2,
      },
      {
        mode: 'fixed',
        directionToLight: [0, 0, 1],
        ambient: 0.12,
        softness: 1.01,
      },
      {
        mode: 'fixed',
        directionToLight: [0, 0, 1],
        ambient: NaN,
        softness: 0.2,
      },
    ]) {
      expect(() => light.set(invalid as never)).toThrow(RangeError);
      expect(light.observer.getSnapshot()).toBe(before);
    }
    for (const ambient of [0, 1])
      for (const softness of [0, 1])
        expect(
          validateLighting({
            mode: 'fixed',
            directionToLight: [1e308, 1e308, 1e308],
            ambient,
            softness,
          })
        ).toMatchObject({ ambient, softness });
    const sun = {
      mode: 'sunlight',
      utcTimeMs: 0,
      ambient: 0.2,
      softness: 0,
      extrusionShading: false,
      shadowStrength: 0.75,
    } as const;
    expect(light.set(sun)).toBe(true);
    expect(light.set({ ...sun })).toBe(false);
    expect(light.setSunlightTime(1000)).toBe(true);
    expect(light.observer.getSnapshot()).toEqual({ ...sun, utcTimeMs: 1000 });
  } finally {
    light.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'transforms a camera-space light in %s Wasm and supplies explicit world normals',
  async (variant) => {
    const core = await createCore(variant);
    const light = createLighting(core, {
      mode: 'fixed',
      directionToLight: [-0.3, 0.5, 1],
      ambient: 0.12,
      softness: 0.2,
    });
    const scratch = core.allocate(24);
    const direction = (
      camera: ReturnType<typeof createCamera>,
      input: readonly [number, number, number]
    ) => {
      expect(
        core.api.gm_lighting_fixed(camera.pointer, ...input, scratch)
      ).toBe(1);
      const result = [...core.doubles(scratch, 3)];
      expect(light.evaluate(camera).values(29, 3)).toEqual(
        new Float32Array(result)
      );
      return result;
    };
    try {
      for (const [lng, lat, bearing] of [
        [0, 0, 0],
        [139.7, 35.7, 0],
        [720, -60, 123],
        [0, 85, 270],
      ]) {
        const camera = createCamera(
          core,
          { lng, lat, z: 12000000, bearing, pitch: 15 },
          800,
          600,
          45
        );
        try {
          const frame = direction(camera, [-0.3, 0.5, 1]);
          const length = Math.hypot(-0.3, 0.5, 1);
          const dot = (a: readonly number[], b: readonly number[]) =>
            a.reduce((sum, value, i) => sum + value * b[i], 0);
          expect(dot(frame, camera.right)).toBeCloseTo(-0.3 / length, 12);
          expect(dot(frame, camera.up)).toBeCloseTo(0.5 / length, 12);
          expect(dot(frame, camera.back)).toBeCloseTo(1 / length, 12);
          expect(Math.hypot(...frame)).toBeCloseTo(1, 12);
          for (const component of [Number.MIN_VALUE, Number.MAX_VALUE]) {
            light.set({
              mode: 'fixed',
              directionToLight: [component, component, component],
              ambient: 0,
              softness: 1,
            });
            const extreme = direction(camera, [
              component,
              component,
              component,
            ]);
            expect(Math.hypot(...extreme)).toBeCloseTo(1, 12);
            for (const basis of [camera.right, camera.up, camera.back])
              expect(dot(extreme, basis)).toBeCloseTo(1 / Math.sqrt(3), 12);
          }
          light.set({
            mode: 'fixed',
            directionToLight: [-0.3, 0.5, 1],
            ambient: 0.12,
            softness: 0.2,
          });
        } finally {
          camera.dispose();
        }
      }
      const mesh = createTileMesh(
        { z: 2, x: 3, y: 1 },
        7,
        undefined,
        'web-mercator',
        core
      );
      try {
        const count = Math.max(...mesh.indices) + 1;
        expect(mesh.vertices.length).toBe(count * RASTER_PLANES);
        for (let i = 0; i < count; i++) {
          const normal = [0, 1, 2].map(
            (axis) => mesh.vertices[(5 + axis) * count + i]
          );
          expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
          for (let axis = 0; axis < 3; axis++)
            expect(normal[axis]).toBeCloseTo(
              (mesh.origin[axis] + mesh.vertices[axis * count + i]) / 6378137,
              6
            );
        }
      } finally {
        mesh.dispose();
      }
    } finally {
      core.api.free(scratch);
      light.dispose();
    }
  }
);
