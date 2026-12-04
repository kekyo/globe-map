// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createIconFeatures } from '../src/icon-features.ts';
import type { IconImages } from '../src/icon-images.ts';
import type { IconImage } from '../src/icon-types.ts';
import { createValueStore } from '../src/value-store.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';
import { createCamera } from '../src/camera.ts';

it.each(['scalar', 'simd'] as const)(
  'updates descendants of a stationary point when only its parent appearance changes in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const values = createValueStore(
      core,
      clock,
      [1, 20, 40, 0, 1, 1, 1, 1, 1, 1],
      Array.from({ length: 10 }, () => [-1000, 1000]),
      Array(10).fill(0),
      Array(10).fill(0)
    );
    const atlas = createIconAtlas(core),
      sprite = atlas.register(new Uint8Array(16).fill(255), 2, 2, 16);
    const registry = {
      nativeOwner: () => atlas.nativeOwner(),
      handle: () => sprite,
    } as unknown as IconImages;
    const features = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      registry,
      {} as IconImage
    );
    const output = (root: boolean) =>
      createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        root ? features.nativeOwner() : 0
      );
    const root = output(true),
      child = output(false),
      line = output(false),
      grandchild = output(false),
      grandchildLine = output(false);
    let opacity = 0.75;
    const prepare = () => {
      root.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      child.link(root, true, 30, 90, 0, opacity);
      child.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      line.link(root, true, 30, 90, 4, opacity);
      line.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      grandchild.link(child, false, 10, 0, 0, 1);
      grandchild.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      grandchildLine.link(child, false, 10, 0, 4, 1);
      grandchildLine.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
    };
    const center = (geometry: typeof root, slot: number) => {
      const corners = geometry.frame().corners;
      let x = 0,
        y = 0;
      for (let j = slot * 16; j < (slot + 1) * 16; j += 4) {
        x += 100 * (1 + corners[j] / corners[j + 3]);
        y += 75 * (1 - corners[j + 1] / corners[j + 3]);
      }
      return [x, y].map(Math.round);
    };
    try {
      points.add(
        Array.from({ length: 1024 }, (_, id) => ({ id, lng: 0, lat: 0, z: 0 }))
      );
      prepare();
      expect(center(child, 3)).toEqual([430, 280]);
      expect(center(grandchild, 3)).toEqual([430, 270]);
      features.set(
        [
          {
            id: 3,
            rotation: {
              value: 90,
              interpolation: { mode: 'feedback', durationMs: 500 },
            },
          },
        ],
        100
      );
      core.api.gm_scene_tick(clock, 350);
      prepare();
      expect(center(child, 3)).toEqual([444, 286]);
      expect(center(grandchild, 3)).toEqual([444, 276]);
      core.api.gm_scene_tick(clock, 600);
      prepare();
      expect(center(child, 3)).toEqual([450, 300]);
      expect(center(grandchild, 3)).toEqual([450, 290]);
      expect(center(line, 3)).toEqual([435, 300]);
      expect(center(child, 4)).toEqual([430, 280]);
      expect(center(grandchild, 4)).toEqual([430, 270]);
      const outputs = [root, child, grandchild, line, grandchildLine];
      expect(outputs.map((o) => o.frame().computedQuads)).toEqual([
        1, 1, 1, 1, 1,
      ]);
      expect(grandchild.frame().scannedSlots).toBeLessThan(1024);
      features.set([{ id: 3, opacity: 0.25 }], 700);
      prepare();
      expect(line.frame().paint[3 * 40 + 9]).toBe(0.25);
      expect(line.frame().paint[4 * 40 + 9]).toBe(0.75);
      expect(center(child, 3)).toEqual([450, 300]);
      expect(center(grandchild, 3)).toEqual([450, 290]);
      expect(grandchildLine.frame().paint[3 * 40 + 9]).toBe(0.75);
      expect(outputs.map((o) => o.frame().computedQuads)).toEqual([
        0, 0, 0, 0, 0,
      ]);
      opacity = 0.5;
      prepare();
      expect(line.frame().paint[3 * 40 + 9]).toBe(0.25);
      expect(line.frame().paint[4 * 40 + 9]).toBe(0.5);
      expect(grandchildLine.frame().paint[3 * 40 + 9]).toBe(0.5);
      expect(outputs.map((o) => o.frame().computedQuads)).toEqual([
        0, 0, 0, 0, 0,
      ]);
    } finally {
      for (const owner of [
        grandchildLine,
        grandchild,
        line,
        child,
        root,
        features,
        atlas,
        values,
        points,
        camera,
      ])
        owner.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
