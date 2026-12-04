// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createTerrain } from '../src/terrain.ts';
import { createRequestSelection } from './request-selection-fixture.ts';
import { selectTiles } from './selection-fixture.ts';
import { defaultQuality } from '../src/quality.ts';

const source = {
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 19,
};
const view = { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 };

it('requests the centre of a pitched street map first while preserving its cartographic draw order', async () => {
  const core = await createCore('scalar');
  const pose = { lng: 136.8815, lat: 35.167, z: 420, bearing: 0, pitch: 48 };
  const camera = createCamera(core, pose, 800, 600, 45);
  const owner = createRequestSelection(core);
  const id = owner.add();
  try {
    for (const lng of [pose.lng, 179.999]) {
      camera.update({ ...pose, lng }, 800, 600);
      owner.select(
        camera,
        { ...source, tilingScheme: 'web-mercator', tileSize: 512 },
        1,
        defaultQuality,
        0,
        [{ id, visible: true, mode: 3, heightMeters: 0 }]
      );
      const tiles = owner.selection(id).tiles;
      const tileAt = (x: number, y: number) => {
        const point = camera.unproject({ x, y })!;
        const u = ((point.lng + 180) / 360) % 1;
        const v =
          (1 - Math.asinh(Math.tan((point.lat * Math.PI) / 180)) / Math.PI) / 2;
        return tiles.find(
          (t) =>
            t.x === Math.floor(u * 2 ** t.z) && t.y === Math.floor(v * 2 ** t.z)
        );
      };
      const centre = tileAt(400, 300);
      expect(centre).toBeDefined();
      const demand = owner.union();
      expect(demand[0]).toEqual(centre);
      expect(new Set(demand)).toEqual(new Set(tiles));
      if (lng === pose.lng) {
        // The station straddles the western tile boundary. Both sides of the
        // street should arrive before the southern edge of this tilted view.
        const west = tileAt(350, 300),
          foreground = tileAt(400, 580);
        const rank = (tile: typeof centre) =>
          demand.findIndex(
            (t) => tile && t.x === tile.x && t.y === tile.y && t.z === tile.z
          );
        expect(west).toBeDefined();
        expect(foreground).toBeDefined();
        expect(west).not.toEqual(centre);
        expect(rank(west)).toBeLessThan(rank(foreground));
      }
    }
  } finally {
    owner.dispose();
    camera.dispose();
  }
});

it("keeps the other camera's tile demand when one view selects or closes", async () => {
  const core = await createCore('scalar');
  const camera = createCamera(core, view, 800, 600, 45);
  const owner = createRequestSelection(core);
  const a = owner.add(),
    b = owner.add();
  const display = (id: number) => ({
    id,
    visible: true,
    mode: 0 as const,
    heightMeters: 0,
  });
  try {
    owner.select(camera, source, 1, defaultQuality, 0, [display(a)], true);
    const first = owner.selection(a).tiles;
    camera.update({ ...view, lng: 100 }, 800, 600);
    owner.select(camera, source, 1, defaultQuality, 0, [display(b)], true);
    const second = owner.selection(b).tiles;
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toEqual(first);
    expect(owner.selection(a).tiles).toEqual(first);
    expect(owner.union()).toEqual(
      expect.arrayContaining([...first, ...second])
    );
    owner.remove(a);
    expect(owner.union()).toEqual(second);
  } finally {
    owner.dispose();
    camera.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'keeps %s display history, request ordering and independent owners across heap growth',
  async (variant) => {
    const core = await createCore(variant);
    const camera = createCamera(core, view, 800, 600, 45);
    const owner = createRequestSelection(core);
    const independent = createRequestSelection(core);
    const ground = owner.add(),
      clouds = owner.add(),
      duplicate = owner.add();
    let previousGround = new Set<string>(),
      previousClouds = new Set<string>();
    try {
      for (const z of [100, 4999.9, 5000.1, 10000]) {
        camera.update({ ...view, z }, 800, 600);
        const referenceGround = selectTiles(
          camera,
          source,
          1,
          previousGround,
          defaultQuality
        );
        const referenceClouds = selectTiles(
          camera,
          source,
          1,
          previousClouds,
          defaultQuality,
          5000
        );
        owner.select(camera, source, 1, defaultQuality, 0, [
          { id: clouds, visible: true, mode: 0, heightMeters: 5000 },
          { id: duplicate, visible: true, mode: 0, heightMeters: 0 },
          { id: ground, visible: true, mode: 0, heightMeters: 0 },
        ]);
        expect(owner.selection(ground).tiles).toEqual(referenceGround.tiles);
        expect(owner.selection(clouds).tiles).toEqual(referenceClouds.tiles);
        const expected = [
          ...new Map(
            [...referenceGround.tiles, ...referenceClouds.tiles].map((tile) => [
              `${tile.z}/${tile.x}/${tile.y}`,
              tile,
            ])
          ).values(),
        ];
        expect(owner.union()).toEqual(expected);
        previousGround = referenceGround.splits;
        previousClouds = referenceClouds.splits;
      }
      const before = owner.selection(clouds);
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      try {
        expect(owner.selection(clouds)).toEqual(before);
      } finally {
        core.api.free(allocation);
      }
      owner.remove(ground);
      owner.filter([
        { id: clouds, visible: true },
        { id: duplicate, visible: false },
      ]);
      expect(owner.union()).toEqual(before.tiles);
      const remaining = core.getRequestMemory();
      independent.dispose();
      expect(core.getRequestMemory().owners).toBe(remaining.owners - 1);
      expect(owner.selection(clouds)).toEqual(before);
      owner.resetSplits();
      owner.clear();
      expect(owner.union()).toEqual([]);
      expect(owner.selection(clouds).tiles).toEqual([]);
    } finally {
      independent.dispose();
      owner.dispose();
      camera.dispose();
    }
    expect(
      Object.values(core.getRequestMemory()).every((value) => value === 0)
    ).toBe(true);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps the complete %s request set on rejection and retries without losing history',
  async (variant) => {
    const core = await createCore(variant);
    const camera = createCamera(core, view, 800, 600, 45);
    // A mutable facade injects one native admission refusal without mutating a WebAssembly export.
    let reject = false;
    const facade = {
      ...core,
      api: {
        ...core.api,
        gm_requests_select: (
          ...args: Parameters<typeof core.api.gm_requests_select>
        ) => (reject ? -2 : core.api.gm_requests_select(...args)),
      },
    };
    const owner = createRequestSelection(facade);
    const first = owner.add(),
      second = owner.add();
    const inputs = [
      { id: first, visible: true, mode: 0 as const, heightMeters: 0 },
      { id: second, visible: true, mode: 0 as const, heightMeters: 5000 },
    ];
    try {
      owner.select(camera, source, 1, defaultQuality, 0, inputs);
      const before = [
        owner.selection(first),
        owner.selection(second),
        owner.union(),
      ];
      camera.update({ ...view, z: 1000000 }, 800, 600);
      reject = true;
      expect(() =>
        owner.select(camera, source, 1, defaultQuality, 0, inputs)
      ).toThrow();
      expect([
        owner.selection(first),
        owner.selection(second),
        owner.union(),
      ]).toEqual(before);
      reject = false;
      owner.select(camera, source, 1, defaultQuality, 0, inputs);
      expect(owner.union()).not.toEqual(before[2]);
      expect(() =>
        owner.select(camera, source, 1, defaultQuality, 0, [
          inputs[0],
          inputs[0],
        ])
      ).toThrow();
      expect(owner.union().length).toBeGreaterThan(0);
      owner.remove(second);
      expect(owner.add()).toBeGreaterThan(second);
    } finally {
      owner.dispose();
      camera.dispose();
    }
    expect(
      Object.values(core.getRequestMemory()).every((value) => value === 0)
    ).toBe(true);
  }
);

it.each(['scalar', 'simd'] as const)(
  'returns %s immutable DEM bounds in one read and refuses a foreign camera heap',
  async (variant) => {
    const core = await createCore(variant),
      other = await createCore(variant);
    const camera = createCamera(
      core,
      { ...view, lng: 179.99, lat: 0, z: 1000000, pitch: 0 },
      800,
      600,
      45
    );
    const foreign = createCamera(other, view, 800, 600, 45);
    const terrain = createTerrain(core, 'sphere');
    const owner = createRequestSelection(core),
      id = owner.add();
    const bounds = { west: 179.9, east: 180.1, north: 1, south: 0.1 };
    const options = {
      tilingScheme: 'equirectangular' as const,
      tileSize: 256,
      minZoom: 4,
      maxZoom: 4,
      bounds,
    };
    const input = [{ id, visible: true, mode: 2 as const, heightMeters: 0 }];
    terrain.set({
      sourceId: 'crossing',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: 0,
      maximumMeters: 10000,
      retainPrevious: false,
      grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
    });
    try {
      owner.select(camera, options, 1, defaultQuality, terrain.native(), input);
      const result = owner.terrain(id);
      expect(result.limited).toBe(false);
      expect(result.tiles.map((tile) => tile.x).sort((a, b) => a - b)).toEqual([
        0, 31,
      ]);
      expect(Object.isFrozen(result) && Object.isFrozen(result.tiles)).toBe(
        true
      );
      for (const tile of result.tiles) {
        expect(Object.isFrozen(tile) && Object.isFrozen(tile.bounds)).toBe(
          true
        );
        expect(tile.bounds).toEqual({
          west: tile.x * 11.25 - 180,
          east: (tile.x + 1) * 11.25 - 180,
          north: 90 - tile.y * 11.25,
          south: 90 - (tile.y + 1) * 11.25,
        });
      }
      expect(() =>
        owner.select(foreign, options, 1, defaultQuality, 0, input)
      ).toThrow(/heap/i);
      expect(owner.terrain(id)).toEqual(result);
    } finally {
      owner.dispose();
      terrain.dispose();
      foreign.dispose();
      camera.dispose();
    }
    expect(
      Object.values(core.getRequestMemory()).every((value) => value === 0)
    ).toBe(true);
  }
);
