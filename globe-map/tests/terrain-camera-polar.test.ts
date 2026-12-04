// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrain } from '../src/terrain.ts';

it.each(['scalar', 'simd'] as const)(
  'stops %s terrain zoom at the fixed-bearing polar limit without moving the grabbed triangle',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      terrain = createTerrain(core, 'sphere');
    terrain.set({
      sourceId: 'test',
      id: 'world',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: -180, north: 90, east: 180, south: -90 },
      values: new Float32Array(4).fill(5000),
      validity: new Uint8Array(4).fill(1),
    });
    const camera = createCamera(
      core,
      {
        lng: 899.9,
        lat: 30.009165082627124,
        z: 19006736.58871792,
        bearing: 0,
        pitch: 0,
      },
      800,
      600,
      45
    );
    const point = { x: 525.4462165105616, y: 227.57359312880715 };
    const approximate = camera.unproject(point)!;
    const x = Math.floor(
        (((((approximate.lng + 180) % 360) + 360) % 360) / 180) * 16
      ),
      y = Math.floor(((90 - approximate.lat) / 180) * 16);
    const surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(1, 4, x, y, 9, 0, 0, 0, terrain.native()),
      list = core.allocate(4);
    try {
      core.integers(list, 1)[0] = mesh;
      expect(api.gm_surface_replace(surface, list, 1)).toBe(1);
      expect(
        api.gm_camera_bind_surface(
          camera.pointer,
          surface,
          terrain.native(),
          100
        )
      ).toBe(1);

      const anchor = camera.pickSurface(point)!;
      expect(anchor).not.toBeNull();
      const requested = 25770755.697198603,
        next = camera.zoom(requested, point);
      expect(next.z).toBeGreaterThan(camera.view.z);
      expect(next.z).toBeLessThan(requested);
      camera.update(next, 800, 600);
      const projected = camera.project(anchor)!;
      expect(projected).not.toBeNull();
      expect(
        Math.hypot(projected.x - point.x, projected.y - point.y)
      ).toBeLessThan(0.00001);
    } finally {
      camera.dispose();
      api.free(list);
      api.gm_mesh_destroy(mesh);
      api.gm_surface_destroy(surface);
      terrain.dispose();
    }
  }
);
