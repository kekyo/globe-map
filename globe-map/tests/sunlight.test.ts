// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { createLighting } from '../src/lighting';

// Independent values calculated from the NOAA fractional-year equations.
// https://gml.noaa.gov/grad/solcalc/solareqns.PDF
const references = [
  [
    '2024-03-20T00:00:00Z',
    [-0.9993605813784975, -0.035234863195395, -0.006077236414132764],
  ],
  [
    '2024-03-20T06:00:00Z',
    [-0.03490280270519937, 0.9993812101362328, -0.00435788824556454],
  ],
  [
    '2024-03-20T12:00:00Z',
    [0.9993988036009029, 0.03456976085625929, -0.002638748836999996],
  ],
  [
    '2024-03-20T18:00:00Z',
    [0.034235767254355266, -0.9994133609854622, -0.0009198501225265705],
  ],
  [
    '2024-06-21T12:00:00Z',
    [0.9173563167183116, 0.00578175479394873, 0.3980250739444884],
  ],
  [
    '2024-09-22T12:00:00Z',
    [0.9994395110766459, -0.03217113411481415, 0.009256447949490248],
  ],
  [
    '2024-12-21T12:00:00Z',
    [0.917574003442122, -0.008634372968880755, -0.3974712515523996],
  ],
  [
    '2024-02-29T23:59:59.999Z',
    [-0.9893073733814548, -0.055499731995626, -0.13487290580950786],
  ],
  [
    '2024-03-01T00:00:00Z',
    [-0.9893073774283068, -0.055499660042925746, -0.13487290573367722],
  ],
  [
    '2023-12-31T23:59:59.999Z',
    [-0.9197901201538792, -0.010753372122562976, -0.392263304242579],
  ],
  [
    '2024-01-01T00:00:00Z',
    [-0.9197907619769756, -0.010755784288617622, -0.39226173314019736],
  ],
  [
    '2100-03-01T00:00:00Z',
    [-0.9885108343768381, -0.056080938067534454, -0.14036117235572323],
  ],
  [
    '2000-02-29T00:00:00Z',
    [-0.9883558843324, -0.05618814791594815, -0.14140557959039363],
  ],
  [
    '1969-12-31T23:59:59Z',
    [-0.9197893310776474, -0.010820173247786086, -0.39226331753889754],
  ],
  [
    '0000-01-01T12:00:00Z',
    [0.920030675355005, 0.011659094162170338, -0.3916728506408518],
  ],
] as const;

it.each(['scalar', 'simd'] as const)(
  'evaluates explicit UTC sunlight in %s Wasm across seasons, leap dates and camera rotations',
  async (variant) => {
    const core = await createCore(variant),
      camera = createCamera(
        core,
        { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
        800,
        600,
        45
      );
    const light = createLighting(core, {
      mode: 'sunlight',
      utcTimeMs: 0,
      ambient: 0.12,
      softness: 0.2,
    });
    const scratch = core.allocate(24);
    const readDirection = (view: ReturnType<typeof createCamera>) => {
      const setting = light.observer.getSnapshot();
      if (setting.mode !== 'sunlight')
        throw new Error('Sunlight fixture requires an explicit UTC.');
      expect(core.api.gm_lighting_sunlight(setting.utcTimeMs, scratch)).toBe(1);
      const direction = [...core.doubles(scratch, 3)];
      expect(light.evaluate(view).values(29, 3)).toEqual(
        new Float32Array(direction)
      );
      return direction;
    };
    try {
      for (const [iso, expected] of [...references].reverse()) {
        light.setSunlightTime(Date.parse(iso));
        const direction = readDirection(camera);
        direction.forEach((value, i) =>
          expect(value).toBeCloseTo(expected[i], 11)
        );
        expect(Math.hypot(...direction)).toBeCloseTo(1, 12);
        const rotated = createCamera(
          core,
          { pitch: 0, lng: 139.7, lat: 35.7, z: 500000, bearing: 123 },
          800,
          600,
          45
        );
        try {
          expect(readDirection(rotated)).toEqual(direction);
        } finally {
          rotated.dispose();
        }
      }
      for (const time of [-8640000000000000, 8640000000000000]) {
        light.setSunlightTime(time);
        expect(Math.hypot(...readDirection(camera))).toBeCloseTo(1, 12);
      }
      const before = light.observer.getSnapshot();
      expect(light.setSunlightTime(8640000000000000)).toBe(false);
      expect(light.observer.getSnapshot()).toBe(before);
      for (const invalid of [
        NaN,
        Infinity,
        -Infinity,
        8640000000000001,
        -8640000000000001,
        undefined,
        null,
      ]) {
        expect(() => light.setSunlightTime(invalid as number)).toThrow(
          RangeError
        );
        expect(light.observer.getSnapshot()).toBe(before);
      }
      vi.useFakeTimers();
      vi.setSystemTime(Date.UTC(2040, 0, 1));
      const direction = readDirection(camera);
      vi.advanceTimersByTime(86400000);
      expect(readDirection(camera)).toEqual(direction);
      expect(vi.getTimerCount()).toBe(0);
      light.set({ mode: 'none' });
      expect(() => light.setSunlightTime(0)).toThrow(RangeError);
      expect(light.observer.getSnapshot()).toEqual({ mode: 'none' });
      light.set({
        mode: 'fixed',
        directionToLight: [0, 0, 1],
        ambient: 0.12,
        softness: 0.2,
      });
      expect(() => light.setSunlightTime(0)).toThrow(RangeError);
      expect(() =>
        light.set({ mode: 'sunlight', ambient: 0.12, softness: 0.2 } as never)
      ).toThrow(RangeError);
    } finally {
      vi.useRealTimers();
      core.api.free(scratch);
      light.dispose();
      camera.dispose();
    }
  }
);
