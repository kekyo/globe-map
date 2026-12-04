// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { decodeLegacyElevationTxt } from './elevation-txt-legacy-fixture.ts';
import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { decodeLegacyElevationPng } from './elevation-png-legacy-fixture.ts';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import { createTileMesh, tileLocation } from './mesh-fixture.ts';

it('produces the same render geometry from a fixed GSI PNG and its metre TXT representation', async () => {
  const bytes = await readFile('tests/fixtures/elevation/gsi-fuji.png');
  const png = await decodeLegacyElevationPng(
    bytes,
    'gsi-png',
    256,
    256,
    undefined
  );
  const lines = Array.from({ length: 256 }, (_, row) =>
    Array.from({ length: 256 }, (_, column) => {
      const index = row * 256 + column;
      return png.validity[index] ? png.values[index].toFixed(2) : 'e';
    }).join(',')
  );
  const txt = await decodeLegacyElevationTxt(
    new TextEncoder().encode(lines.join('\n')),
    256,
    256,
    undefined
  );
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere');
  const tile = { z: 14, x: 14505, y: 6469 },
    nw = tileLocation(
      tile.x / 2 ** tile.z,
      tile.y / 2 ** tile.z,
      'web-mercator',
      core
    ),
    se = tileLocation(
      (tile.x + 1) / 2 ** tile.z,
      (tile.y + 1) / 2 ** tile.z,
      'web-mercator',
      core
    );
  const meshes = [];
  try {
    for (const decoded of [png, txt]) {
      terrain.set({
        ...decoded,
        sourceId: 'fixed-gsi',
        id: 'fuji',
        revision: String(meshes.length),
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'web-mercator',
        sampleLocation: 'cell-centers',
        halo: 0,
        bounds: { west: nw.lng, north: nw.lat, east: se.lng, south: se.lat },
      });
      meshes.push(
        createTileMesh(
          tile,
          19,
          undefined,
          'web-mercator',
          core,
          0,
          terrain.native()
        )
      );
    }
    expect(meshes[1].vertices).toEqual(meshes[0].vertices);
    expect(meshes[1].indices).toEqual(meshes[0].indices);
    const sample = terrain.sample(new Float64Array([138.7274, 35.3606]));
    expect(sample.statuses[0]).toBe(1);
    expect(sample.heights[0]).toBeGreaterThan(3700);
  } finally {
    for (const mesh of meshes) mesh.dispose();
    terrain.dispose();
  }
});
