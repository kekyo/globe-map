// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';

const replace = (core: CoordinateCore, surface: number, meshes: number[]) => {
  const pointer = core.allocate(Math.max(4, meshes.length * 4));
  try {
    core.integers(pointer, meshes.length).set(meshes);
    expect(core.api.gm_surface_replace(surface, pointer, meshes.length)).toBe(
      1
    );
  } finally {
    core.api.free(pointer);
  }
};

const location = (core: CoordinateCore, mesh: number, weights: number[]) => {
  const header = core.integers(mesh + 24, 4),
    count = header[0];
  const indices = [...core.integers(header[3], 3)],
    vertices = core.floats(header[2], count * 3),
    origin = core.doubles(mesh, 3);
  const point = [0, 1, 2].map(
    (axis) =>
      origin[axis] +
      indices.reduce(
        (sum, index, corner) =>
          sum + weights[corner] * vertices[axis * count + index],
        0
      )
  );
  return [
    (Math.atan2(point[1], point[0]) * 180) / Math.PI,
    (Math.atan2(point[2], Math.hypot(point[0], point[1])) * 180) / Math.PI,
  ] as const;
};

it.each(['scalar', 'simd'] as const)(
  'reuses stationary %s anchors without traversal and validates moving triangles against competitors',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    const mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const cache = core.allocate(api.gm_surface_location_size()),
      info = core.allocate(40);
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    const stats = () => {
      api.gm_surface_location_info(cache, info);
      return [...core.doubles(info, 5)];
    };
    const sample = (coordinates: readonly [number, number]) => {
      const pointer = api.gm_surface_sample_cached(
        surface,
        ...coordinates,
        cache
      );
      const result = pointer ? [...core.doubles(pointer, 7)] : null;
      const direct = api.gm_surface_sample(surface, ...coordinates);
      expect(result).not.toBeNull();
      for (let i = 0; i < 7; i++)
        expect(result![i]).toBeCloseTo(core.doubles(direct, 7)[i], 6);
      return result!;
    };
    try {
      replace(core, surface, [mesh]);
      const first = location(core, mesh, [1 / 3, 1 / 3, 1 / 3]);
      sample(first);
      expect(stats()).toEqual([1, 1, 0, 0, 0]);
      sample(first);
      expect(stats()).toEqual([1, 1, 1, 0, 0]);
      sample(location(core, mesh, [0.4, 0.2, 0.4]));
      // Moving reuse includes an occlusion check; only stationary reuse skips it.
      expect(stats()).toEqual([1, 1, 1, 1, 1]);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(info);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains a %s anchor across an unrelated patch change but notices a new overlapping front patch',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const far = api.gm_mesh_create(1, 10, 1200, 512, 10, 0, 0, 20000, 0);
    const front = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 10000, 0);
    const cache = core.allocate(api.gm_surface_location_size()),
      info = core.allocate(40);
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    const coordinates = location(core, low, [1 / 3, 1 / 3, 1 / 3]);
    const stats = () => {
      api.gm_surface_location_info(cache, info);
      return [...core.doubles(info, 5)];
    };
    const sample = () => [
      ...core.doubles(
        api.gm_surface_sample_cached(surface, ...coordinates, cache),
        7
      ),
    ];
    try {
      replace(core, surface, [low]);
      const initial = sample();
      replace(core, surface, [far, low]);
      const distant = sample();
      expect(stats()).toEqual([1, 1, 1, 0, 0]);
      expect(distant[4]).toBe(initial[4]);
      // The borrowed seven-value result still measures distance from the current
      // radial origin, even when an unrelated patch raises its maximum radius.
      expect(distant[3]).toBeCloseTo(
        core.doubles(api.gm_surface_sample(surface, ...coordinates), 7)[3],
        6
      );
      replace(core, surface, [low, far, front]);
      expect(sample()[4]).toBeGreaterThan(initial[4] + 4000);
      expect(stats()).toEqual([1, 2, 1, 0, 0]);
      replace(core, surface, [low, far]);
      expect(sample()[4]).toBeCloseTo(initial[4], 6);
      expect(stats()).toEqual([1, 3, 1, 0, 0]);
      // A caller that skips multiple replacement generations must reacquire.
      replace(core, surface, [low]);
      replace(core, surface, [low, far]);
      sample();
      expect(stats()).toEqual([1, 4, 1, 0, 0]);
    } finally {
      api.gm_surface_destroy(surface);
      for (const mesh of [low, far, front]) api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(info);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'caches %s misses conservatively and validates replacement owner identity',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    let surface = api.gm_surface_create();
    const far = api.gm_mesh_create(1, 10, 1200, 512, 10, 0, 0, 0, 0),
      covering = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const cache = core.allocate(api.gm_surface_location_size()),
      info = core.allocate(40);
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    const coordinates = location(core, covering, [1 / 3, 1 / 3, 1 / 3]);
    const stats = () => {
      api.gm_surface_location_info(cache, info);
      return [...core.doubles(info, 5)];
    };
    try {
      expect(api.gm_surface_sample_cached(surface, ...coordinates, cache)).toBe(
        0
      );
      expect(api.gm_surface_sample_cached(surface, ...coordinates, cache)).toBe(
        0
      );
      expect(stats()).toEqual([0, 1, 1, 0, 0]);
      replace(core, surface, [far]);
      expect(api.gm_surface_sample_cached(surface, ...coordinates, cache)).toBe(
        0
      );
      expect(stats()).toEqual([0, 1, 2, 0, 0]);
      replace(core, surface, [far, covering]);
      expect(
        api.gm_surface_sample_cached(surface, ...coordinates, cache)
      ).not.toBe(0);
      expect(stats()).toEqual([1, 2, 2, 0, 0]);
      expect(api.gm_surface_sample_cached(surface, NaN, 0, cache)).toBe(0);
      expect(stats()).toEqual([1, 2, 2, 0, 0]);
      api.gm_surface_clear(surface);
      expect(api.gm_surface_sample_cached(surface, ...coordinates, cache)).toBe(
        0
      );
      expect(stats()).toEqual([0, 3, 2, 0, 0]);
      api.gm_surface_destroy(surface);
      surface = api.gm_surface_create();
      replace(core, surface, [covering]);
      expect(
        api.gm_surface_sample_cached(surface, ...coordinates, cache)
      ).not.toBe(0);
      expect(stats()).toEqual([1, 4, 2, 0, 0]);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(far);
      api.gm_mesh_destroy(covering);
      api.free(cache);
      api.free(info);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'checks other %s patches when a moving anchor enters an occluder',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const high = api.gm_mesh_create(1, 11, 2048, 1025, 11, 0, 0, 10000, 0);
    const cache = core.allocate(api.gm_surface_location_size()),
      info = core.allocate(40);
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    try {
      replace(core, surface, [low, high]);
      const first = location(core, low, [0.2, 0.7, 0.1]);
      const next = location(core, low, [0.2, 0.1, 0.7]);
      const before = api.gm_surface_sample_cached(surface, ...first, cache);
      expect(core.doubles(before, 7)[4]).toBeLessThan(6000);
      const after = api.gm_surface_sample_cached(surface, ...next, cache);
      expect(core.doubles(after, 7)[4]).toBeGreaterThan(9000);
      api.gm_surface_location_info(cache, info);
      expect([...core.doubles(info, 5)]).toEqual([1, 2, 0, 0, 1]);
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(low);
      api.gm_mesh_destroy(high);
      api.free(cache);
      api.free(info);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'checks overlapping triangles inside the same %s patch before reusing a moving anchor',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api,
      surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const high = api.gm_mesh_create(1, 11, 2048, 1025, 11, 0, 0, 10000, 0);
    const combined = api.gm_mesh_create(1, 10, 1024, 512, 11, 0, 0, 5000, 0);
    const cache = core.allocate(api.gm_surface_location_size()),
      info = core.allocate(40);
    new Uint8Array(
      core.memory.buffer,
      cache,
      api.gm_surface_location_size()
    ).fill(0);
    try {
      // The surface API accepts overlapping immutable triangles in one mesh. Put
      // the two first triangles into distinct vertices before registering it.
      const header = core.integers(combined + 24, 4),
        count = header[0];
      const destination = core.floats(header[2], count * 3),
        origin = core.doubles(combined, 3);
      destination.fill(0);
      for (const [part, source] of [low, high].entries()) {
        const sourceHeader = core.integers(source + 24, 4),
          sourceCount = sourceHeader[0];
        const vertices = core.floats(sourceHeader[2], sourceCount * 3),
          indices = core.integers(sourceHeader[3], 3),
          sourceOrigin = core.doubles(source, 3);
        for (let axis = 0; axis < 3; axis++)
          for (let corner = 0; corner < 3; corner++)
            destination[axis * count + part * 3 + corner] =
              sourceOrigin[axis] +
              vertices[axis * sourceCount + indices[corner]] -
              origin[axis];
      }
      const indices = core.integers(header[3], header[1]);
      indices.fill(0);
      indices.set([0, 1, 2, 3, 4, 5]);
      replace(core, surface, [combined]);
      const before = api.gm_surface_sample_cached(
        surface,
        ...location(core, low, [0.2, 0.7, 0.1]),
        cache
      );
      expect(core.doubles(before, 7)[4]).toBeLessThan(6000);
      const after = api.gm_surface_sample_cached(
        surface,
        ...location(core, low, [0.2, 0.1, 0.7]),
        cache
      );
      expect(core.doubles(after, 7)[4]).toBeGreaterThan(9000);
      api.gm_surface_location_info(cache, info);
      expect([...core.doubles(info, 5)]).toEqual([1, 2, 0, 0, 1]);
    } finally {
      api.gm_surface_destroy(surface);
      for (const mesh of [low, high, combined]) api.gm_mesh_destroy(mesh);
      api.free(cache);
      api.free(info);
    }
  }
);

it('keeps invalid replacements atomic and checks all 512 added and removed patch bounds', async () => {
  const core = await createCore('scalar'),
    api = core.api,
    surface = api.gm_surface_create();
  const old = Array.from({ length: 256 }, (_, i) =>
    api.gm_mesh_create(1, 10, 1024 + i, 512, 10, 0, 0, 5000, 0)
  );
  const next = Array.from({ length: 256 }, (_, i) =>
    api.gm_mesh_create(1, 10, 1024 + i, 512, 10, 0, 0, 7000, 0)
  );
  const cache = core.allocate(api.gm_surface_location_size()),
    info = core.allocate(40),
    duplicate = core.allocate(8);
  new Uint8Array(
    core.memory.buffer,
    cache,
    api.gm_surface_location_size()
  ).fill(0);
  const coordinates = location(core, old[255], [1 / 3, 1 / 3, 1 / 3]);
  try {
    replace(core, surface, old);
    const before = api.gm_surface_sample_cached(surface, ...coordinates, cache);
    expect(core.doubles(before, 7)[4]).toBeLessThan(6000);
    core.integers(duplicate, 2).set([old[255], old[255]]);
    expect(api.gm_surface_replace(surface, duplicate, 2)).toBe(0);
    api.gm_surface_sample_cached(surface, ...coordinates, cache);
    api.gm_surface_location_info(cache, info);
    expect([...core.doubles(info, 5)]).toEqual([1, 1, 1, 0, 0]);
    replace(core, surface, next);
    const after = api.gm_surface_sample_cached(surface, ...coordinates, cache);
    expect(core.doubles(after, 7)[4]).toBeGreaterThan(6000);
    api.gm_surface_location_info(cache, info);
    expect([...core.doubles(info, 5)]).toEqual([1, 2, 1, 0, 0]);
  } finally {
    api.gm_surface_destroy(surface);
    for (const mesh of [...old, ...next]) api.gm_mesh_destroy(mesh);
    api.free(cache);
    api.free(info);
    api.free(duplicate);
  }
});

it.each(['scalar', 'simd'] as const)(
  'moves %s triangle invariant work to construction without changing cached query behavior',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const baseline = core.getMeshMemory(),
      surface = api.gm_surface_create();
    const low = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const high = api.gm_mesh_create(1, 11, 2048, 1025, 11, 0, 0, 10000, 0);
    const cache = core.allocate(api.gm_surface_location_size());
    const reset = () =>
      new Uint8Array(
        core.memory.buffer,
        cache,
        api.gm_surface_location_size()
      ).fill(0);
    const statistics = () => core.getSurfaceStatistics();
    // The accepted old facade is callable. Undefined means unavailable; zero
    // is only the assertion fallback which demonstrates missing observation.
    const invariants = () => statistics().triangleInvariantEvaluations ?? 0;
    const builds = () => statistics().triangleInvariantBuildEvaluations ?? 0;
    const cached = (position: readonly [number, number]) => {
      const pointer = api.gm_surface_sample_cached(surface, ...position, cache);
      expect(pointer).not.toBe(0);
      return [...core.doubles(pointer, 7)];
    };
    const direct = (position: readonly [number, number]) => {
      const pointer = api.gm_surface_sample(surface, ...position);
      expect(pointer).not.toBe(0);
      return [...core.doubles(pointer, 7)];
    };
    try {
      expect(low).not.toBe(0);
      expect(high).not.toBe(0);
      core.setSurfaceObservation(true);
      const initialBuilds = builds();
      const triangleCount =
        (core.integers(low + 28, 1)[0] + core.integers(high + 28, 1)[0]) / 3;
      replace(core, surface, [low, high]);
      const first = location(core, low, [0.2, 0.7, 0.1]);
      const next = location(core, low, [0.2, 0.1, 0.7]);
      core.setSurfaceObservation(false);
      const disabled = statistics(),
        firstHit = direct(first);
      reset();
      expect(cached(first)).toEqual(firstHit);
      expect(cached(first)).toEqual(firstHit);
      const movedHit = cached(next);
      expect(movedHit[4]).toBeGreaterThan(firstHit[4]);
      expect(statistics()).toEqual(disabled);

      core.setSurfaceObservation(true);
      expect(statistics()).toEqual(disabled);
      let before = invariants(),
        old = statistics();
      expect(direct(first)).toEqual(firstHit);
      let after = statistics();
      expect(invariants()).toBe(before);
      expect(builds() - initialBuilds).toBe(triangleCount);
      expect(after.triangleTests - old.triangleTests).toBeGreaterThan(0);
      reset();
      before = invariants();
      old = statistics();
      expect(cached(first)).toEqual(firstHit);
      after = statistics();
      expect(invariants()).toBe(before);
      expect(after.triangleTests - old.triangleTests).toBeGreaterThan(0);
      before = invariants();
      old = statistics();
      expect(cached(first)).toEqual(firstHit);
      after = statistics();
      expect(invariants()).toBe(before);
      expect(after.triangleTests).toBe(old.triangleTests);
      expect(after.stationaryReuses - old.stationaryReuses).toBe(1);
      before = invariants();
      old = statistics();
      expect(cached(next)).toEqual(movedHit);
      after = statistics();
      expect(after.competitorQueries - old.competitorQueries).toBe(1);
      expect(invariants()).toBe(before);
      expect(after.triangleTests - old.triangleTests).toBeGreaterThan(0);

      const recorded = statistics();
      core.setSurfaceObservation(false);
      expect(direct(next)).toEqual(movedHit);
      expect(statistics()).toEqual(recorded);
      core.setSurfaceObservation(true);
      expect(statistics()).toEqual(recorded);
      core.memory.grow(1);
      expect(statistics()).toEqual(recorded);
      before = invariants();
      old = statistics();
      expect(direct(first)).toEqual(firstHit);
      after = statistics();
      expect(invariants()).toBe(before);
      expect(after.triangleTests - old.triangleTests).toBeGreaterThan(0);
      const completedBuilds = builds();
      replace(core, surface, [low, high]);
      replace(core, surface, [high, low]);
      expect(builds()).toBe(completedBuilds);
      api.gm_surface_clear(surface);
      replace(core, surface, [low, high]);
      expect(builds() - completedBuilds).toBe(triangleCount);
      const other = api.gm_surface_create();
      expect(other).not.toBe(0);
      try {
        replace(core, other, [low, high]);
        expect(builds() - completedBuilds).toBe(2 * triangleCount);
      } finally {
        api.gm_surface_destroy(other);
      }
    } finally {
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(low);
      api.gm_mesh_destroy(high);
      api.free(cache);
    }
    expect(core.getMeshMemory()).toEqual(baseline);
  }
);

it.each(['scalar', 'simd'] as const)(
  'observes %s retained-anchor identity and changed-ray work without changing results',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    core.setSurfaceObservation(false);
    const meshes = [1024, 1200, 1201, 1202].map((x) =>
      api.gm_mesh_create(1, 10, x, 512, 10, 0, 0, 5000, 0)
    );
    expect(meshes.every((mesh) => mesh !== 0)).toBe(true);
    const initial = location(core, meshes[0], [1 / 3, 1 / 3, 1 / 3]);
    const moving = location(core, meshes[0], [0.4, 0.2, 0.4]);
    const outcomes: number[][][] = [];
    // Named getter fields are safe with the old 26-double ABI. Do not read
    // native offsets 26/27 until the native and JS ABI changes are built together.
    const work = () => {
      const value = core.getSurfaceStatistics();
      return [value.retainedIdentityComparisons, value.changedRayBoxChecks];
    };
    try {
      for (const enabled of [true, false]) {
        core.setSurfaceObservation(enabled);
        const surface = api.gm_surface_create();
        const cache = core.allocate(api.gm_surface_location_size());
        const info = core.allocate(40);
        new Uint8Array(
          core.memory.buffer,
          cache,
          api.gm_surface_location_size()
        ).fill(0);
        const sample = (coordinates: readonly [number, number]) => {
          const pointer = api.gm_surface_sample_cached(
            surface,
            ...coordinates,
            cache
          );
          expect(pointer).not.toBe(0);
          return [...core.doubles(pointer, 7)];
        };
        const expectWork = (before: number[], expected: number[]) => {
          expect(work().map((value, index) => value - before[index])).toEqual(
            enabled ? expected : [0, 0]
          );
        };
        try {
          replace(core, surface, meshes.slice(0, 3));
          const first = sample(initial);
          const allBefore = core.getSurfaceStatistics();
          let before = work();
          // Remove a distant patch, add another, and move the retained hit from
          // index 0 to index 2. This is not the identical/reordered-set fast path.
          replace(core, surface, [meshes[2], meshes[3], meshes[0]]);
          expect(work()).toEqual(before); // Replacement scans are excluded.
          const refreshed = sample(initial);
          expect(refreshed[4]).toBe(first[4]);
          // One validated previous-index correspondence; two changed boxes.
          expectWork(before, [1, 2]);
          before = work();
          expect(sample(initial)).toEqual(refreshed);
          expectWork(before, [0, 0]);
          before = work();
          const moved = sample(moving);
          expectWork(before, [1, 0]); // Same-generation moving index hint only.
          before = work();
          const direct = api.gm_surface_sample(surface, ...moving);
          expect(direct).not.toBe(0);
          for (let index = 0; index < 7; index++)
            expect(moved[index]).toBeCloseTo(core.doubles(direct, 7)[index], 6);
          expectWork(before, [0, 0]); // Direct ray and upper traversal are excluded.
          api.gm_surface_location_info(cache, info);
          expect([...core.doubles(info, 5)]).toEqual([1, 1, 2, 1, 1]);
          if (!enabled) expect(core.getSurfaceStatistics()).toEqual(allBefore);
          outcomes.push([first, refreshed, moved]);
        } finally {
          api.gm_surface_destroy(surface);
          api.free(cache);
          api.free(info);
        }
      }
      expect(outcomes[1]).toEqual(outcomes[0]);
    } finally {
      core.setSurfaceObservation(false);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
    }
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((variant) =>
    [32, 256].map((count) => ({ variant, count }))
  )
)(
  'refreshes retained $variant anchors with one identity comparison across $count patches',
  async ({ variant, count }) => {
    const core = await createCore(variant),
      api = core.api;
    core.setSurfaceObservation(false);
    const baseline = core.getMeshMemory();
    const meshes = Array.from({ length: count + 1 }, (_, index) =>
      api.gm_mesh_create(1, 10, 1024 + 2 * index, 512, 10, 0, 0, 5000, 0)
    );
    const outcomes: number[][][][] = [];
    try {
      expect(meshes.every((mesh) => mesh !== 0)).toBe(true);
      const positions = meshes
        .slice(0, count - 1)
        .map((mesh) => location(core, mesh, [1 / 3, 1 / 3, 1 / 3]));
      const moving = meshes
        .slice(0, count - 1)
        .map((mesh) => location(core, mesh, [0.4, 0.2, 0.4]));
      const next = [meshes[count], ...meshes.slice(0, count - 1).reverse()];
      for (const enabled of [true, false]) {
        core.setSurfaceObservation(enabled);
        const surface = api.gm_surface_create();
        const size = api.gm_surface_location_size();
        const caches = core.allocate(size * (count - 1) * 2);
        new Uint8Array(core.memory.buffer, caches, size * (count - 1) * 2).fill(
          0
        );
        const sample = (
          index: number,
          coordinates: readonly [number, number]
        ) => {
          const pointer = api.gm_surface_sample_cached(
            surface,
            ...coordinates,
            caches + size * index
          );
          expect(pointer).not.toBe(0);
          return [...core.doubles(pointer, 7)];
        };
        const compareDirect = (
          actual: number[],
          coordinates: readonly [number, number]
        ) => {
          const pointer = api.gm_surface_sample(surface, ...coordinates);
          expect(pointer).not.toBe(0);
          for (let axis = 0; axis < 7; ++axis)
            expect(actual[axis]).toBeCloseTo(core.doubles(pointer, 7)[axis], 6);
        };
        const expectWork = (
          before: Readonly<Record<string, number>>,
          boxes: number
        ) => {
          const after = core.getSurfaceStatistics();
          expect(
            after.retainedIdentityComparisons -
              before.retainedIdentityComparisons
          ).toBe(enabled ? count - 1 : 0);
          expect(after.changedRayBoxChecks - before.changedRayBoxChecks).toBe(
            enabled ? boxes : 0
          );
        };
        try {
          replace(core, surface, meshes.slice(0, count));
          positions.forEach((position, index) => {
            sample(index, position);
            sample(count - 1 + index, position);
          });
          const allBefore = core.getSurfaceStatistics();
          let before = core.getSurfaceStatistics();
          // The last old patch is removed and a distant patch added. Reversing
          // retained members changes every saved index in these even-size sets.
          replace(core, surface, next);
          expect(core.getSurfaceStatistics().retainedIdentityComparisons).toBe(
            before.retainedIdentityComparisons
          );
          const refreshed = positions.map((position, index) => {
            const value = sample(index, position);
            compareDirect(value, position);
            return value;
          });
          expectWork(before, 2 * (count - 1));
          before = core.getSurfaceStatistics();
          const moved = moving.map((position, index) => {
            // This second cache has not crossed the generation boundary yet.
            const value = sample(count - 1 + index, position);
            compareDirect(value, position);
            return value;
          });
          expectWork(before, 2 * (count - 1));
          before = core.getSurfaceStatistics();
          replace(core, surface, [...next].reverse());
          expect(core.getSurfaceStatistics().upperBuilds).toBe(
            before.upperBuilds
          );
          const reordered = positions.map((position, index) => {
            const value = sample(index, position);
            expect(value).toEqual(refreshed[index]);
            return value;
          });
          expectWork(before, 0);
          if (!enabled) expect(core.getSurfaceStatistics()).toEqual(allBefore);
          outcomes.push([refreshed, moved, reordered]);
          api.gm_surface_clear(surface);
          expect(
            [...core.doubles(api.gm_surface_info(surface), 5)].slice(1)
          ).toEqual([0, 0, 0, 0]);
        } finally {
          api.gm_surface_destroy(surface);
          api.free(caches);
        }
      }
      expect(outcomes[1]).toEqual(outcomes[0]);
    } finally {
      core.setSurfaceObservation(false);
      for (const mesh of meshes) api.gm_mesh_destroy(mesh);
    }
    expect(core.getMeshMemory()).toEqual(baseline);
  }
);
