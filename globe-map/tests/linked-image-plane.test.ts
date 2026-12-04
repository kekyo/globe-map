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

it.each(['simd', 'scalar'] as const)(
  'keeps a glyph on the same patch of its moving, rotating parent image in %s',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 1000, pitch: 61, bearing: 32 },
      800,
      600,
      45
    );
    const points = createPointStore(core);
    for (const [id, x] of [115, 635].entries()) {
      const p = camera.unproject({ x, y: 320 })!;
      points.add([{ id, lng: p.lng, lat: p.lat, z: 0 }]);
    }
    const values = (width: number, height: number, rotation: number) =>
      createValueStore(
        core,
        clock,
        [1, width, height, rotation, 1, 1, 1, 1, 1, 1],
        Array.from({ length: 10 }, () => [-1000, 1000]),
        Array(10).fill(0),
        Array(10).fill(0)
      );
    const styles = [values(20, 20, 0), values(120, 60, 72), values(30, 30, 0)];
    const [root, badge, glyph] = styles.map((s) =>
      createIconGeometry(core, points.nativePoints(), s.nativeOwner(), 0)
    );
    const anchor = [0.5, 0.5] as const;
    try {
      for (const mode of [
        'billboard',
        'surface',
        'billboard-perspective',
      ] as const) {
        for (const bearing of [20, 135]) {
          root.prepare(camera, 'surface', 'pixels', anchor);
          badge.link(root, false, 70, bearing, 0, 1);
          badge.prepare(camera, mode, 'pixels', [0, 0.5]);
          glyph.link(badge, true, 30, 90, 0, 1);
          glyph.prepare(camera, 'parent-image', 'pixels', anchor);
          for (const id of [0, 1]) {
            const parent = badge
              .frame()
              .corners.subarray(id * 16, id * 16 + 16);
            const child = glyph.frame().corners.subarray(id * 16, id * 16 + 16);
            for (let i = 0; i < 4; i++) {
              const u = 0.625 + (i % 2) * 0.25;
              const v = 0.25 + Math.floor(i / 2) * 0.5;
              const weights = [
                (1 - u) * (1 - v),
                u * (1 - v),
                (1 - u) * v,
                u * v,
              ];
              for (const axis of [0, 1]) {
                // Surface dimensions are linear in eye space. A perspective
                // billboard constructs its visual rectangle in screen space.
                const sum = (axis: number, divide: boolean) =>
                  weights.reduce(
                    (acc, w, j) =>
                      acc +
                      (w * parent[4 * j + axis]) /
                        (divide ? parent[4 * j + 3] : 1),
                    0
                  );
                const expected =
                  mode === 'surface'
                    ? sum(axis, false) / sum(3, false)
                    : sum(axis, true);
                expect(child[4 * i + axis] / child[4 * i + 3]).toBeCloseTo(
                  expected,
                  5
                );
              }
            }
          }
        }
      }
    } finally {
      for (const owner of [glyph, badge, root, ...styles, points, camera])
        owner.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
