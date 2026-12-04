// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCore } from '../src/core';
const core = await createCore('auto');
import { describe, expect, it } from 'vitest';
import { createCamera, readInitialView } from './camera-fixture.ts';
import { tileLocation } from './mesh-fixture.ts';

const limits = { minAltitude: 100, maxAltitude: 50_000_000 };
const view = { pitch: 0, lng: 139.7, lat: 35.7, z: 12_000_000, bearing: 0 };

describe('globe camera', () => {
  it('keeps continuous longitude and clamps latitude and altitude', () => {
    expect(
      readInitialView(core, { ...view, lng: 901, lat: 95, z: 1 }, limits)
    ).toEqual({
      ...view,
      lng: 901,
      lat: expect.closeTo(85.0511287798066, 12),
      z: 100,
    });
    expect(() => readInitialView(core, { ...view, z: NaN }, limits)).toThrow();
  });

  it.each([-1, 1])('limits the camera to the %s raster edge', (hemisphere) => {
    const edge = tileLocation(
      0.5,
      hemisphere > 0 ? 0 : 1,
      'web-mercator',
      core
    ).lat;
    const clamped = readInitialView(
      core,
      { ...view, lat: hemisphere * 90 },
      limits
    );
    expect(clamped.lat).toBeCloseTo(edge, 12);
    expect(
      readInitialView(core, { ...view, lat: hemisphere * 85 }, limits).lat
    ).toBe(hemisphere * 85);
  });

  it('projects the center, rejects the far side and picks only the sphere', () => {
    const camera = createCamera(core, view, 800, 600, 45);
    expect(camera.project(view)).toEqual({ x: 400, y: 300 });
    expect(camera.project({ lng: view.lng + 180, lat: -view.lat })).toBeNull();
    expect(camera.unproject({ x: 0, y: 0 })).toBeNull();
    const point = camera.unproject({ x: 400, y: 300 });
    expect(point?.lng).toBeCloseTo(view.lng, 9);
    expect(point?.lat).toBeCloseTo(view.lat, 9);
  });

  it('round trips locations at 100m altitude without float32 jitter', () => {
    const camera = createCamera(
      core,
      { ...view, lng: 859.7, z: 100 },
      1200,
      800,
      45
    );
    const location = { lng: 859.7001, lat: 35.7001 };
    const screen = camera.project(location)!;
    const result = camera.unproject(screen)!;
    expect(result.lng).toBeCloseTo(location.lng, 9);
    expect(result.lat).toBeCloseTo(location.lat, 9);
  });

  it('rotates projection and panning with bearing', () => {
    const north = createCamera(core, { ...view, lng: 0, lat: 0 }, 800, 600, 45);
    const east = createCamera(
      core,
      { ...view, lng: 0, lat: 0, bearing: 90 },
      800,
      600,
      45
    );
    expect(north.project({ lng: 2, lat: 0 })!.x).toBeGreaterThan(400);
    expect(east.project({ lng: 2, lat: 0 })!.y).toBeLessThan(300);
    expect(north.pan(100, 0, { x: 400, y: 300 }).lng).toBeLessThan(0);
    expect(east.pan(100, 0, { x: 400, y: 300 }).lat).toBeGreaterThan(0);
  });
});

describe.each(['scalar', 'simd'] as const)('%s surface panning', (variant) => {
  it.each([-85, -80, 0, 80, 85])(
    'keeps the grabbed location under the pointer at latitude %s',
    async (lat) => {
      const core = await createCore(variant);
      for (const z of [100, 100_000, 12_000_000, 50_000_000]) {
        for (const bearing of [0, 37, 90, 180, 270]) {
          for (const origin of [
            { x: 400, y: 300 },
            { x: 435, y: 325 },
            { x: 385, y: 270 },
          ]) {
            const initial = { lng: 899.9, lat, z, bearing, pitch: 0 };
            let camera = createCamera(core, initial, 800, 600, 45);
            const anchor = camera.unproject(origin)!;
            expect(anchor).not.toBeNull();
            let previous = origin;
            // Choose reachable destinations with the same altitude and bearing.
            // The view returns to its start so accumulated drift is also observable.
            for (let step = 1; step <= 24; step++) {
              const angle = (step * Math.PI) / 12;
              const scale = Math.min(z / 12_000_000, 1);
              const target = createCamera(
                core,
                {
                  ...initial,
                  lng: initial.lng + Math.sin(angle) * 6 * scale,
                  lat:
                    initial.lat -
                    Math.sign(lat) * (1 - Math.cos(angle)) * scale,
                },
                800,
                600,
                45
              );
              const destination = target.project(anchor)!;
              target.dispose();
              expect(destination).not.toBeNull();
              const next = readInitialView(
                core,
                camera.pan(
                  destination.x - previous.x,
                  destination.y - previous.y,
                  previous
                ),
                limits
              );
              camera.dispose();
              camera = createCamera(core, next, 800, 600, 45);
              const actual = camera.project(anchor)!;
              expect(actual).not.toBeNull();
              expect(
                Math.hypot(actual.x - destination.x, actual.y - destination.y),
                JSON.stringify({ variant, lat, z, bearing, origin, step })
              ).toBeLessThan(0.00001);
              expect(next.z).toBe(z);
              expect(next.bearing).toBe(bearing);
              previous = destination;
            }
            camera.dispose();
          }
        }
      }
    }
  );

  it.each([-1, 1])(
    'stops at the %s raster edge and responds immediately to reversing the drag',
    async (hemisphere) => {
      const core = await createCore(variant);
      let camera = createCamera(
        core,
        {
          pitch: 0,
          lng: 899.9,
          lat: hemisphere * 84,
          z: 12_000_000,
          bearing: 0,
        },
        800,
        600,
        45
      );
      let origin = { x: 400, y: 300 };
      for (let step = 0; step < 12; step++) {
        const view = readInitialView(
          core,
          camera.pan(0, hemisphere * 5, origin),
          limits
        );
        camera.dispose();
        camera = createCamera(core, view, 800, 600, 45);
        origin = { x: origin.x, y: origin.y + hemisphere * 5 };
        expect(Math.abs(view.lat)).toBeLessThanOrEqual(85.0511287798066);
        expect(view.lng).toBeCloseTo(899.9, 9);
      }
      expect(camera.view.lat).toBeCloseTo(hemisphere * 85.0511287798066, 12);
      const reversed = readInitialView(
        core,
        camera.pan(0, -hemisphere * 5, origin),
        limits
      );
      expect(Math.abs(reversed.lat)).toBeLessThan(Math.abs(camera.view.lat));
      camera.dispose();
    }
  );
});
