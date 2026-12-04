// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createIconFeatures } from '../src/icon-features.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';
import type { IconImage } from '../src/icon-types.ts';
import type { IconImages } from '../src/icon-images.ts';

it.each(['scalar', 'simd'] as const)(
  'omits transparent quads and preserves the placement of their visible descendants in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create();
    const points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      Array.from({ length: 10 }, () => [-1000, 1000]),
      Array(10).fill(0),
      Array(10).fill(0)
    );
    const atlas = createIconAtlas(core);
    const handle = atlas.register(new Uint8Array(16).fill(255), 2, 2, 16);
    const images = {
      nativeOwner: atlas.nativeOwner,
      handle: () => handle,
    } as unknown as IconImages;
    const features = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      images,
      {} as IconImage
    );
    const make = (styles: number) =>
      createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        styles
      );
    const root = make(features.nativeOwner()),
      label = make(0),
      leader = make(0),
      glyph = make(0);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 1000, pitch: 0, bearing: 0 },
      800,
      600,
      45
    );
    const prepare = (childOpacity: number) => {
      const anchor = [0.5, 0.5] as const;
      root.prepare(camera, 'billboard', 'pixels', anchor);
      label.link(root, true, 30, 90, 0, childOpacity);
      label.prepare(camera, 'billboard', 'pixels', anchor);
      leader.link(root, true, 30, 90, 1, childOpacity);
      leader.prepare(camera, 'billboard', 'pixels', anchor);
      glyph.link(label, true, 6, 90, 0, 1);
      glyph.prepare(camera, 'parent-image', 'pixels', anchor);
    };
    try {
      const id = 'point';
      points.add([{ id, lng: 0, lat: 0, z: 0 }]);
      prepare(1);
      expect(leader.frame().indexCount).toBe(6);
      const firstGlyphX = glyph.frame().corners[0];
      features.set([{ id, opacity: 0 }], 1);
      prepare(1);
      expect(root.frame()).toMatchObject({
        transparentCount: 1,
        indexCount: 0,
        batchCount: 0,
        cornerRangeCount: 0,
        paintRangeCount: 0,
      });
      expect(leader.frame()).toMatchObject({
        transparentCount: 1,
        indexCount: 0,
        batchCount: 0,
        paintRangeCount: 0,
      });
      expect(label.frame().indexCount).toBe(6);
      prepare(0);
      expect(label.frame()).toMatchObject({
        transparentCount: 1,
        indexCount: 0,
        paintRangeCount: 0,
      });
      expect(glyph.frame().indexCount).toBe(6);

      features.set([{ id, color: [1, 0, 0, 1] }], 2);
      points.updateMany([{ id, lng: 0.0001 }], 2);
      prepare(0);
      for (const geometry of [root, leader, label])
        expect(geometry.frame()).toMatchObject({
          transparentCount: 1,
          indexCount: 0,
          computedQuads: 0,
          cornerRangeCount: 0,
          paintRangeCount: 0,
        });
      expect(glyph.frame().indexCount).toBe(6);
      expect(glyph.frame().corners[0]).toBeGreaterThan(firstGlyphX);

      features.set([{ id, opacity: 0.001 }], 3);
      prepare(1);
      expect(root.frame()).toMatchObject({
        transparentCount: 0,
        indexCount: 6,
        cornerRangeCount: 1,
        paintRangeCount: 1,
      });
      expect(root.frame().paint.slice(4, 8)).toEqual(
        Float32Array.from([1, 0, 0, 1])
      );
      expect(leader.frame().paint[9]).toBeCloseTo(0.001);
      expect(leader.frame().indexCount).toBe(6);
      for (const geometry of [root, label, glyph]) {
        const x = geometry.frame().corners[0] / geometry.frame().corners[3];
        const center = camera.project({ lng: 0.0001, lat: 0 })!;
        const offset = geometry === root ? 0 : geometry === label ? 30 : 36;
        expect(400 * (1 + x)).toBeCloseTo(center.x + offset - 12, 3);
      }

      // The first nontransparent frame can still be clipped behind the globe.
      // A GPU restored while hidden needs the retained corner when the point returns.
      features.set([{ id, opacity: 0 }], 4);
      prepare(1);
      points.updateMany([{ id, lng: 180 }], 5);
      features.set([{ id, opacity: 1 }], 5);
      prepare(1);
      expect(root.frame().indexCount).toBe(0);
      points.updateMany([{ id, lng: 0.0001 }], 6);
      prepare(1);
      expect(root.frame()).toMatchObject({
        indexCount: 6,
        cornerRangeCount: 1,
      });

      // The next ID may also reuse a hidden slot at identical coordinates.
      features.set([{ id, opacity: 0 }], 7);
      prepare(1);
      points.remove([id]);
      prepare(1);
      expect(root.frame().transparentCount).toBe(0);
      points.add([{ id: 'replacement', lng: 0.0001, lat: 0, z: 0 }]);
      prepare(1);
      expect(root.frame()).toMatchObject({
        indexCount: 6,
        cornerRangeCount: 1,
        paintRangeCount: 1,
      });
    } finally {
      for (const owner of [
        glyph,
        leader,
        label,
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
