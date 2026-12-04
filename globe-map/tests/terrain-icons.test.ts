// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';

it.each(['scalar', 'simd'] as const)(
  'defers negative and sphere-hidden %s icons to actual terrain depth',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e9],
        [0, 1e9],
        [-1e9, 1e9],
        [0, 1e9],
        [0, 1e9],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      0
    );
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      for (const mode of [
        'billboard',
        'surface',
        'billboard-perspective',
      ] as const)
        for (const point of [
          { id: 1, lng: 0, lat: 0, z: -100 },
          { id: 1, lng: 170, lat: 0, z: 1000 },
        ]) {
          points.replace([point]);
          geometry.prepare(camera, mode, 'pixels', [0.5, 0.5], false);
          expect(geometry.frame().indexCount).toBe(0);
          geometry.prepare(camera, mode, 'pixels', [0.5, 0.5], true);
          expect(geometry.frame().indexCount).toBe(6);
          expect(geometry.frame().paint[8]).toBe(0);
          expect(
            Array.from(geometry.frame().corners).every(Number.isFinite)
          ).toBe(true);
          geometry.prepare(camera, mode, 'pixels', [0.5, 0.5], true);
          expect(geometry.frame().computedQuads).toBe(0);
          geometry.prepare(camera, mode, 'pixels', [0.5, 0.5], false);
          expect(geometry.frame().indexCount).toBe(0);
        }
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
