// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import {
  createCore,
  createCoreFacade,
  type CoordinateCore,
} from '../src/core.ts';
import {
  createElevationTxt,
  withElevationSamples,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import {
  createElevationAcquisition,
  type ElevationAcquisition,
  type ElevationAcquisitionSettings,
} from '../src/elevation-acquisition.ts';
import {
  createElevationTiles,
  withElevationTiles,
  type ElevationTiles,
} from '../src/elevation-tiles.ts';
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

it.each(['scalar', 'simd'] as const)(
  'acquires %s native request demand into independent terrain Tiles without JS row or sample readback',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      ),
      requests = createRequestSelection(core),
      display = requests.add(),
      bytes = new TextEncoder().encode('42,42\n42,42'),
      decoder = createElevationTxt(core, 2, 2, bytes.length);
    let acquisition: ElevationAcquisition | undefined,
      tiles: ElevationTiles | undefined,
      samples: ReturnType<typeof decoder.take> | undefined,
      prepared = 0,
      storage = 0;
    const rows = vi.spyOn(requests, 'terrain').mockImplementation(() => {
      throw new Error('Explicit demand row readback is not needed.');
    });
    try {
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
      requests.select(camera, settings, 1, defaultQuality, terrain.native(), [
        { id: display, visible: true, mode: 2, heightMeters: 0 },
      ]);
      acquisition = createElevationAcquisition(core, settings);
      expect(acquisition.updateRequests(requests.pointer, display)).toBe(0);
      expect(acquisition.info()).toMatchObject({
        records: 1,
        budget: 64,
        limited: false,
        loading: 1,
        selected: true,
        generation: 1,
      });
      expect(acquisition.pump()).toBe(0);
      const command = acquisition.command();
      expect(command).toEqual({
        operation: 'start',
        id: 1,
        tile: { z: 1, x: 2, y: 0, bounds },
      });
      if (command?.operation !== 'start') throw new Error('Missing START.');
      expect(acquisition.start(command.id)).toBe(0);
      decoder.write(bytes);
      while (!decoder.step(64, 4)) {}
      samples = decoder.take();
      const read = vi.spyOn(samples, 'read').mockImplementation(() => {
        throw new Error('Sample readback is not needed.');
      });
      expect(acquisition.success(command.id, samples)).toBe(0);
      expect(acquisition.settle(command.id)).toBe(0);
      expect(acquisition.command()).toBeNull();
      expect(acquisition.info()).toMatchObject({
        ready: 1,
        loading: 0,
        unsettled: 0,
        inputReferenceBytes: 20,
        generation: 2,
      });
      const candidate = acquisition.createTiles(null);
      tiles = candidate.tiles;
      expect(candidate.generation).toBe(2);
      samples.dispose();
      decoder.dispose();
      acquisition.release();
      requests.dispose();
      while (!tiles.step(16)) {}
      expect(tiles.info()).toMatchObject({
        status: 1,
        tileCount: 1,
        outputValidSamples: 4,
      });
      storage = core.allocate(40);
      core.doubles(storage, 4).set([0, 90, 90, 0]);
      withElevationTiles(core, tiles, (pointer, check) => {
        prepared = core.api.gm_terrain_prepared_create(pointer, storage);
        check();
      });
      expect(prepared).toBeGreaterThan(0);
      tiles.dispose();
      expect(
        core.api.gm_terrain_prepared_apply(
          terrain.native(),
          prepared,
          0,
          0,
          2,
          0,
          100,
          storage + 32
        )
      ).toBe(1);
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([1]),
      });
      expect(rows).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      rows.mockRestore();
      if (prepared) core.api.gm_terrain_prepared_destroy(prepared);
      if (storage) core.api.free(storage);
      tiles?.dispose();
      samples?.dispose();
      decoder.dispose();
      acquisition?.release();
      requests.dispose();
      camera.dispose();
      terrain.dispose();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

const decoded = (core: CoordinateCore, value: string): ElevationSamples => {
  const bytes = new TextEncoder().encode(value),
    decoder = createElevationTxt(core, 2, 2, bytes.length);
  try {
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    return decoder.take();
  } finally {
    decoder.dispose();
  }
};

const setup = async (variant: 'scalar' | 'simd') => {
  const meter = createMeter(() => 0),
    core = createCoreFacade(await createCore(variant), meter),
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
  let owner: ElevationAcquisition | undefined;
  try {
    terrain.set({
      sourceId: 'dem',
      revision: 'coverage',
      verticalReference: 'sphere',
      minimumMeters: 0,
      maximumMeters: 100,
      retainPrevious: false,
      grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
    });
    requests.select(camera, settings, 1, defaultQuality, terrain.native(), [
      { id: display, visible: true, mode: 2, heightMeters: 0 },
    ]);
    owner = createElevationAcquisition(core, settings);
    expect(owner.updateRequests(requests.pointer, display)).toBe(0);
    const close = (): void => {
      owner!.release();
      requests.dispose();
      camera.dispose();
      terrain.dispose();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    };
    return { owner, core, meter, terrain, camera, requests, display, close };
  } catch (error) {
    owner?.release();
    requests.dispose();
    camera.dispose();
    terrain.dispose();
    throw error;
  }
};

const begin = (owner: ElevationAcquisition): number => {
  expect(owner.pump()).toBe(0);
  const command = owner.command();
  if (command?.operation !== 'start') throw new Error('Expected START.');
  expect(owner.start(command.id)).toBe(0);
  return command.id;
};
const finish = (tiles: ElevationTiles): void => {
  while (!tiles.step(16384)) {}
};
afterEach(() => vi.restoreAllMocks());

it.each(['scalar', 'simd'] as const)(
  'keeps %s all four cancelled started attempts occupied until late settlement and never reuses their IDs',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42');
    try {
      const ids: number[] = [];
      for (let index = 0; index < 4; index++) {
        ids.push(begin(s.owner));
        expect(s.owner.retry()).toBe(0);
        expect(s.owner.command()).toEqual({
          operation: 'abort',
          id: ids[index],
        });
        expect(s.owner.ack('abort', ids[index])).toBe(0);
        expect(s.owner.info()).toMatchObject({
          unsettled: index + 1,
          started: index + 1,
          loading: 1,
        });
      }
      expect(ids).toEqual([1, 2, 3, 4]);
      expect(s.owner.pump()).toBe(1);
      expect(s.owner.command()).toBeNull();
      const before = s.owner.info();
      expect(s.owner.success(ids[0], raw)).toBe(2);
      expect(s.owner.missing(ids[1])).toBe(2);
      expect(s.owner.failure(ids[2], true)).toBe(2);
      expect(s.owner.info()).toEqual(before);
      expect(raw.info().references).toBe(1);
      expect(s.owner.settle(ids[0])).toBe(0);
      expect(s.owner.settle(ids[0])).toBe(1);
      const next = begin(s.owner);
      expect(next).toBe(5);
      expect(s.owner.info().unsettled).toBe(4);
      expect(s.owner.success(next, raw)).toBe(0);
      expect(s.owner.settle(next)).toBe(0);
      for (const id of ids.slice(1)) expect(s.owner.settle(id)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        ready: 1,
        unsettled: 0,
        started: 0,
        loading: 0,
      });
    } finally {
      raw.dispose();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'distinguishes %s an unstarted cancelled reservation from an acknowledged loader whose queue failed',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42');
    try {
      expect(s.owner.pump()).toBe(0);
      const reserved = s.owner.command()!;
      expect(s.owner.retry()).toBe(0);
      expect(s.owner.command()).toEqual({
        operation: 'abort',
        id: reserved.id,
      });
      expect(s.owner.ack('abort', reserved.id)).toBe(0);
      expect(s.owner.success(reserved.id, raw)).toBe(2);
      expect(s.owner.start(reserved.id)).toBe(2);
      expect(s.owner.info().unsettled).toBe(0);
      const acknowledged = begin(s.owner);
      expect(s.owner.start(acknowledged)).toBe(1);
      // A failed JS queue has no loader, so settlement makes this demand pending.
      expect(s.owner.settle(acknowledged)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        loading: 1,
        unsettled: 0,
        ready: 0,
      });
      const retry = begin(s.owner);
      expect(retry).toBeGreaterThan(acknowledged);
      expect(s.owner.success(retry, raw)).toBe(0);
      expect(s.owner.settle(retry)).toBe(0);
    } finally {
      raw.dispose();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s empty error text until refresh and keeps Error resources separate from IO slots',
  async (variant) => {
    const s = await setup(variant);
    try {
      const id = begin(s.owner),
        generation = s.owner.info().generation;
      expect(s.owner.failure(id, false)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        failed: 1,
        lastErrorId: id,
        generation,
        unsettled: 1,
      });
      expect(s.owner.updateRequests(s.requests.pointer, s.display)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        failed: 1,
        lastErrorId: 0,
        generation,
      });
      expect(s.owner.command()).toBeNull();
      expect(s.owner.retry()).toBe(0);
      expect(s.owner.command()).toEqual({ operation: 'abort', id });
      expect(s.owner.ack('abort', id)).toBe(0);
      expect(s.owner.command()).toEqual({ operation: 'release-error', id });
      expect(s.owner.ack('release-error', id)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        resourceNodes: 1,
        started: 1,
        unsettled: 1,
      });
      expect(s.owner.settle(id)).toBe(0);
      expect(s.owner.info().resourceNodes).toBe(0);
      const nonempty = begin(s.owner);
      expect(s.owner.failure(nonempty, true)).toBe(0);
      expect(s.owner.settle(nonempty)).toBe(0);
      expect(s.owner.updateRequests(s.requests.pointer, s.display)).toBe(1);
      expect(s.owner.info()).toMatchObject({
        failed: 1,
        lastErrorId: nonempty,
        unsettled: 0,
        resourceNodes: 1,
      });
    } finally {
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s usable samples through retry and HTTP missing while all-missing success replaces them',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42'),
      missing = decoded(s.core, 'e,e\ne,e');
    const snapshots: ElevationTiles[] = [];
    try {
      const id = begin(s.owner);
      expect(s.owner.success(id, raw)).toBe(0);
      expect(raw.info().references).toBe(2);
      expect(s.owner.success(id, missing)).toBe(1);
      expect(missing.info().references).toBe(1);
      expect(() => s.owner.missing(id)).toThrow();
      expect(s.owner.settle(id)).toBe(0);
      const first = s.owner.createTiles(null);
      snapshots.push(first.tiles);
      finish(first.tiles);
      const generation = first.generation;
      expect(s.owner.updateRequests(s.requests.pointer, s.display)).toBe(1);
      expect(s.owner.info().generation).toBe(generation);
      expect(s.owner.retry()).toBe(0);
      expect(s.owner.info()).toMatchObject({ ready: 1, loading: 1 });
      const noContent = begin(s.owner);
      expect(s.owner.missing(noContent)).toBe(0);
      expect(s.owner.settle(noContent)).toBe(0);
      expect(s.owner.info()).toMatchObject({ ready: 1, noData: 1, loading: 0 });
      const retained = s.owner.createTiles(first.tiles);
      snapshots.push(retained.tiles);
      finish(retained.tiles);
      expect(retained.tiles.info()).toMatchObject({
        reusedGrids: 1,
        outputValidSamples: 4,
      });
      expect(s.owner.retry()).toBe(0);
      const empty = begin(s.owner);
      expect(s.owner.success(empty, missing)).toBe(0);
      expect(s.owner.settle(empty)).toBe(0);
      expect(s.owner.info()).toMatchObject({
        ready: 0,
        noData: 1,
        loading: 0,
        inputReferenceBytes: 20,
      });
      const replaced = s.owner.createTiles(retained.tiles);
      snapshots.push(replaced.tiles);
      finish(replaced.tiles);
      expect(replaced.tiles.info().outputValidSamples).toBe(0);
      expect(first.tiles.info().outputValidSamples).toBe(4);
      expect(s.owner.clear()).toBe(0);
      expect(s.owner.info()).toMatchObject({
        records: 0,
        inputReferenceBytes: 0,
        selected: true,
      });
    } finally {
      snapshots.forEach((tile) => tile.dispose());
      raw.dispose();
      missing.dispose();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'validates %s fixed settings before allocation and reads each supplied getter once',
  async (variant) => {
    const base = await createCore(variant),
      core = createCoreFacade(
        base,
        createMeter(() => 0)
      );
    const counts: Record<string, number> = {},
      supplied = {};
    const box = Object.fromEntries(
      Object.entries(bounds).map(([key, value]) => [key, value])
    );
    for (const [key, value] of Object.entries(bounds))
      Object.defineProperty(box, key, {
        enumerable: true,
        get: () => {
          counts[`bounds.${key}`] = (counts[`bounds.${key}`] ?? 0) + 1;
          return value;
        },
      });
    for (const [key, value] of Object.entries(settings))
      Object.defineProperty(supplied, key, {
        enumerable: true,
        get: () => {
          counts[key] = (counts[key] ?? 0) + 1;
          return key === 'bounds' ? box : value;
        },
      });
    const owner = createElevationAcquisition(
      core,
      supplied as ElevationAcquisitionSettings
    );
    try {
      expect(Object.values(counts)).toEqual(new Array(10).fill(1));
      expect(owner.info()).toMatchObject({
        records: 0,
        selected: false,
        budget: 64,
        generation: 0,
      });
    } finally {
      owner.release();
    }
    const allocate = vi.spyOn(core, 'allocate');
    for (const value of [
      null,
      [],
      { ...settings, tileSize: 1 },
      { ...settings, tileSize: 1025 },
      { ...settings, tileSize: 2.5 },
      { ...settings, minZoom: -1 },
      { ...settings, maxZoom: 23 },
      { ...settings, minZoom: 2 },
      { ...settings, tilingScheme: 'unknown' },
      { ...settings, sampleLocation: 'unknown' },
      { ...settings, extra: true },
      { ...settings, bounds: { ...bounds, east: 0 } },
      { ...settings, bounds: { ...bounds, north: NaN } },
      { ...settings, bounds: { ...bounds, west: -181 } },
      { ...settings, bounds: { ...bounds, south: -91 } },
      { ...settings, bounds: { ...bounds, extra: true } },
    ])
      expect(() =>
        createElevationAcquisition(core, value as ElevationAcquisitionSettings)
      ).toThrow(RangeError);
    expect(allocate).not.toHaveBeenCalled();
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s invalid identifiers and sample owners from changing acquisition state',
  async (variant) => {
    const s = await setup(variant),
      other = await createCore(variant),
      raw = decoded(s.core, '42,42\n42,42'),
      foreign = decoded(other, '42,42\n42,42'),
      closed = decoded(s.core, '42,42\n42,42');
    closed.dispose();
    try {
      const id = begin(s.owner),
        initial = s.owner.info();
      for (const invalid of [0, -1, 1.5, NaN, Infinity, 0x100000000]) {
        for (const action of [
          () => s.owner.updateRequests(invalid, s.display),
          () => s.owner.updateRequests(s.requests.pointer, invalid),
          () => s.owner.start(invalid),
          () => s.owner.ack('abort', invalid),
          () => s.owner.success(invalid, raw),
          () => s.owner.missing(invalid),
          () => s.owner.failure(invalid, true),
          () => s.owner.settle(invalid),
        ])
          expect(action).toThrow(RangeError);
      }
      expect(() => s.owner.failure(id, 2 as unknown as boolean)).toThrow(
        RangeError
      );
      expect(() => s.owner.ack('start' as 'abort', id)).toThrow(RangeError);
      expect(() => s.owner.start(0xffffffff)).toThrow(Error);
      for (const value of [foreign, closed, { ...raw }, Object.create(raw)]) {
        expect(() => s.owner.success(id, value)).toThrow(Error);
        expect(s.owner.info()).toEqual(initial);
      }
      withElevationSamples(s.core, raw, () => {
        expect(() => s.owner.success(id, raw)).toThrow(/busy/);
      });
      expect(s.owner.info()).toEqual(initial);
      expect(raw.info().references).toBe(1);
      expect(s.owner.success(id, raw)).toBe(0);
      expect(raw.info().references).toBe(2);
    } finally {
      raw.dispose();
      foreign.dispose();
      s.close();
    }
    expect(other.getElevationMemory().currentBytes).toBe(0);
  }
);

for (const variant of ['scalar', 'simd'] as const)
  it.each(['before-retain', 'after-retain', 'during-success'] as const)(
    `separates ${variant} the original sample borrow from live acceptance when disposal occurs %s`,
    async (boundary) => {
      const s = await setup(variant),
        raw = decoded(s.core, '42,42\n42,42');
      const id = begin(s.owner),
        initial = s.owner.info();
      const retain = s.core.api.gm_elevation_samples_retain,
        success = s.core.api.gm_elevation_acquisition_success;
      const report = vi
        .spyOn(s.core.api, 'gm_elevation_acquisition_success')
        .mockImplementation((...args) => {
          if (boundary === 'during-success') raw.dispose();
          return success(...args);
        });
      const holding = vi
        .spyOn(s.core.api, 'gm_elevation_samples_retain')
        .mockImplementation((pointer) => {
          if (boundary === 'before-retain') raw.dispose();
          const accepted = retain(pointer);
          if (boundary === 'after-retain') raw.dispose();
          return accepted;
        });
      vi.spyOn(raw, 'retain').mockImplementation(() => {
        throw new Error('Public retain must not be used.');
      });
      vi.spyOn(raw, 'read').mockImplementation(() => {
        throw new Error('Readback must not be used.');
      });
      try {
        if (boundary === 'during-success') {
          expect(s.owner.success(id, raw)).toBe(0);
          expect(report).toHaveBeenCalledOnce();
          expect(s.owner.info()).toMatchObject({
            ready: 1,
            generation: initial.generation + 1,
          });
          const candidate = s.owner.createTiles(null);
          try {
            finish(candidate.tiles);
            expect(candidate.tiles.info().outputValidSamples).toBe(4);
          } finally {
            candidate.tiles.dispose();
          }
        } else {
          expect(() => s.owner.success(id, raw)).toThrow(/disposed/);
          expect(report).not.toHaveBeenCalled();
          expect(s.owner.info()).toEqual(initial);
        }
      } finally {
        holding.mockRestore();
        report.mockRestore();
        raw.dispose();
        s.close();
      }
    }
  );

it.each(['scalar', 'simd'] as const)(
  'returns %s detached command and progress snapshots after heap growth with explicit observation costs',
  async (variant) => {
    const s = await setup(variant);
    try {
      s.owner.pump();
      const command = s.owner.command(),
        info = s.owner.info();
      expect(command?.operation).toBe('start');
      if (command?.operation !== 'start') throw new Error('Missing START.');
      Reflect.set(command.tile.bounds, 'west', -99);
      Reflect.set(info, 'generation', -1);
      const nativeCommand = s.core.api.gm_elevation_acquisition_command,
        nativeInfo = s.core.api.gm_elevation_acquisition_info;
      vi.spyOn(
        s.core.api,
        'gm_elevation_acquisition_command'
      ).mockImplementation((pointer) => {
        const result = nativeCommand(pointer);
        s.core.memory.grow(1);
        return result;
      });
      vi.spyOn(s.core.api, 'gm_elevation_acquisition_info').mockImplementation(
        (pointer) => {
          const result = nativeInfo(pointer);
          s.core.memory.grow(1);
          return result;
        }
      );
      s.meter.enabled = true;
      const observed = s.meter.measureInput(() => ({
        command: s.owner.command(),
        info: s.owner.info(),
      }));
      expect(observed.value.command).toEqual({
        operation: 'start',
        id: 1,
        tile: { z: 1, x: 2, y: 0, bounds },
      });
      expect(observed.value.info.generation).toBe(1);
      expect(observed.measurement!.work).toMatchObject({
        acquisitionCommandOutputBytes: 56,
        acquisitionInfoOutputBytes: 128,
      });
      expect(observed.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      expect(observed.measurement!.work.terrainRequestOutputBytes ?? 0).toBe(0);
      s.meter.enabled = false;
      const unobserved = s.meter.measureInput(() => ({
        command: s.owner.command(),
        info: s.owner.info(),
      }));
      expect(unobserved.measurement).toBeUndefined();
      expect(unobserved.value).toEqual(observed.value);
      expect(command.tile.bounds.west).toBe(-99);
      expect(info.generation).toBe(-1);
    } finally {
      s.close();
    }
  }
);

for (const variant of ['scalar', 'simd'] as const)
  it.each(['command', 'info', 'success', 'createTiles'] as const)(
    `defers ${variant} acquisition disposal during a native %s callback and rejects publication`,
    async (boundary) => {
      const s = await setup(variant),
        raw = decoded(s.core, '42,42\n42,42'),
        id = begin(s.owner);
      const original = {
        command: s.core.api.gm_elevation_acquisition_command,
        info: s.core.api.gm_elevation_acquisition_info,
        success: s.core.api.gm_elevation_acquisition_success,
        createTiles: s.core.api.gm_elevation_acquisition_create_tiles,
      };
      let busyChecked = false;
      const interrupt = (): void => {
        expect(() => s.owner.retry()).toThrow(/busy/);
        busyChecked = true;
        s.owner.release();
        expect(s.core.getElevationMemory().currentBytes).toBeGreaterThan(0);
      };
      if (boundary === 'command')
        vi.spyOn(
          s.core.api,
          'gm_elevation_acquisition_command'
        ).mockImplementation((pointer) => {
          const result = original.command(pointer);
          interrupt();
          return result;
        });
      if (boundary === 'info')
        vi.spyOn(
          s.core.api,
          'gm_elevation_acquisition_info'
        ).mockImplementation((pointer) => {
          const result = original.info(pointer);
          interrupt();
          return result;
        });
      if (boundary === 'success')
        vi.spyOn(
          s.core.api,
          'gm_elevation_acquisition_success'
        ).mockImplementation((...args) => {
          const result = original.success(...args);
          interrupt();
          return result;
        });
      if (boundary === 'createTiles')
        vi.spyOn(
          s.core.api,
          'gm_elevation_acquisition_create_tiles'
        ).mockImplementation((...args) => {
          const result = original.createTiles(...args);
          interrupt();
          return result;
        });
      try {
        expect(() => {
          if (boundary === 'command') s.owner.command();
          else if (boundary === 'info') s.owner.info();
          else if (boundary === 'success') s.owner.success(id, raw);
          else s.owner.createTiles(null);
        }).toThrow(/disposed/);
        expect(busyChecked).toBe(true);
        expect(raw.info().references).toBe(1);
        expect(() => s.owner.info()).toThrow(/disposed/);
      } finally {
        vi.restoreAllMocks();
        raw.dispose();
        s.close();
      }
    }
  );

it.each(['scalar', 'simd'] as const)(
  'recovers %s unchanged live acquisition after native allocation and reference refusals',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42');
    try {
      const initialBytes = s.core.getElevationMemory().currentBytes;
      const create = vi
        .spyOn(s.core.api, 'gm_elevation_acquisition_create')
        .mockReturnValueOnce(0);
      expect(() => createElevationAcquisition(s.core, settings)).toThrow(
        /allocation/
      );
      expect(s.core.getElevationMemory().currentBytes).toBe(initialBytes);
      create.mockRestore();
      const initial = s.owner.info();
      const pump = vi
        .spyOn(s.core.api, 'gm_elevation_acquisition_pump')
        .mockReturnValueOnce(-2);
      expect(() => s.owner.pump()).toThrow(/-2/);
      expect(s.owner.info()).toEqual(initial);
      pump.mockRestore();
      const id = begin(s.owner),
        active = s.owner.info();
      const retain = vi
        .spyOn(s.core.api, 'gm_elevation_samples_retain')
        .mockReturnValueOnce(0);
      expect(() => s.owner.success(id, raw)).toThrow(/retain/);
      expect(s.owner.info()).toEqual(active);
      expect(raw.info().references).toBe(1);
      retain.mockRestore();
      const success = vi
        .spyOn(s.core.api, 'gm_elevation_acquisition_success')
        .mockReturnValueOnce(-3);
      expect(() => s.owner.success(id, raw)).toThrow(/-3/);
      expect(raw.info().references).toBe(1);
      expect(s.owner.info()).toEqual(active);
      success.mockRestore();
      expect(s.owner.success(id, raw)).toBe(0);
      expect(s.owner.settle(id)).toBe(0);
      const captured = s.owner.info(),
        bytes = s.core.getElevationMemory().currentBytes;
      const tiles = vi
        .spyOn(s.core.api, 'gm_elevation_acquisition_create_tiles')
        .mockReturnValueOnce(0);
      expect(() => s.owner.createTiles(null)).toThrow(/allocation/);
      expect(s.owner.info()).toEqual(captured);
      expect(s.core.getElevationMemory().currentBytes).toBe(bytes);
      tiles.mockRestore();
      const candidate = s.owner.createTiles(null);
      try {
        finish(candidate.tiles);
        expect(candidate.tiles.info().outputValidSamples).toBe(4);
      } finally {
        candidate.tiles.dispose();
      }
    } finally {
      vi.restoreAllMocks();
      raw.dispose();
      s.close();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s candidate generations and immutable payloads independent across retry, removal and late completion',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42');
    const candidates: ElevationTiles[] = [];
    try {
      const id = begin(s.owner);
      s.owner.success(id, raw);
      s.owner.settle(id);
      const first = s.owner.createTiles(null);
      candidates.push(first.tiles);
      finish(first.tiles);
      const unchanged = s.owner.createTiles(first.tiles);
      candidates.push(unchanged.tiles);
      expect(unchanged.generation).toBe(first.generation);
      s.owner.retry();
      const replacement = begin(s.owner);
      s.owner.clear();
      expect(s.owner.success(replacement, raw)).toBe(2);
      expect(s.owner.ack('abort', replacement)).toBe(0);
      expect(s.owner.settle(replacement)).toBe(0);
      const empty = s.owner.createTiles(first.tiles);
      candidates.push(empty.tiles);
      expect(empty.generation).toBeGreaterThan(first.generation);
      s.owner.release();
      raw.dispose();
      finish(unchanged.tiles);
      finish(empty.tiles);
      expect(unchanged.tiles.info()).toMatchObject({
        reusedGrids: 1,
        outputValidSamples: 4,
      });
      expect(empty.tiles.info()).toMatchObject({
        tileCount: 0,
        outputValidSamples: 0,
      });
      expect(first.tiles.info().outputValidSamples).toBe(4);
    } finally {
      candidates.forEach((value) => value.dispose());
      raw.dispose();
      s.close();
    }
  }
);

for (const variant of ['scalar', 'simd'] as const)
  it.each(['native-return', 'scratch-release'] as const)(
    `keeps ${variant} previous Tiles independent when their lease closes at %s`,
    async (boundary) => {
      const s = await setup(variant),
        raw = decoded(s.core, '42,42\n42,42');
      let previous: ElevationTiles | undefined,
        candidate: ElevationTiles | undefined;
      try {
        const id = begin(s.owner);
        s.owner.success(id, raw);
        s.owner.settle(id);
        previous = s.owner.createTiles(null).tiles;
        finish(previous);
        const baseline = s.core.getElevationMemory().currentBytes;
        const create = s.core.api.gm_elevation_acquisition_create_tiles,
          free = s.core.api.free;
        let returned = false;
        vi.spyOn(
          s.core.api,
          'gm_elevation_acquisition_create_tiles'
        ).mockImplementation((...args) => {
          const result = create(...args);
          returned = true;
          if (boundary === 'native-return') previous!.dispose();
          return result;
        });
        vi.spyOn(s.core.api, 'free').mockImplementation((pointer) => {
          free(pointer);
          if (returned && boundary === 'scratch-release') {
            returned = false;
            previous!.dispose();
          }
        });
        if (boundary === 'native-return') {
          expect(() => s.owner.createTiles(previous!)).toThrow(/disposed/);
          expect(s.core.getElevationMemory().currentBytes).toBeLessThan(
            baseline
          );
          expect(s.owner.info()).toMatchObject({ ready: 1, generation: 2 });
        } else {
          candidate = s.owner.createTiles(previous).tiles;
          finish(candidate);
          expect(candidate.info()).toMatchObject({
            reusedGrids: 1,
            outputValidSamples: 4,
          });
        }
      } finally {
        vi.restoreAllMocks();
        candidate?.dispose();
        previous?.dispose();
        raw.dispose();
        s.close();
      }
    }
  );

for (const variant of ['scalar', 'simd'] as const)
  it.each([
    { after: false, action: 'throw' },
    { after: true, action: 'throw' },
    { after: false, action: 'dispose' },
    { after: true, action: 'dispose' },
  ] as const)(
    `reclaims ${variant} detached Tiles when WeakMap registration $action runs after insertion $after`,
    async ({ after, action }) => {
      const s = await setup(variant),
        raw = decoded(s.core, '42,42\n42,42');
      const id = begin(s.owner);
      s.owner.success(id, raw);
      s.owner.settle(id);
      const baseline = s.core.getElevationMemory(),
        state = s.owner.info();
      const original = WeakMap.prototype.set,
        failure = new Error('Tile registration failed.');
      let intercepted = false;
      try {
        WeakMap.prototype.set = function (key: object, value: unknown) {
          if (
            !intercepted &&
            key &&
            typeof key === 'object' &&
            'getGrid' in key &&
            'step' in key &&
            'dispose' in key &&
            typeof key.dispose === 'function' &&
            value &&
            typeof value === 'object' &&
            'memory' in value &&
            value.memory === s.core.memory
          ) {
            intercepted = true;
            if (after) original.call(this, key, value);
            if (action === 'throw') throw failure;
            key.dispose();
            if (!after) original.call(this, key, value);
            return this;
          }
          return original.call(this, key, value);
        };
        let thrown: unknown;
        try {
          s.owner.createTiles(null);
        } catch (error) {
          thrown = error;
        }
        WeakMap.prototype.set = original;
        expect(intercepted).toBe(true);
        if (action === 'throw') expect(thrown).toBe(failure);
        else expect(thrown).toBeInstanceOf(Error);
        expect(s.owner.info()).toEqual(state);
        expect(s.core.getElevationMemory().currentBytes).toBe(
          baseline.currentBytes
        );
        const retried = s.owner.createTiles(null);
        try {
          finish(retried.tiles);
          expect(retried.tiles.info().outputValidSamples).toBe(4);
        } finally {
          retried.tiles.dispose();
        }
      } finally {
        WeakMap.prototype.set = original;
        raw.dispose();
        s.close();
      }
    }
  );

for (const variant of ['scalar', 'simd'] as const)
  it.each(['throw', 'dispose'] as const)(
    `does not publish ${variant} candidate owners when the generation measurement hook performs %s`,
    async (action) => {
      const s = await setup(variant),
        raw = decoded(s.core, '42,42\n42,42');
      const id = begin(s.owner);
      s.owner.success(id, raw);
      s.owner.settle(id);
      const before = s.core.getElevationMemory().currentBytes,
        work = s.meter.work;
      const failure = new Error('Generation observation refused.');
      vi.spyOn(s.meter, 'work').mockImplementation((name, amount) => {
        work(name, amount);
        if (name === 'acquisitionGenerationOutputBytes') {
          if (action === 'dispose') s.owner.release();
          else throw failure;
        }
      });
      try {
        expect(() => s.owner.createTiles(null)).toThrow(
          action === 'throw' ? failure : /disposed/
        );
        vi.restoreAllMocks();
        if (action === 'throw') {
          expect(s.core.getElevationMemory().currentBytes).toBe(before);
          const next = s.owner.createTiles(null);
          try {
            finish(next.tiles);
            expect(next.tiles.info().outputValidSamples).toBe(4);
          } finally {
            next.tiles.dispose();
          }
        } else expect(raw.info().references).toBe(1);
      } finally {
        vi.restoreAllMocks();
        raw.dispose();
        s.close();
      }
    }
  );

it.each(['scalar', 'simd'] as const)(
  'rejects %s foreign, forged, closed, pending and busy previous snapshots without changing acquired samples',
  async (variant) => {
    const s = await setup(variant),
      other = await createCore(variant),
      raw = decoded(s.core, '42,42\n42,42');
    const foreign = createElevationTiles(
      other,
      {
        width: 2,
        height: 2,
        tilingScheme: 'equirectangular',
        sampleLocation: 'nodes',
      },
      [],
      null
    );
    finish(foreign);
    let previous: ElevationTiles | undefined,
      pending: ElevationTiles | undefined,
      closed: ElevationTiles | undefined;
    try {
      const id = begin(s.owner);
      s.owner.success(id, raw);
      s.owner.settle(id);
      previous = s.owner.createTiles(null).tiles;
      finish(previous);
      pending = s.owner.createTiles(null).tiles;
      closed = s.owner.createTiles(null).tiles;
      closed.dispose();
      const state = s.owner.info(),
        baseline = s.core.getElevationMemory().currentBytes;
      for (const value of [
        foreign,
        { ...previous },
        Object.create(previous),
        pending,
        closed,
      ]) {
        expect(() => s.owner.createTiles(value)).toThrow(Error);
        expect(s.owner.info()).toEqual(state);
        expect(s.core.getElevationMemory().currentBytes).toBe(baseline);
      }
      const nativeInfo = s.core.api.gm_elevation_tiles_info;
      let checked = false;
      vi.spyOn(s.core.api, 'gm_elevation_tiles_info').mockImplementation(
        (pointer) => {
          expect(() => s.owner.createTiles(previous!)).toThrow(/busy/);
          checked = true;
          return nativeInfo(pointer);
        }
      );
      expect(previous.info().status).toBe(1);
      expect(checked).toBe(true);
      vi.restoreAllMocks();
      const next = s.owner.createTiles(previous);
      try {
        finish(next.tiles);
        expect(next.tiles.info().reusedGrids).toBe(1);
      } finally {
        next.tiles.dispose();
      }
    } finally {
      vi.restoreAllMocks();
      pending?.dispose();
      closed?.dispose();
      previous?.dispose();
      foreign.dispose();
      raw.dispose();
      s.close();
    }
    expect(other.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies %s fixed settings and candidate generations while native creation grows the heap without reading sample payloads',
  async (variant) => {
    const s = await setup(variant),
      raw = decoded(s.core, '42,42\n42,42');
    let observed: ElevationTiles | undefined,
      unobserved: ElevationTiles | undefined;
    const values = vi
      .spyOn(s.core.api, 'gm_elevation_samples_values')
      .mockImplementation(() => {
        throw new Error('No value readback.');
      });
    const mask = vi
      .spyOn(s.core.api, 'gm_elevation_samples_mask')
      .mockImplementation(() => {
        throw new Error('No mask readback.');
      });
    try {
      s.meter.enabled = true;
      const creation = s.meter.measureInput(() =>
        createElevationAcquisition(s.core, settings)
      );
      creation.value.release();
      expect(creation.measurement!.work.acquisitionSettingsInputBytes).toBe(56);
      const id = begin(s.owner);
      s.owner.success(id, raw);
      s.owner.settle(id);
      const create = s.core.api.gm_elevation_acquisition_create_tiles;
      vi.spyOn(
        s.core.api,
        'gm_elevation_acquisition_create_tiles'
      ).mockImplementation((...args) => {
        const result = create(...args);
        s.core.memory.grow(1);
        return result;
      });
      const on = s.meter.measureInput(() => s.owner.createTiles(null));
      observed = on.value.tiles;
      expect(on.value.generation).toBe(2);
      expect(on.measurement!.work.acquisitionGenerationOutputBytes).toBe(8);
      expect(on.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      finish(observed);
      s.meter.enabled = false;
      const off = s.meter.measureInput(() => s.owner.createTiles(null));
      unobserved = off.value.tiles;
      finish(unobserved);
      expect(off.measurement).toBeUndefined();
      expect(off.value.generation).toBe(on.value.generation);
      expect(unobserved.info()).toEqual(observed.info());
      expect(values).not.toHaveBeenCalled();
      expect(mask).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      observed?.dispose();
      unobserved?.dispose();
      raw.dispose();
      s.close();
    }
  }
);
