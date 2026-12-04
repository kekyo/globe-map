// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera, RADIUS } from '../src/camera.ts';
import { createTerrain } from '../src/terrain.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { defaultQuality } from '../src/quality.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

const context = () =>
  ({
    createBuffer: () => ({}),
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    deleteVertexArray: () => {},
    deleteBuffer: () => {},
  }) as unknown as WebGL2RenderingContext;

const grid: HeightGrid = {
  sourceId: 'fixture',
  id: 'world',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 3,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west: -180, north: 90, east: 180, south: -90 },
  values: new Float32Array(9).fill(5000),
  validity: new Uint8Array(9).fill(1),
};
const view = { lng: 0, lat: 0, z: 12000000, pitch: 0, bearing: 0 };

it.each(['scalar', 'simd'] as const)(
  'preserves %s mesh and GPU identity, fresh heap views and ground queries through context loss',
  async (variant) => {
    const core = await createCore(variant),
      camera = createCamera(core, view, 800, 600, 45),
      terrain = createTerrain(core, 'sphere'),
      geometry = createRasterGeometry(context(), 0, terrain, true, undefined);
    try {
      core.setGeometryObservation(true);
      terrain.set(grid);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const patches = geometry.patches(),
        buffers = patches.map((patch) => patch.buffers()),
        surface = geometry.surface(),
        work = core.getGeometryStatistics();
      expect(patches.length).toBeGreaterThan(0);
      expect(work.createdMeshes).toBe(patches.length);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      expect(geometry.patches()).toBe(patches);
      expect(patches.map((patch) => patch.buffers())).toEqual(buffers);
      expect(core.getGeometryStatistics().createdMeshes).toBe(
        work.createdMeshes
      );
      const vertices = [...patches[0].mesh.vertices];
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      try {
        expect(patches[0].mesh.vertices.buffer).toBe(core.memory.buffer);
        expect([...patches[0].mesh.vertices]).toEqual(vertices);
      } finally {
        core.api.free(allocation);
      }
      geometry.lose();
      expect(geometry.patches()).toEqual([]);
      expect(geometry.surface()).toBe(surface);
      expect(core.doubles(core.api.gm_surface_info(surface), 5)[1]).toBe(
        patches.length
      );
      expect(core.getMeshMemory().meshes).toBeGreaterThan(0);
      geometry.prepare(camera);
      expect(geometry.patches().length).toBe(patches.length);
      expect(geometry.patches()[0].mesh === patches[0].mesh).toBe(false);
      expect(() => patches[0].mesh.vertices).toThrow('disposed');
      geometry.invalidateSurface();
      expect(core.doubles(core.api.gm_surface_info(surface), 5)[1]).toBe(0);
      geometry.prepare(camera);
      expect(core.doubles(core.api.gm_surface_info(surface), 5)[1]).toBe(
        patches.length
      );
    } finally {
      geometry.dispose();
      terrain.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getGeometryMemory())).toEqual([0, 0, 0, 0]);
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps a %s zero-metre shell distinct from displaced ground',
  async (variant) => {
    const core = await createCore(variant),
      camera = createCamera(core, view, 800, 600, 45),
      terrain = createTerrain(core, 'sphere'),
      ground = createRasterGeometry(context(), 0, terrain, true, undefined),
      shell = createRasterGeometry(context(), 0, terrain, false, undefined);
    try {
      terrain.set(grid);
      for (const geometry of [ground, shell]) {
        geometry.select(camera, 1, defaultQuality);
        geometry.prepare(camera);
      }
      const height = (geometry: typeof ground) => {
        const mesh = geometry.patches()[0].mesh,
          values = mesh.vertices,
          count = values.length / RASTER_PLANES,
          origin = core.doubles(
            core.api.gm_geometry_patches(geometry.native()) + 40,
            3
          );
        return (
          Math.hypot(
            ...origin.map((value, axis) => value + values[axis * count])
          ) - RADIUS
        );
      };
      expect(height(ground)).toBeCloseTo(5000, 0);
      expect(height(shell)).toBeCloseTo(0, 0);
      expect(ground.surface()).not.toBe(0);
      expect(shell.surface()).toBe(0);
    } finally {
      ground.dispose();
      shell.dispose();
      terrain.dispose();
      camera.dispose();
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s published patches after a refused preparation and retries the selected view',
  async (variant) => {
    const nativeCore = await createCore(variant),
      core = { ...nativeCore, api: { ...nativeCore.api } },
      camera = createCamera(core, view, 800, 600, 45),
      geometry = createRasterGeometry(
        context(),
        0,
        undefined,
        false,
        undefined
      );
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const before = geometry.patches();
      camera.update({ ...view, lng: 130, lat: 35, z: 1000000 }, 800, 600);
      geometry.select(camera, 1, defaultQuality);
      const prepare = core.api.gm_geometry_prepare;
      core.api.gm_geometry_prepare = () => -2;
      try {
        expect(() => geometry.prepare(camera)).toThrow();
        expect(geometry.patches()).toBe(before);
        expect(before[0].mesh.vertices.length).toBeGreaterThan(0);
      } finally {
        core.api.gm_geometry_prepare = prepare;
      }
      geometry.prepare(camera);
      expect(geometry.patches()).not.toBe(before);
      expect(geometry.patches().length).toBeGreaterThan(0);
    } finally {
      geometry.dispose();
      camera.dispose();
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'recovers %s JavaScript resources after native publication and a partial mesh-retain failure',
  async (variant) => {
    const nativeCore = await createCore(variant),
      core = { ...nativeCore, api: { ...nativeCore.api } },
      camera = createCamera(core, view, 800, 600, 45),
      geometry = createRasterGeometry(
        context(),
        0,
        undefined,
        false,
        undefined
      );
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const before = geometry.patches(),
        oldBuffers = before.map((patch) => patch.buffers());
      camera.update({ ...view, lng: 130, lat: 35, z: 1000000 }, 800, 600);
      geometry.select(camera, 1, defaultQuality);

      let owner = 0,
        retainCalls = 0,
        firstRetained = 0;
      const prepared: number[] = [];
      core.api.gm_geometry_prepare = (pointer, terrain) => {
        owner = pointer;
        const status = nativeCore.api.gm_geometry_prepare(pointer, terrain);
        prepared.push(status);
        return status;
      };
      core.api.gm_mesh_retain = (pointer) => {
        ++retainCalls;
        if (retainCalls === 2) return 0;
        const result = nativeCore.api.gm_mesh_retain(pointer);
        if (retainCalls === 1 && result) firstRetained = pointer;
        return result;
      };

      expect(() => geometry.prepare(camera)).toThrow('retain');
      expect(prepared).toEqual([1]);
      expect(retainCalls).toBe(2);
      expect(firstRetained).not.toBe(0);
      expect(geometry.patches()).toBe(before);
      expect(before.map((patch) => patch.buffers())).toEqual(oldBuffers);
      for (const patch of before)
        expect(patch.mesh.vertices.length).toBeGreaterThan(0);
      // The first new sphere mesh has only its native cache reference after
      // failed synchronization releases the already-created JS wrapper.
      // raster.h preserves references at WASM32 offset 56.
      expect(core.integers(firstRetained + 56, 1)[0]).toBe(1);

      const count = core.doubles(core.api.gm_geometry_info(owner), 8)[0],
        descriptor = core.integers(
          core.api.gm_geometry_patches(owner),
          count * 24
        ),
        identities = Array.from(
          { length: count },
          (_, index) => descriptor[index * 24]
        );
      expect(count).toBeGreaterThan(1);
      geometry.prepare(camera);
      expect(prepared).toEqual([1, 0]);
      expect(geometry.patches()).not.toBe(before);
      expect(geometry.patches().map((patch) => patch.key)).toEqual(identities);
      expect(core.integers(firstRetained + 56, 1)[0]).toBe(2);
      expect(core.getMeshMemory().meshes).toBe(count);
      for (const patch of before)
        expect(() => patch.mesh.vertices).toThrow('disposed');
      const recovered = geometry.patches();
      geometry.prepare(camera);
      expect(geometry.patches()).toBe(recovered);
    } finally {
      core.api.gm_geometry_prepare = nativeCore.api.gm_geometry_prepare;
      core.api.gm_mesh_retain = nativeCore.api.gm_mesh_retain;
      geometry.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getGeometryMemory())).toEqual([0, 0, 0, 0]);
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'reuses triangle connectivity across %s elevation edits and retires each GPU buffer once',
  async (variant) => {
    const core = await createCore(variant),
      gl = context();
    const allocated = new Set<WebGLBuffer>(),
      retired: WebGLBuffer[] = [];
    gl.createBuffer = () => {
      const buffer = {} as WebGLBuffer;
      allocated.add(buffer);
      return buffer;
    };
    gl.deleteBuffer = (buffer) => {
      if (buffer) retired.push(buffer);
    };
    const camera = createCamera(core, view, 800, 600, 45),
      terrain = createTerrain(core, 'sphere');
    const geometry = createRasterGeometry(gl, 0, terrain, true, undefined);
    try {
      core.setSurfaceObservation(true);
      terrain.set(grid);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const patches = geometry.patches();
      const buffers = patches.map((p) => p.buffers().indices);
      expect(patches.length).toBeGreaterThan(1);
      // Independently verify every shared index sequence against its own native mesh.
      const topology = new Map<WebGLBuffer, Uint32Array>();
      for (const [i, patch] of patches.entries()) {
        const prior = topology.get(buffers[i]);
        if (prior) expect(patch.mesh.indices).toEqual(prior);
        else topology.set(buffers[i], patch.mesh.indices.slice());
      }
      expect(topology.size).toBeLessThan(patches.length);
      const before = core.getSurfaceStatistics();
      terrain.set({
        ...grid,
        revision: '2',
        values: new Float32Array(9).fill(7000),
      });
      geometry.prepare(camera);
      const after = core.getSurfaceStatistics();
      expect(after.patchBuilds).toBeGreaterThan(before.patchBuilds);
      expect(after.buildScratchBytesRequested).toBe(
        before.buildScratchBytesRequested
      );
      const hit = core.api.gm_surface_sample(geometry.surface(), 0, 0);
      expect(hit).toBeTruthy();
      expect(core.doubles(hit, 7)[4]).toBeCloseTo(7000, 1);
      for (const patch of geometry.patches()) patch.buffers();
    } finally {
      geometry.dispose();
      terrain.dispose();
      camera.dispose();
    }
    expect(new Set(retired)).toEqual(allocated);
    expect(retired.length).toBe(allocated.size);
  }
);
