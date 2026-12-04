// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { createPointStore } from '../src/points';
import { createValueStore } from '../src/value-store';
import { createIconGeometry } from '../src/icon-geometry';

it.each(['scalar', 'simd'] as const)(
  'projects billboard corners and preserves the bottom anchor in %s',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const points = createPointStore(core);
    // opacity, width, height, clockwise rotation, X/Y scales, RGBA.
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, Number.MAX_VALUE],
        [0, Number.MAX_VALUE],
        [-Number.MAX_VALUE, Number.MAX_VALUE],
        [0, Number.MAX_VALUE],
        [0, Number.MAX_VALUE],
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
      { pitch: 0, lng: 0, lat: 0, z: 100, bearing: 0 },
      800,
      600,
      45
    );
    const screen = (): number[][] => {
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      const frame = geometry.frame();
      expect(frame.corners.buffer).toBe(core.memory.buffer);
      expect(frame.indices.buffer).toBe(core.memory.buffer);
      expect(frame.indexCount).toBe(6);
      return Array.from({ length: 4 }, (_, i) => {
        const at = frame.indices[i === 3 ? 5 : i] * 4;
        return [
          400 * (1 + frame.corners[at] / frame.corners[at + 3]),
          300 * (1 - frame.corners[at + 1] / frame.corners[at + 3]),
        ];
      });
    };
    try {
      points.add([{ id: 'pin', lng: 0, lat: 0, z: 0 }]);
      const corners = screen();
      for (const [index, expected] of [
        [0, [388, 268]],
        [1, [412, 268]],
        [2, [388, 300]],
        [3, [412, 300]],
      ] as const) {
        expect(corners[index][0]).toBeCloseTo(expected[0], 4);
        expect(corners[index][1]).toBeCloseTo(expected[1], 4);
      }
      points.updateMany([{ id: 'pin', lng: 0.00001 }], 0);
      const moved = screen();
      const radius = 6378137,
        angle = (0.00001 * Math.PI) / 180;
      const x =
        400 +
        ((300 / Math.tan(Math.PI / 8)) * radius * Math.sin(angle)) /
          (100 + radius * (1 - Math.cos(angle)));
      expect((moved[2][0] + moved[3][0]) / 2).toBeCloseTo(x, 4);
      expect(moved[1][0] - moved[0][0]).toBeCloseTo(24, 4);
      points.remove(['pin']);
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      expect(geometry.frame().indexCount).toBe(0);
      points.add([{ id: 'pin', lng: 0, lat: 0, z: 0 }]);
      expect(screen()).toEqual(corners);
      const memory = core.allocate(32 * 1024 * 1024);
      expect(screen()).toEqual(corners);
      core.api.free(memory);
      camera.update(
        { pitch: 0, lng: 0, lat: 0, z: 200, bearing: 67 },
        800,
        600
      );
      expect(screen()).toEqual(corners);
      geometry.prepare(camera, 'billboard', 'meters', [0.5, 1]);
      const physical = geometry.frame().corners;
      const width =
        400 * (physical[4] / physical[7] - physical[0] / physical[3]);
      expect(width).toBeCloseTo((24 * (300 / Math.tan(Math.PI / 8))) / 200, 4);
      for (const position of [
        { lng: 180, lat: 0, z: 0 },
        { lng: 0, lat: 0, z: -1 },
        { lng: 0, lat: 0, z: 195 },
        { lng: 0, lat: 0, z: 300 },
      ]) {
        points.updateMany([{ id: 'pin', ...position }], 0);
        geometry.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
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
