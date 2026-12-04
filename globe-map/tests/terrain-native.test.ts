// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import type { CoordinateCore } from '../src/core.ts';
import { createTileMesh, createTileUV } from './mesh-fixture.ts';
import { createCamera, RADIUS } from '../src/camera.ts';

const grid = (
  core: CoordinateCore,
  values: number[],
  mask: number[],
  bounds = [0, 2, 2, 0],
  width = 2,
  height = 2,
  location = 0,
  halo = 0,
  scheme = 1
): number => {
  const input = core.allocate(32 + values.length * 5);
  try {
    core.doubles(input, 4).set(bounds);
    core.floats(input + 32, values.length).set(values);
    new Uint8Array(
      core.memory.buffer,
      input + 32 + values.length * 4,
      values.length
    ).set(mask);
    return core.api.gm_height_grid_create(
      width,
      height,
      scheme,
      location,
      halo,
      input,
      input + 32,
      input + 32 + values.length * 4,
      values.length,
      0
    );
  } finally {
    core.api.free(input);
  }
};

const sample = (
  core: CoordinateCore,
  terrain: number,
  coordinates: number[]
) => {
  const count = coordinates.length / 2,
    input = core.allocate(Math.max(8, count * 25));
  try {
    core.doubles(input, count * 2).set(coordinates);
    const heights = input + count * 16,
      statuses = heights + count * 8;
    core.doubles(heights, count).fill(123);
    new Uint8Array(core.memory.buffer, statuses, count).fill(123);
    const success = core.api.gm_terrain_sample_many(
      terrain,
      input,
      count,
      heights,
      statuses
    );
    return {
      success,
      heights: [...core.doubles(heights, count)],
      statuses: [...new Uint8Array(core.memory.buffer, statuses, count)],
    };
  } finally {
    core.api.free(input);
  }
};

it.each(['scalar', 'simd'] as const)(
  'copies %s grid inputs and atomically transfers sole ownership',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      other = core.api.gm_terrain_create();
    const info = () => [...core.doubles(core.api.gm_terrain_info(terrain), 6)];
    try {
      expect(info()).toEqual([0, 0, 0, 0, 0, 0]);
      expect(sample(core, terrain, [1, 1])).toEqual({
        success: 1,
        heights: [0],
        statuses: [0],
      });
      const candidate = grid(core, [-20, 0, 40, 60], [1, 1, 1, 1]);
      expect(candidate).toBeGreaterThan(0);
      expect(core.api.gm_terrain_replace(terrain, candidate)).toBe(1);
      expect(info().slice(0, 5)).toEqual([1, 1, -20, 60, 4]);
      expect(info()[5]).toBeGreaterThanOrEqual(20);
      expect(sample(core, terrain, [1, 0, -1, 1, 2, 1])).toEqual({
        success: 1,
        heights: [20, -20, 0],
        statuses: [1, 1, 3],
      });
      expect(core.api.gm_terrain_replace(other, candidate)).toBe(0);
      expect(core.api.gm_terrain_replace(terrain, candidate)).toBe(0);
      expect(core.api.gm_terrain_replace(terrain, 0)).toBe(0);
      expect(info()[0]).toBe(1);
      // A transferred grid cannot be released through the candidate API.
      core.api.gm_height_grid_destroy(candidate);
      expect(sample(core, terrain, [1, 1]).heights).toEqual([20]);
      expect(
        core.api.gm_terrain_replace(
          terrain,
          grid(core, [5, 5, 5, 5], [1, 1, 1, 1])
        )
      ).toBe(1);
      expect(info().slice(0, 5)).toEqual([2, 1, 5, 5, 4]);
      core.api.gm_terrain_clear(terrain);
      expect(info()).toEqual([3, 0, 0, 0, 0, 0]);
      core.api.gm_terrain_clear(terrain);
      expect(info()[0]).toBe(3);
    } finally {
      core.api.gm_terrain_destroy(terrain);
      core.api.gm_terrain_destroy(other);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'distinguishes %s valid zero, NoData, outside and invalid batches without partial writes',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create();
    try {
      expect(
        core.api.gm_terrain_replace(
          terrain,
          grid(core, [0, NaN, 20, 30], [1, 0, 1, 1])
        )
      ).toBe(1);
      expect(sample(core, terrain, [0, 1, 2, 3, 2, 1, 0, 1])).toEqual({
        success: 1,
        heights: [0, 0, 30, 0],
        statuses: [1, 2, 1, 3],
      });
      expect(sample(core, terrain, [1e-9, 2]).statuses).toEqual([2]);
      expect(sample(core, terrain, [0, 1, 2, NaN])).toEqual({
        success: 0,
        heights: [123, 123],
        statuses: [123, 123],
      });
      expect(sample(core, terrain, [0, 91]).success).toBe(0);
      expect(sample(core, terrain, [])).toEqual({
        success: 1,
        heights: [],
        statuses: [],
      });
      for (const candidate of [
        grid(core, [0, NaN, 20, 30], [1, 1, 1, 1]),
        grid(core, [0, 10, 20, 30], [1, 2, 1, 1]),
        grid(core, [-RADIUS, 10, 20, 30], [1, 1, 1, 1]),
        grid(core, [0, 10, 20, 30], [1, 1, 1, 1], [0, 0, 2, 2]),
        grid(core, [0, 10, 20, 30], [1, 1, 1, 1], [0, 2, 2, 0], 0xffffffff, 2),
        grid(core, [0, 10, 20, 30], [1, 1, 1, 1], [0, 2, 2, 0], 2, 2, 2),
      ])
        expect(candidate).toBe(0);
      expect(sample(core, terrain, [2, 0]).heights).toEqual([30]);
    } finally {
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses %s explicit node/center/halo registration and keeps halo outside coverage',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create();
    try {
      core.api.gm_terrain_replace(
        terrain,
        grid(core, [0, 10, 20, 30], [1, 1, 1, 1])
      );
      expect(sample(core, terrain, [0.5, 1, 1.5, 1]).heights).toEqual([
        7.5, 15,
      ]);
      core.api.gm_terrain_replace(
        terrain,
        grid(core, [0, 10, 20, 30], [1, 1, 1, 1], [0, 2, 2, 0], 2, 2, 1)
      );
      expect(sample(core, terrain, [0.5, 1, 0, 1.5, 1, 2]).heights).toEqual([
        0, 15, 0,
      ]);
      const values = Array.from(
        { length: 16 },
        (_, i) => ((i % 4) - 1) * 10 + (Math.floor(i / 4) - 1) * 20
      );
      core.api.gm_terrain_replace(
        terrain,
        grid(
          core,
          values,
          values.map(() => 1),
          [0, 2, 2, 0],
          2,
          2,
          1,
          1
        )
      );
      expect(sample(core, terrain, [0, -0.1, 2, 2])).toEqual({
        success: 1,
        heights: [-15, 0],
        statuses: [1, 3],
      });
      core.api.gm_terrain_replace(
        terrain,
        grid(core, [7], [1], [0, 2, 2, 0], 1, 1, 1)
      );
      expect(sample(core, terrain, [0, 2, 2, 0]).heights).toEqual([7, 7]);
    } finally {
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'samples %s Mercator spacing and dateline regions in their native axes',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create();
    try {
      const north = 80,
        south = 60;
      core.api.gm_terrain_replace(
        terrain,
        grid(
          core,
          [0, 100, 200, 300],
          [1, 1, 1, 1],
          [170, north, 190, south],
          2,
          2,
          0,
          0,
          0
        )
      );
      const middle =
        (Math.atan(
          Math.sinh(
            (Math.asinh(Math.tan((north * Math.PI) / 180)) +
              Math.asinh(Math.tan((south * Math.PI) / 180))) /
              2
          )
        ) *
          180) /
        Math.PI;
      const result = sample(core, terrain, [
        180,
        -180,
        -175,
        middle,
        middle,
        north,
      ]);
      [150, 150, 75].forEach((value, index) =>
        expect(result.heights[index]).toBeCloseTo(value, 10)
      );
      expect(sample(core, terrain, [0, middle]).statuses).toEqual([3]);
    } finally {
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'builds %s terrain meshes with independent geographic UVs and owned vertex data',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      tile = { z: 10, x: 1024, y: 512 };
    const bounds = [0, 0, 180 / 1024, -180 / 1024];
    core.api.gm_terrain_replace(
      terrain,
      grid(core, [5000, 5000, 5000, 5000], [1, 1, 1, 1], bounds)
    );
    const elevated = createTileMesh(
      tile,
      12,
      undefined,
      'equirectangular',
      core,
      5000
    );
    const ground = createTileMesh(
      tile,
      12,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const uv = createTileUV(ground, tile, 'equirectangular');
    try {
      expect(ground.origin).toEqual(elevated.origin);
      expect(ground.vertices).toEqual(elevated.vertices);
      expect(ground.indices).toEqual(elevated.indices);
      const before = [...ground.vertices],
        beforeUV = [...uv.vertices];
      core.api.gm_terrain_clear(terrain);
      core.api.gm_terrain_destroy(terrain);
      expect([...ground.vertices]).toEqual(before);
      expect([...uv.vertices]).toEqual(beforeUV);
    } finally {
      uv.dispose();
      ground.dispose();
      elevated.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'computes %s terrain slope normals continuously across neighboring mesh edges',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      size = 180 / 1024;
    core.api.gm_terrain_replace(
      terrain,
      grid(core, [0, 2000, 0, 2000], [1, 1, 1, 1], [0, 0, size * 2, -size])
    );
    const tile = { z: 10, x: 1024, y: 512 };
    const left = createTileMesh(
      tile,
      12,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const right = createTileMesh(
      { z: 10, x: 1025, y: 512 },
      12,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const flat = createTileMesh(tile, 12, undefined, 'equirectangular', core);
    const groundUV = createTileUV(left, tile, 'equirectangular'),
      flatUV = createTileUV(flat, tile, 'equirectangular');
    try {
      const count = left.vertices.length / RASTER_PLANES;
      for (let row = 0; row <= 4; row++) {
        const a = row * 5 + 4,
          b = row * 5;
        const normal = [0, 1, 2].map(
          (axis) => left.vertices[(5 + axis) * count + a]
        );
        expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
        expect(normal[1]).toBeLessThan(-0.04);
        for (let axis = 0; axis < 3; axis++) {
          expect(left.vertices[(5 + axis) * count + a]).toBe(
            right.vertices[(5 + axis) * count + b]
          );
          const worldA = left.origin[axis] + left.vertices[axis * count + a];
          const worldB = right.origin[axis] + right.vertices[axis * count + b];
          expect(Math.abs(worldA - worldB)).toBeLessThan(0.001);
        }
      }
      expect([...left.vertices, ...right.vertices].every(Number.isFinite)).toBe(
        true
      );
      expect(groundUV.vertices).toEqual(flatUV.vertices);
    } finally {
      groundUV.dispose();
      flatUV.dispose();
      flat.dispose();
      left.dispose();
      right.dispose();
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s all-masked fallback identical to zero and computes latitude slope separately',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      tile = { z: 10, x: 1024, y: 512 },
      size = 180 / 1024;
    const bounds = [0, 0, size, -size];
    core.api.gm_terrain_replace(
      terrain,
      grid(core, [NaN, Infinity, -Infinity, NaN], [0, 0, 0, 0], bounds)
    );
    const flat = createTileMesh(tile, 12, undefined, 'equirectangular', core);
    const missing = createTileMesh(
      tile,
      12,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    try {
      expect(
        [...core.doubles(core.api.gm_terrain_info(terrain), 6)].slice(0, 5)
      ).toEqual([1, 1, 0, 0, 0]);
      expect(missing.origin).toEqual(flat.origin);
      expect(missing.vertices).toEqual(flat.vertices);
      expect(sample(core, terrain, [size / 2, -size / 2]).statuses).toEqual([
        2,
      ]);
      core.api.gm_terrain_replace(
        terrain,
        grid(core, [2000, 2000, 0, 0], [1, 1, 1, 1], bounds)
      );
      const sloped = createTileMesh(
        tile,
        12,
        undefined,
        'equirectangular',
        core,
        0,
        terrain
      );
      try {
        const count = sloped.vertices.length / RASTER_PLANES;
        expect(sloped.vertices[7 * count]).toBeLessThan(-0.09);
        expect(
          Math.hypot(
            ...[5, 6, 7].map((plane) => sloped.vertices[plane * count])
          )
        ).toBeCloseTo(1, 6);
      } finally {
        sloped.dispose();
      }
    } finally {
      flat.dispose();
      missing.dispose();
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s collapsed projected bounds and unrepresentable sample gradients',
  async (variant) => {
    const core = await createCore(variant);
    for (const bounds of [
      [0, 1, 1e-308, 0],
      [0, 1e-309, 1, 0],
    ])
      expect(grid(core, [0, 100, 200, 300], [1, 1, 1, 1], bounds)).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s geographic boundary nodes exact beside masked Mercator neighbors',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create();
    const north = 6.1800000000000015,
      south = 6.0070000000000014;
    try {
      core.api.gm_terrain_replace(
        terrain,
        grid(
          core,
          [NaN, NaN, 20, 30],
          [0, 0, 1, 1],
          [0, north, 2, south],
          2,
          2,
          0,
          0,
          0
        )
      );
      expect(sample(core, terrain, [0, 2, south, south])).toEqual({
        success: 1,
        heights: [20, 30],
        statuses: [1, 1],
      });
    } finally {
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s polar normals finite, dateline normals equal and negative terrain below the sphere',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create();
    core.api.gm_terrain_replace(
      terrain,
      grid(core, [0, 0, 2000, 2000], [1, 1, 1, 1], [-180, 90, 180, -90])
    );
    const west = createTileMesh(
      { z: 4, x: 0, y: 8 },
      6,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const east = createTileMesh(
      { z: 4, x: 31, y: 8 },
      6,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const pole = createTileMesh(
      { z: 4, x: 0, y: 0 },
      6,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    try {
      const count = west.vertices.length / RASTER_PLANES;
      for (let row = 0; row <= 4; row++)
        for (let axis = 0; axis < 3; axis++)
          expect(east.vertices[(5 + axis) * count + row * 5 + 4]).toBe(
            west.vertices[(5 + axis) * count + row * 5]
          );
      for (let column = 0; column <= 4; column++)
        expect(
          [5, 6, 7].map((plane) => pole.vertices[plane * count + column])
        ).toEqual([0, 0, 1]);
      expect([...pole.vertices].every(Number.isFinite)).toBe(true);
      core.api.gm_terrain_replace(
        terrain,
        grid(
          core,
          [-1500, -1500, -1500, -1500],
          [1, 1, 1, 1],
          [-180, 90, 180, -90]
        )
      );
      const tile = { z: 10, x: 1024, y: 512 };
      const below = createTileMesh(
        tile,
        12,
        undefined,
        'equirectangular',
        core,
        0,
        terrain
      );
      const shell = createTileMesh(
        tile,
        12,
        undefined,
        'equirectangular',
        core,
        -1500
      );
      try {
        expect(below.origin).toEqual(shell.origin);
        expect(below.vertices).toEqual(shell.vertices);
        expect(Math.hypot(...below.origin)).toBeCloseTo(RADIUS - 1500, 7);
      } finally {
        below.dispose();
        shell.dispose();
      }
    } finally {
      west.dispose();
      east.dispose();
      pole.dispose();
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'selects %s negative shells for later terrain occlusion',
  async (variant) => {
    const core = await createCore(variant),
      camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
    const result = core.api.gm_select(
      camera.pointer,
      1,
      256,
      0,
      19,
      1,
      0.5,
      1,
      0,
      0,
      -100,
      0,
      0,
      0
    );
    try {
      expect(core.integers(result, 1)[0]).toBeGreaterThan(0);
    } finally {
      core.api.free(result);
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'interpolates %s lighting normals continuously across a piecewise-linear height knot',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      span = 180 / 1024;
    core.api.gm_terrain_replace(
      terrain,
      grid(
        core,
        [0, 0, 2000, 0, 0, 2000],
        [1, 1, 1, 1, 1, 1],
        [0, 0, span * 2, -span],
        3,
        2
      )
    );
    const left = createTileMesh(
      { z: 22, x: 4198399, y: 2097152 },
      22,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const right = createTileMesh(
      { z: 22, x: 4198400, y: 2097152 },
      22,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    try {
      const count = left.vertices.length / RASTER_PLANES;
      const before = [5, 6, 7].map((plane) => left.vertices[plane * count]);
      const after = [5, 6, 7].map((plane) => right.vertices[plane * count + 1]);
      expect(
        Math.hypot(...before.map((value, index) => value - after[index]))
      ).toBeLessThan(0.0001);
      // Lighting smooths the crease; the original piecewise-linear heights stay exact.
      const step = 180 / 2 ** 22;
      expect(
        sample(core, terrain, [span - step, span, span + step, 0, 0, 0])
      ).toEqual({
        success: 1,
        heights: [0, 0, 2000 / 4096],
        statuses: [1, 1, 1],
      });
    } finally {
      left.dispose();
      right.dispose();
      core.api.gm_terrain_destroy(terrain);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses %s valid one-sided and halo neighbors for lighting without changing node heights',
  async (variant) => {
    const core = await createCore(variant),
      terrain = core.api.gm_terrain_create(),
      span = 180 / 1024;
    core.api.gm_terrain_replace(
      terrain,
      grid(
        core,
        [-2000, 0, NaN, -2000, 0, NaN],
        [1, 1, 0, 1, 1, 0],
        [0, 0, span * 2, -span],
        3,
        2
      )
    );
    const edge = createTileMesh(
      { z: 10, x: 1025, y: 512 },
      10,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    try {
      const count = edge.vertices.length / RASTER_PLANES;
      expect(edge.vertices[6 * count]).toBeLessThan(-0.09);
      expect(sample(core, terrain, [span, 0])).toEqual({
        success: 1,
        heights: [0],
        statuses: [1],
      });
    } finally {
      edge.dispose();
    }
    core.api.gm_terrain_replace(
      terrain,
      grid(
        core,
        [0, 1000, 0, 1000],
        [1, 1, 1, 1],
        [0, 0, span * 2, -span * 2],
        2,
        2,
        1
      )
    );
    const tile = { z: 11, x: 2049, y: 1025 };
    const unpadded = createTileMesh(
      tile,
      11,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    const values = Array.from(
      { length: 16 },
      (_, index) => [-3000, 0, 1000, 4000][index % 4]
    );
    core.api.gm_terrain_replace(
      terrain,
      grid(
        core,
        values,
        values.map(() => 1),
        [0, 0, span * 2, -span * 2],
        2,
        2,
        1,
        1
      )
    );
    const padded = createTileMesh(
      tile,
      11,
      undefined,
      'equirectangular',
      core,
      0,
      terrain
    );
    try {
      const count = padded.vertices.length / RASTER_PLANES;
      expect(padded.vertices[6 * count]).toBeLessThan(
        unpadded.vertices[6 * count] * 1.8
      );
      expect(sample(core, terrain, [span / 2, -span / 2])).toEqual({
        success: 1,
        heights: [0],
        statuses: [1],
      });
    } finally {
      unpadded.dispose();
      padded.dispose();
      core.api.gm_terrain_destroy(terrain);
    }
  }
);
