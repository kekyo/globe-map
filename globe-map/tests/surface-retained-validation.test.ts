// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

it.each(['scalar', 'simd'] as const)(
  'reuses %s live validation for identical, reordered and mixed surface sets',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const beforeMemory = core.getMeshMemory();
    const surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const tie = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const far = api.gm_mesh_create(1, 10, 1200, 512, 10, 0, 0, 20000, 0);
    const high = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 10000, 0);
    const input = core.allocate(12),
      cache = core.allocate(api.gm_surface_location_size());
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    const replace = (meshes: number[]) => {
      core.integers(input, meshes.length).set(meshes);
      return api.gm_surface_replace(surface, input, meshes.length);
    };
    const validation = () => {
      const work = core.getSurfaceStatistics();
      return [
        work.originValidationValues,
        work.vertexValidationValues,
        work.indexValidationValues,
      ];
    };
    const sample = () => {
      const hit = api.gm_surface_sample_cached(surface, 0.02, -0.08, cache);
      expect(hit).not.toBe(0);
      return [...core.doubles(hit, 7)];
    };
    try {
      core.setSurfaceObservation(true);
      expect(replace([low, tie, far])).toBe(1);
      const initialChecks = validation(),
        committed = [...core.doubles(api.gm_surface_info(surface), 5)];
      const initialHit = sample();
      expect(replace([low, tie, far])).toBe(1);
      expect(validation()).toEqual(initialChecks);
      expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
        committed
      );
      expect(sample()).toEqual(initialHit);

      const searches = core.getSurfaceStatistics().searches;
      const upperBuilds = core.getSurfaceStatistics().upperBuilds;
      expect(replace([far, tie, low])).toBe(1);
      expect(validation()).toEqual(initialChecks);
      const reordered = [...core.doubles(api.gm_surface_info(surface), 5)];
      expect(reordered[0]).toBe(committed[0] + 1);
      expect(reordered.slice(1)).toEqual(committed.slice(1));
      expect(core.getSurfaceStatistics().upperBuilds).toBe(upperBuilds);
      const reorderedHit = sample();
      // A generation refresh recomputes radial distance; the world anchor stays unchanged.
      for (const index of [0, 1, 2, 4, 5, 6])
        expect(reorderedHit[index]).toBe(initialHit[index]);
      expect(sample()).toEqual(reorderedHit);
      expect(core.getSurfaceStatistics().searches).toBe(searches);

      const [vertices, indices] = core.integers(high + 24, 2);
      expect(replace([low, high])).toBe(1);
      expect(validation()).toEqual(
        initialChecks.map(
          (value, index) => value + [3, vertices * 3, indices][index]
        )
      );
      expect(core.doubles(api.gm_surface_info(surface), 5)[0]).toBe(
        reordered[0] + 1
      );
      expect(sample()[4]).toBeGreaterThan(initialHit[4]);
    } finally {
      api.gm_surface_destroy(surface);
      for (const mesh of [low, tie, far, high]) api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(input);
    }
    expect(core.getMeshMemory()).toEqual(beforeMemory);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s committed geometry when new content or cheap collection checks fail',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      beforeMemory = core.getMeshMemory();
    const surface = api.gm_surface_create();
    const good = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const candidate = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 6000, 0);
    const input = core.allocate(8);
    const [vertices, indices, vertexPointer, indexPointer] = core.integers(
      candidate + 24,
      4
    );
    const validation = () => {
      const work = core.getSurfaceStatistics();
      return [
        work.originValidationValues,
        work.vertexValidationValues,
        work.indexValidationValues,
      ];
    };
    const sample = () => {
      const hit = api.gm_surface_sample(surface, 0.02, -0.08);
      expect(hit).not.toBe(0);
      return [...core.doubles(hit, 7)];
    };
    try {
      core.integers(input, 1)[0] = good;
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      const committed = [...core.doubles(api.gm_surface_info(surface), 5)],
        hit = sample();
      core.setSurfaceObservation(true);
      core.integers(input, 2).fill(good);
      expect(api.gm_surface_replace(surface, input, 2)).toBe(0);
      expect(validation()).toEqual([0, 0, 0]);
      expect(api.gm_surface_replace(surface, input, 257)).toBe(0);
      expect(api.gm_surface_replace(surface, 0, 1)).toBe(0);
      expect(validation()).toEqual([0, 0, 0]);
      expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
        committed
      );
      expect(sample()).toEqual(hit);

      core.integers(input, 2).set([good, candidate]);
      // The candidate has never been registered or shared. Retained good data stays immutable.
      const failures = [
        {
          values: core.doubles(candidate, 3),
          index: 2,
          invalid: NaN,
          checks: [3, 0, 0],
        },
        {
          values: core.floats(vertexPointer, vertices * 3),
          index: 5,
          invalid: NaN,
          checks: [3, 6, 0],
        },
        {
          values: core.integers(indexPointer, indices),
          index: 1,
          invalid: vertices,
          checks: [3, vertices * 3, 2],
        },
      ];
      let totals = [0, 0, 0];
      for (const failure of failures) {
        const original = failure.values[failure.index];
        failure.values[failure.index] = failure.invalid;
        try {
          expect(api.gm_surface_replace(surface, input, 2)).toBe(0);
        } finally {
          failure.values[failure.index] = original;
        }
        totals = totals.map((value, index) => value + failure.checks[index]);
        expect(validation()).toEqual(totals);
        expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
          committed
        );
        expect(sample()).toEqual(hit);
      }
      expect(api.gm_surface_replace(surface, input, 2)).toBe(1);
      expect(validation()).toEqual(
        totals.map((value, index) => value + [3, vertices * 3, indices][index])
      );
      expect(sample()[4]).toBeGreaterThan(hit[4]);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(candidate);
      api.gm_mesh_destroy(good);
      api.free(input);
    }
    expect(core.getMeshMemory()).toEqual(beforeMemory);
  }
);

it.each(['scalar', 'simd'] as const)(
  'limits %s validation reuse to live patches of the same surface owner',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      beforeMemory = core.getMeshMemory();
    let surface = api.gm_surface_create(),
      other = api.gm_surface_create(),
      callerOwnsMesh = true;
    const mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
      input = core.allocate(4);
    const [vertices, indices] = core.integers(mesh + 24, 2),
      full = [3, vertices * 3, indices];
    const validation = () => {
      const work = core.getSurfaceStatistics();
      return [
        work.originValidationValues,
        work.vertexValidationValues,
        work.indexValidationValues,
      ];
    };
    try {
      core.integers(input, 1)[0] = mesh;
      core.setSurfaceObservation(true);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(full);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(full);
      api.gm_surface_clear(surface);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(full.map((value) => value * 2));
      expect(api.gm_surface_replace(other, input, 1)).toBe(1);
      expect(validation()).toEqual(full.map((value) => value * 3));

      api.gm_mesh_destroy(mesh);
      callerOwnsMesh = false;
      expect(core.getMeshMemory().meshes).toBe(beforeMemory.meshes + 1);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(full.map((value) => value * 3));
      api.gm_surface_destroy(surface);
      surface = 0;
      // The other surface still owns the mesh. This is a live pointer, not an address cache test.
      surface = api.gm_surface_create();
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(full.map((value) => value * 4));
      expect(api.gm_surface_sample(surface, 0.02, -0.08)).not.toBe(0);
      api.gm_surface_destroy(other);
      other = 0;
      expect(core.getMeshMemory().meshes).toBe(beforeMemory.meshes + 1);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_surface_destroy(other);
      if (callerOwnsMesh) api.gm_mesh_destroy(mesh);
      api.free(input);
    }
    expect(core.getMeshMemory()).toEqual(beforeMemory);
  }
);
