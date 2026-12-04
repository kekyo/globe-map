// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';

it.each(['scalar', 'simd'] as const)(
  'projects existing %s point heights in three dimensions while preserving pixel sizes',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create();
    const points = createPointStore(core);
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
      { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const focal = 300 / Math.tan(Math.PI / 8);
    let timestamp = 0;
    try {
      points.add([{ id: 'height', lng: 0, lat: 0, z: 0 }]);
      for (const pitch of [0, 12]) {
        camera.update(
          { lng: 0, lat: 0, z: 10000, bearing: 0, pitch },
          800,
          600
        );
        for (const [lng, lat] of [
          [0, 0],
          [0.01, 0.01],
        ]) {
          const widths: Record<string, number[]> = { pixels: [], meters: [] };
          for (const z of [0, 5000]) {
            points.updateMany([{ id: 'height', lng, lat, z }], timestamp++);
            const lambda = (lng * Math.PI) / 180,
              phi = (lat * Math.PI) / 180,
              radius = 6378137 + z;
            const world = [
              radius * Math.cos(phi) * Math.cos(lambda),
              radius * Math.cos(phi) * Math.sin(lambda),
              radius * Math.sin(phi),
            ];
            const delta = world.map((value, i) => value - camera.eye[i]);
            const dot = (axis: readonly number[]) =>
              axis.reduce((sum, value, i) => sum + value * delta[i], 0);
            const distance = -dot(camera.back);
            const expected = [
              400 + (focal * dot(camera.right)) / distance,
              300 - (focal * dot(camera.up)) / distance,
            ];
            for (const unit of ['pixels', 'meters'] as const) {
              geometry.prepare(camera, 'billboard', unit, [0.5, 0.5]);
              const frame = geometry.frame();
              expect(
                frame.indexCount,
                JSON.stringify({ pitch, lng, lat, z, unit })
              ).toBe(6);
              const corners = Array.from({ length: 4 }, (_, i) => [
                400 * (1 + frame.corners[i * 4] / frame.corners[i * 4 + 3]),
                300 * (1 - frame.corners[i * 4 + 1] / frame.corners[i * 4 + 3]),
              ]);
              const center = [0, 1].map(
                (axis) =>
                  corners.reduce((sum, corner) => sum + corner[axis], 0) / 4
              );
              expect(
                Math.hypot(center[0] - expected[0], center[1] - expected[1])
              ).toBeLessThan(0.001);
              const width = corners[1][0] - corners[0][0];
              expect(width).toBeCloseTo(
                unit === 'pixels' ? 24 : (24 * focal) / distance,
                4
              );
              widths[unit].push(width);
              if (pitch === 0 && lng === 0 && lat === 0) {
                expect(center[0]).toBeCloseTo(400, 5);
                expect(center[1]).toBeCloseTo(300, 5);
              }
            }
            expect(points.getState('height', timestamp)?.current.z).toBe(z);
          }
          expect(widths.pixels[0]).toBeCloseTo(widths.pixels[1], 4);
          expect(widths.meters[1]).toBeGreaterThan(widths.meters[0] * 1.9);
        }
      }
    } finally {
      camera.dispose();
      geometry.dispose();
      values.dispose();
      points.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
