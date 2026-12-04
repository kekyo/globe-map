// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridFactory,
  HeightGridTiles,
} from '../src/height-grid-factory-types.ts';
import { createTerrain, prepareTerrainInput } from '../src/terrain.ts';
import { createMeter } from '../src/measurement.ts';
import type {
  HeightGrid,
  TerrainGridSet,
  TerrainTileSet,
} from '../src/terrain-types.ts';

const bounds = { west: 0, north: 90, east: 90, south: 0 };
const geometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
};
const complete = (
  factory: HeightGridFactory,
  value: number | null
): HeightGridTiles => {
  const bytes = new TextEncoder().encode(
      `${value},${value}\n${value},${value}`
    ),
    decoder = value === null ? null : factory.createTxt(2, 2, bytes.length);
  let raw;
  try {
    if (decoder) {
      decoder.write(bytes);
      while (!decoder.step(65536, 16384)) {}
      raw = decoder.take();
    }
    const result = factory.createTiles(
      geometry,
      [{ z: 1, x: 2, y: 0, bounds, samples: raw ?? null }],
      null
    );
    try {
      while (!result.step(16)) {}
      return result;
    } catch (error) {
      result.release();
      throw error;
    }
  } finally {
    raw?.release();
    decoder?.release();
  }
};
const opaque = (tiles: HeightGridTiles, revision: string): TerrainTileSet => ({
  sourceId: 'tiles',
  revision,
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 100,
  retainPrevious: true,
  tiles,
  bounds,
});
const legacy = (value: number): HeightGrid => ({
  sourceId: 'tiles',
  id: '1/2/0',
  revision: 'array',
  verticalReference: 'sphere',
  unit: 'meters',
  ...geometry,
  halo: 0,
  bounds,
  values: new Float32Array(4).fill(value),
  validity: new Uint8Array(4).fill(1),
});
const array = (value: number | null): TerrainGridSet => ({
  sourceId: 'tiles',
  revision: 'array',
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 100,
  retainPrevious: true,
  grids: [
    {
      id: '1/2/0',
      parentId: null,
      level: 1,
      bounds,
      grid: value === null ? null : legacy(value),
    },
  ],
});

it.each(['scalar', 'simd'] as const)(
  'admits %s completed Tiles directly without public row or sample readback',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      meter = createMeter(() => 0),
      scope = attachHeightGridFactory(factory, undefined, meter),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = createTerrain(core, 'sphere'),
      tiles = complete(factory, 42);
    const entries = vi.spyOn(tiles, 'entries').mockImplementation(() => {
        throw new Error('Public row readback is not needed.');
      }),
      getGrid = vi.spyOn(tiles, 'getGrid').mockImplementation(() => {
        throw new Error('Public per-row cloning is not needed.');
      }),
      info = vi.spyOn(tiles, 'info').mockImplementation(() => {
        throw new Error('Public metadata is not authoritative.');
      }),
      values = vi
        .spyOn(core.api, 'gm_elevation_samples_values')
        .mockImplementation(() => {
          throw new Error('Sample readback is not needed.');
        }),
      mask = vi
        .spyOn(core.api, 'gm_elevation_samples_mask')
        .mockImplementation(() => {
          throw new Error('Mask readback is not needed.');
        });
    meter.enabled = true;
    try {
      const input = { ...opaque(tiles, 'one'), retainPrevious: false };
      const result = meter.measureInput(() => terrain.set(input));
      expect(result.measurement!.work).toMatchObject({
        terrainPreparedInputBytes: 32,
        terrainPreparedResultBytes: 8,
      });
      for (const key of [
        'gridCopiedBytes',
        'gridValidatedSamples',
        'gridWasmInputBytes',
        'gridCollectionInputBytes',
      ])
        expect(result.measurement!.work[key] ?? 0).toBe(0);
      expect(
        result.measurement!.operations.gm_terrain_prepared_create.calls
      ).toBe(1);
      expect(
        result.measurement!.operations.gm_terrain_prepared_apply.calls
      ).toBe(1);
      expect(
        result.measurement!.operations.gm_elevation_tiles_tile_info?.calls ?? 0
      ).toBe(0);
      expect(
        result.measurement!.operations.gm_elevation_tiles_clone_grid?.calls ?? 0
      ).toBe(0);
      const observedState = terrain.state.getSnapshot(),
        observedSample = terrain.sample(new Float64Array([45, 45]));
      meter.enabled = false;
      expect(
        meter.measureInput(() => terrain.set(input)).measurement
      ).toBeUndefined();
      expect(terrain.state.getSnapshot()).toEqual({
        ...observedState,
        revision: observedState.revision + 1,
      });
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual(
        observedSample
      );
      tiles.release();
      factory.release();
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([1]),
      });
      expect(terrain.state.getSnapshot()).toMatchObject({
        sourceId: 'tiles',
        dataRevision: 'one',
        gridId: null,
        gridCount: 1,
        validSamples: 4,
      });
      expect(entries).not.toHaveBeenCalled();
      expect(getGrid).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(mask).not.toHaveBeenCalled();
    } finally {
      entries.mockRestore();
      getGrid.mockRestore();
      info.mockRestore();
      values.mockRestore();
      mask.mockRestore();
      tiles.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

for (const wasm of ['scalar', 'simd'] as const)
  it.each(['array-to-tiles', 'tiles-to-array'] as const)(
    `retains ${wasm} accepted XYZ values across %s replacement`,
    async (direction) => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined),
        terrain = createTerrain(scope.core, 'sphere'),
        tiles = complete(factory, direction === 'array-to-tiles' ? null : 70);
      try {
        if (direction === 'array-to-tiles') {
          terrain.set(array(42));
          terrain.set(opaque(tiles, 'missing'));
        } else {
          terrain.set(opaque(tiles, 'valid'));
          terrain.set(array(null));
        }
        tiles.release();
        expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
          heights: new Float64Array([direction === 'array-to-tiles' ? 42 : 70]),
          statuses: new Uint8Array([4]),
        });
        expect(terrain.state.getSnapshot()).toMatchObject({
          gridCount: 1,
          previousGridCount: 1,
        });
      } finally {
        tiles.release();
        terrain.dispose();
        scope.dispose();
        factory.release();
        expect(scope.core.getElevationMemory().currentBytes).toBe(0);
        expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
      }
    }
  );

it.each(['scalar', 'simd'] as const)(
  'snapshots %s fixed tile metadata once and validates coverage without clipping nonempty Tiles',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      terrain = createTerrain(scope.core, 'sphere'),
      tiles = complete(factory, 42);
    try {
      const original = opaque(tiles, 'fixed'),
        counts: Record<string, number> = {};
      const fixedBounds = Object.fromEntries(
        Object.entries(bounds).map(([key, value]) => [key, value])
      );
      for (const [key, value] of Object.entries(bounds))
        Object.defineProperty(fixedBounds, key, {
          enumerable: true,
          get: () => {
            counts[`bounds.${key}`] = (counts[`bounds.${key}`] ?? 0) + 1;
            return value;
          },
        });
      const supplied = Object.fromEntries(
        Object.entries(original).map(([key, value]) => [key, value])
      );
      for (const [key, value] of Object.entries(original))
        Object.defineProperty(supplied, key, {
          enumerable: true,
          get: () => {
            counts[key] = (counts[key] ?? 0) + 1;
            return key === 'bounds' ? fixedBounds : value;
          },
        });
      const prepared = prepareTerrainInput(
        scope.core,
        supplied as unknown as TerrainTileSet,
        'sphere',
        () => {
          (original as { revision: string }).revision = 'mutated';
          return 'related snapshot';
        }
      );
      try {
        expect(prepared.related).toBe('related snapshot');
        terrain.setPrepared(prepared.terrain);
      } finally {
        prepared.terrain.dispose();
      }
      expect(terrain.state.getSnapshot().dataRevision).toBe('fixed');
      expect(Object.values(counts).every((count) => count === 1)).toBe(true);
      expect(Object.keys(counts)).toHaveLength(12);
      const previous = terrain.state.getSnapshot(),
        memory = scope.core.getElevationMemory().currentBytes;
      for (const changes of [
        { sourceId: '' },
        { revision: ' padded ' },
        { verticalReference: 'other' },
        { minimumMeters: NaN },
        { maximumMeters: Infinity },
        { minimumMeters: 101 },
        { minimumMeters: -6378137 },
        { retainPrevious: 1 },
        { grids: [] },
        { bounds: { ...bounds, east: bounds.west } },
        { bounds: { ...bounds, north: 91 } },
      ]) {
        expect(() =>
          terrain.set({
            ...opaque(tiles, 'bad'),
            ...changes,
          } as unknown as TerrainTileSet)
        ).toThrow();
        expect(terrain.state.getSnapshot()).toBe(previous);
        expect(scope.core.getElevationMemory().currentBytes).toBe(memory);
      }
      terrain.set({
        ...opaque(tiles, 'not clipped'),
        bounds: { west: -90, north: 0, east: -45, south: -45 },
      });
      expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
    } finally {
      tiles.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'distinguishes %s canonical XYZ from arbitrary IDs and changes history only on acceptance',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      terrain = createTerrain(scope.core, 'sphere'),
      missing = complete(factory, null);
    try {
      for (const id of [
        '1/2/0',
        '01/2/0',
        '1/02/0',
        '1/2/00',
        '+1/2/0',
        '1.0/2/0',
        '1e0/2/0',
        '1/2/-0',
        '23/0/0',
        'arbitrary',
      ]) {
        terrain.set(null);
        const named: TerrainGridSet = {
          ...array(42),
          grids: [{ ...array(42).grids[0], id, grid: { ...legacy(42), id } }],
        };
        terrain.set(named);
        terrain.set({
          ...named,
          grids: named.grids.map((row) => ({ ...row, grid: null })),
        });
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
        terrain.set(opaque(missing, 'new'));
        expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
          heights: new Float64Array([id === '1/2/0' ? 42 : 0]),
          statuses: new Uint8Array([id === '1/2/0' ? 4 : 2]),
        });
      }
      terrain.set(array(42));
      const empty = factory.createTiles(geometry, [], null);
      while (!empty.step(1)) {}
      const pending = prepareTerrainInput(
        scope.core,
        opaque(empty, 'pending removal'),
        'sphere',
        () => undefined
      ).terrain;
      try {
        terrain.set(opaque(missing, 'still selected'));
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
        terrain.setPrepared(pending);
        terrain.set(opaque(missing, 're-added'));
        expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(2);
      } finally {
        pending.dispose();
        empty.release();
      }
      terrain.set(array(42));
      terrain.set({ ...opaque(missing, 'other source'), sourceId: 'other' });
      expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(2);
    } finally {
      missing.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s empty Tiles coverage distinct from zero rows and clear',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      terrain = createTerrain(scope.core, 'sphere'),
      empty = factory.createTiles(geometry, [], null);
    while (!empty.step(1)) {}
    try {
      const coverage: TerrainGridSet = {
        ...array(42),
        grids: [
          {
            ...array(42).grids[0],
            id: 'coverage',
            level: 0,
            grid: { ...legacy(42), id: 'coverage' },
          },
        ],
      };
      terrain.set(coverage);
      terrain.set(opaque(empty, 'empty'));
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([4]),
      });
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: true,
        gridCount: 1,
        previousGridCount: 1,
      });
      terrain.set({ ...array(null), grids: [] });
      expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(3);
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: true,
        gridCount: 0,
      });
      terrain.set(opaque(empty, 'empty again'));
      expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(2);
      terrain.set(null);
      expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(0);
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: false,
        gridCount: 0,
      });
    } finally {
      empty.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s prepared Tiles independent of input leases and root/map scope closure',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      a = attachHeightGridFactory(root, undefined, undefined),
      b = attachHeightGridFactory(root, undefined, undefined),
      terrain = createTerrain(b.core, 'sphere'),
      rootTiles = complete(root, 42),
      mapTiles = complete(a.factory, 70);
    const first = prepareTerrainInput(
      b.core,
      opaque(rootTiles, 'root'),
      'sphere',
      () => undefined
    ).terrain;
    try {
      root.release();
      expect(() =>
        terrain.set(opaque(rootTiles, 'closed root input'))
      ).toThrow();
      terrain.setPrepared(first);
      expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
      expect(() => terrain.setPrepared(first)).toThrow();
      terrain.set(opaque(mapTiles, 'map after root close'));
      expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(70);
      expect(() => a.factory.createTiles(geometry, [], null)).toThrow();
      const prepared = prepareTerrainInput(
        b.core,
        opaque(mapTiles, 'detached'),
        'sphere',
        () => undefined
      ).terrain;
      try {
        a.dispose();
        expect(() =>
          terrain.set(opaque(mapTiles, 'closed map input'))
        ).toThrow();
        terrain.setPrepared(prepared);
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(70);
      } finally {
        prepared.dispose();
      }
    } finally {
      first.dispose();
      terrain.dispose();
      a.dispose();
      b.dispose();
      root.release();
    }
    expect(b.core.getElevationMemory().currentBytes).toBe(0);
    expect(b.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s fake, foreign, pending, failed, busy and disposed Tiles without disturbing accepted terrain',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(
        factory,
        undefined,
        createMeter(() => 0)
      ),
      terrain = createTerrain(scope.core, 'sphere'),
      tiles = complete(scope.factory, 42),
      other = complete(foreign, 42),
      closed = complete(factory, 42),
      pending = factory.createTiles(
        geometry,
        [{ z: 1, x: 2, y: 0, bounds, samples: null }],
        null
      );
    closed.release();
    try {
      terrain.set(array(7));
      const accepted = terrain.state.getSnapshot(),
        memory = scope.core.getElevationMemory().currentBytes;
      for (const invalid of [
        { ...tiles },
        Object.create(tiles),
        other,
        closed,
        pending,
      ]) {
        expect(() => terrain.set(opaque(invalid, 'invalid'))).toThrow();
        expect(terrain.state.getSnapshot()).toBe(accepted);
        expect(scope.core.getElevationMemory().currentBytes).toBe(memory);
      }
      const bytes = new TextEncoder().encode('42,42\n42,42'),
        decoder = factory.createTxt(2, 2, bytes.length);
      decoder.write(bytes);
      while (!decoder.step(32, 4)) {}
      const samples = decoder.take();
      decoder.release();
      const failed = factory.createTiles(
        geometry,
        [
          {
            z: 1,
            x: 2,
            y: 0,
            bounds: { west: 0, north: 1, east: Number.MIN_VALUE, south: 0 },
            samples,
          },
        ],
        null
      );
      samples.release();
      try {
        expect(() => failed.step(4)).toThrow();
        expect(() => terrain.set(opaque(failed, 'failed'))).toThrow();
        expect(terrain.state.getSnapshot()).toBe(accepted);
      } finally {
        failed.release();
      }
      const original = scope.core.api.gm_elevation_tiles_info;
      let hits = 0;
      const inspect = vi
        .spyOn(scope.core.api, 'gm_elevation_tiles_info')
        .mockImplementation((pointer) => {
          if (!hits++)
            expect(() => terrain.set(opaque(tiles, 'busy'))).toThrow(/busy/);
          return original(pointer);
        });
      try {
        expect(tiles.info().status).toBe(1);
      } finally {
        inspect.mockRestore();
      }
      expect(hits).toBeGreaterThan(0);
      expect(terrain.state.getSnapshot()).toBe(accepted);
      terrain.set(opaque(tiles, 'retry'));
      expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
    } finally {
      tiles.release();
      other.release();
      pending.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
      foreign.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

for (const wasm of ['scalar', 'simd'] as const)
  it.each(['before-native', 'native-return', 'scratch-free'] as const)(
    `releases ${wasm} unpublished candidates when the Tiles lease closes at %s`,
    async (phase) => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined),
        core = { ...scope.core, api: { ...scope.core.api } },
        terrain = createTerrain(core, 'sphere'),
        tiles = complete(factory, 42);
      terrain.set(array(7));
      const accepted = terrain.state.getSnapshot(),
        created = core.api.gm_terrain_prepared_create,
        release = core.api.free;
      let allocated = false,
        interrupted = false;
      const create = vi
        .spyOn(core.api, 'gm_terrain_prepared_create')
        .mockImplementation((...args) => {
          const pointer = created(...args);
          allocated = !!pointer;
          if (phase === 'native-return') {
            interrupted = true;
            tiles.release();
          }
          return pointer;
        });
      const free = vi.spyOn(core.api, 'free').mockImplementation((pointer) => {
        release(pointer);
        if (phase === 'scratch-free' && allocated && !interrupted) {
          interrupted = true;
          tiles.release();
        }
      });
      try {
        expect(() =>
          prepareTerrainInput(core, opaque(tiles, 'closed'), 'sphere', () => {
            if (phase === 'before-native') {
              interrupted = true;
              tiles.release();
            }
          })
        ).toThrow();
        expect(interrupted).toBe(true);
        expect(terrain.state.getSnapshot()).toBe(accepted);
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(7);
        expect(core.getElevationMemory().currentBytes).toBe(0);
        expect(core.getHeightGridMemory().descriptors).toBe(1);
      } finally {
        create.mockRestore();
        free.mockRestore();
        tiles.release();
        terrain.dispose();
        scope.dispose();
        factory.release();
      }
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  );

for (const wasm of ['scalar', 'simd'] as const)
  it.each([
    { after: false, action: 'throw' },
    { after: true, action: 'throw' },
    { after: false, action: 'dispose' },
    { after: true, action: 'dispose' },
  ] as const)(
    `reclaims ${wasm} prepared native ownership when registration $action runs after insertion $after`,
    async ({ after, action }) => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined),
        terrain = createTerrain(scope.core, 'sphere'),
        tiles = complete(factory, 42);
      terrain.set(array(7));
      const before = terrain.state.getSnapshot(),
        memory = scope.core.getElevationMemory().currentBytes,
        grids = scope.core.getHeightGridMemory(),
        insert = WeakMap.prototype.set,
        failure = new Error('Prepared registration refused.');
      let hit = false,
        thrown: unknown;
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        if (
          value?.memory === scope.core.memory &&
          value?.status === 'pending' &&
          key &&
          typeof key === 'object' &&
          'dispose' in key &&
          typeof key.dispose === 'function' &&
          'maximumMeters' in key
        ) {
          hit = true;
          if (after) insert.call(this, key, value);
          if (action === 'throw') throw failure;
          key.dispose();
          if (!after) insert.call(this, key, value);
          return this;
        }
        return insert.call(this, key, value);
      };
      try {
        terrain.set(opaque(tiles, 'refused'));
      } catch (error) {
        thrown = error;
      } finally {
        WeakMap.prototype.set = insert;
      }
      try {
        expect(hit).toBe(true);
        expect(thrown).toBeInstanceOf(Error);
        if (action === 'throw') expect(thrown).toBe(failure);
        expect(terrain.state.getSnapshot()).toBe(before);
        expect(scope.core.getElevationMemory().currentBytes).toBe(memory);
        expect(scope.core.getHeightGridMemory()).toEqual(grids);
        terrain.set(opaque(tiles, 'retry'));
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
      } finally {
        tiles.release();
        terrain.dispose();
        scope.dispose();
        factory.release();
      }
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
    }
  );

it.each(['scalar', 'simd'] as const)(
  'preserves %s candidate cleanup and identity counters on native refusal, then permits heap growth and retry',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = createTerrain(core, 'sphere'),
      tiles = complete(factory, 42);
    terrain.set(array(7));
    const before = terrain.state.getSnapshot(),
      memory = core.getElevationMemory().currentBytes,
      grids = core.getHeightGridMemory();
    try {
      for (const method of [
        'gm_terrain_prepared_create',
        'gm_terrain_prepared_apply',
      ] as const) {
        const refused = vi.spyOn(core.api, method).mockReturnValueOnce(0);
        try {
          expect(() =>
            terrain.set({ ...opaque(tiles, 'refused'), sourceId: 'other' })
          ).toThrow();
        } finally {
          refused.mockRestore();
        }
        expect(terrain.state.getSnapshot()).toBe(before);
        expect(core.getElevationMemory().currentBytes).toBe(memory);
        expect(core.getHeightGridMemory()).toEqual(grids);
      }
      const create = core.api.gm_terrain_prepared_create,
        apply = core.api.gm_terrain_prepared_apply;
      const growCreate = vi
        .spyOn(core.api, 'gm_terrain_prepared_create')
        .mockImplementation((...args) => {
          const result = create(...args);
          core.memory.grow(1);
          return result;
        });
      const growApply = vi
        .spyOn(core.api, 'gm_terrain_prepared_apply')
        .mockImplementation((...args) => {
          const result = apply(...args);
          core.memory.grow(1);
          return result;
        });
      try {
        terrain.set({ ...opaque(tiles, 'accepted'), sourceId: 'other' });
      } finally {
        growCreate.mockRestore();
        growApply.mockRestore();
      }
      expect(core.api.gm_terrain_entry_key(terrain.native(), 1, 1, 2, 0)).toBe(
        2
      );
      expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
    } finally {
      tiles.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'admits all 64 %s native rows without exposing their XYZ list',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      terrain = createTerrain(scope.core, 'sphere'),
      rows = Array.from({ length: 64 }, (_, x) => ({
        z: 6,
        x,
        y: 0,
        bounds: {
          west: (x / 128) * 360 - 180,
          north: 90,
          east: ((x + 1) / 128) * 360 - 180,
          south: 90 - 180 / 64,
        },
        samples: null,
      })),
      tiles = factory.createTiles(geometry, rows, null);
    while (!tiles.step(1)) {}
    const entries = vi.spyOn(tiles, 'entries').mockImplementation(() => {
      throw new Error('No row readback.');
    });
    try {
      terrain.set(opaque(tiles, '64 rows'));
      tiles.release();
      expect(terrain.state.getSnapshot()).toMatchObject({
        active: true,
        gridCount: 64,
        validSamples: 0,
      });
      expect(
        scope.core.api.gm_terrain_entry_key(terrain.native(), 1, 6, 63, 0)
      ).toBe(64);
      expect(
        terrain.sample(new Float64Array([-1.40625, 88.59375])).statuses[0]
      ).toBe(2);
      expect(entries).not.toHaveBeenCalled();
    } finally {
      entries.mockRestore();
      tiles.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s strict retained bounds for one ULP and signed zero without consuming identities on rejection',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      terrain = createTerrain(scope.core, 'sphere');
    try {
      for (const changed of [
        { ...bounds, east: 90 + 2 ** -46 },
        { ...bounds, west: -0 },
      ]) {
        terrain.set(null);
        terrain.set(array(42));
        const tiles = factory.createTiles(
          geometry,
          [{ z: 1, x: 2, y: 0, bounds: changed, samples: null }],
          null
        );
        while (!tiles.step(1)) {}
        const accepted = terrain.state.getSnapshot(),
          memory = scope.core.getElevationMemory().currentBytes;
        try {
          expect(() =>
            terrain.set(opaque(tiles, 'different bounds'))
          ).toThrow();
          expect(terrain.state.getSnapshot()).toBe(accepted);
          expect(scope.core.getElevationMemory().currentBytes).toBe(memory);
          expect(
            scope.core.api.gm_terrain_entry_key(terrain.native(), 1, 1, 2, 0)
          ).toBe(1);
          expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(
            42
          );
          terrain.set({
            ...opaque(tiles, 'no retention'),
            retainPrevious: false,
          });
          expect(
            scope.core.api.gm_terrain_entry_key(terrain.native(), 1, 1, 2, 0)
          ).toBe(1);
          expect(terrain.sample(new Float64Array([45, 45])).statuses[0]).toBe(
            2
          );
        } finally {
          tiles.release();
        }
      }
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

for (const wasm of ['scalar', 'simd'] as const)
  it.each([false, true])(
    `keeps ${wasm} the accepted identity map after public array registration throws, after insertion %s`,
    async (after) => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined),
        terrain = createTerrain(scope.core, 'sphere'),
        tiles = complete(factory, 42);
      terrain.set(opaque(tiles, 'native'));
      const accepted = terrain.state.getSnapshot(),
        memory = scope.core.getElevationMemory().currentBytes,
        insert = Map.prototype.set,
        failure = new Error('Identity registration refused.');
      let hit = false,
        thrown: unknown;
      const next: TerrainGridSet = {
        ...array(null),
        grids: [
          {
            ...array(null).grids[0],
            id: '1/3/0',
            bounds: { west: 90, north: 90, east: 180, south: 0 },
          },
        ],
      };
      Map.prototype.set = function (this: Map<unknown, unknown>, key, value) {
        if (key === '1/3/0' && typeof value === 'number') {
          hit = true;
          if (after) insert.call(this, key, value);
          throw failure;
        }
        return insert.call(this, key, value);
      };
      try {
        terrain.set(next);
      } catch (error) {
        thrown = error;
      } finally {
        Map.prototype.set = insert;
      }
      try {
        expect(hit).toBe(true);
        expect(thrown).toBe(failure);
        expect(terrain.state.getSnapshot()).toBe(accepted);
        expect(scope.core.getElevationMemory().currentBytes).toBe(memory);
        expect(terrain.sample(new Float64Array([45, 45])).heights[0]).toBe(42);
        terrain.set(next);
        expect(
          scope.core.api.gm_terrain_entry_key(terrain.native(), 1, 1, 3, 0)
        ).toBe(2);
        expect(
          scope.core.api.gm_terrain_entry_key(terrain.native(), 1, 1, 2, 0)
        ).toBe(0);
      } finally {
        tiles.release();
        terrain.dispose();
        scope.dispose();
        factory.release();
      }
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
    }
  );
