// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { describe, expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera, RADIUS } from './camera-fixture.ts';

describe.each(['scalar', 'simd'] as const)('%s anchored zoom', (variant) => {
  it('keeps the picked point fixed across altitude, bearing, latitude and field of view changes', async () => {
    const core = await createCore(variant);
    for (const lat of [-70, 0, 70])
      for (const bearing of [0, 37, 90, 180, 270])
        for (const fov of [30, 75]) {
          const initial = { lng: 899.9, lat, z: 12_000_000, bearing, pitch: 0 };
          const point = { x: 407, y: 296 };
          let camera = createCamera(core, initial, 800, 600, fov);
          const anchor = camera.unproject(point)!;
          try {
            for (const z of [
              100, 100_000, 12_000_000, 50_000_000, 12_000_000,
            ]) {
              const next = camera.zoom(z, point);
              expect(next.z).toBe(z);
              expect(next.bearing).toBe(bearing);
              expect(Math.abs(next.lng - initial.lng)).toBeLessThan(30);
              camera.dispose();
              camera = createCamera(core, next, 800, 600, fov);
              const projected = camera.project(anchor)!;
              expect(projected).not.toBeNull();
              expect(
                Math.hypot(projected.x - point.x, projected.y - point.y),
                JSON.stringify({ variant, lat, bearing, fov, z })
              ).toBeLessThan(0.00001);
            }
            expect(camera.view.lng).toBeCloseTo(initial.lng, 8);
            expect(camera.view.lat).toBeCloseTo(initial.lat, 8);
          } finally {
            camera.dispose();
          }
        }
  });

  it('zooms at the center or outside the globe without moving the center', async () => {
    const core = await createCore(variant);
    const view = {
      pitch: 0,
      lng: 899.9,
      lat: 35.7,
      z: 12_000_000,
      bearing: 37,
    };
    const camera = createCamera(core, view, 800, 600, 45);
    try {
      for (const point of [
        { x: 400, y: 300 },
        { x: 0, y: 0 },
        { x: -1, y: 300 },
        { x: 900, y: 300 },
      ]) {
        expect(camera.zoom(100, point)).toEqual({ ...view, z: 100 });
      }
      expect(camera.zoom(view.z, { x: 450, y: 320 })).toEqual(view);
      expect(() => camera.zoom(NaN, { x: 400, y: 300 })).toThrow(RangeError);
      expect(() => camera.zoom(100, { x: Infinity, y: 300 })).toThrow(
        RangeError
      );
      expect(() => camera.zoom(100, { x: 400, y: NaN })).toThrow(RangeError);
    } finally {
      camera.dispose();
    }
    expect(() => camera.zoom(100, { x: 400, y: 300 })).toThrow();
  });

  it('follows the anchor up to the silhouette before continuing to zoom out', async () => {
    const core = await createCore(variant);
    const view = { pitch: 0, lng: 899.9, lat: 0, z: 12_000_000, bearing: 0 };
    const camera = createCamera(core, view, 800, 600, 45);
    const point = { x: 600, y: 300 };
    try {
      const anchor = camera.unproject(point)!;
      const focal = 300 / Math.tan(Math.PI / 8);
      const angle = Math.atan2(focal, 200);
      const boundary = RADIUS * (Math.hypot(1, focal / 200) - 1);
      const atBoundary = camera.zoom(boundary, point);
      const beyond = camera.zoom(50_000_000, point);
      expect(beyond.z).toBe(50_000_000);
      expect(beyond.lat).toBeCloseTo(0, 10);
      expect(beyond.lng).toBeCloseTo(anchor.lng - (angle * 180) / Math.PI, 6);
      expect(beyond.lng).toBeCloseTo(atBoundary.lng, 6);
      const before = camera.zoom(boundary * (1 - 1e-10), point);
      expect(Math.abs(before.lng - beyond.lng)).toBeLessThan(0.001);
      const moved = createCamera(core, beyond, 800, 600, 45);
      try {
        expect(moved.unproject(point)).toBeNull();
        expect(moved.project(anchor)!.x).toBeLessThan(point.x);
        expect(moved.zoom(40_000_000, point)).toEqual({
          ...beyond,
          z: 40_000_000,
        });
      } finally {
        moved.dispose();
      }
    } finally {
      camera.dispose();
    }
  });

  it.each([-1, 1])(
    'stops following at the %s latitude limit and immediately responds to reversing zoom',
    async (side) => {
      const core = await createCore(variant);
      const view = {
        pitch: 0,
        lng: 899.9,
        lat: side * 80,
        z: 12_000_000,
        bearing: 0,
      };
      const camera = createCamera(core, view, 800, 600, 45);
      const point = { x: 400, y: 300 + side * 80 };
      const limit = (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI;
      try {
        const anchor = camera.unproject(point)!;
        const gamma = ((limit - Math.abs(anchor.lat)) * Math.PI) / 180;
        const boundary =
          RADIUS *
          (Math.cos(gamma) - 1 + (Math.sin(gamma) * camera.focal) / 80);
        const before = camera.zoom(boundary - 1, point);
        expect(Math.abs(before.lat)).toBeLessThan(limit);
        const next = camera.zoom(50_000_000, point);
        expect(next.lat).toBeCloseTo(side * limit, 10);
        expect(next.lng).toBeCloseTo(view.lng, 10);
        expect(next.z).toBe(50_000_000);
        const atBoundary = camera.zoom(boundary, point);
        expect(next.lat).toBeCloseTo(atBoundary.lat, 10);
        const moved = createCamera(core, next, 800, 600, 45);
        try {
          const reverseAnchor = moved.unproject(point)!;
          const reversed = moved.zoom(45_000_000, point);
          expect(Math.abs(reversed.lat)).toBeLessThan(limit);
          const back = createCamera(core, reversed, 800, 600, 45);
          const projected = back.project(reverseAnchor)!;
          back.dispose();
          expect(
            Math.hypot(projected.x - point.x, projected.y - point.y)
          ).toBeLessThan(0.00001);
        } finally {
          moved.dispose();
        }
      } finally {
        camera.dispose();
      }
    }
  );

  it.each([-1, 1])(
    'keeps the same longitude branch when the picked point is beyond the %s pole',
    async (side) => {
      const core = await createCore(variant);
      const view = {
        pitch: 0,
        lng: 899.9,
        lat: side * 80,
        z: 12_000_000,
        bearing: 0,
      };
      const camera = createCamera(core, view, 800, 600, 45);
      try {
        const point = { x: 400, y: 300 - side * 150 };
        const anchor = camera.unproject(point)!;
        expect(Math.abs(anchor.lng - view.lng)).toBeCloseTo(180, 8);
        const next = camera.zoom(100, point);
        expect(next.lat).toBeCloseTo(side * 85.0511287798066, 10);
        expect(next.lng).toBeCloseTo(view.lng, 10);
        expect(next.z).toBe(100);
      } finally {
        camera.dispose();
      }
    }
  );

  it('stops following where fixed-bearing solutions meet, before reaching either the pole or silhouette', async () => {
    const core = await createCore(variant);
    // This oblique ray reaches its fixed-bearing limit at a 60-degree surface
    // angle, while the silhouette is at about 78.7 degrees and latitude at 49.1.
    const view = {
      pitch: 0,
      lng: 899.9,
      lat: 30.009165082627124,
      z: 19_006_736.58871792,
      bearing: 0,
    };
    const point = { x: 525.4462165105616, y: 227.57359312880715 };
    const boundary = 24_429_074.854087338;
    const camera = createCamera(core, view, 800, 600, 45);
    try {
      const anchor = camera.unproject(point)!;
      const next = camera.zoom(25_770_755.697198603, point);
      const atBoundary = camera.zoom(boundary, point);
      expect(next.lat).toBeCloseTo(49.10660535086911, 5);
      expect(next.lng).toBeCloseTo(atBoundary.lng, 5);
      expect(next.lat).toBeCloseTo(atBoundary.lat, 5);
      expect(next.z).toBe(25_770_755.697198603);
      const edge = createCamera(core, { ...next, z: boundary }, 800, 600, 45);
      const projected = edge.project(anchor)!;
      edge.dispose();
      expect(
        Math.hypot(projected.x - point.x, projected.y - point.y)
      ).toBeLessThan(0.00001);
      expect(
        Math.abs(camera.zoom(boundary - 1, point).lng - next.lng)
      ).toBeLessThan(0.1);
    } finally {
      camera.dispose();
    }
  });

  it.each([-1, 1])(
    'keeps longitude stable when zooming into the %s pole itself',
    async (side) => {
      const core = await createCore(variant);
      for (const bearing of [0, 37, 90, 180, 270]) {
        const view = {
          lng: 899.9,
          lat: side * 80,
          z: 12_000_000,
          bearing,
          pitch: 0,
        };
        const camera = createCamera(core, view, 800, 600, 45);
        try {
          const point = camera.project({ lng: view.lng, lat: side * 90 })!;
          const next = camera.zoom(100, point);
          expect(next.lng, JSON.stringify({ side, bearing })).toBeCloseTo(
            view.lng,
            8
          );
          expect(next.lat).toBeCloseTo(side * 85.0511287798066, 8);
          expect(next.z).toBe(100);
          expect(next.bearing).toBe(bearing);
        } finally {
          camera.dispose();
        }
      }
    }
  );
});
