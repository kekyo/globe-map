// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createViewState } from '../src/view-state.ts';
import { createCoreFacade, type CoordinateCore } from '../src/core.ts';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import type { HeightGrid, SharedHeightGrid } from '../src/terrain-types.ts';
import { createMeter } from '../src/measurement.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
const geometry = {
  width: 2,
  height: 2,
  halo: 0 as const,
  sampleLocation: 'nodes' as const,
  tilingScheme: 'equirectangular' as const,
  bounds: { west: -1, east: 1, north: 1, south: -1 },
};
const input = (
  factory: HeightGridFactory,
  height: number
): SharedHeightGrid => {
  const bytes = new TextEncoder().encode(
    `${height},${height}\n${height},${height}`
  );
  const job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(65536, 16384)) {}
    const raw = job.take();
    try {
      return {
        sourceId: 'shared',
        id: 'ground',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: factory.createGrid(raw, geometry),
      };
    } finally {
      raw.release();
    }
  } finally {
    job.release();
  }
};
const legacy = (height: number): HeightGrid => ({
  ...geometry,
  sourceId: 'shared',
  id: 'ground',
  revision: 'old',
  verticalReference: 'sphere',
  unit: 'meters',
  values: new Float32Array(4).fill(height),
  validity: new Uint8Array(4).fill(1),
});

it.each(['scalar', 'simd'] as const)(
  'releases %s shared terrain when an acceptance observer disposes its engine',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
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
      const grid = input(factory, 42),
        observer = engine.observeTerrain();
      let accepted = 0;
      observer.subscribe(() => {
        if (observer.getSnapshot().disposed) return;
        accepted++;
        grid.data.release();
        engine.dispose();
      });
      engine.setHeightScene({
        verticalReference: 'sphere',
        terrain: grid,
        corrections: [],
      });
      expect(accepted).toBe(1);
      expect(engine.isDisposed()).toBe(true);
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    } finally {
      engine.dispose();
      scope.dispose();
      factory.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares %s public terrain across independent engines after the factory closes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      meter = createMeter(() => 0);
    const scope = attachHeightGridFactory(factory, undefined, meter),
      core = scope.core;
    const a = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const b = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    try {
      const grid = input(factory, 42);
      const info = vi.spyOn(grid.data, 'info').mockImplementation(() => {
        throw new Error('Public info must not be called');
      });
      meter.enabled = true;
      const measured = meter.measureInput(() => {
        a.setTerrain(grid);
        b.setTerrain(grid);
      });
      info.mockRestore();
      expect(measured.measurement!.work.gridValidatedSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridRangeSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridCopiedBytes ?? 0).toBe(0);
      expect(measured.measurement!.work.gridWasmInputBytes ?? 0).toBe(0);
      expect(measured.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(
        measured.measurement!.operations.gm_height_grid_clone_shared.calls
      ).toBe(2);
      factory.release();
      expect(a.getTerrainState()).toMatchObject({
        minimumMeters: 42,
        maximumMeters: 42,
        validSamples: 4,
      });
      expect(b.getTerrainState().maximumMeters).toBe(42);
      expect(core.getElevationMemory().sampleReferences).toBe(2);
      a.dispose();
      expect(core.getElevationMemory().sampleReferences).toBe(1);
      expect(b.getTerrainState().maximumMeters).toBe(42);
    } finally {
      a.dispose();
      b.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'publishes a complete %s shared height scene outside the descriptor borrow',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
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
      const source = engine.addSource({ id: 'points', type: 'points' });
      source.add([
        {
          id: 'a',
          lng: 0,
          lat: 0,
          z: 10,
          placement: { mode: 'absolute', reference: 'new' },
        },
      ]);
      const grid = { ...input(factory, 100), verticalReference: 'new' };
      const seen: unknown[] = [];
      const unsubscribe = engine.observeTerrain().subscribe(() => {
        if (engine.observeTerrain().getSnapshot().disposed) return;
        const retained = grid.data.retain();
        retained.release();
        grid.data.release();
        seen.push([
          engine.getTerrainState().verticalReference,
          engine.getPointView(source).getPointHeight('a')?.status,
        ]);
      });
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: grid,
        corrections: [],
      });
      unsubscribe();
      expect(seen).toEqual([['new', 'resolved']]);
      expect(engine.getTerrainState().maximumMeters).toBe(100);
      expect(source.getPointState('a')?.current.z).toBe(10);
      expect(core.getElevationMemory().sampleReferences).toBe(1);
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
  'keeps the %s scene when correction snapshot or candidate preparation closes an input',
  async (wasm) => {
    for (const phase of ['snapshot', 'clone', 'height-context'] as const) {
      const factory = await createHeightGridFactory({ wasm });
      const scope = attachHeightGridFactory(factory, undefined, undefined),
        original = scope.core;
      let close: (() => void) | undefined,
        rejectContext = false;
      const core: CoordinateCore = Object.assign(
        createCoreFacade(original, undefined),
        {
          api: {
            ...original.api,
            gm_height_grid_clone_shared: (pointer: number) => {
              const result = original.api.gm_height_grid_clone_shared(pointer);
              close?.();
              return result;
            },
            gm_height_context_create: (token: number) =>
              rejectContext ? 0 : original.api.gm_height_context_create(token),
          },
        }
      );
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'sphere'
      );
      try {
        engine.setTerrain(legacy(7));
        const previous = engine.getTerrainState(),
          grid = input(factory, 42);
        const before = core.getHeightGridMemory();
        if (phase === 'clone') close = grid.data.release;
        if (phase === 'height-context') rejectContext = true;
        const scene = {
          verticalReference: 'sphere',
          terrain: grid,
          get corrections() {
            if (phase === 'snapshot') grid.data.release();
            return [];
          },
        };
        expect(() => engine.setHeightScene(scene)).toThrow(Error);
        expect(engine.getTerrainState()).toBe(previous);
        expect(engine.getTerrainState().maximumMeters).toBe(7);
        expect(core.getHeightGridMemory().descriptors).toBe(
          before.descriptors - Number(phase !== 'height-context')
        );
        expect(core.getElevationMemory().sampleReferences).toBe(
          Number(phase === 'height-context')
        );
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
  'checks %s shared camera bounds and disposes unpublished clones on rejection',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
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
      engine.setTerrain(legacy(10));
      const previous = engine.getTerrainState(),
        grid = input(factory, 10000);
      const before = core.getHeightGridMemory();
      expect(() => engine.setTerrain(grid)).toThrow(/camera/i);
      expect(() =>
        engine.setHeightScene({
          verticalReference: 'sphere',
          terrain: grid,
          corrections: [],
        })
      ).toThrow(/camera/i);
      expect(engine.getTerrainState()).toBe(previous);
      expect(core.getHeightGridMemory()).toEqual(before);
      expect(grid.data.info().maximum).toBe(10000);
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
  'snapshots all %s legacy terrain and corrections before the first shared clone grows the heap',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
      original = scope.core;
    let grow = false;
    const core: CoordinateCore = Object.assign(
      createCoreFacade(original, undefined),
      {
        api: {
          ...original.api,
          gm_height_grid_clone_shared: (pointer: number) => {
            if (grow) {
              grow = false;
              original.memory.grow(1);
            }
            return original.api.gm_height_grid_clone_shared(pointer);
          },
        },
      }
    );
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const bytes = core.allocate(40);
    try {
      const shared = input(factory, 42),
        base = legacy(100);
      core.floats(bytes, 8).set([100, 100, 100, 100, 50, 50, 50, 50]);
      new Uint8Array(core.memory.buffer, bytes + 32, 8).fill(1);
      const right: HeightGrid = {
        ...base,
        id: 'right',
        bounds: { west: 1, east: 3, north: 1, south: -1 },
        values: core.floats(bytes, 4),
        validity: new Uint8Array(core.memory.buffer, bytes + 32, 4),
      };
      const correction = {
        ...geometry,
        unit: 'meters' as const,
        values: core.floats(bytes + 16, 4),
        validity: new Uint8Array(core.memory.buffer, bytes + 36, 4),
      };
      const source = engine.addSource({ id: 'points', type: 'points' });
      source.add([
        {
          id: 'p',
          lng: 0,
          lat: 0,
          z: 10,
          placement: {
            mode: 'absolute',
            reference: 'input',
            correctionId: 'offset',
          },
        },
      ]);
      grow = true;
      engine.setHeightScene({
        verticalReference: 'sphere',
        terrain: {
          sourceId: 'shared',
          revision: 'mixed',
          verticalReference: 'sphere',
          minimumMeters: 0,
          maximumMeters: 100,
          retainPrevious: false,
          grids: [
            {
              id: 'ground',
              level: 0,
              parentId: null,
              bounds: geometry.bounds,
              grid: shared,
            },
            {
              id: 'right',
              level: 0,
              parentId: null,
              bounds: right.bounds,
              grid: right,
            },
          ],
        },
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
      expect(grow).toBe(false);
      expect(right.values.byteLength).toBe(0);
      expect(correction.values.byteLength).toBe(0);
      expect(engine.getTerrainState()).toMatchObject({
        minimumMeters: 42,
        maximumMeters: 100,
        validSamples: 8,
      });
      expect(engine.getPointView(source).getPointHeight('p')?.position?.z).toBe(
        60
      );
    } finally {
      engine.dispose();
      core.api.free(bytes);
      scope.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans %s shared scene candidates when gathering point owners fails',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const scope = attachHeightGridFactory(factory, undefined, undefined),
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
      engine.addSource({ id: 'points', type: 'points' });
      engine.setTerrain(legacy(7));
      const grid = input(factory, 42),
        previous = engine.getTerrainState();
      const before = core.getHeightGridMemory(),
        refused = new Error('Point owner list refused');
      const push = Array.prototype.push;
      let failure: unknown;
      try {
        Array.prototype.push = function (...items: unknown[]) {
          if (
            items.some(
              (item) =>
                item && typeof item === 'object' && 'getPointStore' in item
            )
          )
            throw refused;
          return push.apply(this, items);
        };
        try {
          engine.setHeightScene({
            verticalReference: 'sphere',
            terrain: grid,
            corrections: [],
          });
        } catch (error) {
          failure = error;
        }
      } finally {
        Array.prototype.push = push;
      }
      expect(failure).toBe(refused);
      expect(engine.getTerrainState()).toBe(previous);
      expect(core.getHeightGridMemory()).toEqual(before);
      expect(core.getElevationMemory().sampleReferences).toBe(1);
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
  'releases %s prepared shared terrain when its engine closes during cloning',
  async (wasm) => {
    for (const scene of [false, true]) {
      const factory = await createHeightGridFactory({ wasm });
      const scope = attachHeightGridFactory(factory, undefined, undefined),
        original = scope.core;
      let close: (() => void) | undefined;
      const core: CoordinateCore = Object.assign(
        createCoreFacade(original, undefined),
        {
          api: {
            ...original.api,
            gm_height_grid_clone_shared: (pointer: number) => {
              const result = original.api.gm_height_grid_clone_shared(pointer);
              close?.();
              return result;
            },
          },
        }
      );
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'sphere'
      );
      try {
        const grid = input(factory, 42);
        close = engine.dispose;
        expect(() =>
          scene
            ? engine.setHeightScene({
                verticalReference: 'sphere',
                terrain: grid,
                corrections: [],
              })
            : engine.setTerrain(grid)
        ).toThrow(/disposed/i);
        expect(engine.isDisposed()).toBe(true);
        expect(core.getHeightGridMemory().descriptors).toBe(1);
        expect(core.getElevationMemory().sampleReferences).toBe(1);
        expect(grid.data.info().maximum).toBe(42);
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
