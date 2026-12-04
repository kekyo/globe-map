// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCamera } from '../src/camera.ts';
import { createCore } from '../src/core.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createIconFeatures } from '../src/icon-features.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';
import type { IconImages } from '../src/icon-images.ts';
import type { IconImage } from '../src/icon-types.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';

it.each(['scalar', 'simd'] as const)(
  'evaluates a linear distance fade once for each point and its linked images in %s',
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
    const image = {} as IconImage;
    const registry = {
      nativeOwner: atlas.nativeOwner,
      handle: () => handle,
      fromHandle: () => image,
    } as unknown as IconImages;
    const features = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      registry,
      image
    );
    const geom = (style: number) =>
      createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        style
      );
    const root = geom(features.nativeOwner()),
      child = geom(0),
      nested = geom(0),
      leader = geom(0);
    const view = { lng: 179.999, lat: 0, z: 9000, pitch: 0, bearing: 0 };
    const camera = createCamera(core, view, 800, 600, 45);
    const anchor = [0.5, 0.5] as const;
    const prepare = () => {
      root.prepare(camera, 'billboard', 'pixels', anchor);
      child.link(root, true, 10, 90, 0, 0.8);
      child.prepare(camera, 'billboard', 'pixels', anchor);
      nested.link(child, true, 5, 0, 0, 1);
      nested.prepare(camera, 'parent-image', 'pixels', anchor);
      leader.link(root, true, 10, 90, 1, 0.8);
      leader.prepare(camera, 'billboard', 'pixels', anchor);
    };
    const alpha = (g: typeof root, i = 0) => g.frame().paint[i * 40 + 9];
    try {
      points.add([
        { id: 1, lng: view.lng, lat: 0, z: 0 },
        { id: 2, lng: -179.999, lat: 0, z: 500 },
      ]);
      features.set([{ id: 1, opacity: 0.5 }], 1);
      features.setDistanceFade({
        startMeters: 8000,
        endMeters: 10000,
        features: [{ id: 2, startMeters: 8000, endMeters: 9000 }],
      });
      prepare();
      expect(alpha(root)).toBeCloseTo(0.25, 5);
      expect(alpha(child)).toBeCloseTo(0.5, 5);
      expect(alpha(nested)).toBeCloseTo(0.5, 5);
      expect(alpha(leader)).toBeCloseTo(0.25, 5);
      const half = (9000 - Math.hypot(8500, 0.002 * 111320)) / 1000;
      expect(alpha(root, 1)).toBeCloseTo(half, 5);
      expect(features.get(1, undefined)?.opacity).toBe(0.5);
      prepare();
      expect(root.frame().scannedSlots).toBe(0);

      // A configuration change can affect only the children of an invisible primary.
      features.set([{ id: 1, opacity: 0 }], 2);
      prepare();
      features.setDistanceFade({ startMeters: 8000, endMeters: 12000 });
      prepare();
      expect(alpha(root)).toBe(0);
      expect(alpha(child)).toBeCloseTo(0.75);
      expect(alpha(nested)).toBeCloseTo(0.75);
      expect(alpha(leader)).toBe(0);

      camera.update({ ...view, z: 25000 }, 800, 600);
      prepare();
      for (const g of [root, child, nested, leader])
        expect(g.frame().indexCount).toBe(0);
      points.updateMany([{ id: 1, lng: 179.998 }], 3);
      prepare();
      for (const g of [root, child, nested, leader])
        expect(g.frame()).toMatchObject({
          indexCount: 0,
          computedQuads: 0,
          scannedSlots: 0,
          cornerRangeCount: 0,
          paintRangeCount: 0,
        });
      points.add([{ id: 3, lng: view.lng, lat: 0, z: 1100 }]);
      prepare();
      for (const g of [root, child, nested, leader])
        expect(g.frame()).toMatchObject({
          transparentCount: 3,
          scannedSlots: 0,
        });

      camera.update(view, 800, 600);
      prepare();
      expect(alpha(root, 2)).toBe(1);
      expect(root.frame().transparentCount).toBe(1);
      expect(alpha(nested)).toBeCloseTo(
        (12000 - Math.hypot(9000, 0.001 * 111320)) / 4000,
        5
      );
      features.setDistanceFade({
        startMeters: 8000,
        endMeters: 10000,
        features: [{ id: 2, startMeters: 100, endMeters: 200 }],
      });
      prepare();
      expect(alpha(root, 1)).toBe(0);
      features.clear([2]);
      prepare();
      expect(alpha(root, 1)).toBe(0);
      points.remove([2]);
      points.add([{ id: 2, lng: view.lng, lat: 0, z: 0 }]);
      prepare();
      expect(alpha(root, 1)).toBeCloseTo(0.5, 5);
      expect(() =>
        features.setDistanceFade({
          startMeters: 0,
          endMeters: 1,
          features: [{ id: 99, startMeters: 1, endMeters: 2 }],
        })
      ).toThrow();
      prepare();
      expect(alpha(root, 1)).toBeCloseTo(0.5, 5);
      features.setDistanceFade(null);
      prepare();
      expect(alpha(root, 1)).toBe(1);
      expect(alpha(child)).toBe(1);
      expect(alpha(root)).toBe(0);
    } finally {
      for (const owner of [
        leader,
        nested,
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
