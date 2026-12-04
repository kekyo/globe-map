// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridDescriptor,
  HeightGridFactory,
} from '../src/height-grid-factory-types.ts';
import * as terrainModule from '../src/terrain.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
import { createMeter } from '../src/measurement.ts';

const geometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  halo: 0 as const,
  bounds: { west: -1, north: 1, east: 1, south: -1 },
};
const descriptor = (factory: HeightGridFactory, text = '0,10\n30,80') => {
  const bytes = new TextEncoder().encode(text),
    job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(32, 3)) {}
    const raw = job.take();
    try {
      return factory.createGrid(raw, geometry);
    } finally {
      raw.release();
    }
  } finally {
    job.release();
  }
};
const shared = (data: HeightGridDescriptor, id = 'tile') => ({
  sourceId: 'source',
  id,
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters' as const,
  data,
});
const legacy = (height: number): HeightGrid => ({
  sourceId: 'source',
  id: 'tile',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  ...geometry,
  values: new Float32Array(4).fill(height),
  validity: new Uint8Array(4).fill(1),
});
const collection = (data: HeightGridDescriptor | null): TerrainGridSet => ({
  sourceId: 'source',
  revision: '2',
  verticalReference: 'sphere',
  minimumMeters: -100,
  maximumMeters: 100,
  retainPrevious: true,
  grids: [
    {
      id: 'tile',
      parentId: null,
      level: 0,
      bounds: geometry.bounds,
      grid: data ? shared(data) : null,
    },
  ],
});

it.each(['scalar', 'simd'] as const)(
  'shares %s terrain with independent owners after the public factory closes',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      meter = createMeter(() => 0),
      scope = attachHeightGridFactory(factory, undefined, meter),
      core = scope.core,
      a = terrainModule.createTerrain(core, 'sphere'),
      b = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory);
    const info = vi.spyOn(data, 'info').mockImplementation(() => {
      throw new Error('Public info');
    });
    meter.enabled = true;
    try {
      const measured = meter.measureInput(() => {
        a.set(shared(data));
        b.set(shared(data));
      });
      expect(measured.measurement!.work.gridCopiedBytes ?? 0).toBe(0);
      expect(measured.measurement!.work.gridValidatedSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridRangeSamples ?? 0).toBe(0);
      expect(measured.measurement!.work.gridWasmInputBytes ?? 0).toBe(0);
      expect(info).not.toHaveBeenCalled();
      factory.release();
      expect(
        a.sample(new Float64Array([-1, -1, 1, 1, -1, -1])).heights
      ).toEqual(new Float64Array([0, 30, 80]));
      expect(core.getElevationMemory().sampleBlocks).toBe(1);
      expect(core.getHeightGridMemory().ownedPayloadBytes).toBe(0);
      a.dispose();
      expect(b.sample(new Float64Array([1, -1])).heights[0]).toBe(80);
    } finally {
      info.mockRestore();
      a.dispose();
      b.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'prepares %s clones once and rejects reuse, foreign owners and closed targets',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory);
    try {
      const { terrain: prepared, related } = terrainModule.prepareTerrainInput(
        core,
        shared(data),
        'sphere',
        () => 'ready'
      );
      expect(related).toBe('ready');
      expect(prepared.maximumMeters).toBe(80);
      data.release();
      try {
        terrain.setPrepared(prepared);
        expect(() => terrain.setPrepared(prepared)).toThrow();
        expect(terrain.sample(new Float64Array([1, -1])).heights[0]).toBe(80);
      } finally {
        prepared.dispose();
      }
      const next = descriptor(factory);
      const { terrain: refused } = terrainModule.prepareTerrainInput(
        core,
        shared(next),
        'sphere',
        () => undefined
      );
      terrain.dispose();
      expect(() => terrain.setPrepared(refused)).toThrow(/disposed/);
      refused.dispose();
      next.release();
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s old terrain when snapshot getters or clone callbacks close their inputs',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = terrainModule.createTerrain(core, 'sphere');
    terrain.set(legacy(7));
    const previous = terrain.state.getSnapshot();
    try {
      for (const phase of ['getter', 'before', 'clone', 'target']) {
        const data = descriptor(factory),
          input = shared(data);
        const clone = core.api.gm_height_grid_clone_shared;
        let injected = false;
        const spy = vi
          .spyOn(core.api, 'gm_height_grid_clone_shared')
          .mockImplementation((pointer) => {
            injected = true;
            if (phase === 'clone') data.release();
            if (phase === 'target') terrain.dispose();
            return clone(pointer);
          });
        if (phase === 'getter')
          Object.defineProperty(input, 'revision', {
            get: () => {
              data.release();
              return '1';
            },
          });
        try {
          if (phase === 'before')
            expect(() =>
              terrainModule.prepareTerrainInput(core, input, 'sphere', () =>
                data.release()
              )
            ).toThrow(/disposed/);
          else expect(() => terrain.set(input)).toThrow(/disposed/);
          expect(injected).toBe(phase === 'clone' || phase === 'target');
          if (phase !== 'target') {
            expect(terrain.state.getSnapshot()).toBe(previous);
            expect(terrain.sample(new Float64Array([0, 0])).heights[0]).toBe(7);
          }
        } finally {
          spy.mockRestore();
          data.release();
        }
      }
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies every %s legacy family before the first shared clone grows the heap',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory),
      storage = core.allocate(40);
    core.floats(storage, 8).set([9, 9, 9, 9, 50, 50, 50, 50]);
    new Uint8Array(core.memory.buffer, storage + 32, 8).fill(1);
    const old = {
      ...legacy(9),
      values: core.floats(storage, 4),
      validity: new Uint8Array(core.memory.buffer, storage + 32, 4),
    };
    const correction = core.floats(storage + 16, 4),
      clone = core.api.gm_height_grid_clone_shared;
    const spy = vi
      .spyOn(core.api, 'gm_height_grid_clone_shared')
      .mockImplementation((pointer) => {
        core.memory.grow(1);
        return clone(pointer);
      });
    const set: TerrainGridSet = {
      ...collection(data),
      grids: [
        {
          id: 'root',
          parentId: null,
          level: 0,
          bounds: geometry.bounds,
          grid: shared(data, 'root'),
        },
        {
          id: 'tile',
          parentId: 'root',
          level: 1,
          bounds: geometry.bounds,
          grid: old,
        },
      ],
    };
    try {
      const { terrain: prepared, related } = terrainModule.prepareTerrainInput(
        core,
        set,
        'sphere',
        () => correction.slice()
      );
      try {
        terrain.setPrepared(prepared);
      } finally {
        prepared.dispose();
      }
      expect(related).toEqual(new Float32Array([50, 50, 50, 50]));
      expect(terrain.sample(new Float64Array([0, 0])).heights[0]).toBe(9);
    } finally {
      spy.mockRestore();
      core.api.free(storage);
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'borrows repeated %s leases once while cloning every collection entry',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory),
      retained = data.retain();
    try {
      const set: TerrainGridSet = {
        ...collection(data),
        grids: [data, data, retained].map((value, i) => ({
          id: String(i),
          parentId: i ? String(i - 1) : null,
          level: i,
          bounds: geometry.bounds,
          grid: shared(value, String(i)),
        })),
      };
      terrain.set(set);
      expect(core.getHeightGridMemory().descriptors).toBe(5);
      expect(terrain.sample(new Float64Array([1, -1])).heights[0]).toBe(80);
      terrain.set({
        ...set,
        grids: set.grids.slice(0, 2),
        retainPrevious: false,
      });
      expect(core.getHeightGridMemory().descriptors).toBe(4);
    } finally {
      retained.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s previous, parent, missing and guaranteed-range semantics',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory, '42,42\n42,42'),
      missing = descriptor(factory, 'e,e\ne,e'),
      partial = descriptor(factory, '-0,e\ne,e');
    try {
      terrain.set(collection(data));
      terrain.set(collection(partial));
      expect(terrain.sample(new Float64Array([-1, 1, 1, -1]))).toEqual({
        heights: new Float64Array([0, 42]),
        statuses: new Uint8Array([1, 4]),
      });
      terrain.set(collection(null));
      expect(terrain.sample(new Float64Array([1, -1])).statuses[0]).toBe(2);
      const previous = terrain.state.getSnapshot();
      expect(() =>
        terrain.set({ ...collection(data), maximumMeters: 10 })
      ).toThrow(/bounds/);
      expect(terrain.state.getSnapshot()).toBe(previous);
      terrain.set({
        ...collection(missing),
        retainPrevious: false,
        minimumMeters: 1,
        maximumMeters: 2,
      });
      expect(terrain.state.getSnapshot().validSamples).toBe(0);
      expect(terrain.sample(new Float64Array([0, 0])).statuses[0]).toBe(2);
      terrain.set({
        ...collection(null),
        retainPrevious: false,
        grids: [
          {
            id: 'parent',
            parentId: null,
            level: 0,
            bounds: geometry.bounds,
            grid: shared(data, 'parent'),
          },
          {
            id: 'tile',
            parentId: 'parent',
            level: 1,
            bounds: geometry.bounds,
            grid: null,
          },
        ],
      });
      expect(terrain.sample(new Float64Array([0, 0]))).toEqual({
        heights: new Float64Array([42]),
        statuses: new Uint8Array([5]),
      });
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s forged, foreign, disposed and ambiguous shared terrain before adoption',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      foreign = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory),
      other = descriptor(foreign),
      closed = data.retain();
    closed.release();
    terrain.set(legacy(11));
    const before = terrain.state.getSnapshot(),
      memory = core.getHeightGridMemory(),
      clone = vi.spyOn(core.api, 'gm_height_grid_clone_shared');
    try {
      for (const bad of [
        shared({ ...data }),
        shared(other),
        shared(closed),
        { ...shared(data), values: new Float32Array(4) },
        { ...shared(data), unit: 'feet' },
        { ...shared(data), verticalReference: 'other' },
        { ...shared(data), data: null },
      ])
        expect(() => terrain.set(bad as never)).toThrow();
      expect(clone).not.toHaveBeenCalled();
      expect(terrain.state.getSnapshot()).toBe(before);
      expect(core.getHeightGridMemory()).toEqual(memory);
      terrain.set(shared(data));
    } finally {
      clone.mockRestore();
      terrain.dispose();
      scope.dispose();
      factory.release();
      foreign.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reclaims every %s candidate after clone, JavaScript admission and native replacement failures',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory);
    terrain.set(legacy(7));
    const previous = terrain.state.getSnapshot(),
      memory = core.getHeightGridMemory(),
      original = core.api.gm_height_grid_clone_shared,
      set: TerrainGridSet = {
        ...collection(data),
        grids: [0, 1].map((i) => ({
          id: String(i),
          parentId: i ? '0' : null,
          level: i,
          bounds: geometry.bounds,
          grid: shared(data, String(i)),
        })),
      };
    try {
      let calls = 0;
      const failClone = vi
        .spyOn(core.api, 'gm_height_grid_clone_shared')
        .mockImplementation((pointer) =>
          ++calls === 2 ? 0 : original(pointer)
        );
      try {
        expect(() => terrain.set(set)).toThrow(/clone/);
      } finally {
        failClone.mockRestore();
      }
      expect(calls).toBe(2);
      expect(core.getHeightGridMemory()).toEqual(memory);
      for (const after of [false, true]) {
        const insert = WeakMap.prototype.set,
          rejected = new Error('Prepared registration rejected');
        let hit = false,
          error: unknown;
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          key,
          value
        ) {
          if (
            value?.snapshot &&
            value?.memory === core.memory &&
            value?.status === 'pending'
          ) {
            hit = true;
            if (after) insert.call(this, key, value);
            throw rejected;
          }
          return insert.call(this, key, value);
        };
        try {
          terrain.set(set);
        } catch (failure) {
          error = failure;
        } finally {
          WeakMap.prototype.set = insert;
        }
        expect(hit).toBe(true);
        expect(error).toBe(rejected);
        expect(core.getHeightGridMemory()).toEqual(memory);
      }
      const replace = vi
        .spyOn(core.api, 'gm_terrain_replace_identified_set')
        .mockReturnValueOnce(0);
      try {
        expect(() => terrain.set(set)).toThrow(/hierarchy/);
      } finally {
        replace.mockRestore();
      }
      expect(core.getHeightGridMemory()).toEqual(memory);
      const allocation = vi
        .spyOn(core, 'allocate')
        .mockImplementationOnce(() => {
          throw new Error('Scratch rejected');
        });
      try {
        expect(() => terrain.set(set)).toThrow(/Scratch/);
      } finally {
        allocation.mockRestore();
      }
      expect(core.getHeightGridMemory()).toEqual(memory);
      expect(terrain.state.getSnapshot()).toBe(previous);
      expect(terrain.sample(new Float64Array([0, 0])).heights[0]).toBe(7);
      terrain.set(set);
      expect(terrain.sample(new Float64Array([1, -1])).heights[0]).toBe(80);
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s clones when preparation closes during registration or a target closes during copy',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = { ...scope.core, api: { ...scope.core.api } },
      data = descriptor(factory),
      terrain = terrainModule.createTerrain(core, 'sphere');
    const insert = WeakMap.prototype.set,
      memory = core.getHeightGridMemory();
    let hit = false,
      error: unknown;
    WeakMap.prototype.set = function (
      this: WeakMap<object, unknown>,
      key,
      value
    ) {
      const result = insert.call(this, key, value);
      if (
        value?.snapshot &&
        value?.memory === core.memory &&
        value?.status === 'pending'
      ) {
        hit = true;
        (key as terrainModule.PreparedTerrainInput).dispose();
      }
      return result;
    };
    try {
      terrainModule.prepareTerrainInput(
        core,
        shared(data),
        'sphere',
        () => undefined
      );
    } catch (failure) {
      error = failure;
    } finally {
      WeakMap.prototype.set = insert;
    }
    try {
      expect(hit).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect(core.getHeightGridMemory()).toEqual(memory);
      const { terrain: cancelled } = terrainModule.prepareTerrainInput(
          core,
          shared(data),
          'sphere',
          () => undefined
        ),
        copyValues = Uint32Array.prototype.set;
      const cancellation = vi
        .spyOn(Uint32Array.prototype, 'set')
        .mockImplementation(function (this: Uint32Array, source, offset) {
          cancelled.dispose();
          cancelled.dispose();
          expect(core.getHeightGridMemory().descriptors).toBe(
            memory.descriptors + 1
          );
          return copyValues.call(this, source, offset);
        });
      try {
        expect(() => terrain.setPrepared(cancelled)).toThrow(/disposed/);
      } finally {
        cancellation.mockRestore();
        cancelled.dispose();
      }
      expect(core.getHeightGridMemory()).toEqual(memory);
      const { terrain: prepared } = terrainModule.prepareTerrainInput(
          core,
          shared(data),
          'sphere',
          () => undefined
        ),
        write = Uint32Array.prototype.set;
      const copy = vi
        .spyOn(Uint32Array.prototype, 'set')
        .mockImplementation(function (this: Uint32Array, source, offset) {
          terrain.dispose();
          return write.call(this, source, offset);
        });
      try {
        expect(() => terrain.setPrepared(prepared)).toThrow(/disposed/);
      } finally {
        copy.mockRestore();
        prepared.dispose();
      }
      expect(core.getHeightGridMemory()).toEqual(memory);
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s scenes independent until commit and releases candidates after cancellation',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      terrain = terrainModule.createTerrain(core, 'sphere'),
      data = descriptor(factory);
    terrain.set(legacy(13));
    const before = terrain.state.getSnapshot();
    try {
      for (const commit of [false, true]) {
        const { terrain: input } = terrainModule.prepareTerrainInput(
          core,
          { ...shared(data), verticalReference: 'ellipsoid' },
          'ellipsoid',
          () => undefined
        );
        let candidate: ReturnType<typeof terrain.prepareScene> | undefined;
        try {
          candidate = terrain.prepareScene('ellipsoid', input);
          expect(terrain.state.getSnapshot()).toBe(before);
          expect(terrain.sample(new Float64Array([0, 0])).heights[0]).toBe(13);
          if (commit) {
            data.release();
            const release = candidate.commit();
            release();
            expect(terrain.state.getSnapshot().verticalReference).toBe(
              'ellipsoid'
            );
            expect(terrain.sample(new Float64Array([1, -1])).heights[0]).toBe(
              80
            );
          }
        } finally {
          candidate?.dispose();
          input.dispose();
        }
      }
    } finally {
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'charges the full %s logical payload budget even when every entry shares one sample block',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      terrain = terrainModule.createTerrain(core, 'sphere'),
      row = Array(1024).fill('1').join(','),
      bytes = new TextEncoder().encode(Array(1024).fill(row).join('\n')),
      job = factory.createTxt(1024, 1024, bytes.length);
    let data: HeightGridDescriptor | undefined;
    try {
      job.write(bytes);
      while (!job.step(65536, 16384)) {}
      const raw = job.take();
      try {
        data = factory.createGrid(raw, {
          ...geometry,
          width: 1024,
          height: 1024,
        });
      } finally {
        raw.release();
      }
      const set = (count: number): TerrainGridSet => ({
        ...collection(data!),
        retainPrevious: false,
        grids: Array.from({ length: count }, (_, i) => ({
          id: String(i),
          parentId: i ? String(i - 1) : null,
          level: i,
          bounds: geometry.bounds,
          grid: shared(data!, String(i)),
        })),
      });
      terrain.set(set(12));
      expect(core.getElevationMemory().sampleBlocks).toBe(1);
      expect(terrain.state.getSnapshot().allocatedBytes).toBeGreaterThan(
        60 * 1024 * 1024
      );
      const before = terrain.state.getSnapshot(),
        memory = core.getHeightGridMemory();
      expect(() => terrain.set(set(13))).toThrow(/64 MiB/);
      expect(core.getHeightGridMemory()).toEqual(memory);
      expect(terrain.state.getSnapshot()).toBe(before);
      terrain.set({ ...set(1), retainPrevious: true });
      expect(terrain.state.getSnapshot().previousGridCount).toBe(1);
      terrain.set(null);
    } finally {
      job.release();
      data?.release();
      terrain.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
