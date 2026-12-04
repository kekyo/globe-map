// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  planRasterFade,
  presentedRasterImage,
  type TileImage,
} from '../src/raster-fade.ts';
import { tileKey } from '../src/mesh.ts';

it('picks the visible ancestor until a queued detailed image starts appearing', () => {
  const parent = { z: 0, x: 0, y: 0, id: 1 };
  const child = { z: 1, x: 0, y: 0, id: 2 };
  const desired = (image: TileImage) =>
    new Map([[tileKey(child), { tile: child, image }]]);
  const first = planRasterFade(undefined, desired(parent), 0, 300);
  const queued = planRasterFade(first, desired(child), 100, 300);
  const replacing = planRasterFade(queued, desired(child), 300, 300);
  const at = (image: TileImage, fade: typeof first, time: number) =>
    presentedRasterImage(desired(image), fade, 0.25, 0.25, time);
  expect(at(parent, first, 0)).toBeUndefined();
  expect(at(child, queued, 100)).toBe(parent);
  expect(at(child, replacing, 300)).toBe(parent);
  expect(at(child, replacing, 301)).toBe(child);
});

it('keeps a resident ancestor visible as a camera reveals more of the same texture', () => {
  const image = { z: 0, x: 0, y: 0, id: 1 };
  const small = { z: 8, x: 75, y: 90 };
  const first = planRasterFade(
    undefined,
    new Map([[tileKey(small), { tile: small, image }]]),
    0,
    300
  );
  const wider = new Map([[tileKey(image), { tile: image, image }]]);
  const during = planRasterFade(first, wider, 150, 300);
  expect([...during.cells.keys()]).toEqual([tileKey(image)]);
  expect(during.nextEnd).toBe(300);
  const settled = planRasterFade(first, wider, 350, 300);
  expect([...settled.cells.keys()]).toEqual([tileKey(image)]);
  expect(settled.nextEnd).toBe(Infinity);
});

it('restores cached imagery at its prior opacity while newly loaded imagery still fades in', () => {
  const left = { z: 1, x: 0, y: 0, id: 1 };
  const right = { z: 1, x: 1, y: 0, id: 2 };
  const visible = new Map([[tileKey(left), { tile: left, image: left }]]);
  const initial = planRasterFade(undefined, visible, 10, 300);
  visible.set(tileKey(right), { tile: right, image: right });
  const restored = planRasterFade(
    undefined,
    visible,
    410,
    300,
    initial.revealed
  );
  expect(restored.cells.get(tileKey(left))?.start).toBe(-Infinity);
  expect(restored.cells.get(tileKey(right))?.start).toBe(410);
  const interrupted = planRasterFade(
    undefined,
    visible,
    100,
    300,
    initial.revealed
  );
  expect(interrupted.cells.get(tileKey(left))?.start).toBe(10);
});

it('preserves child footprints when zooming out and retires superseded images after the last fade', () => {
  const whole = { z: 0, x: 0, y: 0, id: 1 },
    quarter = { z: 1, x: 0, y: 0, id: 2 };
  const desired = (image: TileImage) =>
    new Map([[tileKey(image), { tile: image, image }]]);
  const first = planRasterFade(undefined, desired(whole), 0, 300);
  const child = planRasterFade(first, desired(quarter), 300, 300);
  expect(child.cells.get('1/0/0')?.from?.id).toBe(1);
  const newer = { ...whole, id: 3 };
  const merged = planRasterFade(child, desired(newer), 450, 300);
  expect(merged.cells.get('1/0/0')?.to.id).toBe(2);
  expect(merged.cells.get('1/1/1')?.to.id).toBe(3);
  const queued = planRasterFade(merged, desired(newer), 600, 300);
  expect(queued.cells.get('1/0/0')?.from?.id).toBe(2);
  const finished = planRasterFade(queued, desired(newer), 900, 300);
  expect([...finished.cells.keys()]).toEqual(['0/0/0']);
  expect([...finished.images]).toEqual([3]);
  expect(finished.nextEnd).toBe(Infinity);
  expect(planRasterFade(first, desired(quarter), 20, 0).nextEnd).toBe(Infinity);
});

it('keeps a settled basemap opaque on newly exposed ground while crossfading over its old detail', () => {
  const left = { z: 1, x: 0, y: 0, id: 1 };
  const parent = { z: 0, x: 0, y: 0, id: 2 };
  const initial = new Map([[tileKey(left), { tile: left, image: left }]]);
  const settled = planRasterFade(undefined, initial, 0, 0);
  const wide = new Map([[tileKey(parent), { tile: parent, image: parent }]]);
  const reveal = planRasterFade(settled, wide, 500, 300, new Map(), true);
  expect(presentedRasterImage(wide, reveal, 0.75, 0.25, 500)).toBe(parent);
  expect(presentedRasterImage(wide, reveal, 0.25, 0.25, 500)).toBe(left);
  expect(reveal.nextEnd).toBe(800);
  // An ordinary transparent raster can still fade in on previously empty ground.
  const overlay = planRasterFade(settled, wide, 500, 300);
  expect(presentedRasterImage(wide, overlay, 0.75, 0.25, 500)).toBeUndefined();
});
