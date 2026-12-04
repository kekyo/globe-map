// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createCore } from '../src/core';
import { createCamera } from './camera-fixture.ts';
import { createPointStore } from '../src/points';
import { createValueStore } from '../src/value-store';
import { createIconGeometry } from '../src/icon-geometry';
import type { IconMode } from '../src/types';

it('matches the unmodified reference quad direction on a fixed plane, including both top/bottom conventions', async () => {
  const reference = JSON.parse(
    await readFile(
      new URL('./fixtures/icon-reference.json', import.meta.url),
      'utf8'
    )
  );
  expect(reference.cases.length).toBe(720);
  for (const entry of reference.cases) {
    const { matrix: m, pivot, rotation, aspect, output, bounds } = entry;
    const clip = (p: number[]): number[] =>
      [0, 1, 3].map(
        (row) =>
          m[row] * p[0] + m[row + 4] * p[1] + m[row + 8] * p[2] + m[row + 12]
      );
    const origin = clip(pivot),
      d = [m[4], m[5], m[7]];
    // Projection differential for the fixed world-up vector. No reference helper
    // or production geometry function is used to derive the expected direction.
    const nx = (d[0] * origin[2] - origin[0] * d[2]) * aspect,
      ny = d[1] * origin[2] - origin[1] * d[2];
    const angle = (rotation * Math.PI) / 180,
      sign = Math.sign(bounds[2] - bounds[3]);
    const expected = [
      sign * (nx * Math.cos(angle) + ny * Math.sin(angle)),
      sign * (-nx * Math.sin(angle) + ny * Math.cos(angle)),
    ];
    const bottom = clip(output.slice(0, 3)),
      top = clip(output.slice(12, 15));
    const actual = [
      (top[0] / top[2] - bottom[0] / bottom[2]) * aspect,
      top[1] / top[2] - bottom[1] / bottom[2],
    ];
    const error =
      (Math.abs(
        Math.atan2(
          actual[0] * expected[1] - actual[1] * expected[0],
          actual[0] * expected[0] + actual[1] * expected[1]
        )
      ) *
        180) /
      Math.PI;
    expect(
      error,
      JSON.stringify({
        precision: entry.precision,
        pivot,
        aspect,
        rotation,
        bounds,
      })
    ).toBeLessThan(0.1);
  }
});

it.each(['scalar', 'simd'] as const)(
  'projects all three icon modes independently in %s',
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
    const dot = (a: readonly number[], b: readonly number[]) =>
      a.reduce((sum, v, i) => sum + v * b[i], 0);
    let commands = 0;
    try {
      points.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      for (const [width, height, fov] of [
        [800, 600, 45],
        [500, 900, 30],
        [1200, 500, 80],
      ]) {
        const camera = createCamera(
          core,
          { pitch: 0, lng: 0, lat: 35, z: 12000000, bearing: 37 },
          width,
          height,
          fov
        );
        const focal = height / (2 * Math.tan((fov * Math.PI) / 360));
        const project = (q: readonly number[]) => {
          const relative = q.map((v, i) => v - camera.eye[i]),
            d = -dot(relative, camera.normal);
          return [
            width / 2 + (dot(relative, camera.right) * focal) / d,
            height / 2 - (dot(relative, camera.up) * focal) / d,
            d,
          ];
        };
        try {
          for (const [lng, lat] of [
            [-18, 15],
            [0, 35],
            [18, 55],
            [0, 90],
            [720, 90],
          ]) {
            const l = (lng * Math.PI) / 180,
              p = (lat * Math.PI) / 180,
              radius = 6378137;
            const origin = [
              radius * Math.cos(p) * Math.cos(l),
              radius * Math.cos(p) * Math.sin(l),
              radius * Math.sin(p),
            ];
            const east = [-Math.sin(l), Math.cos(l), 0],
              north = [
                -Math.sin(p) * Math.cos(l),
                -Math.sin(p) * Math.sin(l),
                Math.cos(p),
              ];
            const center = project(origin),
              top = project(origin.map((v, i) => v + north[i])),
              bottom = project(origin.map((v, i) => v - north[i]));
            const projectedNorth = [top[0] - bottom[0], top[1] - bottom[1]],
              northLength = Math.hypot(...projectedNorth);
            points.updateMany([{ id: 1, lng, lat, z: 0 }], 0);
            for (const mode of [
              'billboard',
              'surface',
              'billboard-perspective',
            ] as IconMode[])
              for (const unit of ['pixels', 'meters'] as const)
                for (const rotation of [0, 90, 180, 270, 370])
                  for (const anchor of [
                    [0, 0],
                    [1, 0],
                    [0, 1],
                    [0.5, 1],
                    [1, 1],
                  ] as const) {
                    values.apply(
                      [
                        {},
                        unit === 'meters' ? 240000 : 24,
                        unit === 'meters' ? 320000 : 32,
                        rotation,
                        {},
                        {},
                        {},
                        {},
                        {},
                        {},
                      ],
                      commands++,
                      undefined
                    );
                    geometry.prepare(camera, mode, unit, anchor);
                    const frame = geometry.frame();
                    const angle = (rotation * Math.PI) / 180,
                      c = Math.cos(angle),
                      s = Math.sin(angle);
                    const up =
                      mode === 'billboard'
                        ? [s, -c]
                        : [
                            (projectedNorth[0] * c - projectedNorth[1] * s) /
                              northLength,
                            (projectedNorth[0] * s + projectedNorth[1] * c) /
                              northLength,
                          ];
                    const size =
                      unit === 'pixels' ? [24, 32] : [240000, 320000];
                    for (let corner = 0; corner < 4; corner++) {
                      const a = ((corner & 1) - anchor[0]) * size[0],
                        b = (anchor[1] - (corner >> 1)) * size[1];
                      let expected: number[];
                      if (mode === 'surface') {
                        const factor =
                          unit === 'pixels' ? center[2] / focal : 1;
                        expected = project(
                          origin.map(
                            (v, i) =>
                              v +
                              factor *
                                ((a * c + b * s) * east[i] +
                                  (-a * s + b * c) * north[i])
                          )
                        );
                      } else {
                        const factor =
                          unit === 'pixels' ? 1 : focal / center[2];
                        expected = [
                          center[0] + factor * (-a * up[1] + b * up[0]),
                          center[1] + factor * (a * up[0] + b * up[1]),
                        ];
                      }
                      const at = corner * 4,
                        actual = [
                          (width / 2) *
                            (1 + frame.corners[at] / frame.corners[at + 3]),
                          (height / 2) *
                            (1 - frame.corners[at + 1] / frame.corners[at + 3]),
                        ];
                      expect(
                        Math.hypot(
                          actual[0] - expected[0],
                          actual[1] - expected[1]
                        ),
                        JSON.stringify({
                          mode,
                          unit,
                          lng,
                          lat,
                          rotation,
                          anchor,
                          corner,
                        })
                      ).toBeLessThan(0.25);
                    }
                  }
          }
        } finally {
          camera.dispose();
        }
      }
      const singularCamera = createCamera(
        core,
        {
          pitch: 0,
          lng: 0,
          lat: 45,
          z: 6378137 * (Math.SQRT2 - 1),
          bearing: 0,
        },
        800,
        600,
        110
      );
      try {
        values.apply(
          [{}, 24, 32, 0, {}, {}, {}, {}, {}, {}],
          commands++,
          undefined
        );
        const snapshots: number[][] = [];
        // Here C-P is parallel to geographic north. The projected east direction
        // supplies the specified deterministic fallback instead of a history state.
        for (const lng of [0, 360, -720, 0]) {
          points.updateMany([{ id: 1, lng, lat: 0, z: 0 }], 0);
          geometry.prepare(
            singularCamera,
            'billboard-perspective',
            'pixels',
            [0.5, 1]
          );
          const frame = geometry.frame();
          expect(frame.indexCount).toBe(6);
          const corners = Array.from(frame.corners.slice(0, 16));
          expect(corners.every(Number.isFinite)).toBe(true);
          snapshots.push(corners);
        }
        for (const corners of snapshots.slice(1))
          corners.forEach((value, index) =>
            expect(value).toBeCloseTo(snapshots[0][index], 3)
          );
        for (const delta of [-0.001, -0.0001, 0.0001, 0.001]) {
          singularCamera.update(
            {
              pitch: 0,
              lng: 0,
              lat: 45 + delta,
              z: 6378137 * (Math.SQRT2 - 1),
              bearing: 27,
            },
            800,
            600
          );
          geometry.prepare(
            singularCamera,
            'billboard-perspective',
            'pixels',
            [0.5, 1]
          );
          expect(
            Array.from(geometry.frame().corners.slice(0, 16)).every(
              Number.isFinite
            )
          ).toBe(true);
        }
      } finally {
        singularCamera.dispose();
      }
      const horizonCamera = createCamera(
        core,
        { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
        800,
        600,
        80
      );
      try {
        for (const [altitude, indices] of [
          [0, 0],
          [2000000, 6],
        ]) {
          points.updateMany([{ id: 1, lng: 75, lat: 0, z: altitude }], 0);
          geometry.prepare(horizonCamera, 'billboard', 'pixels', [0.5, 1]);
          expect(geometry.frame().indexCount).toBe(indices);
        }
      } finally {
        horizonCamera.dispose();
      }
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rotates billboards with the camera bearing and projects the course only for map alignment in %s',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const points = createPointStore(core);
    const heading = 47;
    const values = createValueStore(
      core,
      clock,
      [1, 18, 36, heading, 1, 1, 1, 1, 1, 1],
      Array.from({ length: 10 }, () => [-1000, 1000] as const),
      Array(10).fill(0),
      Array(10).fill(0)
    );
    const root = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      0
    );
    const child = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      0
    );
    const camera = createCamera(
      core,
      { lng: 12, lat: 48, z: 6500, pitch: 0, bearing: 0 },
      800,
      600,
      45
    );
    const screen = (quad: typeof root, i: number) => {
      const q = quad.frame().corners.subarray(i * 4, (i + 1) * 4);
      return [400 * (1 + q[0] / q[3]), 300 * (1 - q[1] / q[3])];
    };
    try {
      points.add([{ id: 1, lng: 12, lat: 48, z: 0 }]);
      child.link(root, true, 0, 0, 0, 1);
      for (const [pitch, bearing] of [
        [0, 0],
        [0, 90],
        [0, -270],
        [65, 0],
        [60, 127],
      ]) {
        camera.update({ lng: 12, lat: 48, z: 6500, pitch, bearing }, 800, 600);
        for (const [x, y] of [
          [400, 300],
          [285, 360],
          [510, 240],
        ]) {
          const start = camera.unproject({ x, y })!;
          points.updateMany([{ id: 1, ...start, z: 0 }], 0);
          const angle = (heading * Math.PI) / 180;
          const end = camera.project({
            lng:
              start.lng +
              (0.00001 * Math.sin(angle)) /
                Math.cos((start.lat * Math.PI) / 180),
            lat: start.lat + 0.00001 * Math.cos(angle),
          })!;
          const dx = end.x - x,
            dy = end.y - y;
          for (const [mode, alignment] of [
            ['billboard-perspective', 'map'],
            ['billboard', 'map'],
            ['billboard', 'bearing'],
            ['billboard', 'image'],
          ] as const) {
            root.prepare(camera, mode, 'pixels', [0.5, 1], false, alignment);
            const top = screen(root, 0),
              bottom = screen(root, 2);
            const ax = top[0] - bottom[0],
              ay = top[1] - bottom[1];
            const screenAngle =
              ((heading - (alignment === 'bearing' ? bearing : 0)) * Math.PI) /
              180;
            const ex = alignment === 'map' ? dx : Math.sin(screenAngle);
            const ey = alignment === 'map' ? dy : -Math.cos(screenAngle);
            const error = Math.abs(
              (Math.atan2(ax * ey - ay * ex, ax * ex + ay * ey) * 180) / Math.PI
            );
            expect(
              error,
              JSON.stringify({ mode, alignment, pitch, bearing, x, y })
            ).toBeLessThan(0.05);
            child.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
            const c0 = screen(child, 0),
              c3 = screen(child, 3),
              r3 = screen(root, 3);
            for (const k of [0, 1])
              expect((c0[k] + c3[k]) / 2).toBeCloseTo((top[k] + r3[k]) / 2, 3);
          }
        }
      }
    } finally {
      child.dispose();
      root.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
