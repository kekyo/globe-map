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
import { createIconGroupOrder } from '../src/icon-group-order.ts';
import { createIconFeatures } from '../src/icon-features.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import type { IconImages } from '../src/icon-images.ts';
import type { IconImage } from '../src/icon-types.ts';

it.each(['scalar', 'simd'] as const)(
  'draws all visible pieces of each point together in anchor depth order in %s',
  async (variant) => {
    const core = await createCore(variant);
    const points = createPointStore(core),
      clock = core.api.gm_clock_create();
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 100, pitch: 0, bearing: 0 },
      800,
      600,
      45
    );
    const values = createValueStore(
      core,
      clock,
      [1, 10, 10, 0, 1, 1, 1, 1, 1, 1],
      Array.from({ length: 10 }, () => [-1000, 1000]),
      Array(10).fill(0),
      Array(10).fill(0)
    );
    const atlas = createIconAtlas(core);
    const handles = [0, 1].map(() =>
      atlas.register(new Uint8Array(16 * 16 * 4).fill(255), 16, 16, 16)
    );
    const pages = handles.map((h) => atlas.info(h)![0]);
    expect(pages[0]).not.toBe(pages[1]);
    const symbols = [{}, {}] as IconImage[];
    const registry = {
      nativeOwner: atlas.nativeOwner,
      handle: (i: IconImage) => handles[symbols.indexOf(i)],
    } as unknown as IconImages;
    const feature = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      registry,
      symbols[0]
    );
    const badgeFeatures = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      registry,
      symbols[0]
    );
    const badge = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      badgeFeatures.nativeOwner()
    );
    const digit = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      feature.nativeOwner()
    );
    const group = createIconGroupOrder(core, 2);
    const center = [0.5, 0.5] as const;
    const input = [badge, digit];
    const prepare = (offset: number) => {
      badge.prepare(camera, 'billboard', 'pixels', center);
      digit.link(badge, false, offset, 270, 0, 1);
      digit.prepare(camera, 'parent-image', 'pixels', center);
      group.prepare(badge, input);
      const f = group.frame();
      const quads = Array.from(
        { length: f.indexCount / 6 },
        (_, i) => f.indices[i * 6] / 4
      );
      return {
        slots: quads,
        batches: [...f.batches.subarray(0, f.batchCount * 3)],
        stride: badge.frame().capacity,
        revision: f.revision,
      };
    };
    try {
      points.add([
        { id: 'near', lng: 0, lat: 0, z: 20 },
        { id: 'far', lng: 0, lat: 0, z: 0 },
        { id: 'tie', lng: 0, lat: 0, z: 0 },
      ]);
      feature.set([{ id: 'far', image: symbols[1] }], 0);
      const initial = prepare(0),
        n = initial.stride;
      expect(initial.slots).toEqual([1, n + 1, 2, n + 2, 0, n]);
      expect(initial.batches).toEqual([
        pages[0],
        0,
        6,
        pages[1],
        6,
        6,
        pages[0],
        12,
        24,
      ]);
      expect(prepare(0).revision).toBe(initial.revision);
      // Paint-only page and opacity changes neither move nor re-upload indices.
      feature.set([{ id: 'far', image: symbols[0], opacity: 0.5 }], 1);
      const repaint = prepare(0);
      expect(repaint.slots).toEqual(initial.slots);
      expect(repaint.revision).toBe(initial.revision);
      expect(repaint.batches).toEqual([pages[0], 0, 36]);
      points.updateMany(
        [
          { id: 'near', z: 0 },
          { id: 'far', z: 20 },
        ],
        2
      );
      const swapped = prepare(0);
      expect(swapped.slots).toEqual([0, n, 2, n + 2, 1, n + 1]);
      expect(swapped.revision).not.toBe(initial.revision);
      const half = camera.unproject({ x: 615, y: 300 })!;
      points.updateMany([{ id: 'near', lng: half.lng * 2 }], 3);
      const clipped = prepare(45);
      expect(clipped.slots).toContain(n);
      expect(clipped.slots).not.toContain(0);
      expect(prepare(45).revision).toBe(clipped.revision);
      // Slots survive removal/reuse, with current point generation breaking equal depths.
      points.remove(['near']);
      points.add([{ id: 'new', lng: 0, lat: 0, z: 0 }]);
      expect(prepare(0).slots).toEqual([2, n + 2, 0, n, 1, n + 1]);
      // A memory growth between preparation and consumption must rebind the views.
      const allocation = core.allocate(core.memory.buffer.byteLength);
      try {
        expect([...group.frame().indices.subarray(0, 6)]).toEqual([
          8, 9, 10, 10, 9, 11,
        ]);
      } finally {
        core.api.free(allocation);
      }
      // Growing the point store changes every subsequent member's vertex offset,
      // even when all added points are on the opposite side of the globe.
      const beforeGrowth = prepare(0);
      points.add(
        Array.from({ length: n }, (_, i) => ({
          id: 'hidden-' + i,
          lng: 180,
          lat: 0,
          z: 0,
        }))
      );
      const growth = prepare(0),
        stride = growth.stride;
      expect(stride).toBeGreaterThan(n);
      expect(growth.revision).not.toBe(beforeGrowth.revision);
      expect(growth.slots).toEqual([2, stride + 2, 0, stride, 1, stride + 1]);
    } finally {
      for (const owner of [
        group,
        digit,
        badge,
        feature,
        badgeFeatures,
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
