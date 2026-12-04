// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import { createViewState } from '../src/view-state.ts';

it.each([
  ['scalar', 0],
  ['simd', 0],
  ['scalar', 45],
  ['simd', 45],
] as const)(
  'uses the rendered %s terrain at pitch %s for picking and preserves a 3D drag and zoom anchor',
  async (variant, pitch) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create(),
      terrain = createTerrain(core, 'sphere');
    const grid: HeightGrid = {
      sourceId: 'test',
      id: 'flat',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: 0, north: 0, east: 180 / 1024, south: -180 / 1024 },
      values: new Float32Array(4).fill(5000),
      validity: new Uint8Array(4).fill(1),
    };
    terrain.set(grid);
    const mesh = api.gm_mesh_create(
        1,
        10,
        1024,
        512,
        14,
        0,
        0,
        0,
        terrain.native()
      ),
      list = core.allocate(4);
    const camera = createCamera(
      core,
      { lng: 0.05, lat: -0.08, z: 10000, bearing: 17, pitch },
      800,
      600,
      45
    );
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

      const pick = api.gm_camera_unproject(camera.pointer, 290, 240),
        anchor = [...core.doubles(pick, 3)];
      expect(anchor[2]).toBeCloseTo(5000, 1);
      const point = { lng: anchor[0], lat: anchor[1] };
      expect(camera.project(point)).toMatchObject({
        x: expect.closeTo(290, 5),
        y: expect.closeTo(240, 5),
      });
      const next = camera.pan(37, 23, { x: 290, y: 240 });
      camera.update(next, 800, 600);
      expect(camera.project(point)).toMatchObject({
        x: expect.closeTo(327, 5),
        y: expect.closeTo(263, 5),
      });
      const zoom = camera.zoom(8500, { x: 327, y: 263 });
      camera.update(zoom, 800, 600);
      expect(camera.project(point)).toMatchObject({
        x: expect.closeTo(327, 5),
        y: expect.closeTo(263, 5),
      });
      expect(api.gm_camera_bind_surface(camera.pointer, 0, 0, 100)).toBe(1);

      const flat = api.gm_camera_unproject(camera.pointer, 400, 300);
      expect(core.doubles(flat, 3)[2]).toBe(0);
    } finally {
      camera.dispose();
      api.free(list);
      api.gm_mesh_destroy(mesh);
      api.gm_surface_destroy(surface);
      terrain.dispose();
    }
  }
);

it('keeps the camera clear of the rendered triangle when a coarse saddle lies above the input interpolation', async () => {
  const core = await createCore('scalar'),
    api = core.api,
    terrain = createTerrain(core, 'sphere');
  const size = 180 / 1024;
  terrain.set({
    sourceId: 'test',
    id: 'saddle',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: 0, north: 0, east: size, south: -size },
    values: new Float32Array([10000, 0, 0, 10000]),
    validity: new Uint8Array(4).fill(1),
  });
  const surface = api.gm_surface_create(),
    mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 0, terrain.native()),
    fine = api.gm_mesh_create(1, 10, 1024, 512, 14, 0, 0, 0, terrain.native()),
    list = core.allocate(4),
    clock = api.gm_clock_create();
  const view = createViewState(
      core,
      clock,
      { lng: size / 8, lat: -size / 8, z: 100, bearing: 0, pitch: 0 },
      { minAltitude: 100, maxAltitude: 50000000 },
      800,
      600,
      45
    ),
    camera = view.camera;
  try {
    core.integers(list, 1)[0] = fine;
    expect(api.gm_surface_replace(surface, list, 1)).toBe(1);
    view.bindSurface(surface, terrain.native(), 1);
    const before = view.getView().z;
    core.integers(list, 1)[0] = mesh;
    expect(api.gm_surface_replace(surface, list, 1)).toBe(1);
    const actual = core.doubles(
      api.gm_surface_sample(surface, size / 8, -size / 8),
      7
    )[4];
    expect(actual).toBeGreaterThan(7812.5 + 100);
    expect(view.bindSurface(surface, terrain.native(), 1)).toBe(true);
    expect(view.getView().z).toBeGreaterThan(before);
    expect(core.doubles(camera.pointer + 16, 1)[0]).toBeGreaterThanOrEqual(
      actual + 100 - 1e-6
    );
    expect(camera.pickSurface({ x: 400, y: 300 })!.z).toBeCloseTo(actual, 5);
    expect(view.read(undefined).z.target).toBe(100);
  } finally {
    view.dispose();
    api.gm_clock_destroy(clock);
    api.free(list);
    api.gm_mesh_destroy(mesh);
    api.gm_mesh_destroy(fine);
    api.gm_surface_destroy(surface);
    terrain.dispose();
  }
});

it('publishes terrain-constrained camera values while retaining the requested height target', async () => {
  const core = await createCore('scalar'),
    api = core.api,
    clock = api.gm_clock_create(),
    terrain = createTerrain(core, 'sphere');
  terrain.set({
    sourceId: 'test',
    id: 'high',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, north: 1, east: 1, south: -1 },
    values: new Float32Array(4).fill(6000),
    validity: new Uint8Array(4).fill(1),
  });
  const view = createViewState(
    core,
    clock,
    { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 },
    { minAltitude: 100, maxAltitude: 50000000 },
    800,
    600,
    45
  );
  try {
    view.bindSurface(0, terrain.native(), 1);
    expect(view.getView().z).toBe(6100);
    expect(view.read(undefined).z).toMatchObject({
      current: 6100,
      target: 1000,
    });
    expect(view.read(10).z).toMatchObject({ current: 6100, target: 1000 });
    view.setView({ z: 8000 }, 10);
    expect(view.getView().z).toBe(8000);
    view.setView({ z: 1000 }, 20);
    expect(view.getView().z).toBe(6100);
    view.bindSurface(0, 0, 2);
    expect(view.getView().z).toBe(1000);
    expect(view.read(undefined).z.target).toBe(1000);
  } finally {
    view.dispose();
    terrain.dispose();
    api.gm_clock_destroy(clock);
  }
});

it.each(['scalar', 'simd'] as const)(
  'keeps the %s camera above terrain while preserving the datum height of the surface',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      terrain = createTerrain(core, 'sphere');
    terrain.set({
      sourceId: 'test',
      id: 'high',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: -1, north: 1, east: 1, south: -1 },
      values: new Float32Array(4).fill(6000),
      validity: new Uint8Array(4).fill(1),
    });
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      expect(
        api.gm_camera_bind_surface(camera.pointer, 0, terrain.native(), 100)
      ).toBe(1);

      expect(camera.view.z).toBe(6100);
      expect(camera.near).toBe(0.1);
      camera.update({ ...camera.view, z: 200 }, 800, 600);
      expect(camera.view.z).toBe(6100);
      camera.update({ ...camera.view, lng: 2, z: 200 }, 800, 600);
      expect(camera.view.z).toBe(200);
      expect(terrain.state.getSnapshot().maximumMeters).toBe(6000);
      expect(
        api.gm_camera_bind_surface(camera.pointer, 0, terrain.native(), -1)
      ).toBe(0);
    } finally {
      camera.dispose();
      terrain.dispose();
    }
  }
);
