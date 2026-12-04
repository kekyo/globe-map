// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

it.each(['scalar', 'simd'] as const)(
  'observes %s surface validation without changing replacement or intersection results',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    let surface = api.gm_surface_create();
    const mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const input = core.allocate(4);
    const [vertices, indices] = core.integers(mesh + 24, 2);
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
      core.integers(input, 1)[0] = mesh;
      expect(validation()).toEqual([0, 0, 0]);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      const expected = sample();
      expect(validation()).toEqual([0, 0, 0]);

      api.gm_surface_clear(surface);
      core.setSurfaceObservation(true);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual([3, vertices * 3, indices]);
      expect(sample()).toEqual(expected);
      const enabled = core.getSurfaceStatistics();
      core.memory.grow(1);
      expect(core.getSurfaceStatistics()).toEqual(enabled);

      core.setSurfaceObservation(false);
      api.gm_surface_clear(surface);
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(sample()).toEqual(expected);
      expect(core.getSurfaceStatistics()).toEqual(enabled);
      core.setSurfaceObservation(true);
      expect(core.getSurfaceStatistics()).toEqual(enabled);
      api.gm_surface_destroy(surface);
      surface = 0;
      expect(core.getSurfaceStatistics()).toEqual(enabled);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'counts %s rejected validation attempts while preserving the committed surface',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const surface = api.gm_surface_create();
    const good = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const candidate = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 6000, 0);
    const input = core.allocate(4);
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
    try {
      core.integers(input, 1)[0] = good;
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      const committed = [...core.doubles(api.gm_surface_info(surface), 5)];
      const hit = api.gm_surface_sample(surface, 0.02, -0.08);
      expect(hit).not.toBe(0);
      const expected = [...core.doubles(hit, 7)];
      core.integers(input, 1)[0] = candidate;
      core.setSurfaceObservation(true);
      expect(validation()).toEqual([0, 0, 0]);

      // Only the unregistered candidate is edited. Registered mesh contents are immutable.
      const failures = [
        {
          values: core.doubles(candidate, 3),
          index: 0,
          invalid: NaN,
          counts: [1, 0, 0],
        },
        {
          values: core.doubles(candidate, 3),
          index: 2,
          invalid: Infinity,
          counts: [3, 0, 0],
        },
        {
          values: core.floats(vertexPointer, vertices * 3),
          index: 5,
          invalid: NaN,
          counts: [3, 6, 0],
        },
        {
          values: core.integers(indexPointer, indices),
          index: 1,
          invalid: vertices,
          counts: [3, vertices * 3, 2],
        },
      ];
      let totals = [0, 0, 0];
      for (const failure of failures) {
        const original = failure.values[failure.index];
        failure.values[failure.index] = failure.invalid;
        try {
          expect(api.gm_surface_replace(surface, input, 1)).toBe(0);
        } finally {
          failure.values[failure.index] = original;
        }
        totals = totals.map((value, index) => value + failure.counts[index]);
        expect(validation()).toEqual(totals);
        expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(
          committed
        );
        const actual = api.gm_surface_sample(surface, 0.02, -0.08);
        expect(actual).not.toBe(0);
        expect([...core.doubles(actual, 7)]).toEqual(expected);
      }
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      expect(validation()).toEqual(
        totals.map((value, index) => value + [3, vertices * 3, indices][index])
      );
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(candidate);
      api.gm_mesh_destroy(good);
      api.free(input);
    }
  }
);
