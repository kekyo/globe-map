// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import type { CoordinateCore } from '../src/core.ts';

const replace = (core: CoordinateCore, surface: number, meshes: number[]) => {
  const pointer = core.allocate(Math.max(4, meshes.length * 4));
  try {
    core.integers(pointer, meshes.length).set(meshes);
    return core.api.gm_surface_replace(surface, pointer, meshes.length);
  } finally {
    core.api.free(pointer);
  }
};
const ray = (
  core: CoordinateCore,
  surface: number,
  origin: number[],
  direction: number[],
  near = 0,
  far = 1e8
) => {
  const pointer = core.allocate(48);
  try {
    core.doubles(pointer, 6).set([...origin, ...direction]);
    const hit = core.api.gm_surface_raycast(
      surface,
      pointer,
      pointer + 24,
      near,
      far
    );
    return hit ? [...core.doubles(hit, 7)] : null;
  } finally {
    core.api.free(pointer);
  }
};

it.each(['scalar', 'simd'] as const)(
  'picks the actual %s triangle plane and owns it through replacement and disposal',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    let mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const header = [...core.integers(mesh + 24, 4)],
      origin = [...core.doubles(mesh, 3)];
    const indices = [...core.integers(header[3], header[1])],
      vertices = [...core.floats(header[2], header[0] * 8)];
    const center = [0, 1, 2].map(
      (axis) =>
        origin[axis] +
        indices
          .slice(0, 3)
          .reduce((sum, index) => sum + vertices[axis * header[0] + index], 0) /
          3
    );
    const length = Math.hypot(...center),
      normal = center.map((value) => value / length),
      eye = normal.map((value) => value * (6378137 + 10000));
    const info = () => [...core.doubles(api.gm_surface_info(surface), 5)];
    try {
      expect(replace(core, surface, [mesh])).toBe(1);
      expect(info().slice(0, 3)).toEqual([1, 1, 4]);
      expect(info()[3]).toBeGreaterThan(0);
      const hit = ray(
        core,
        surface,
        eye,
        normal.map((value) => -value)
      )!;
      for (let axis = 0; axis < 3; axis++)
        expect(hit[axis]).toBeCloseTo(center[axis], 6);
      expect(hit[3]).toBeCloseTo(6378137 + 10000 - length, 6);
      expect(hit[4]).toBeCloseTo(length - 6378137, 6);
      // A curved height interpolator would report 5000; the rendered chord is lower.
      expect(5000 - hit[4]).toBeGreaterThan(0.1);
      const sampled = api.gm_surface_sample(surface, hit[5], hit[6]);
      expect(core.doubles(sampled, 7)[4]).toBeCloseTo(hit[4], 6);
      expect(
        ray(
          core,
          surface,
          eye,
          normal.map((value) => -value),
          0,
          hit[3] - 1
        )
      ).toBeNull();
      const previous = info();
      expect(replace(core, surface, [mesh, mesh])).toBe(0);
      expect(replace(core, surface, [0])).toBe(0);
      expect(info()).toEqual(previous);
      api.gm_mesh_destroy(mesh);
      mesh = 0;
      core.memory.grow(1);
      expect(
        ray(
          core,
          surface,
          eye,
          normal.map((value) => -value)
        )![4]
      ).toBeCloseTo(hit[4], 6);
      expect(api.gm_surface_sample(surface, 20, 20)).toBe(0);
      expect(ray(core, surface, eye, [NaN, 0, 0])).toBeNull();
      api.gm_surface_clear(surface);
      expect(info().slice(0, 4)).toEqual([2, 0, 0, 0]);
      expect(
        ray(
          core,
          surface,
          eye,
          normal.map((value) => -value)
        )
      ).toBeNull();
    } finally {
      if (mesh) api.gm_mesh_destroy(mesh);
      api.gm_surface_destroy(surface);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'returns the nearest %s surface on either side of a triangle and reuses unchanged meshes',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 14, 0, 0, -1000, 0),
      high = api.gm_mesh_create(1, 10, 1024, 512, 14, 0, 0, 6000, 0);
    const lng = (0.05 * Math.PI) / 180,
      lat = (-0.05 * Math.PI) / 180,
      normal = [
        Math.cos(lat) * Math.cos(lng),
        Math.cos(lat) * Math.sin(lng),
        Math.sin(lat),
      ];
    try {
      expect(replace(core, surface, [low, high])).toBe(1);
      expect(
        ray(
          core,
          surface,
          normal.map((v) => v * (6378137 + 10000)),
          normal.map((v) => -v)
        )![4]
      ).toBeCloseTo(6000, 1);
      expect(
        ray(
          core,
          surface,
          normal.map((v) => v * (6378137 + 3000)),
          normal
        )![4]
      ).toBeCloseTo(6000, 1);
      expect(replace(core, surface, [low])).toBe(1);
      expect(
        ray(
          core,
          surface,
          normal.map((v) => v * (6378137 + 10000)),
          normal.map((v) => -v)
        )![4]
      ).toBeCloseTo(-1000, 1);
      const state = [...core.doubles(api.gm_surface_info(surface), 5)];
      expect(replace(core, surface, [low])).toBe(1);
      expect([...core.doubles(api.gm_surface_info(surface), 5)]).toEqual(state);
      expect(replace(core, surface, [])).toBe(1);
      expect(core.doubles(api.gm_surface_info(surface), 5)[3]).toBe(0);
    } finally {
      api.gm_mesh_destroy(low);
      api.gm_mesh_destroy(high);
      api.gm_surface_destroy(surface);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'picks %s ground on shared patch edges despite float vertex quantization',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    try {
      for (const level of [3, 8, 10, 13]) {
        const n = 2 ** level,
          meshes = [n - 1, n].flatMap((x) =>
            [n / 2 - 1, n / 2].map((y) =>
              api.gm_mesh_create(1, level, x, y, level + 2, 0, 0, 0, 0)
            )
          );
        try {
          expect(replace(core, surface, meshes)).toBe(1);
          const hit = ray(core, surface, [7378137, 0, 0], [-1, 0, 0]);
          expect(hit, `grid ${level}`).not.toBeNull();
          expect(Math.abs(hit![4])).toBeLessThan(0.1);
          const sampled = api.gm_surface_sample(surface, 0, 0);
          expect(sampled, `radial grid ${level}`).not.toBe(0);
        } finally {
          for (const mesh of meshes) api.gm_mesh_destroy(mesh);
        }
      }
    } finally {
      api.gm_surface_destroy(surface);
    }
  }
);
