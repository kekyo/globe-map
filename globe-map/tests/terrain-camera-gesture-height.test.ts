// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import { createViewState } from '../src/view-state.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps %s terrain gesture height when leaving a collision-raised view',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      terrain = createTerrain(core, 'sphere'),
      clock = api.gm_clock_create();
    terrain.set({
      sourceId: 'test',
      id: 'slope',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: -0.02, north: 0.02, east: 0.02, south: -0.02 },
      values: new Float32Array([6000, 0, 6000, 0]),
      validity: new Uint8Array(4).fill(1),
    });
    const surface = api.gm_surface_create(),
      meshes = [4095, 4096].map((x) =>
        api.gm_mesh_create(1, 12, x, 2047, 16, 0, 0, 0, terrain.native())
      ),
      list = core.allocate(8);
    const view = createViewState(
      core,
      clock,
      { lng: -0.015, lat: 0.005, z: 1000, bearing: 0, pitch: 0 },
      { minAltitude: 100, maxAltitude: 50000000 },
      800,
      600,
      45
    );
    try {
      core.integers(list, 2).set(meshes);
      expect(api.gm_surface_replace(surface, list, 2)).toBe(1);
      view.bindSurface(surface, terrain.native(), 1);
      const origin = { x: 400, y: 300 },
        destination = { x: 100, y: 300 };
      for (const operation of ['pan', 'orient', 'touch']) {
        view.setView(
          { lng: -0.015, lat: 0.005, z: 1000, bearing: 0, pitch: 0 },
          0
        );
        expect(view.read(undefined).z.target).toBe(1000);
        const height = view.getView().z,
          anchor = view.camera.pickSurface(origin)!;
        expect(height).toBeGreaterThan(5000);
        if (operation === 'pan') view.pan(-300, 0, origin, 0);
        else if (operation === 'orient')
          view.orient(5, 0, origin, destination, 0);
        else {
          const input = view.createPointerInput();
          const box = {
            width: 800,
            height: 600,
            left: 0,
            top: 0,
            outerWidth: 800,
            outerHeight: 600,
          };
          try {
            input.write(340, 300, box, box);
            input.writeSecond(460, 300);
            input.beginPair({
              zoom: true,
              rotate: true,
              pitch: true,
              rotationThreshold: 15,
            });
            input.write(40, 300, box, box);
            input.writeSecond(160, 300);
            input.move(0);
          } finally {
            input.dispose();
          }
        }
        expect(view.getView().z).toBeCloseTo(height, 6);
        expect(view.read(undefined).z.target).toBeCloseTo(height, 6);
        const projected = view.camera.project(anchor)!;
        expect(projected).not.toBeNull();
        expect(
          Math.hypot(projected.x - destination.x, projected.y - destination.y)
        ).toBeLessThan(0.00001);
      }
    } finally {
      view.dispose();
      api.gm_clock_destroy(clock);
      api.free(list);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
      api.gm_surface_destroy(surface);
      terrain.dispose();
    }
  }
);
