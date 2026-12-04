// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

// The existing facade is callable on the 20-counter predecessor. A missing new
// field maps to zero only to produce a behavior RED, never an observed value or
// an extended native-array read. Actual evidence must retain field availability.
const buildWork = (statistics: Readonly<Record<string, number>>) =>
  [
    statistics.boundsSourceTriangles ?? 0,
    statistics.centroidSourceComponents ?? 0,
    statistics.buildSourceCoordinateValues ?? 0,
    statistics.uncachedPatchBuilds ?? 0,
    statistics.cachedPatchBuilds ?? 0,
    statistics.budgetFallbackPatchBuilds ?? 0,
    statistics.buildScratchBytesRequested ?? 0,
  ] as const;

it.each(['scalar', 'simd'] as const)(
  'observes %s leaf/multi-leaf construction without changing direct or cached hits',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      beforeMemory = core.getMeshMemory();
    const surface = api.gm_surface_create();
    const leaf = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const multi = api.gm_mesh_create(1, 10, 1024, 512, 11, 0, 0, 6000, 0);
    const input = core.allocate(4),
      cache = core.allocate(api.gm_surface_location_size());
    const resetCache = () =>
      new Uint8Array(
        core.memory.buffer,
        cache,
        api.gm_surface_location_size()
      ).fill(0);
    const replace = (mesh: number) => {
      core.integers(input, 1)[0] = mesh;
      return api.gm_surface_replace(surface, input, 1);
    };
    const direct = () => {
      const hit = api.gm_surface_sample(surface, 0.02, -0.08);
      expect(hit).not.toBe(0);
      return [...core.doubles(hit, 7)];
    };
    const cached = () => {
      const hit = api.gm_surface_sample_cached(surface, 0.02, -0.08, cache);
      expect(hit).not.toBe(0);
      return [...core.doubles(hit, 7)];
    };
    try {
      expect(leaf).not.toBe(0);
      expect(multi).not.toBe(0);
      const leafTriangles = core.integers(leaf + 28, 1)[0] / 3;
      const multiTriangles = core.integers(multi + 28, 1)[0] / 3;
      expect(leafTriangles).toBe(4);
      expect(multiTriangles).toBe(16);
      core.setSurfaceObservation(false);
      resetCache();
      const disabled = buildWork(core.getSurfaceStatistics());
      expect(replace(leaf)).toBe(1);
      const leafHit = direct();
      expect(cached()).toEqual(leafHit);
      expect(cached()).toEqual(leafHit);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(disabled);
      api.gm_surface_clear(surface);
      resetCache();
      core.setSurfaceObservation(true);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(disabled);
      expect(replace(leaf)).toBe(1);
      const first = buildWork(core.getSurfaceStatistics());
      expect(first.map((value, index) => value - disabled[index])).toEqual([
        4, 0, 36, 1, 0, 0, 0,
      ]);
      expect(direct()).toEqual(leafHit);
      expect(cached()).toEqual(leafHit);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(first);

      api.gm_surface_clear(surface);
      resetCache();
      expect(replace(multi)).toBe(1);
      const second = buildWork(core.getSurfaceStatistics());
      const delta = second.map((value, index) => value - first[index]);
      // Grid order groups neighbours without centroid calculations or sorting scratch.
      expect(delta).toEqual([16, 0, 144, 1, 0, 0, 0]);
      const multiHit = direct();
      expect(cached()).toEqual(multiHit);
      expect(cached()).toEqual(multiHit);
      expect(multiHit[4]).toBeGreaterThan(leafHit[4]);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(second);

      core.memory.grow(1);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(second);
      expect(direct()).toEqual(multiHit);
      expect(cached()).toEqual(multiHit);
      core.setSurfaceObservation(false);
      api.gm_surface_clear(surface);
      resetCache();
      expect(replace(leaf)).toBe(1);
      expect(direct()).toEqual(leafHit);
      expect(cached()).toEqual(leafHit);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(second);
      core.setSurfaceObservation(true);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(second);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(leaf);
      api.gm_mesh_destroy(multi);
      api.free(cache);
      api.free(input);
    }
    expect(core.getMeshMemory()).toEqual(beforeMemory);
  }
);

it.each(['scalar', 'simd'] as const)(
  'counts only newly built %s patches across identical, reordered, mixed and rejected sets',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      beforeMemory = core.getMeshMemory();
    const surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const remote = api.gm_mesh_create(1, 10, 1200, 512, 11, 0, 0, 6000, 0);
    const high = api.gm_mesh_create(1, 10, 1024, 512, 11, 0, 0, 10000, 0);
    const input = core.allocate(8),
      cache = core.allocate(api.gm_surface_location_size());
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    const replace = (meshes: readonly number[]) => {
      core.integers(input, meshes.length).set(meshes);
      return api.gm_surface_replace(surface, input, meshes.length);
    };
    const hit = () => {
      const direct = api.gm_surface_sample(surface, 0.02, -0.08);
      expect(direct).not.toBe(0);
      const expected = [...core.doubles(direct, 7)];
      const cached = api.gm_surface_sample_cached(surface, 0.02, -0.08, cache);
      expect(cached).not.toBe(0);
      // Generation refresh recomputes radial distance; both paths retain the same world anchor.
      for (const index of [0, 1, 2, 4, 5, 6])
        expect(core.doubles(cached, 7)[index]).toBe(expected[index]);
      return expected;
    };
    try {
      core.setSurfaceObservation(true);
      expect(replace([low, remote])).toBe(1);
      const first = buildWork(core.getSurfaceStatistics());
      expect(first).toEqual([20, 0, 180, 2, 0, 0, 0]);

      const original = hit(),
        committed = [...core.doubles(api.gm_surface_info(surface), 5)];
      expect(replace([low, remote])).toBe(1);
      expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
        committed
      );
      expect(replace([remote, low])).toBe(1);
      expect(hit()).toEqual(original);
      expect(buildWork(core.getSurfaceStatistics())).toEqual(first);

      expect(replace([low, high])).toBe(1);
      const second = buildWork(core.getSurfaceStatistics());
      const delta = second.map((value, index) => value - first[index]);
      expect(delta).toEqual([16, 0, 144, 1, 0, 0, 0]);
      const updated = hit();
      expect(updated[4]).toBeGreaterThan(original[4]);
      const stable = [...core.doubles(api.gm_surface_info(surface), 5)];
      expect(replace([low, low])).toBe(0);
      expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
        stable
      );
      expect(buildWork(core.getSurfaceStatistics())).toEqual(second);
      expect(hit()).toEqual(updated);
    } finally {
      api.gm_surface_destroy(surface);
      for (const mesh of [low, remote, high]) api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(input);
    }
    expect(core.getMeshMemory()).toEqual(beforeMemory);
  }
);
