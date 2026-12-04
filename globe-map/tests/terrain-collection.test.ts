// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import { createCamera } from '../src/camera.ts';
import { selectTiles } from './selection-fixture.ts';
import { defaultQuality } from '../src/quality.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';

const bounds = { west: 0, north: 2, east: 2, south: 0 };
const height = (id: string, value: number): HeightGrid => ({
  sourceId: 'demo',
  id,
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds,
  values: new Float32Array(4).fill(value),
  validity: new Uint8Array(4).fill(1),
});
const collection = (
  child: HeightGrid | null,
  retainPrevious = true
): TerrainGridSet => ({
  sourceId: 'demo',
  revision: '1',
  verticalReference: 'sphere',
  minimumMeters: -1000,
  maximumMeters: 1000,
  retainPrevious,
  grids: [
    {
      id: 'parent',
      parentId: null,
      level: 0,
      bounds,
      grid: height('parent', 10),
    },
    { id: 'child', parentId: 'parent', level: 1, bounds, grid: child },
  ],
});

it.each(['scalar', 'simd'] as const)(
  'retains %s stable tile history when a nearer fallback parent enters or leaves the selected hierarchy',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    const original = collection(height('child', 100));
    const root = original.grids[0],
      child = { ...original.grids[1], level: 2 };
    try {
      terrain.set({ ...original, grids: [root, child] });
      const middle = {
        id: 'middle',
        parentId: 'parent',
        level: 1,
        bounds,
        grid: height('middle', 30),
      };
      terrain.set({
        ...original,
        revision: '2',
        grids: [root, middle, { ...child, parentId: 'middle', grid: null }],
      });
      expect(terrain.sample(new Float64Array([1, 1]))).toEqual({
        heights: new Float64Array([100]),
        statuses: new Uint8Array([4]),
      });
      terrain.set({
        ...original,
        revision: '3',
        retainPrevious: false,
        grids: [root, middle, { ...child, parentId: 'middle', grid: null }],
      });
      expect(terrain.sample(new Float64Array([1, 1])).heights[0]).toBe(30);
      terrain.set({
        ...original,
        revision: '4',
        grids: [root, { ...child, grid: null }],
      });
      expect(terrain.sample(new Float64Array([1, 1]))).toEqual({
        heights: new Float64Array([10]),
        statuses: new Uint8Array([5]),
      });
      const accepted = terrain.state.getSnapshot();
      expect(() =>
        terrain.set({
          ...original,
          grids: [
            root,
            { ...child, grid: null, bounds: { ...bounds, east: 1 } },
          ],
        })
      ).toThrow();
      expect(terrain.state.getSnapshot()).toBe(accepted);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'resolves %s current, previous, parent and base separately in bounded grid transactions',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    const sample = () => terrain.sample(new Float64Array([1, 1]));
    try {
      terrain.set(collection(null));
      expect([...sample().heights]).toEqual([10]);
      expect([...sample().statuses]).toEqual([5]);
      terrain.set(collection(height('child', 100)));
      expect([...sample().heights]).toEqual([100]);
      expect([...sample().statuses]).toEqual([1]);
      terrain.set(collection(null));
      expect([...sample().heights]).toEqual([100]);
      expect([...sample().statuses]).toEqual([4]);
      const retained = terrain.state.getSnapshot();
      expect(retained).toMatchObject({
        gridCount: 2,
        previousGridCount: 2,
        minimumBoundMeters: -1000,
        maximumBoundMeters: 1000,
      });
      for (let i = 0; i < 12; i++)
        terrain.set({ ...collection(null), revision: String(i + 2) });
      expect(terrain.state.getSnapshot().allocatedBytes).toBe(
        retained.allocatedBytes
      );
      expect([...sample().heights]).toEqual([100]);
      terrain.set(collection(null, false));
      expect([...sample().statuses]).toEqual([5]);
      expect(terrain.state.getSnapshot().previousGridCount).toBe(0);
      const allMissing = collection(null, false);
      terrain.set({
        ...allMissing,
        grids: allMissing.grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect([...sample().heights]).toEqual([0]);
      expect([...sample().statuses]).toEqual([2]);
      expect([...terrain.sample(new Float64Array([10, 1])).statuses]).toEqual([
        3,
      ]);
      terrain.set(null);
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: false,
        allocatedBytes: 0,
        gridCount: 0,
        previousGridCount: 0,
      });
      expect([...sample().statuses]).toEqual([0]);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s collection replacement atomic on invalid hierarchy, bounds, datum or budget',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    try {
      terrain.set(collection(height('child', 100)));
      const before = terrain.state.getSnapshot();
      const good = collection(height('child', 200));
      const invalid = [
        { ...good, maximumMeters: 150 },
        { ...good, verticalReference: 'unknown' },
        { ...good, grids: [...good.grids, good.grids[1]] },
        {
          ...good,
          grids: good.grids.map((entry) => ({ ...entry, parentId: 'child' })),
        },
        {
          ...good,
          grids: [good.grids[0], { ...good.grids[1], parentId: 'absent' }],
        },
        {
          ...good,
          grids: [
            good.grids[0],
            {
              ...good.grids[1],
              grid: { ...height('child', 200), sourceId: 'other' },
            },
          ],
        },
        {
          ...good,
          grids: Array.from({ length: 257 }, (_, i) => ({
            ...good.grids[0],
            id: String(i),
            grid: null,
          })),
        },
      ];
      for (const value of invalid) {
        expect(() => terrain.set(value as TerrainGridSet)).toThrow();
        expect(terrain.state.getSnapshot()).toBe(before);
        expect([...terrain.sample(new Float64Array([1, 1])).heights]).toEqual([
          100,
        ]);
      }
      // Single-grid input still replaces all data without keeping prior measurements.
      const missing = height('single', NaN);
      missing.validity.fill(0);
      terrain.set(missing);
      expect([...terrain.sample(new Float64Array([1, 1])).statuses]).toEqual([
        2,
      ]);
      expect(terrain.state.getSnapshot()).toMatchObject({
        gridId: 'single',
        gridCount: 1,
        previousGridCount: 0,
      });
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'identifies %s previous parent fallback and never treats valid zero as missing',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    try {
      terrain.set(collection(null));
      const next = collection(null);
      terrain.set({
        ...next,
        grids: next.grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect([...terrain.sample(new Float64Array([1, 1])).statuses]).toEqual([
        6,
      ]);
      terrain.set(collection(height('child', 0)));
      expect([...terrain.sample(new Float64Array([1, 1])).heights]).toEqual([
        0,
      ]);
      expect([...terrain.sample(new Float64Array([1, 1])).statuses]).toEqual([
        1,
      ]);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s retained keys stable under reorder and validates dateline parent coverage',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    const childBounds = { west: -179, north: 1, east: -175, south: -1 };
    const parentBounds = { west: 170, north: 2, east: 190, south: -2 };
    const set: TerrainGridSet = {
      ...collection(null),
      grids: [
        {
          id: 'parent',
          parentId: null,
          level: 0,
          bounds: parentBounds,
          grid: { ...height('parent', 10), bounds: parentBounds },
        },
        {
          id: 'child',
          parentId: 'parent',
          level: 1,
          bounds: childBounds,
          grid: { ...height('child', 100), bounds: childBounds },
        },
      ],
    };
    try {
      terrain.set(set);
      const reordered = {
        ...set,
        grids: [...set.grids]
          .reverse()
          .map((entry) =>
            entry.id === 'child' ? { ...entry, grid: null } : entry
          ),
      };
      terrain.set(reordered);
      expect([...terrain.sample(new Float64Array([-177, 0])).heights]).toEqual([
        100,
      ]);
      expect([...terrain.sample(new Float64Array([-177, 0])).statuses]).toEqual(
        [4]
      );
      const before = terrain.state.getSnapshot();
      expect(() =>
        terrain.set({
          ...reordered,
          grids: reordered.grids.map((entry) =>
            entry.id === 'child'
              ? { ...entry, bounds: { ...childBounds, east: -160 } }
              : entry
          ),
        })
      ).toThrow();
      expect(terrain.state.getSnapshot()).toBe(before);
      terrain.set({ ...set, grids: [set.grids[0]] });
      terrain.set({
        ...set,
        grids: set.grids.map((entry) =>
          entry.id === 'child' ? { ...entry, grid: null } : entry
        ),
      });
      expect([...terrain.sample(new Float64Array([-177, 0])).statuses]).toEqual(
        [5]
      );
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'contains %s dateline children in a full-longitude parent without relaxing latitude bounds',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    const childBounds = {
      west: 179.926,
      north: 0.064,
      east: 180.054,
      south: -0.064,
    };
    try {
      for (const west of [-180, 0]) {
        const parentBounds = { west, north: 90, east: west + 360, south: -90 };
        const set: TerrainGridSet = {
          ...collection(null, false),
          grids: [
            {
              id: 'parent',
              parentId: null,
              level: 0,
              bounds: parentBounds,
              grid: { ...height('parent', 10), bounds: parentBounds },
            },
            {
              id: 'child',
              parentId: 'parent',
              level: 1,
              bounds: childBounds,
              grid: { ...height('child', 100), bounds: childBounds },
            },
          ],
        };
        terrain.set(set);
        expect([
          ...terrain.sample(new Float64Array([179.99, -179.99, 0, 0])).heights,
        ]).toEqual([100, 100]);
        const before = terrain.state.getSnapshot();
        const narrowBounds = { ...parentBounds, north: 0.01 };
        expect(() =>
          terrain.set({
            ...set,
            grids: [
              {
                ...set.grids[0],
                bounds: narrowBounds,
                grid: { ...height('parent', 10), bounds: narrowBounds },
              },
              set.grids[1],
            ],
          })
        ).toThrow();
        expect(terrain.state.getSnapshot()).toBe(before);
      }
    } finally {
      terrain.dispose();
    }
  }
);

it('copies borrowed grid arrays before an allocation can grow their heap', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere');
  const bytes = core.allocate(20),
    values = core.floats(bytes, 4),
    validity = new Uint8Array(core.memory.buffer, bytes + 16, 4);
  values.fill(77);
  validity.fill(1);
  const allocate = core.allocate;
  const allocation = vi
    .spyOn(core, 'allocate')
    .mockImplementationOnce((size) => {
      core.memory.grow(1);
      return allocate(size);
    });
  try {
    terrain.set(collection({ ...height('child', 77), values, validity }));
    expect([...terrain.sample(new Float64Array([1, 1])).heights]).toEqual([77]);
  } finally {
    allocation.mockRestore();
    core.api.free(bytes);
    terrain.dispose();
  }
});

it('rejects excessive collection storage before staging native candidates', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere');
  const values = new Float32Array(1024 * 1024),
    validity = new Uint8Array(values.length).fill(1);
  const input = collection(null);
  const grids = Array.from({ length: 14 }, (_, i) => ({
    id: String(i),
    parentId: null,
    level: 0,
    bounds,
    grid: {
      ...height(String(i), 0),
      width: 1024,
      height: 1024,
      values,
      validity,
    },
  }));
  const before = core.memory.buffer.byteLength;
  try {
    expect(() => terrain.set({ ...input, grids })).toThrow(/64 MiB/);
    expect(core.memory.buffer.byteLength).toBe(before);
    expect(terrain.state.getSnapshot().active).toBe(false);
  } finally {
    terrain.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'retains %s selected terrain detail from a previous grid until its entry is removed',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    const camera = createCamera(
      core,
      { lng: 1, lat: 1, z: 100000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = {
      tilingScheme: 'equirectangular' as const,
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 19,
    };
    const fine = {
      ...height('child', 100),
      width: 65,
      height: 65,
      values: Float32Array.from({ length: 65 * 65 }, (_, i) =>
        i % 2 ? 900 : 100
      ),
      validity: new Uint8Array(65 * 65).fill(1),
    };
    const select = () =>
      selectTiles(
        camera,
        source,
        1,
        new Set(),
        defaultQuality,
        0,
        terrain.native(),
        true
      );
    try {
      terrain.set(collection(fine));
      const current = select();
      terrain.set(collection(null));
      const previous = select();
      // Pending input may widen the conservative envelope. It must not make the
      // retained fine relief use a coarser grid just because current data is absent.
      expect(Math.max(...previous.gridZooms)).toBeGreaterThanOrEqual(
        Math.max(...current.gridZooms)
      );
      const parent = collection(null);
      terrain.set({ ...parent, grids: [parent.grids[0]] });
      expect(Math.max(...select().gridZooms)).toBeLessThan(
        Math.max(...current.gridZooms)
      );
    } finally {
      camera.dispose();
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'bounds %s fallback history to one partial revision and rejects incompatible retained guarantees',
  async (variant) => {
    const terrain = createTerrain(await createCore(variant), 'sphere');
    try {
      terrain.set(collection(height('child', 100)));
      const partial = height('child', 200);
      partial.values[0] = NaN;
      partial.validity[0] = 0;
      terrain.set(collection(partial));
      expect([...terrain.sample(new Float64Array([0, 2])).heights]).toEqual([
        100,
      ]);
      terrain.set(collection(null));
      const result = terrain.sample(new Float64Array([0, 2, 2, 0]));
      expect([...result.heights]).toEqual([10, 200]);
      expect([...result.statuses]).toEqual([5, 4]);
      const before = terrain.state.getSnapshot();
      expect(() =>
        terrain.set({ ...collection(height('child', 0)), maximumMeters: 150 })
      ).toThrow();
      expect(terrain.state.getSnapshot()).toBe(before);
      expect([...terrain.sample(new Float64Array([2, 0])).heights]).toEqual([
        200,
      ]);
    } finally {
      terrain.dispose();
    }
  }
);

it('clears retained collection metadata when the owner is disposed', async () => {
  const terrain = createTerrain(await createCore('scalar'), 'sphere');
  terrain.set(collection(height('child', 100)));
  terrain.set(collection(null));
  terrain.dispose();
  expect(terrain.state.getSnapshot()).toMatchObject({
    disposed: true,
    active: false,
    sourceId: null,
    gridId: null,
    dataRevision: null,
    minimumMeters: null,
    maximumMeters: null,
    validSamples: 0,
    gridCount: 0,
    previousGridCount: 0,
    allocatedBytes: 0,
  });
});
