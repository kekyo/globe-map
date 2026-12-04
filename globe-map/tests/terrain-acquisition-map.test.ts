// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createTerrain } from '../src/terrain.ts';
import { createMeter } from '../src/measurement.ts';
import { defaultQuality } from '../src/quality.ts';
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
const coverage = {
  sourceId: 'dem',
  revision: 'coverage',
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 100,
  retainPrevious: false,
  grids: [{ id: 'coverage', parentId: null, level: 0, bounds, grid: null }],
};
const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;

it.each(['scalar', 'simd'] as const)(
  'updates %s acquisition directly from the map and admits independent completed terrain',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      meter = createMeter(() => 0);
    meter.enabled = true;
    const scope = attachHeightGridFactory(factory, undefined, meter),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const terrain = createTerrain(core, 'sphere');
    const rows = vi
      .spyOn(core.api, 'gm_requests_tiles')
      .mockImplementation(() => {
        throw new Error('No JS demand readback.');
      });
    try {
      engine.setTerrain(coverage);
      expect(scope.factory.createAcquisition).toBeTypeOf('function');
      const owner = scope.factory.createAcquisition(settings);
      const result = meter.measureInput(() =>
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      );
      expect(result.value).toBe(0);
      expect(result.measurement!.work.requestSelectionInputBytes).toBe(56);
      expect(result.measurement!.work.terrainRequestOutputBytes ?? 0).toBe(0);
      expect(
        result.measurement!.operations.gm_elevation_acquisition_update_requests
          .calls
      ).toBe(1);
      expect(owner.command()).toBeNull();
      expect(owner.info()).toMatchObject({
        records: 1,
        selected: true,
        generation: 1,
      });
      owner.pump();
      const command = owner.command();
      expect(command).toEqual({
        operation: 'start',
        id: 1,
        tile: { z: 1, x: 2, y: 0, bounds },
      });
      if (command?.operation !== 'start') throw new Error('Missing START.');
      owner.start(command.id);
      const bytes = new TextEncoder().encode('42,42\n42,42'),
        decoder = scope.factory.createTxt(2, 2, bytes.length);
      decoder.write(bytes);
      while (!decoder.step(64, 4)) {}
      const samples = decoder.take();
      const read = vi.spyOn(samples, 'read').mockImplementation(() => {
        throw new Error('No sample readback.');
      });
      expect(owner.success(command.id, samples)).toBe(0);
      owner.settle(command.id);
      const candidate = owner.createTiles(null);
      expect(candidate.generation).toBe(2);
      samples.release();
      decoder.release();
      owner.release();
      while (!candidate.tiles.step(16)) {}
      const entries = vi
        .spyOn(candidate.tiles, 'entries')
        .mockImplementation(() => {
          throw new Error('No JS tile rows.');
        });
      const grid = vi
        .spyOn(candidate.tiles, 'getGrid')
        .mockImplementation(() => {
          throw new Error('No per-row descriptors.');
        });
      const input = {
        sourceId: 'dem',
        revision: 'ready',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: true,
        bounds,
        tiles: candidate.tiles,
      };
      engine.setTerrain(input);
      terrain.set(input);
      candidate.tiles.release();
      expect(engine.getTerrainState()).toMatchObject({
        revision: 2,
        dataRevision: 'ready',
      });
      expect(terrain.sample(new Float64Array([45, 45]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([1]),
      });
      for (const spy of [rows, read, entries, grid])
        expect(spy).not.toHaveBeenCalled();
    } finally {
      rows.mockRestore();
      engine.dispose();
      camera.dispose();
      terrain.dispose();
      scope.dispose();
      factory.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s map selection and sibling acquisition measurement separate after root closure',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      mapMeter = createMeter(() => 0),
      ownerMeter = createMeter(() => 0);
    mapMeter.enabled = true;
    ownerMeter.enabled = true;
    const map = attachHeightGridFactory(factory, undefined, mapMeter),
      target = attachHeightGridFactory(factory, undefined, ownerMeter),
      core = map.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      const owner = target.factory.createAcquisition(settings);
      factory.release();
      engine.setTerrain(coverage);
      const measured = ownerMeter.measureInput(() =>
        mapMeter.measureInput(() =>
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        )
      );
      expect(measured.value.value).toBe(0);
      expect(
        measured.measurement!.operations
          .gm_elevation_acquisition_update_requests.calls
      ).toBe(1);
      expect(
        measured.measurement!.operations.gm_requests_select
      ).toBeUndefined();
      expect(
        measured.value.measurement!.operations.gm_requests_select.calls
      ).toBe(1);
      expect(
        measured.value.measurement!.operations
          .gm_elevation_acquisition_update_requests
      ).toBeUndefined();
      const before = owner.info();
      mapMeter.enabled = false;
      ownerMeter.enabled = false;
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(1);
      expect(owner.info()).toEqual(before);
      expect(() => map.factory.createAcquisition(settings)).toThrow(/closed/);
      const candidate = owner.createTiles(null);
      while (!candidate.tiles.step(16)) {}
      expect(candidate.tiles.info().tileCount).toBe(1);
      candidate.tiles.release();
    } finally {
      engine.dispose();
      camera.dispose();
      target.dispose();
      map.dispose();
      factory.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s forged, foreign and closed public acquisitions before map selection',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(
        factory,
        undefined,
        createMeter(() => 0)
      ),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const select = vi.spyOn(core.api, 'gm_requests_select');
    try {
      engine.setTerrain(coverage);
      const owner = scope.factory.createAcquisition(settings),
        closed = scope.factory.createAcquisition(settings),
        before = owner.info();
      closed.release();
      for (const invalid of [
        { ...owner },
        new Proxy(owner, {}),
        foreign.createAcquisition(settings),
        closed,
      ]) {
        expect(() =>
          engine.updateTerrainAcquisition(camera, invalid, 1, defaultQuality)
        ).toThrow();
        expect(owner.info()).toEqual(before);
      }
      expect(select).not.toHaveBeenCalled();
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(0);
    } finally {
      select.mockRestore();
      engine.dispose();
      camera.dispose();
      scope.dispose();
      factory.release();
      foreign.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'clears %s demand explicitly when terrain is disabled and retains a started slot until settle',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(
        factory,
        undefined,
        createMeter(() => 0)
      ),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      const owner = scope.factory.createAcquisition(settings);
      engine.setTerrain(coverage);
      engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality);
      owner.pump();
      const command = owner.command()!;
      owner.start(command.id);
      engine.setTerrain(null);
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(0);
      expect(owner.info()).toMatchObject({
        records: 0,
        selected: true,
        limited: false,
        unsettled: 1,
        started: 1,
      });
      expect(owner.command()).toEqual({ operation: 'abort', id: command.id });
      owner.ack('abort', command.id);
      expect(owner.info().unsettled).toBe(1);
      owner.settle(command.id);
      expect(owner.info().unsettled).toBe(0);
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(1);
      expect(owner.command()).toBeNull();
      // A staged facade may explicitly clear without consulting the still-active map.
      engine.setTerrain(coverage);
      engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality);
      expect(owner.info().records).toBe(1);
      owner.clear();
      expect(owner.info().records).toBe(0);
      expect(engine.getTerrainState().active).toBe(true);
    } finally {
      engine.dispose();
      camera.dispose();
      scope.dispose();
      factory.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(
  (['scalar', 'simd'] as const).flatMap((wasm) =>
    (
      [
        'selection',
        'admission-source',
        'accepted-source',
        'accepted-target',
      ] as const
    ).map((phase) => ({ wasm, phase }))
  )
)(
  'pins $wasm requests through $phase disposal and distinguishes accepted demand from pre-admission closure',
  async ({ wasm, phase }) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(
        factory,
        undefined,
        createMeter(() => 0)
      ),
      core = scope.core;
    const target =
      phase === 'accepted-target'
        ? scope
        : attachHeightGridFactory(
            factory,
            undefined,
            createMeter(() => 0)
          );
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const owner = target.factory.createAcquisition(settings),
      before = owner.info();
    const originalSelect = core.api.gm_requests_select,
      originalUpdate = target.core.api.gm_elevation_acquisition_update_requests;
    let pointer = 0;
    const destroy = vi.spyOn(core.api, 'gm_requests_destroy');
    const select = vi
      .spyOn(core.api, 'gm_requests_select')
      .mockImplementation((...args) => {
        pointer = args[0];
        const status = originalSelect(...args);
        if (phase === 'selection') {
          engine.dispose();
          expect(
            destroy.mock.calls.filter((call) => call[0] === pointer)
          ).toHaveLength(0);
        }
        return status;
      });
    const update = vi
      .spyOn(target.core.api, 'gm_elevation_acquisition_update_requests')
      .mockImplementation((...args) => {
        if (phase === 'admission-source') engine.dispose();
        expect(
          destroy.mock.calls.filter((call) => call[0] === pointer)
        ).toHaveLength(0);
        const status = originalUpdate(...args);
        engine.dispose();
        if (phase === 'accepted-target') scope.dispose();
        expect(
          destroy.mock.calls.filter((call) => call[0] === pointer)
        ).toHaveLength(0);
        return status;
      });
    try {
      engine.setTerrain(coverage);
      if (phase === 'selection') {
        expect(() =>
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        ).toThrow(/disposed/);
        expect(update).not.toHaveBeenCalled();
        expect(owner.info()).toEqual(before);
      } else if (phase === 'accepted-target') {
        expect(() =>
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        ).toThrow(/disposed/);
        expect(() => owner.info()).toThrow(/disposed/);
        expect(update).toHaveBeenCalledTimes(1);
      } else {
        expect(
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        ).toBe(0);
        expect(owner.info()).toMatchObject({ records: 1, generation: 1 });
        owner.pump();
        expect(owner.command()?.operation).toBe('start');
        expect(update).toHaveBeenCalledTimes(1);
      }
      expect(
        destroy.mock.calls.filter((call) => call[0] === pointer)
      ).toHaveLength(1);
    } finally {
      select.mockRestore();
      update.mockRestore();
      destroy.mockRestore();
      engine.dispose();
      camera.dispose();
      target.dispose();
      scope.dispose();
      factory.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s reentry during native selection and keeps demand stable after native refusal',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(
        factory,
        undefined,
        createMeter(() => 0)
      ),
      core = scope.core;
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'sphere'
    );
    const camera = createCamera(
      core,
      { lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const owner = scope.factory.createAcquisition(settings),
      other = scope.factory.createAcquisition(settings);
    const original = core.api.gm_requests_select;
    const select = vi
      .spyOn(core.api, 'gm_requests_select')
      .mockImplementation((...args) => {
        expect(() => owner.retry()).toThrow(/busy/);
        expect(() => owner.info()).toThrow(/busy/);
        expect(() =>
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        ).toThrow(/busy/);
        expect(() =>
          engine.updateTerrainAcquisition(camera, other, 1, defaultQuality)
        ).toThrow(/busy/);
        expect(() =>
          engine.getTerrainTileRequests(
            camera,
            {
              tilingScheme: settings.tilingScheme,
              tileSize: 2,
              minZoom: 1,
              maxZoom: 1,
              bounds,
            },
            1,
            defaultQuality
          )
        ).toThrow(/busy/);
        core.memory.grow(1);
        return original(...args);
      });
    try {
      engine.setTerrain(coverage);
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(0);
      expect(other.info()).toMatchObject({ selected: false, records: 0 });
      const before = owner.info();
      const update = vi
        .spyOn(core.api, 'gm_elevation_acquisition_update_requests')
        .mockReturnValue(-2);
      try {
        expect(() =>
          engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
        ).toThrow(/-2/);
        expect(owner.info()).toEqual(before);
      } finally {
        update.mockRestore();
      }
      expect(
        engine.updateTerrainAcquisition(camera, owner, 1, defaultQuality)
      ).toBe(1);
    } finally {
      select.mockRestore();
      engine.dispose();
      camera.dispose();
      scope.dispose();
      factory.release();
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);
