// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

it.each(['scalar', 'simd'] as const)(
  'validates %s native collection ownership before transferring any candidate',
  async (variant) => {
    const core = await createCore(variant),
      owner = core.api.gm_terrain_create(),
      input = core.allocate(256);
    core.doubles(input, 4).set([0, 2, 2, 0]);
    core.floats(input + 32, 4).fill(10);
    new Uint8Array(core.memory.buffer, input + 48, 4).fill(1);
    const first = core.api.gm_height_grid_create(
      2,
      2,
      1,
      0,
      0,
      input,
      input + 32,
      input + 48,
      4,
      0
    );
    core.floats(input + 32, 4).fill(100);
    const candidate = core.api.gm_height_grid_create(
      2,
      2,
      1,
      0,
      0,
      input,
      input + 32,
      input + 48,
      4,
      0
    );
    try {
      expect(core.api.gm_terrain_replace(owner, first)).toBe(1);
      const before = [...core.doubles(core.api.gm_terrain_info(owner), 10)];
      core.doubles(input + 128, 8).set([0, 2, 2, 0, 0, 2, 2, 0]);
      for (const records of [
        [1, 0, 0, candidate, 1, 0, 1, candidate],
        [1, 2, 0, candidate, 2, 1, 1, 0],
        [1, 0, 0, first, 2, 1, 1, candidate],
      ]) {
        core.integers(input + 64, 8).set(records);
        expect(
          core.api.gm_terrain_replace_set(
            owner,
            input + 64,
            input + 128,
            2,
            1,
            0,
            1000
          )
        ).toBe(0);
        expect([...core.doubles(core.api.gm_terrain_info(owner), 10)]).toEqual(
          before
        );
      }
      // The rejected candidate is still caller-owned and can be transferred later.
      core.integers(input + 64, 4).set([1, 0, 0, candidate]);
      expect(
        core.api.gm_terrain_replace_set(
          owner,
          input + 64,
          input + 128,
          1,
          1,
          0,
          1000
        )
      ).toBe(1);
      expect(
        [...core.doubles(core.api.gm_terrain_info(owner), 10)].slice(6)
      ).toEqual([1, 1, 0, 1000]);
    } finally {
      core.api.gm_height_grid_destroy(candidate);
      core.api.gm_terrain_destroy(owner);
      core.api.free(input);
    }
  }
);
