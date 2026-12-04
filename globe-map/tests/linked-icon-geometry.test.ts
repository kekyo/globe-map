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
import { createLinkedIcons } from '../src/linked-icons.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import type { IconImage } from '../src/icon-types.ts';
import type { IconImages } from '../src/icon-images.ts';

it.each(['simd', 'scalar'] as const)(
  'places a linked image and leader at the same transformed origin in %s',
  async (variant) => {
    const core = await createCore(variant);
    const clock = core.api.gm_clock_create();
    const points = createPointStore(core);
    const group = (width: number, height: number, rotation: number) =>
      createValueStore(
        core,
        clock,
        [1, width, height, rotation, 1, 1, 1, 1, 1, 1],
        Array.from({ length: 10 }, () => [-1000, 1000] as const),
        Array(10).fill(0),
        Array(10).fill(0)
      );
    const base = group(20, 40, 90),
      label = group(10, 10, 0);
    const geometry = (owner: typeof base) =>
      createIconGeometry(core, points.nativePoints(), owner.nativeOwner(), 0);
    const root = geometry(base),
      child = geometry(label),
      line = geometry(label),
      grandchild = geometry(label);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const screen = (item: typeof root) => {
      const frame = item.frame();
      expect(frame.indexCount).toBe(6);
      return Array.from({ length: 4 }, (_, i) => [
        400 * (1 + frame.corners[i * 4] / frame.corners[i * 4 + 3]),
        300 * (1 - frame.corners[i * 4 + 1] / frame.corners[i * 4 + 3]),
      ]);
    };
    try {
      points.add([{ id: 'pin', lng: 0, lat: 0, z: 0 }]);
      root.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      child.link(root, true, 30, 90, 0, 1);
      child.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      const childQuad = screen(child);
      expect(childQuad[0][0]).toBeCloseTo(445, 3);
      expect(childQuad[0][1]).toBeCloseTo(295, 3);
      line.link(root, true, 30, 90, 4, 1);
      line.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      const leader = screen(line);
      expect(Math.min(...leader.map((v) => v[0]))).toBeCloseTo(420, 3);
      expect(Math.max(...leader.map((v) => v[0]))).toBeCloseTo(450, 3);
      expect(
        Math.max(...leader.map((v) => v[1])) -
          Math.min(...leader.map((v) => v[1]))
      ).toBeCloseTo(4, 3);
      grandchild.link(child, false, 10, 180, 0, 1);
      grandchild.prepare(camera, 'surface', 'pixels', [0.5, 0.5]);
      expect(screen(grandchild)[0][1]).toBeCloseTo(305, 3);
      child.link(root, false, 0, 0, 0, 1);
      child.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      expect(screen(child)[0][0]).toBeCloseTo(395, 3);
      points.updateMany([{ id: 'pin', lng: 0.0002 }], 10);
      root.prepare(camera, 'billboard-perspective', 'pixels', [0.5, 0.5]);
      child.link(root, true, 30, 90, 0, 1);
      child.prepare(camera, 'billboard-perspective', 'pixels', [0.5, 0.5]);
      grandchild.link(child, true, 4, 90, 0, 1);
      grandchild.prepare(camera, 'parent-image', 'pixels', [0.5, 0.5]);
      line.link(root, false, 30, 90, 4, 1);
      line.prepare(camera, 'surface', 'pixels', [0.5, 0.5]);
      // Each textured quad, including a digit painted on its badge, stays at
      // the anchor's depth so the two triangles share one image mapping.
      const depth =
        1 / camera.projectLine({ lng: 0.0002, lat: 0 })!.inverseDepth;
      for (const image of [root, child, grandchild]) {
        const frame = image.frame();
        expect(frame.indexCount).toBe(6);
        for (const w of [3, 7, 11, 15])
          expect(frame.corners[w]).toBeCloseTo(depth, 4);
      }
      const segment = line.frame().corners;
      expect(Math.abs(segment[3] - segment[11])).toBeGreaterThan(0.01);
      // The orbit segment stays perpendicular to the ray from eye to the parent pivot.
      const tx = (Math.tan(Math.PI / 8) * 800) / 600,
        ty = Math.tan(Math.PI / 8);
      const direction = camera.project({ lng: 0.0002, lat: 0 })!;
      const eyeRay = [
        (direction.x / 400 - 1) * tx,
        (1 - direction.y / 300) * ty,
        -1,
      ];
      const depths = Array.from(
        { length: 4 },
        (_, i) =>
          eyeRay[0] * segment[i * 4] * tx +
          eyeRay[1] * segment[i * 4 + 1] * ty +
          segment[i * 4 + 3]
      );
      expect(Math.max(...depths) - Math.min(...depths)).toBeLessThan(0.0001);
      // A pitched surface parent foreshortens its own orbit. A billboard child
      // still travels on a screen-space circle, even away from the camera axis.
      camera.update(
        { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 60 },
        800,
        600
      );
      const pivot = { x: 450, y: 300 };
      points.updateMany([{ id: 'pin', ...camera.unproject(pivot)! }], 20);
      root.prepare(camera, 'surface', 'pixels', [0.5, 0.5]);
      for (const mode of [
        'surface',
        'billboard',
        'billboard-perspective',
      ] as const) {
        for (const bearing of [0, 45, 90, 180, 270]) {
          child.link(root, false, 30, bearing, 0, 1);
          child.prepare(camera, mode, 'pixels', [0.5, 0.5]);
          line.link(root, false, 30, bearing, 4, 1);
          line.prepare(camera, mode, 'pixels', [0.5, 0.5]);
          const segment = screen(line);
          const endX = (segment[2][0] + segment[3][0]) / 2;
          const endY = (segment[2][1] + segment[3][1]) / 2;
          if (mode === 'surface') {
            if (bearing === 0) expect(pivot.y - endY).toBeLessThan(20);
          } else {
            const radians = (bearing * Math.PI) / 180;
            expect((segment[0][0] + segment[1][0]) / 2).toBeCloseTo(pivot.x, 3);
            expect((segment[0][1] + segment[1][1]) / 2).toBeCloseTo(pivot.y, 3);
            expect(endX).toBeCloseTo(pivot.x + 30 * Math.sin(radians), 3);
            expect(endY).toBeCloseTo(pivot.y - 30 * Math.cos(radians), 3);
            const quad = screen(child);
            expect((quad[0][0] + quad[3][0]) / 2).toBeCloseTo(endX, 3);
            expect((quad[0][1] + quad[3][1]) / 2).toBeCloseTo(endY, 3);
          }
        }
      }
      points.add(
        Array.from({ length: 128 }, (_, id) => ({ id, lng: 0, lat: 0, z: 0 }))
      );
      const prepareGraph = () => {
        root.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
        child.link(root, false, 30, 90, 0, 1);
        child.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
        grandchild.link(child, false, 20, 45, 0, 1);
        grandchild.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      };
      prepareGraph();
      points.updateMany([{ id: 44, lng: 0.0001 }], 20);
      prepareGraph();
      expect(child.frame().computedQuads).toBe(1);
      expect(grandchild.frame().computedQuads).toBe(1);
    } finally {
      for (const item of [
        grandchild,
        line,
        child,
        root,
        label,
        base,
        points,
        camera,
      ])
        item.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['simd', 'scalar'] as const)(
  'stores thousands of individual glyph images without allocating animation state for each glyph in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const atlas = createIconAtlas(core);
    const glyphs = Array.from(
      { length: 3 },
      (_, digit) => ({ id: String(digit) }) as IconImage
    );
    const sprites = glyphs.map(() =>
      atlas.register(new Uint8Array(16).fill(255), 2, 2, 16)
    );
    const images = {
      nativeOwner: () => atlas.nativeOwner(),
      handle: (glyph: IconImage) => sprites[glyphs.indexOf(glyph)],
    } as unknown as IconImages;
    const labels = createLinkedIcons(
      core,
      clock,
      points,
      {} as WebGL2RenderingContext,
      images
    );
    const count = 16_384;
    try {
      for (let start = 0; start < count; start += 512)
        points.add(
          Array.from({ length: 512 }, (_, i) => ({
            id: start + i,
            lng: 0,
            lat: 0,
            z: 0,
          }))
        );
      const before = core.memory.buffer.byteLength;
      labels.set([
        {
          id: 'digit',
          image: glyphs[0],
          width: 8,
          height: 12,
          featureImages: Array.from({ length: count }, (_, id) => ({
            id,
            image: glyphs[1 + (id % 2)],
          })),
        },
      ]);
      expect(core.memory.buffer.byteLength - before).toBeLessThan(
        8 * 1024 * 1024
      );
      expect(sprites.map((sprite) => atlas.remove(sprite))).toEqual([
        false,
        false,
        false,
      ]);
      points.remove(Array.from({ length: count / 2 }, (_, i) => 2 * i));
      expect(atlas.remove(sprites[1])).toBe(true);
      labels.set([]);
      expect(atlas.remove(sprites[0])).toBe(true);
      expect(atlas.remove(sprites[2])).toBe(true);
    } finally {
      labels.dispose();
      atlas.dispose();
      points.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
