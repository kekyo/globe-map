// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createCore,
  createCoreFacade,
  type CoordinateCore,
} from '../src/core.ts';
import {
  createElevationTxt,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import {
  createElevationTiles,
  snapshotElevationTiles,
  type ElevationTileGeometry,
  type ElevationTileInput,
  type ElevationTiles,
} from '../src/elevation-tiles.ts';
import {
  withHeightGridDescriptors,
  type NativeHeightGridDescriptor,
} from '../src/height-grid-descriptor.ts';
import { createMeter } from '../src/measurement.ts';

const geometry: ElevationTileGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'cell-centers',
};
const decode = (core: CoordinateCore, text: string): ElevationSamples => {
  const bytes = new TextEncoder().encode(text),
    job = createElevationTxt(core, 2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(17, 3)) {}
    return job.take();
  } finally {
    job.dispose();
  }
};
const row = (
  samples: ElevationSamples | null,
  x: number
): ElevationTileInput => ({
  z: 0,
  x,
  y: 0,
  bounds: { west: -180 + x * 180, north: 90, east: x * 180, south: -90 },
  samples,
});
const complete = (tiles: ElevationTiles): void => {
  while (!tiles.step(7)) {}
};
const zero = (core: CoordinateCore): void => {
  expect(core.getElevationMemory().currentBytes).toBe(0);
  expect(core.getHeightGridMemory()).toEqual({
    descriptors: 0,
    descriptorBytes: 0,
    ownedPayloadBytes: 0,
    sharedPayloadReferenceBytes: 0,
  });
};

it.each(['scalar', 'simd'] as const)(
  'prepares bounded %s tiles without sample readback and yields independent terrain descriptors',
  async (variant) => {
    const meter = createMeter(() => 0),
      core = await createCore(variant, meter),
      raw = decode(core, '42,42\n42,42');
    const read = vi.spyOn(raw, 'read');
    meter.enabled = true;
    const measured = meter.measureInput(() =>
      createElevationTiles(core, geometry, [row(raw, 0), row(null, 1)], null)
    );
    const tiles = measured.value;
    const descriptors: NativeHeightGridDescriptor[] = [];
    const terrain = core.api.gm_terrain_create(),
      storage = core.allocate(32);
    try {
      expect(
        measured.measurement!.operations.gm_elevation_tiles_create.calls
      ).toBe(1);
      expect(measured.measurement!.work).toEqual({});
      expect(raw.info().references).toBe(2);
      expect(tiles.info()).toMatchObject({
        tileCount: 2,
        preparedTiles: 0,
        status: 0,
        missingInputs: 1,
        validInputs: 1,
        inputValidSamples: 4,
        outputGrids: 0,
        logicalPayloadBytes: 360,
        inputReferenceBytes: 20,
      });
      expect(() => tiles.getGrid(0)).toThrow(/complete/i);
      const before = tiles.info();
      for (const budget of [0, -1, 0.5, NaN, Infinity, 0x100000000])
        expect(() => tiles.step(budget)).toThrow(RangeError);
      expect(tiles.info()).toEqual(before);
      raw.dispose();
      for (let n = 1; n <= 36; n++) {
        expect(tiles.step(1)).toBe(n === 36);
        const info = tiles.info();
        expect(info.copiedInterior + info.copiedBoundary).toBe(n);
      }
      expect(tiles.step(1)).toBe(true);
      expect(tiles.info()).toMatchObject({
        preparedTiles: 2,
        status: 1,
        outputGrids: 1,
        outputValidSamples: 36,
        descriptorValidations: 1,
        haloGrids: 1,
      });
      const entries = tiles.entries();
      expect(entries[0]).toMatchObject({
        z: 0,
        x: 0,
        y: 0,
        parentIndex: -1,
        prepared: true,
        hasInput: true,
        inputValidCount: 4,
        hasOutput: true,
        outputValidCount: 36,
        reused: false,
        halo: 2,
        stride: 6,
        rows: 6,
        count: 36,
        minimum: 42,
        maximum: 42,
      });
      expect(tiles.getGrid(1)).toBeNull();
      for (const index of [-1, 2, 0.5, NaN, Infinity, 0x100000000])
        expect(() => tiles.getGrid(index)).toThrow(RangeError);
      for (let i = 0; i < 2; i++) descriptors.push(tiles.getGrid(0)!);
      expect(descriptors[0]).not.toBe(descriptors[1]);
      tiles.dispose();
      let pointer = 0;
      try {
        withHeightGridDescriptors(core, [descriptors[0]], ([input], check) => {
          pointer = core.api.gm_height_grid_clone_shared(input);
          check();
        });
        expect(core.api.gm_terrain_replace(terrain, pointer)).toBe(1);
        pointer = 0;
      } finally {
        if (pointer) core.api.gm_height_grid_destroy(pointer);
      }
      for (const descriptor of descriptors) descriptor.dispose();
      core.memory.grow(1);
      core.doubles(storage, 2).set([-90, 0]);
      expect(
        core.api.gm_terrain_sample_many(
          terrain,
          storage,
          1,
          storage + 16,
          storage + 24
        )
      ).toBe(1);
      expect(core.doubles(storage + 16, 1)[0]).toBe(42);
      expect(new Uint8Array(core.memory.buffer, storage + 24, 1)[0]).toBe(1);
      expect(read).not.toHaveBeenCalled();
    } finally {
      descriptors.forEach((value) => value.dispose());
      tiles.dispose();
      raw.dispose();
      core.api.gm_terrain_destroy(terrain);
      core.api.free(storage);
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reuses %s payload identities across leases and ordering without depending on public methods',
  async (variant) => {
    const core = await createCore(variant),
      raw = decode(core, '-0,2\ne,4'),
      alias = raw.retain(),
      equal = decode(core, '-0,2\ne,4');
    const previous = createElevationTiles(
      core,
      geometry,
      [row(raw, 0), row(alias, 1)],
      null
    );
    complete(previous);
    Object.assign(previous, {
      info: () => {
        throw new Error('Public info must not be used');
      },
      entries: () => {
        throw new Error('Public entries must not be used');
      },
    });
    const next = createElevationTiles(
      createCoreFacade(core, undefined),
      geometry,
      [row(alias, 1), row(raw, 0)],
      previous
    );
    try {
      expect(next.info().reusedGrids).toBe(2);
      complete(next);
      expect(next.info()).toMatchObject({
        descriptorValidations: 0,
        haloGrids: 0,
        copiedInterior: 0,
        copiedBoundary: 0,
      });
      previous.dispose();
      const changed = createElevationTiles(
        core,
        geometry,
        [row(equal, 0), row(raw, 1)],
        next
      );
      try {
        complete(changed);
        expect(changed.info()).toMatchObject({
          reusedGrids: 0,
          descriptorValidations: 2,
        });
      } finally {
        changed.dispose();
      }
      const originalBounds = row(alias, 1),
        changedBounds = {
          ...originalBounds,
          bounds: { ...originalBounds.bounds, west: -0 },
        };
      const signed = createElevationTiles(
        core,
        geometry,
        [row(raw, 0), changedBounds],
        next
      );
      try {
        complete(signed);
        expect(signed.info()).toMatchObject({
          reusedGrids: 1,
          descriptorValidations: 1,
        });
      } finally {
        signed.dispose();
      }
      raw.dispose();
      alias.dispose();
      equal.dispose();
      const grid = next.getGrid(0)!;
      try {
        expect(grid.info().count).toBe(36);
      } finally {
        grid.dispose();
      }
    } finally {
      next.dispose();
      previous.dispose();
      raw.dispose();
      alias.dispose();
      equal.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'protects every %s input and previous owner through native adoption and scratch release',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    for (const phase of ['before-create', 'after-create', 'scratch-free']) {
      const raw = decode(core, '42,42\n42,42'),
        alias = raw.retain();
      const previous = createElevationTiles(
        core,
        geometry,
        [row(raw, 0)],
        null
      );
      complete(previous);
      const create = core.api.gm_elevation_tiles_create,
        free = core.api.free;
      let candidate = 0,
        frees = 0;
      const close = (): void => {
        expect(() => raw.info()).toThrow(/busy/i);
        expect(() => alias.info()).toThrow(/busy/i);
        expect(() => previous.entries()).toThrow(/busy/i);
        raw.dispose();
        alias.dispose();
        previous.dispose();
        expect(core.getElevationMemory().sampleReferences).toBeGreaterThan(0);
        core.memory.grow(1);
      };
      const admission = vi
        .spyOn(core.api, 'gm_elevation_tiles_create')
        .mockImplementation((...args) => {
          if (phase === 'before-create') close();
          candidate = create(...args);
          expect(candidate).toBeGreaterThan(0);
          if (phase === 'after-create') close();
          return candidate;
        });
      const release = vi
        .spyOn(core.api, 'free')
        .mockImplementation((pointer) => {
          frees++;
          if (phase === 'scratch-free') close();
          free(pointer);
        });
      try {
        expect(() =>
          createElevationTiles(
            core,
            geometry,
            [row(raw, 0), row(alias, 1)],
            previous
          )
        ).toThrow(/disposed/i);
        expect(candidate).toBeGreaterThan(0);
        expect(frees).toBe(1);
      } finally {
        admission.mockRestore();
        release.mockRestore();
        previous.dispose();
        raw.dispose();
        alias.dispose();
      }
      zero(core);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s getter disposal without adopting stale sample handles',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    for (const phase of ['sample', 'bounds', 'array', 'throw']) {
      const raw = decode(core, '1,2\n3,4'),
        input = row(raw, 0),
        entries = [input];
      const failure = new Error('Getter refused');
      const read = () => {
        raw.dispose();
        if (phase === 'throw') throw failure;
      };
      if (phase === 'sample' || phase === 'throw')
        Object.defineProperty(input, 'samples', {
          get: () => {
            read();
            return raw;
          },
        });
      if (phase === 'bounds')
        Object.defineProperty(input.bounds, 'west', {
          get: () => {
            read();
            return -180;
          },
        });
      if (phase === 'array')
        Object.defineProperty(entries, 0, {
          get: () => {
            read();
            return input;
          },
        });
      const create = vi.spyOn(core.api, 'gm_elevation_tiles_create');
      try {
        expect(() =>
          createElevationTiles(core, geometry, entries, null)
        ).toThrow(phase === 'throw' ? failure : /disposed/i);
        expect(create).not.toHaveBeenCalled();
      } finally {
        create.mockRestore();
        raw.dispose();
      }
      zero(core);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s allocation and each metadata transfer failure without leaking scratch or owners',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '1,2\n3,4');
    const before = core.getElevationMemory().currentBytes,
      allocate = core.allocate,
      frees = vi.spyOn(core.api, 'free');
    const failure = new Error('Scratch refused');
    const denied = vi.spyOn(core, 'allocate').mockImplementationOnce(() => {
      throw failure;
    });
    expect(() =>
      createElevationTiles(core, geometry, [row(raw, 0)], null)
    ).toThrow(failure);
    denied.mockRestore();
    const growth = vi.spyOn(core, 'allocate').mockImplementation((bytes) => {
      const pointer = allocate(bytes);
      core.memory.grow(1);
      return pointer;
    });
    const growing = createElevationTiles(core, geometry, [row(raw, 0)], null);
    growing.dispose();
    growth.mockRestore();
    try {
      for (const site of [0, 1, 2])
        for (const action of ['throw', 'grow', 'dispose']) {
          const lease = raw.retain(),
            f64 = Float64Array.prototype.set,
            u32 = Uint32Array.prototype.set;
          const beforeFrees = frees.mock.calls.length;
          let call = 0;
          const trigger = (): void => {
            if (call++ !== site) return;
            if (action === 'throw') throw failure;
            if (action === 'grow') core.memory.grow(1);
            if (action === 'dispose') lease.dispose();
          };
          const floats = vi
            .spyOn(Float64Array.prototype, 'set')
            .mockImplementation(function (this: Float64Array, source, offset) {
              trigger();
              f64.call(this, source, offset);
            });
          const integers = vi
            .spyOn(Uint32Array.prototype, 'set')
            .mockImplementation(function (this: Uint32Array, source, offset) {
              trigger();
              u32.call(this, source, offset);
            });
          try {
            expect(() =>
              createElevationTiles(core, geometry, [row(lease, 0)], null)
            ).toThrow();
          } finally {
            floats.mockRestore();
            integers.mockRestore();
            lease.dispose();
          }
          expect(frees.mock.calls.length).toBe(beforeFrees + 1);
          expect(raw.info().references).toBe(1);
          expect(core.getElevationMemory().currentBytes).toBe(before);
          createElevationTiles(core, geometry, [row(raw, 0)], null).dispose();
        }
    } finally {
      frees.mockRestore();
      raw.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s tile and descriptor JavaScript registration before and after insertion',
  async (variant) => {
    const core = await createCore(variant),
      raw = decode(core, '1,2\n3,4'),
      previous = createElevationTiles(core, geometry, [row(raw, 0)], null);
    complete(previous);
    const set = WeakMap.prototype.set;
    try {
      for (const method of ['create', 'getGrid'])
        for (const after of [false, true]) {
          const before = core.getElevationMemory().currentBytes,
            descriptors = core.getHeightGridMemory(),
            failure = new Error('Registration refused');
          let caught: unknown,
            hit = false;
          WeakMap.prototype.set = function (
            this: WeakMap<object, unknown>,
            key,
            value
          ) {
            hit = true;
            if (after) set.call(this, key, value);
            throw failure;
          };
          try {
            if (method === 'create')
              createElevationTiles(core, geometry, [row(raw, 0)], previous);
            else previous.getGrid(0);
          } catch (error) {
            caught = error;
          } finally {
            WeakMap.prototype.set = set;
          }
          expect(hit).toBe(true);
          expect(caught).toBe(failure);
          expect(core.getElevationMemory().currentBytes).toBe(before);
          expect(core.getHeightGridMemory()).toEqual(descriptors);
          if (method === 'create')
            createElevationTiles(
              core,
              geometry,
              [row(raw, 0)],
              previous
            ).dispose();
          else previous.getGrid(0)!.dispose();
        }
    } finally {
      WeakMap.prototype.set = set;
      previous.dispose();
      raw.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'never publishes %s owners closed during tile or descriptor registration',
  async (variant) => {
    const core = await createCore(variant),
      set = WeakMap.prototype.set;
    for (const method of ['create', 'getGrid'])
      for (const action of ['candidate', 'input']) {
        const raw = decode(core, '1,2\n3,4'),
          previous = createElevationTiles(core, geometry, [row(raw, 0)], null);
        complete(previous);
        let caught: unknown,
          hit = false;
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          key,
          value
        ) {
          const result = set.call(this, key, value);
          if (!hit) {
            hit = true;
            if (action === 'candidate')
              (key as { dispose: () => void }).dispose();
            else if (method === 'create') raw.dispose();
            else previous.dispose();
          }
          return result;
        };
        try {
          if (method === 'create')
            createElevationTiles(core, geometry, [row(raw, 0)], previous);
          else previous.getGrid(0);
        } catch (error) {
          caught = error;
        } finally {
          WeakMap.prototype.set = set;
        }
        expect(hit).toBe(true);
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toMatch(/disposed/i);
        previous.dispose();
        raw.dispose();
        zero(core);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'defers %s native destruction during step, metadata and cloned descriptor operations',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } };
    for (const phase of ['step', 'info', 'entries', 'clone']) {
      const raw = decode(core, '1,2\n3,4'),
        tiles = createElevationTiles(core, geometry, [row(raw, 0)], null);
      if (phase !== 'step') complete(tiles);
      raw.dispose();
      const close = () => {
        expect(() => tiles.info()).toThrow(/busy/i);
        tiles.dispose();
        expect(core.getElevationMemory().currentBytes).toBeGreaterThan(0);
        core.memory.grow(1);
      };
      const step = core.api.gm_elevation_tiles_step,
        info = core.api.gm_elevation_tiles_info,
        entry = core.api.gm_elevation_tiles_tile_info,
        clone = core.api.gm_elevation_tiles_clone_grid;
      const spy =
        phase === 'step'
          ? vi
              .spyOn(core.api, 'gm_elevation_tiles_step')
              .mockImplementation((pointer, budget) => {
                close();
                return step(pointer, budget);
              })
          : phase === 'info'
            ? vi
                .spyOn(core.api, 'gm_elevation_tiles_info')
                .mockImplementation((pointer) => {
                  close();
                  return info(pointer);
                })
            : phase === 'entries'
              ? vi
                  .spyOn(core.api, 'gm_elevation_tiles_tile_info')
                  .mockImplementation((pointer, index) => {
                    close();
                    return entry(pointer, index);
                  })
              : vi
                  .spyOn(core.api, 'gm_elevation_tiles_clone_grid')
                  .mockImplementation((pointer, index) => {
                    close();
                    const result = clone(pointer, index);
                    expect(result).toBeGreaterThan(0);
                    return result;
                  });
      try {
        expect(() => {
          if (phase === 'step') tiles.step(1);
          else if (phase === 'info') tiles.info();
          else if (phase === 'entries') tiles.entries();
          else tiles.getGrid(0);
        }).toThrow(/disposed/i);
      } finally {
        spy.mockRestore();
        tiles.dispose();
      }
      zero(core);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'reads fresh %s metadata through heap growth and preserves rows on clone rejection',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '-0,-0\n-0,-0');
    const tiles = createElevationTiles(
      core,
      { ...geometry, sampleLocation: 'nodes' },
      [row(raw, 0), row(null, 1)],
      null
    );
    complete(tiles);
    const info = core.api.gm_elevation_tiles_info,
      entry = core.api.gm_elevation_tiles_tile_info,
      clone = core.api.gm_elevation_tiles_clone_grid;
    const infos = vi
      .spyOn(core.api, 'gm_elevation_tiles_info')
      .mockImplementation((pointer) => {
        const result = info(pointer);
        core.memory.grow(1);
        return result;
      });
    const entries = vi
      .spyOn(core.api, 'gm_elevation_tiles_tile_info')
      .mockImplementation((pointer, index) => {
        const result = entry(pointer, index);
        core.memory.grow(1);
        return result;
      });
    try {
      const snapshot = tiles.entries();
      Object.assign(snapshot[0].bounds, { west: 99 });
      expect(tiles.entries()[0].bounds.west).toBe(-180);
      expect(tiles.info()).toMatchObject({ tileCount: 2, status: 1 });
      const failed = vi
        .spyOn(core.api, 'gm_elevation_tiles_clone_grid')
        .mockReturnValueOnce(0);
      expect(() => tiles.getGrid(0)).toThrow(/allocation|reference/i);
      failed.mockRestore();
      const growing = vi
        .spyOn(core.api, 'gm_elevation_tiles_clone_grid')
        .mockImplementation((pointer, index) => {
          const result = clone(pointer, index);
          core.memory.grow(1);
          return result;
        });
      try {
        const descriptor = tiles.getGrid(0)!;
        expect(descriptor.info()).toMatchObject({
          count: 4,
          minimum: -0,
          maximum: -0,
        });
        descriptor.dispose();
      } finally {
        growing.mockRestore();
      }
    } finally {
      infos.mockRestore();
      entries.mockRestore();
      tiles.dispose();
      raw.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'deduplicates exact %s leases only and reserves at most 3072 metadata bytes',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '42,42\n42,42'),
      alias = raw.retain();
    const retain = vi.spyOn(core.api, 'gm_elevation_samples_retain'),
      read = vi.spyOn(raw, 'read');
    const tiles = createElevationTiles(
      core,
      geometry,
      [row(raw, 0), row(raw, 1)],
      null
    );
    expect(raw.info().references).toBe(4);
    expect(retain).not.toHaveBeenCalled();
    complete(tiles);
    const next = createElevationTiles(
      core,
      geometry,
      [row(alias, 1), row(raw, 0)],
      tiles
    );
    try {
      expect(next.info().reusedGrids).toBe(2);
      complete(next);
      expect(read).not.toHaveBeenCalled();
      const allocation = vi.spyOn(core, 'allocate');
      const many = createElevationTiles(
        core,
        geometry,
        Array.from({ length: 64 }, (_, x) => ({ ...row(null, 0), z: 5, x })),
        null
      );
      try {
        expect(allocation).toHaveBeenCalledExactlyOnceWith(3072);
        expect(many.step(1)).toBe(true);
        expect(many.info()).toMatchObject({
          tileCount: 64,
          missingInputs: 64,
          preparedTiles: 64,
          descriptorValidations: 0,
        });
      } finally {
        allocation.mockRestore();
        many.dispose();
      }
    } finally {
      retain.mockRestore();
      tiles.dispose();
      next.dispose();
      raw.dispose();
      alias.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans %s native candidates when scratch release throws and rejects mismatched interior shape',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '42,42\n42,42');
    const before = core.getElevationMemory().currentBytes;
    const create = vi.spyOn(core.api, 'gm_elevation_tiles_create');
    expect(() =>
      createElevationTiles(core, { ...geometry, width: 3 }, [row(raw, 0)], null)
    ).toThrow(RangeError);
    expect(create).not.toHaveBeenCalled();
    create.mockRestore();
    const free = core.api.free,
      failure = new Error('Scratch release callback refused');
    const releasing = vi
      .spyOn(core.api, 'free')
      .mockImplementation((pointer) => {
        free(pointer);
        throw failure;
      });
    try {
      expect(() =>
        createElevationTiles(core, geometry, [row(raw, 0)], null)
      ).toThrow(failure);
    } finally {
      releasing.mockRestore();
    }
    expect(raw.info().references).toBe(1);
    expect(core.getElevationMemory().currentBytes).toBe(before);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    const retry = createElevationTiles(core, geometry, [row(raw, 0)], null);
    complete(retry);
    retry.dispose();
    raw.dispose();
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'separates %s missing interiors, halo validity, nodes, parents and empty snapshots',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      missing = decode(core, 'e,e\ne,e'),
      valid = decode(core, '-0,-0\n-0,-0');
    const emptyAllocation = vi.spyOn(core, 'allocate');
    const empty = createElevationTiles(core, geometry, [], null);
    expect(emptyAllocation).not.toHaveBeenCalled();
    emptyAllocation.mockRestore();
    expect(empty.step(1)).toBe(true);
    expect(empty.entries()).toEqual([]);
    empty.dispose();
    const centers = createElevationTiles(
      core,
      geometry,
      [row(missing, 0), row(valid, 1)],
      null
    );
    complete(centers);
    expect(centers.entries()[0]).toMatchObject({
      inputValidCount: 0,
      outputValidCount: 24,
      minimum: -0,
      maximum: -0,
    });
    centers.dispose();
    const nodes = createElevationTiles(
      core,
      { ...geometry, sampleLocation: 'nodes' },
      [{ ...row(valid, 0), z: 1 }, row(null, 0)],
      null
    );
    try {
      expect(nodes.step(1)).toBe(true);
      expect(nodes.info()).toMatchObject({
        copiedInterior: 0,
        copiedBoundary: 0,
        descriptorValidations: 1,
      });
      expect(nodes.entries()[0]).toMatchObject({
        parentIndex: 1,
        halo: 0,
        count: 4,
        minimum: -0,
        maximum: -0,
      });
    } finally {
      nodes.dispose();
      missing.dispose();
      valid.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'snapshots %s caller metadata exactly once and rejects invalid metadata before admission',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '1,2\n3,4');
    const reads: string[] = [],
      observed = <T extends object>(value: T, prefix: string): T =>
        new Proxy(value, {
          get(target, key, receiver) {
            reads.push(`${prefix}.${String(key)}`);
            return Reflect.get(target, key, receiver);
          },
        });
    const input = row(raw, 0),
      bounds = observed(input.bounds, 'bounds');
    const snapshot = snapshotElevationTiles(observed(geometry, 'geometry'), [
      observed({ ...input, bounds }, 'entry'),
    ]);
    expect(reads.sort()).toEqual(
      [
        'geometry.width',
        'geometry.height',
        'geometry.tilingScheme',
        'geometry.sampleLocation',
        'entry.z',
        'entry.x',
        'entry.y',
        'entry.bounds',
        'entry.samples',
        'bounds.west',
        'bounds.north',
        'bounds.east',
        'bounds.south',
      ].sort()
    );
    expect(snapshot.entries[0].samples).toBe(raw);
    expect(snapshot.entries[0].bounds).not.toBe(bounds);
    const create = vi.spyOn(core.api, 'gm_elevation_tiles_create');
    try {
      for (const bad of [
        null,
        undefined,
        {},
        { ...geometry, width: 1 },
        { ...geometry, width: 1025 },
        { ...geometry, height: NaN },
        { ...geometry, sampleLocation: 'bad' },
        { ...geometry, tilingScheme: 'bad' },
      ])
        expect(() =>
          createElevationTiles(
            core,
            bad as ElevationTileGeometry,
            [input],
            null
          )
        ).toThrow(RangeError);
      for (const bad of [
        null,
        undefined,
        {},
        ...[-1, NaN, 0.5].map(
          (length) =>
            new Proxy([input], {
              get(target, key, receiver) {
                return key === 'length'
                  ? length
                  : Reflect.get(target, key, receiver);
              },
            })
        ),
        [null],
        [input, input],
        [{ ...input, z: 23 }],
        [{ ...input, x: -1 }],
        [{ ...input, y: 1 }],
        [{ ...input, bounds: null }],
        [{ ...input, bounds: { ...input.bounds, east: -180 } }],
        Array.from({ length: 65 }, (_, x) => ({ ...input, z: 6, x })),
      ])
        expect(() =>
          createElevationTiles(
            core,
            geometry,
            bad as ElevationTileInput[],
            null
          )
        ).toThrow(RangeError);
      const oversized = Array.from({ length: 5 }, (_, x) => ({
        ...input,
        z: 3,
        x,
        samples: null,
      }));
      expect(() =>
        createElevationTiles(
          core,
          { ...geometry, width: 1024, height: 1024 },
          oversized,
          null
        )
      ).toThrow(RangeError);
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
      raw.dispose();
    }
    zero(core);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s forged, foreign and unfinished owners while preserving valid inputs',
  async (variant) => {
    const core = await createCore(variant),
      foreign = await createCore(variant),
      raw = decode(core, '1,2\n3,4'),
      other = decode(foreign, '1,2\n3,4');
    const previous = createElevationTiles(core, geometry, [row(raw, 0)], null),
      foreignPrevious = createElevationTiles(
        foreign,
        geometry,
        [row(other, 0)],
        null
      );
    complete(foreignPrevious);
    const disposed = raw.retain();
    disposed.dispose();
    try {
      for (const invalid of [other, disposed, { ...raw }, undefined])
        expect(() =>
          createElevationTiles(
            core,
            geometry,
            [row(invalid as ElevationSamples, 0)],
            null
          )
        ).toThrow(Error);
      for (const invalid of [
        previous,
        foreignPrevious,
        { ...previous },
        undefined,
      ])
        expect(() =>
          createElevationTiles(
            core,
            geometry,
            [row(raw, 0)],
            invalid as ElevationTiles
          )
        ).toThrow(Error);
      complete(previous);
      previous.dispose();
      expect(() =>
        createElevationTiles(core, geometry, [row(raw, 0)], previous)
      ).toThrow(/disposed/i);
      expect(raw.info().references).toBe(1);
    } finally {
      previous.dispose();
      foreignPrevious.dispose();
      raw.dispose();
      other.dispose();
    }
    zero(core);
    zero(foreign);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s failed progress inspectable and preserves the previous completed snapshot',
  async (variant) => {
    const base = await createCore(variant),
      core = { ...base, api: { ...base.api } },
      raw = decode(core, '1,2\n3,4');
    const previous = createElevationTiles(core, geometry, [row(raw, 0)], null);
    complete(previous);
    const rejected = vi
      .spyOn(core.api, 'gm_elevation_tiles_create')
      .mockReturnValueOnce(0);
    expect(() =>
      createElevationTiles(core, geometry, [row(raw, 0)], previous)
    ).toThrow(Error);
    rejected.mockRestore();
    const broken = createElevationTiles(
      core,
      { ...geometry, sampleLocation: 'nodes' },
      [
        {
          ...row(raw, 0),
          bounds: { west: 0, east: Number.MIN_VALUE, north: 1, south: 0 },
        },
      ],
      previous
    );
    try {
      expect(() => broken.step(1)).toThrow(Error);
      expect(broken.info()).toMatchObject({
        status: -3,
        descriptorValidations: 1,
      });
      const info = broken.info(),
        entries = broken.entries();
      expect(() => broken.step(3)).toThrow(Error);
      expect(() => broken.getGrid(0)).toThrow(Error);
      expect(() => broken.step(0)).toThrow(RangeError);
      expect(broken.info()).toEqual(info);
      expect(broken.entries()).toEqual(entries);
      const grid = previous.getGrid(0)!;
      grid.dispose();
    } finally {
      broken.dispose();
      previous.dispose();
      raw.dispose();
    }
    zero(core);
  }
);
