// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { createTerrain } from '../src/terrain.ts';
import { createTileMesh } from './mesh-fixture.ts';
import { createCoreFacade } from '../src/core.ts';
import { expect, it } from 'vitest';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createViewState } from '../src/view-state.ts';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import type { TerrainTileSet } from '../src/terrain-types.ts';

const bounds = { west: -180, north: 90, east: 0, south: -90 };
const geometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
};
const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
const input = (
  factory: HeightGridFactory,
  height: number | null
): TerrainTileSet => {
  const bytes = new TextEncoder().encode(
    `${height ?? 0},${height ?? 0}\n${height ?? 0},${height ?? 0}`
  );
  const decoder = factory.createTxt(2, 2, bytes.length);
  try {
    decoder.write(bytes);
    while (!decoder.step(100, 4)) {}
    const samples = decoder.take();
    try {
      const tiles = factory.createTiles(
        geometry,
        [
          {
            z: 0,
            x: 0,
            y: 0,
            bounds,
            samples: height === null ? null : samples,
          },
        ],
        null
      );
      while (!tiles.step(16)) {}
      return {
        sourceId: 'tiles',
        revision: String(height),
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: true,
        bounds,
        tiles,
      };
    } finally {
      samples.release();
    }
  } finally {
    decoder.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'snapshots %s scene corrections before tile preparation grows the heap and publishes outside the borrow',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      original = scope.core;
    let grow = false;
    const core = Object.assign(createCoreFacade(original, undefined), {
      api: {
        ...original.api,
        gm_terrain_prepared_create: (
          tiles: number,
          emptyBounds: number
        ): number => {
          if (grow) {
            grow = false;
            original.memory.grow(1);
          }
          return original.api.gm_terrain_prepared_create(tiles, emptyBounds);
        },
      },
    });
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const scratch = core.allocate(20);
    try {
      const terrain = input(factory, 42);
      core.floats(scratch, 4).fill(50);
      new Uint8Array(core.memory.buffer, scratch + 16, 4).fill(1);
      const correction = {
        ...geometry,
        halo: 0 as const,
        bounds,
        unit: 'meters' as const,
        values: core.floats(scratch, 4),
        validity: new Uint8Array(core.memory.buffer, scratch + 16, 4),
      };
      const source = engine.addSource({ id: 'points', type: 'points' });
      source.add([
        {
          id: 'p',
          lng: -90,
          lat: 0,
          z: 10,
          placement: {
            mode: 'absolute',
            reference: 'input',
            correctionId: 'offset',
          },
        },
      ]);
      const seen: unknown[] = [];
      const unsubscribe = engine.observeTerrain().subscribe(() => {
        if (engine.observeTerrain().getSnapshot().disposed) return;
        expect(terrain.tiles.info().status).toBe(1);
        terrain.tiles.release();
        seen.push([
          engine.getTerrainState().maximumMeters,
          engine.getPointView(source).getPointHeight('p')?.position?.z,
        ]);
      });
      grow = true;
      engine.setHeightScene({
        verticalReference: 'sphere',
        terrain,
        corrections: [
          {
            id: 'offset',
            revision: '1',
            fromReference: 'input',
            toReference: 'sphere',
            mode: 'grid',
            grid: correction,
          },
        ],
      });
      unsubscribe();
      expect(grow).toBe(false);
      expect(correction.values.byteLength).toBe(0);
      expect(seen).toEqual([[42, 60]]);
      expect(engine.getTerrainState()).toMatchObject({
        gridCount: 1,
        previousGridCount: 0,
        maximumMeters: 42,
      });
    } finally {
      engine.dispose();
      core.api.free(scratch);
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'starts a fresh %s height scene and transfers its tile identities to later array inputs',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    try {
      const first = input(factory, 42),
        missing = input(factory, null);
      engine.setTerrain(first);
      engine.setTerrain(missing);
      expect(engine.getTerrainState()).toMatchObject({
        maximumMeters: 42,
        previousGridCount: 1,
      });
      engine.setHeightScene({
        verticalReference: 'sphere',
        terrain: missing,
        corrections: [],
      });
      expect(engine.getTerrainState()).toMatchObject({
        maximumMeters: null,
        previousGridCount: 0,
        gridCount: 1,
        active: true,
      });
      const next = input(factory, 70);
      engine.setHeightScene({
        verticalReference: 'sphere',
        terrain: next,
        corrections: [],
      });
      engine.setTerrain({
        sourceId: 'tiles',
        revision: 'array',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: true,
        grids: [{ id: '0/0/0', level: 0, parentId: null, bounds, grid: null }],
      });
      factory.release();
      expect(engine.getTerrainState()).toMatchObject({
        maximumMeters: 70,
        previousGridCount: 1,
        dataRevision: 'array',
        revision: 5,
      });
    } finally {
      engine.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reclaims %s tile candidates if the engine closes during preparation or its acceptance notification',
  async (wasm) => {
    for (const phase of ['prepare', 'notify']) {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined),
        original = scope.core;
      let close = (): void => {};
      const core = Object.assign(createCoreFacade(original, undefined), {
        api: {
          ...original.api,
          gm_terrain_prepared_create: (
            tiles: number,
            emptyBounds: number
          ): number => {
            const result = original.api.gm_terrain_prepared_create(
              tiles,
              emptyBounds
            );
            if (phase === 'prepare') close();
            return result;
          },
        },
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'sphere'
      );
      close = engine.dispose;
      try {
        const terrain = input(factory, 42);
        let accepted = 0;
        engine.observeTerrain().subscribe(() => {
          if (engine.observeTerrain().getSnapshot().disposed) return;
          accepted++;
          expect(terrain.tiles.info().status).toBe(1);
          terrain.tiles.release();
          engine.dispose();
        });
        const apply = () =>
          engine.setHeightScene({
            verticalReference: 'sphere',
            terrain,
            corrections: [],
          });
        if (phase === 'prepare') expect(apply).toThrow(/disposed/);
        else apply();
        expect(accepted).toBe(phase === 'notify' ? 1 : 0);
        expect(engine.isDisposed()).toBe(true);
      } finally {
        engine.dispose();
        scope.dispose();
        factory.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps the %s scene and releases tile candidates after camera or correction rejection',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const view = createViewState(
      core,
      engine.clock,
      { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 },
      { minAltitude: 100, maxAltitude: 10000 },
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      engine.setTerrain(input(factory, 42));
      const next = input(factory, 70),
        previous = engine.getTerrainState();
      const memory = core.getElevationMemory(),
        grids = core.getHeightGridMemory();
      expect(() =>
        engine.setTerrain({ ...next, maximumMeters: 10000 })
      ).toThrow(/camera/i);
      expect(() =>
        engine.setHeightScene({
          verticalReference: 'sphere',
          terrain: { ...next, maximumMeters: 10000 },
          corrections: [],
        })
      ).toThrow(/camera/i);
      const source = engine.addSource({ id: 'points', type: 'points' });
      source.add([
        {
          id: 'p',
          lng: -90,
          lat: 0,
          z: 10,
          placement: { mode: 'absolute', reference: 'sphere' },
        },
      ]);
      const badCorrection = {
        id: 'offset',
        revision: '1',
        fromReference: 'input',
        toReference: 'sphere',
        mode: 'grid' as const,
        grid: {
          ...geometry,
          bounds,
          halo: 0 as const,
          unit: 'meters' as const,
          values: new Float32Array(4).fill(1),
          validity: new Uint8Array(4).fill(2),
        },
      };
      expect(() =>
        engine.setHeightScene({
          verticalReference: 'sphere',
          terrain: next,
          corrections: [badCorrection],
        })
      ).toThrow();
      expect(engine.getTerrainState()).toBe(previous);
      expect(next.tiles.info().status).toBe(1);
      // Peak counters may grow while rejected independent candidates exist.
      expect(core.getElevationMemory().currentBytes).toBe(memory.currentBytes);
      expect(core.getElevationMemory().sampleReferences).toBe(
        memory.sampleReferences
      );
      expect(core.getHeightGridMemory()).toEqual(grids);
      engine.setTerrain(next);
      expect(engine.getTerrainState().maximumMeters).toBe(70);
    } finally {
      engine.dispose();
      view.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'joins %s cell-centred tiles across the dateline with matching heights and normals in either arrival order',
  async (wasm) => {
    using factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined);
    const { core } = scope;
    const ground = createTerrain(core, 'sphere');
    try {
      const samples = (value: number) => {
        const bytes = new TextEncoder().encode(
          `${value},${value}\n${value},${value}`
        );
        using decoder = factory.createTxt(2, 2, bytes.length);
        decoder.write(bytes);
        while (!decoder.step(64, 4)) {}
        return decoder.take();
      };
      using west = samples(20),
        east = samples(60);
      const entries = [
        { z: 0, x: 0, y: 0, bounds, samples: west },
        {
          z: 0,
          x: 1,
          y: 0,
          bounds: { ...bounds, west: 0, east: 180 },
          samples: east,
        },
      ];
      const layout = { ...geometry, sampleLocation: 'cell-centers' } as const;
      for (const [first, second] of [entries, [...entries].reverse()]) {
        using partial = factory.createTiles(
          layout,
          [first, { ...second, samples: null }],
          null
        );
        while (!partial.step(16)) {}
        using tiles = factory.createTiles(layout, [first, second], partial);
        while (!tiles.step(16)) {}
        ground.set({
          sourceId: 'dateline',
          revision: String(first.x),
          verticalReference: 'sphere',
          minimumMeters: 0,
          maximumMeters: 100,
          retainPrevious: false,
          bounds: { ...bounds, east: 180 },
          tiles,
        });
        expect(
          ground.sample(new Float64Array([-180, 180, 0, 0])).heights
        ).toEqual(new Float64Array([40, 40]));
        const mesh = (x: number) =>
          createTileMesh(
            { z: 4, x, y: 8 },
            6,
            undefined,
            'equirectangular',
            core,
            0,
            ground.native()
          );
        const left = mesh(0),
          right = mesh(31);
        try {
          const count = left.vertices.length / RASTER_PLANES;
          for (let row = 0; row <= 4; row++)
            for (let axis = 0; axis < 3; axis++) {
              const index = (5 + axis) * count + row * 5;
              expect(left.vertices[index]).toBe(right.vertices[index + 4]);
            }
        } finally {
          left.dispose();
          right.dispose();
        }
      }
    } finally {
      ground.dispose();
      scope.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
