// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

it.each(['scalar', 'simd'] as const)(
  'observes %s surface work without changing cached or direct intersections',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
      input = core.allocate(4),
      cache = core.allocate(api.gm_surface_location_size());
    core.integers(input, 1)[0] = mesh;
    const clearCache = () =>
      new Uint8Array(
        core.memory.buffer,
        cache,
        api.gm_surface_location_size()
      ).fill(0);
    const pointer = api.gm_surface_observe(0);
    const statistics = () => [...core.doubles(pointer, 13)];
    const sample = (lng: number, lat: number) => {
      const hit = api.gm_surface_sample_cached(surface, lng, lat, cache);
      return hit ? [...core.doubles(hit, 7)] : null;
    };
    // Stay in one triangle, away from its geographic edges.
    const coordinates = [
      [0.02, -0.08],
      [0.025, -0.085],
    ] as const;
    try {
      clearCache();
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      const disabled = [
        sample(...coordinates[0]),
        sample(...coordinates[0]),
        sample(...coordinates[1]),
      ];
      expect(disabled.every((hit) => hit !== null)).toBe(true);
      expect(statistics()).toEqual(Array(13).fill(0));

      api.gm_surface_clear(surface);
      clearCache();
      expect(api.gm_surface_observe(1)).toBe(pointer);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(statistics().slice(7)).toEqual([1, 0, 1, 0, 1, 0]);
      expect(sample(...coordinates[0])).toEqual(disabled[0]);
      const first = statistics();
      expect(first.slice(0, 3)).toEqual([1, 1, 1]);
      expect(first[3]).toBeGreaterThan(0);
      expect(first.slice(10)).toEqual([1, 1, 1]);
      expect(sample(...coordinates[0])).toEqual(disabled[1]);
      expect(statistics()).toEqual(
        first.map((value, index) => value + Number(index === 4))
      );
      expect(sample(...coordinates[1])).toEqual(disabled[2]);
      const moved = statistics();
      expect(moved.slice(0, 3)).toEqual([2, 2, 2]);
      expect(moved[3]).toBeGreaterThan(first[3]);
      expect(moved.slice(4, 7)).toEqual([1, 1, 1]);
      expect(moved.slice(10)).toEqual([2, 1, 2]);

      expect(sample(90, 0)).toBeNull();
      const missed = statistics();
      expect(sample(90, 0)).toBeNull();
      expect(statistics()).toEqual(
        missed.map((value, index) => value + Number(index === 4))
      );
      const beforeInvalid = statistics();
      expect(sample(NaN, 0)).toBeNull();
      expect(statistics()).toEqual(beforeInvalid);

      api.gm_surface_observe(0);
      const direct = api.gm_surface_sample(surface, ...coordinates[1]);
      for (let index = 0; index < 7; index++)
        expect(core.doubles(direct, 7)[index]).toBeCloseTo(
          disabled[2]![index],
          6
        );
      expect(statistics()).toEqual(beforeInvalid);
      api.gm_surface_observe(1);
      expect(statistics()).toEqual(beforeInvalid);
      api.gm_surface_sample(surface, ...coordinates[1]);
      expect(statistics()[0]).toBe(beforeInvalid[0] + 1);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(input);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'aggregates %s BVH construction and reuse across surface owners',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surfaces = [api.gm_surface_create(), api.gm_surface_create()],
      meshes = [
        api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0),
        api.gm_mesh_create(1, 10, 1200, 512, 10, 0, 0, 5000, 0),
      ],
      input = core.allocate(8),
      pointer = api.gm_surface_observe(1);
    const construction = () => [...core.doubles(pointer + 7 * 8, 3)];
    try {
      core.integers(input, 2).set(meshes);
      expect(api.gm_surface_replace(surfaces[0], input, 1)).toBe(1);
      expect(construction()).toEqual([1, 0, 1]);
      expect(api.gm_surface_replace(surfaces[0], input, 1)).toBe(1);
      expect(construction()).toEqual([1, 1, 1]);
      expect(api.gm_surface_replace(surfaces[0], input, 2)).toBe(1);
      expect(construction()).toEqual([2, 2, 2]);
      expect(api.gm_surface_replace(surfaces[1], input + 4, 1)).toBe(1);
      expect(construction()).toEqual([3, 2, 3]);
      core.integers(input, 2).fill(meshes[0]);
      expect(api.gm_surface_replace(surfaces[0], input, 2)).toBe(0);
      expect(construction()).toEqual([3, 2, 3]);
      // Observation survives memory growth; callers acquire a current view.
      core.memory.grow(1);
      expect(construction()).toEqual([3, 2, 3]);
      api.gm_surface_sample(surfaces[0], 0.02, -0.08);
      api.gm_surface_sample(surfaces[1], 0.02, -0.08);
      expect([...core.doubles(pointer, 3)]).toEqual([2, 1, 1]);
      expect(core.doubles(pointer, 13)[11]).toBe(3);
    } finally {
      for (const surface of surfaces) api.gm_surface_destroy(surface);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s candidate work local as unrelated patches increase',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create(),
      meshes = Array.from({ length: 256 }, (_, index) =>
        api.gm_mesh_create(1, 10, 1024 + index, 512, 10, 0, 0, 5000, 0)
      ),
      input = core.allocate(meshes.length * 4),
      pointer = api.gm_surface_observe(1);
    const work = () => [...core.doubles(pointer, 13)];
    try {
      core.integers(input, meshes.length).set(meshes);
      let expected: number[] | undefined;
      for (const count of [1, 32, 256]) {
        expect(api.gm_surface_replace(surface, input, count)).toBe(1);
        const before = work();
        const hit = api.gm_surface_sample(surface, 0.02, -0.08);
        expect(hit).not.toBe(0);
        const actual = [...core.doubles(hit, 7)];
        if (expected) {
          // The radial origin depends on the full set's maximum radius.
          for (const index of [0, 1, 2, 4, 5, 6])
            expect(actual[index]).toBeCloseTo(expected[index], 6);
        } else expected = actual;
        expect(work()[1] - before[1]).toBeLessThanOrEqual(2);
        expect(work()[10] - before[10]).toBeLessThanOrEqual(17);
        expect(work()[12] - before[12]).toBe(1);
        const builds = work()[11];
        core.integers(input, count).set(meshes.slice(0, count).reverse());
        expect(api.gm_surface_replace(surface, input, count)).toBe(1);
        expect(work()[11]).toBe(builds);
        core.integers(input, meshes.length).set(meshes);
      }
    } finally {
      api.gm_surface_destroy(surface);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);
