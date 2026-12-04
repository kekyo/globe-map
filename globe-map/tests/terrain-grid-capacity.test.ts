// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';

it.each(['scalar', 'simd'] as const)(
  'bounds interior and halo storage independently in the %s grid ABI',
  async (variant) => {
    const core = await createCore(variant);
    for (const [width, height, halo, accepted] of [
      [1024, 1024, 2, true],
      [1048577, 1, 0, false],
      [2048, 512, 2, false],
    ] as const) {
      const count = (width + 2 * halo) * (height + 2 * halo),
        input = core.allocate(32 + count * 5);
      let grid = 0;
      try {
        core.doubles(input, 4).set([-180, 90, 180, -90]);
        core.floats(input + 32, count).fill(1);
        new Uint8Array(core.memory.buffer, input + 32 + count * 4, count).fill(
          1
        );
        grid = core.api.gm_height_grid_create(
          width,
          height,
          1,
          1,
          halo,
          input,
          input + 32,
          input + 32 + count * 4,
          count,
          0
        );
        expect(!!grid).toBe(accepted);
      } finally {
        if (grid) core.api.gm_height_grid_destroy(grid);
        core.api.free(input);
      }
    }
  }
);

it('accepts a 1024-square interior with a two-sample halo through the public terrain owner', async () => {
  const terrain = createTerrain(await createCore('scalar'), 'sphere'),
    count = 1028 * 1028;
  try {
    terrain.set({
      sourceId: 'maximum',
      id: 'grid',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 1024,
      height: 1024,
      sampleLocation: 'cell-centers',
      halo: 2,
      bounds: { west: -180, north: 90, east: 180, south: -90 },
      values: new Float32Array(count).fill(1),
      validity: new Uint8Array(count).fill(1),
    });
    expect(terrain.state.getSnapshot().validSamples).toBe(count);
    expect(terrain.sample(new Float64Array([0, 0])).heights[0]).toBe(1);
  } finally {
    terrain.dispose();
  }
});
