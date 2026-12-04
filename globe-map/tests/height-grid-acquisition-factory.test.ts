// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
  withFactoryHeightGridAcquisition,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridAcquisition,
  HeightGridFactory,
  HeightGridSamples,
  HeightGridTiles,
} from '../src/height-grid-factory-types.ts';
import { createRequestSelection } from '../src/request-selection.ts';
import { createTerrain } from '../src/terrain.ts';
import { defaultQuality } from '../src/quality.ts';
import { createMeter } from '../src/measurement.ts';
import { createCamera } from './camera-fixture.ts';

const bounds = { west: 0, north: 90, east: 90, south: 0 };
const settings = {
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  tileSize: 2,
  minZoom: 1,
  maxZoom: 1,
  bounds,
};
afterEach(() => vi.restoreAllMocks());

const decoded = (factory: HeightGridFactory): HeightGridSamples => {
  const bytes = new TextEncoder().encode('42,42\n42,42'),
    job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(64, 4)) {}
    return job.take();
  } finally {
    job.release();
  }
};

it.each(['scalar', 'simd'] as const)(
  'acquires %s public samples into independent Tiles from native request demand without row or sample readback',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, wasm, undefined),
      core = scope.core,
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      ),
      requests = createRequestSelection(core),
      display = requests.add();
    let acquisition: HeightGridAcquisition | undefined,
      raw: HeightGridSamples | undefined,
      tiles: HeightGridTiles | undefined;
    const rows = vi.spyOn(requests, 'terrain').mockImplementation(() => {
      throw new Error('Unexpected explicit demand row readback.');
    });
    try {
      acquisition = scope.factory.createAcquisition(settings);
      terrain.set({
        sourceId: 'dem',
        revision: 'coverage',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: false,
        grids: [
          { id: 'coverage', parentId: null, level: 0, bounds, grid: null },
        ],
      });
      const updated = withFactoryHeightGridAcquisition(
        core,
        acquisition,
        (native, fixed, check) => {
          requests.select(camera, fixed, 1, defaultQuality, terrain.native(), [
            { id: display, visible: true, mode: 2, heightMeters: 0 },
          ]);
          check();
          return native.updateRequests(requests.pointer, display);
        }
      );
      expect(updated).toBe(0);
      expect(acquisition.pump()).toBe(0);
      const command = acquisition.command();
      expect(command).toEqual({
        operation: 'start',
        id: 1,
        tile: { z: 1, x: 2, y: 0, bounds },
      });
      if (command?.operation !== 'start') throw new Error('Missing START.');
      expect(acquisition.start(command.id)).toBe(0);
      raw = decoded(root);
      const read = vi.spyOn(raw, 'read').mockImplementation(() => {
        throw new Error('Unexpected sample readback.');
      });
      expect(acquisition.success(command.id, raw)).toBe(0);
      expect(acquisition.settle(command.id)).toBe(0);
      const result = acquisition.createTiles(null);
      tiles = result.tiles;
      expect(result.generation).toBe(2);
      raw.release();
      acquisition.release();
      requests.dispose();
      while (!tiles.step(16)) {}
      expect(tiles.info()).toMatchObject({
        status: 1,
        tileCount: 1,
        outputValidSamples: 4,
      });
      terrain.set({
        sourceId: 'dem',
        revision: 'complete',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: false,
        tiles,
        bounds,
      });
      tiles.release();
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([1]),
      });
      expect(rows).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      rows.mockRestore();
      tiles?.release();
      raw?.release();
      acquisition?.release();
      requests.dispose();
      camera.dispose();
      terrain.dispose();
      scope.dispose();
      root.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

const setup = async (wasm: 'scalar' | 'simd') => {
  const root = await createHeightGridFactory({ wasm }),
    meter = createMeter(() => 0),
    scope = attachHeightGridFactory(root, wasm, meter),
    core = scope.core,
    terrain = createTerrain(core, 'sphere'),
    camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    ),
    requests = createRequestSelection(core),
    display = requests.add();
  terrain.set({
    sourceId: 'dem',
    revision: 'coverage',
    verticalReference: 'sphere',
    minimumMeters: 0,
    maximumMeters: 100,
    retainPrevious: false,
    grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
  });
  const update = (owner: HeightGridAcquisition): number =>
    withFactoryHeightGridAcquisition(core, owner, (native, fixed, check) => {
      requests.select(camera, fixed, 1, defaultQuality, terrain.native(), [
        { id: display, visible: true, mode: 2, heightMeters: 0 },
      ]);
      check();
      return native.updateRequests(requests.pointer, display);
    });
  const close = (): void => {
    requests.dispose();
    camera.dispose();
    terrain.dispose();
    scope.dispose();
    root.release();
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  };
  return { root, scope, core, meter, requests, display, update, close };
};

const begin = (owner: HeightGridAcquisition): number => {
  expect(owner.pump()).toBe(0);
  const command = owner.command();
  if (command?.operation !== 'start') throw new Error('Expected START.');
  expect(owner.start(command.id)).toBe(0);
  return command.id;
};

it.each(['scalar', 'simd'] as const)(
  'keeps %s source settings fixed after reading each external getter once',
  async (wasm) => {
    const s = await setup(wasm),
      reads: Record<string, number> = {},
      input = { ...settings, bounds: { ...bounds } };
    const fixed = { ...settings };
    for (const key of Object.keys(settings) as (keyof typeof settings)[])
      Object.defineProperty(fixed, key, {
        enumerable: true,
        get: () => {
          reads[key] = (reads[key] ?? 0) + 1;
          if (reads[key] > 1) throw new Error(`Repeated ${key} getter.`);
          return input[key];
        },
      });
    for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
      const value = input.bounds[key];
      Object.defineProperty(input.bounds, key, {
        configurable: true,
        enumerable: true,
        get: () => {
          reads[`bounds.${key}`] = (reads[`bounds.${key}`] ?? 0) + 1;
          if (reads[`bounds.${key}`] > 1)
            throw new Error(`Repeated bounds.${key} getter.`);
          return value;
        },
      });
    }
    try {
      const owner = s.scope.factory.createAcquisition(fixed);
      input.tileSize = 4;
      input.minZoom = input.maxZoom = 0;
      input.bounds = { west: -180, east: -90, north: 0, south: -90 };
      expect(s.update(owner)).toBe(0);
      const first = owner.info();
      expect(s.update(owner)).toBe(1);
      expect(owner.info()).toEqual(first);
      expect(owner.pump()).toBe(0);
      expect(owner.command()).toEqual({
        operation: 'start',
        id: 1,
        tile: { z: 1, x: 2, y: 0, bounds },
      });
      expect(Object.values(reads)).toEqual(Array(10).fill(1));
      owner.release();
    } finally {
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'checks %s exact acquisition identity, heap and public busy state before native updates',
  async (wasm) => {
    const s = await setup(wasm),
      sibling = attachHeightGridFactory(s.root, wasm, undefined),
      foreign = await createHeightGridFactory({ wasm }),
      owner = sibling.factory.createAcquisition(settings),
      alien = foreign.createAcquisition(settings);
    try {
      const closed = s.scope.factory.createAcquisition(settings);
      closed.release();
      const before = owner.info();
      for (const value of [alien, closed, { ...owner }, new Proxy(owner, {})]) {
        const operation = vi.fn();
        expect(() =>
          withFactoryHeightGridAcquisition(s.core, value, operation)
        ).toThrow(/heap|invalid|unknown|disposed/i);
        expect(operation).not.toHaveBeenCalled();
      }
      expect(owner.info()).toEqual(before);
      const info = vi.spyOn(owner, 'info').mockImplementation(() => {
        throw new Error('Public methods are not trusted metadata.');
      });
      expect(s.update(owner)).toBe(0);
      info.mockRestore();
      withFactoryHeightGridAcquisition(
        s.core,
        owner,
        (_native, _fixed, check) => {
          for (const operation of [
            owner.info,
            owner.retry,
            owner.clear,
            owner.pump,
          ])
            expect(operation).toThrow(/busy/i);
          expect(() => owner.createTiles(null)).toThrow(/busy/i);
          expect(() => s.update(owner)).toThrow(/busy/i);
          check();
        }
      );
      expect(owner.info()).toMatchObject({ records: 1, generation: 1 });
      expect(() =>
        withFactoryHeightGridAcquisition(
          s.core,
          owner,
          (_native, _fixed, check) => {
            owner.release();
            check();
          }
        )
      ).toThrow(/disposed/i);
      expect(() => owner.info()).toThrow(/disposed/i);
      expect(s.core.getElevationMemory().currentBytes).toBe(0);
    } finally {
      sibling.dispose();
      foreign.release();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'continues existing %s map acquisitions and registers independent results after the root closes',
  async (wasm) => {
    const s = await setup(wasm),
      sibling = attachHeightGridFactory(s.root, wasm, undefined),
      first = s.scope.factory.createAcquisition(settings),
      second = sibling.factory.createAcquisition(settings),
      rootOwner = s.root.createAcquisition(settings),
      raw = decoded(s.root),
      siblingRaw = decoded(sibling.factory);
    let a: HeightGridTiles | undefined, b: HeightGridTiles | undefined;
    try {
      s.update(first);
      const id = begin(first);
      first.success(id, raw);
      first.settle(id);
      s.root.release();
      expect(() => rootOwner.info()).toThrow(/disposed/i);
      expect(() => raw.info()).toThrow(/disposed/i);
      for (const factory of [s.root, s.scope.factory, sibling.factory])
        expect(() => factory.createAcquisition(settings)).toThrow(
          /closed|disposed/i
        );
      expect(() => attachHeightGridFactory(s.root, wasm, undefined)).toThrow(
        /closed|disposed/i
      );
      a = first.createTiles(null).tiles;
      while (!a.step(16)) {}
      expect(a.info().outputValidSamples).toBe(4);
      first.release();
      s.update(second);
      const nextId = begin(second);
      second.success(nextId, siblingRaw);
      second.settle(nextId);
      siblingRaw.release();
      b = second.createTiles(a).tiles;
      while (!b.step(16)) {}
      s.scope.dispose();
      expect(() => a!.info()).toThrow(/disposed/i);
      expect(second.info().ready).toBe(1);
      second.release();
      expect(b.info().outputValidSamples).toBe(4);
      const grid = b.getGrid(0)!;
      b.release();
      expect(grid.info().minimum).toBe(42);
      grid.release();
      sibling.dispose();
      expect(s.core.getElevationMemory().currentBytes).toBe(0);
    } finally {
      a?.release();
      b?.release();
      sibling.dispose();
      s.close();
    }
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((wasm) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].flatMap((after) =>
        (['throw', 'self', 'scope'] as const).map((action) => ({
          wasm,
          registry,
          after,
          action,
        }))
      )
    )
  )
)(
  'rolls back $wasm acquisition $registry registration $action after insertion $after',
  async ({ wasm, registry, after, action }) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, wasm, undefined),
      keeper = attachHeightGridFactory(root, wasm, undefined),
      set = Map.prototype.set,
      weakSet = WeakMap.prototype.set,
      failure = new Error('Acquisition registration failed.'),
      before = scope.core.getElevationMemory();
    let intercepted: HeightGridAcquisition | undefined,
      result: HeightGridAcquisition | undefined,
      caught: unknown;
    const effect = (key: HeightGridAcquisition): void => {
      if (action === 'throw') throw failure;
      if (action === 'self') key.release();
      else scope.dispose();
    };
    const intercept = (invoke: () => unknown, key: unknown): unknown => {
      if (
        key &&
        typeof key === 'object' &&
        'pump' in key &&
        'createTiles' in key &&
        !('updateRequests' in key)
      ) {
        intercepted = key as HeightGridAcquisition;
        // Restore before running disposal or assertions: only this public registration is injected.
        Map.prototype.set = set;
        WeakMap.prototype.set = weakSet;
        if (!after) effect(intercepted);
        const value = invoke();
        if (after) effect(intercepted);
        return value;
      }
      return invoke();
    };
    try {
      if (registry === 'alias')
        WeakMap.prototype.set = new Proxy(weakSet, {
          apply: (target, self, args) =>
            intercept(() => Reflect.apply(target, self, args), args[0]),
        });
      else
        Map.prototype.set = new Proxy(set, {
          apply: (target, self, args) =>
            intercept(() => Reflect.apply(target, self, args), args[0]),
        });
      try {
        result = scope.factory.createAcquisition(settings);
      } catch (error) {
        caught = error;
      } finally {
        Map.prototype.set = set;
        WeakMap.prototype.set = weakSet;
      }
      expect(intercepted).toBeDefined();
      expect(result).toBeUndefined();
      if (action === 'throw') expect(caught).toBe(failure);
      else expect(caught).toBeInstanceOf(Error);
      expect(() => intercepted!.info()).toThrow(/disposed/i);
      expect(scope.core.getElevationMemory()).toEqual(before);
      const retry = (
        action === 'scope' ? keeper.factory : scope.factory
      ).createAcquisition(settings);
      expect(retry.info()).toMatchObject({ records: 0, selected: false });
      retry.release();
      expect(scope.core.getElevationMemory()).toEqual(before);
    } finally {
      Map.prototype.set = set;
      WeakMap.prototype.set = weakSet;
      result?.release();
      scope.dispose();
      keeper.dispose();
      root.release();
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s source metadata and getter-triggered scope closure without retaining a native acquisition',
  async (wasm) => {
    const root = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(root, wasm, undefined),
      before = scope.core.getElevationMemory().currentBytes;
    try {
      for (const input of [
        { ...settings, tileSize: 1 },
        { ...settings, minZoom: 2 },
        { ...settings, maxZoom: 23 },
        { ...settings, bounds: { ...bounds, east: bounds.west } },
        { ...settings, bounds: { ...bounds, south: NaN } },
        { ...settings, extra: true },
      ]) {
        expect(() => scope.factory.createAcquisition(input)).toThrow(
          RangeError
        );
        expect(scope.core.getElevationMemory().currentBytes).toBe(before);
      }
      expect(() =>
        scope.factory.createAcquisition({
          ...settings,
          get bounds() {
            scope.dispose();
            return bounds;
          },
        })
      ).toThrow(/disposed/i);
      expect(scope.core.getElevationMemory().currentBytes).toBe(before);
      const next = attachHeightGridFactory(root, wasm, undefined);
      try {
        expect(() =>
          next.factory.createAcquisition({
            ...settings,
            get bounds() {
              root.release();
              return bounds;
            },
          })
        ).toThrow(/closed|disposed/i);
        expect(scope.core.getElevationMemory().currentBytes).toBe(before);
      } finally {
        next.dispose();
      }
    } finally {
      scope.dispose();
      root.release();
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'borrows %s same-heap public samples without calling public read, retain or metadata methods',
  async (wasm) => {
    const s = await setup(wasm),
      sibling = attachHeightGridFactory(s.root, wasm, undefined),
      foreign = await createHeightGridFactory({ wasm }),
      owner = s.scope.factory.createAcquisition(settings),
      raw = decoded(sibling.factory),
      alien = decoded(foreign),
      closed = raw.retain();
    closed.release();
    try {
      s.update(owner);
      const id = begin(owner),
        before = owner.info();
      for (const invalid of [alien, closed, { ...raw }, new Proxy(raw, {})]) {
        expect(() => owner.success(id, invalid)).toThrow(
          /heap|invalid|disposed/i
        );
        expect(owner.info()).toEqual(before);
      }
      const read = vi.spyOn(raw, 'read').mockImplementation(() => {
          throw new Error('Unexpected sample readback.');
        }),
        retain = vi.spyOn(raw, 'retain').mockImplementation(() => {
          throw new Error('Unexpected public retain.');
        }),
        info = vi.spyOn(raw, 'info').mockImplementation(() => {
          throw new Error('Unexpected public metadata.');
        });
      expect(owner.success(id, raw)).toBe(0);
      expect(owner.settle(id)).toBe(0);
      expect(read).not.toHaveBeenCalled();
      expect(retain).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
      info.mockRestore();
      expect(raw.info().references).toBe(2);
      sibling.dispose();
      const first = owner.createTiles(null).tiles;
      while (!first.step(16)) {}
      const pending = s.scope.factory.createTiles(
        {
          width: 2,
          height: 2,
          tilingScheme: settings.tilingScheme,
          sampleLocation: settings.sampleLocation,
        },
        [{ z: 1, x: 2, y: 0, bounds, samples: null }],
        null
      );
      const alienOwner = foreign.createAcquisition(settings),
        alienTiles = alienOwner.createTiles(null).tiles;
      while (!alienTiles.step(16)) {}
      const accepted = owner.info(),
        current = s.core.getElevationMemory().currentBytes;
      for (const invalid of [
        pending,
        alienTiles,
        { ...first },
        new Proxy(first, {}),
      ]) {
        expect(() => owner.createTiles(invalid)).toThrow(Error);
        expect(owner.info()).toEqual(accepted);
        expect(s.core.getElevationMemory().currentBytes).toBe(current);
      }
      pending.release();
      alienTiles.release();
      alienOwner.release();
      const next = owner.createTiles(first).tiles;
      while (!next.step(16)) {}
      first.release();
      expect(() => owner.createTiles(first)).toThrow(/disposed/i);
      owner.release();
      expect(next.info().outputValidSamples).toBe(4);
      next.release();
    } finally {
      sibling.dispose();
      foreign.release();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'exposes %s explicit empty updates and separate abort, Error-release and missing-response operations',
  async (wasm) => {
    const s = await setup(wasm),
      owner = s.scope.factory.createAcquisition(settings);
    try {
      s.update(owner);
      const failed = begin(owner);
      expect(owner.failure(failed, false)).toBe(0);
      expect(owner.info()).toMatchObject({ failed: 1, lastErrorId: failed });
      expect(owner.settle(failed)).toBe(0);
      expect(owner.clear()).toBe(0);
      expect(owner.info()).toMatchObject({
        records: 0,
        selected: true,
        lastErrorId: 0,
      });
      expect(owner.command()).toEqual({
        operation: 'release-error',
        id: failed,
      });
      expect(owner.ack('release-error', failed)).toBe(0);
      expect(owner.command()).toBeNull();
      expect(owner.clear()).toBe(1);
      s.update(owner);
      const missing = begin(owner);
      expect(owner.missing(missing)).toBe(0);
      expect(owner.settle(missing)).toBe(0);
      expect(owner.info()).toMatchObject({
        noData: 1,
        failed: 0,
        unsettled: 0,
      });
      expect(owner.retry()).toBe(0);
      const pending = begin(owner);
      expect(owner.clear()).toBe(0);
      expect(owner.info()).toMatchObject({
        records: 0,
        unsettled: 1,
        started: 1,
      });
      expect(owner.command()).toEqual({ operation: 'abort', id: pending });
      expect(owner.ack('abort', pending)).toBe(0);
      expect(owner.missing(pending)).toBe(2);
      expect(owner.settle(pending)).toBe(0);
      expect(owner.info()).toMatchObject({ unsettled: 0, resourceNodes: 0 });
      owner.release();
    } finally {
      s.close();
    }
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((wasm) =>
    (['alias', 'scope'] as const).flatMap((registry) =>
      [false, true].map((after) => ({ wasm, registry, after }))
    )
  )
)(
  'reclaims $wasm Tiles when $registry result registration fails or closes either owner, after insertion $after',
  async ({ wasm, registry, after }) => {
    for (const action of ['throw', 'tiles', 'acquisition'] as const) {
      const s = await setup(wasm),
        owner = s.scope.factory.createAcquisition(settings),
        raw = decoded(s.root),
        set = Map.prototype.set,
        weakSet = WeakMap.prototype.set,
        failure = new Error('Tiles result registration failed.');
      let previous: HeightGridTiles | undefined,
        result: HeightGridTiles | undefined,
        intercepted: HeightGridTiles | undefined,
        caught: unknown;
      try {
        s.update(owner);
        const id = begin(owner);
        owner.success(id, raw);
        owner.settle(id);
        raw.release();
        previous = owner.createTiles(null).tiles;
        while (!previous.step(16)) {}
        const before = s.core.getElevationMemory().currentBytes,
          old = previous.info(),
          state = owner.info();
        const effect = (key: HeightGridTiles): void => {
          if (action === 'throw') throw failure;
          if (action === 'tiles') key.release();
          else owner.release();
        };
        const intercept = (invoke: () => unknown, key: unknown): unknown => {
          if (
            key &&
            typeof key === 'object' &&
            'getGrid' in key &&
            'entries' in key &&
            'release' in key &&
            typeof key.release === 'function'
          ) {
            intercepted = key as HeightGridTiles;
            Map.prototype.set = set;
            WeakMap.prototype.set = weakSet;
            if (!after) effect(intercepted);
            const value = invoke();
            if (after) effect(intercepted);
            return value;
          }
          return invoke();
        };
        if (registry === 'alias')
          WeakMap.prototype.set = new Proxy(weakSet, {
            apply: (target, self, args) =>
              intercept(() => Reflect.apply(target, self, args), args[0]),
          });
        else
          Map.prototype.set = new Proxy(set, {
            apply: (target, self, args) =>
              intercept(() => Reflect.apply(target, self, args), args[0]),
          });
        try {
          result = owner.createTiles(previous).tiles;
        } catch (error) {
          caught = error;
        } finally {
          Map.prototype.set = set;
          WeakMap.prototype.set = weakSet;
        }
        expect(intercepted).toBeDefined();
        expect(result).toBeUndefined();
        if (action === 'throw') expect(caught).toBe(failure);
        else expect(caught).toBeInstanceOf(Error);
        expect(() => intercepted!.info()).toThrow(/disposed/i);
        expect(previous.info()).toEqual(old);
        if (action !== 'acquisition') {
          expect(owner.info()).toEqual(state);
          expect(s.core.getElevationMemory().currentBytes).toBe(before);
          const retry = owner.createTiles(previous).tiles;
          while (!retry.step(16)) {}
          expect(retry.info().outputValidSamples).toBe(4);
          retry.release();
        } else expect(() => owner.info()).toThrow(/disposed/i);
        owner.release();
        const grid = previous.getGrid(0)!;
        previous.release();
        expect(grid.info().minimum).toBe(42);
        grid.release();
        expect(s.core.getElevationMemory().currentBytes).toBe(0);
      } finally {
        Map.prototype.set = set;
        WeakMap.prototype.set = weakSet;
        result?.release();
        previous?.release();
        s.close();
      }
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'attributes %s native acquisition work to its creating scope and keeps observation off noninterfering',
  async (wasm) => {
    const s = await setup(wasm),
      otherMeter = createMeter(() => 0),
      sibling = attachHeightGridFactory(s.root, wasm, otherMeter);
    const results: unknown[] = [];
    try {
      for (const enabled of [false, true]) {
        s.meter.enabled = enabled;
        otherMeter.enabled = enabled;
        const created = otherMeter.measureInput(() =>
            sibling.factory.createAcquisition(settings)
          ),
          owner = created.value;
        const selected = s.meter.measureInput(() =>
          otherMeter.measureInput(() => s.update(owner))
        );
        const work = otherMeter.measureInput(() => {
          const id = begin(owner),
            raw = decoded(s.root);
          try {
            owner.success(id, raw);
            owner.settle(id);
          } finally {
            raw.release();
          }
          const result = owner.createTiles(null);
          while (!result.tiles.step(16)) {}
          const grid = result.tiles.getGrid(0)!;
          try {
            return {
              generation: result.generation,
              owner: owner.info(),
              tiles: result.tiles.info(),
              minimum: grid.info().minimum,
            };
          } finally {
            grid.release();
            result.tiles.release();
          }
        });
        results.push(work.value);
        if (enabled) {
          expect(created.measurement!.work.acquisitionSettingsInputBytes).toBe(
            56
          );
          expect(
            selected.measurement!.operations.gm_requests_select.calls
          ).toBe(1);
          expect(
            selected.measurement!.operations
              .gm_elevation_acquisition_update_requests
          ).toBeUndefined();
          expect(
            selected.value.measurement!.operations
              .gm_elevation_acquisition_update_requests.calls
          ).toBe(1);
          expect(
            selected.measurement!.work.terrainRequestOutputBytes ?? 0
          ).toBe(0);
          expect(work.measurement!.work.acquisitionCommandOutputBytes).toBe(56);
          expect(work.measurement!.work.acquisitionGenerationOutputBytes).toBe(
            8
          );
          expect(work.measurement!.work.acquisitionInfoOutputBytes).toBe(128);
          expect(work.measurement!.work.elevationReadBytes ?? 0).toBe(0);
        } else {
          expect(created.measurement).toBeUndefined();
          expect(selected.measurement).toBeUndefined();
          expect(selected.value.measurement).toBeUndefined();
          expect(work.measurement).toBeUndefined();
        }
        owner.release();
        expect(s.core.getElevationMemory().currentBytes).toBe(0);
      }
      expect(results[0]).toEqual(results[1]);
    } finally {
      sibling.dispose();
      s.close();
    }
  }
);
