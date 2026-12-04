// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';

const grid: HeightGrid = {
  sourceId: 'offsets',
  id: 'grid',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  width: 2,
  height: 2,
  halo: 0,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0, north: 2, east: 2, south: 0 },
  values: new Float32Array([10, 20, 30, 40]),
  validity: new Uint8Array([1, 1, 1, 1]),
};

it.each(['scalar', 'simd'] as const)(
  'compares %s correction definitions without replacing terrain or allocating payloads',
  async (wasm) => {
    const core = await createCore(wasm),
      a = createTerrain(core, 'sphere'),
      b = createTerrain(core, 'sphere');
    try {
      a.set(grid);
      b.set({ ...grid, id: 'other' });
      core.setHeightObservation(true);
      const before = core.getHeightStatistics(),
        memory = core.getHeightGridMemory();
      const state = a.state.getSnapshot();
      expect(core.api.gm_terrain_correction_equal(a.native(), b.native())).toBe(
        1
      );
      expect(
        core.getHeightStatistics().correctionComparedSamples -
          before.correctionComparedSamples
      ).toBe(4);
      expect(core.api.gm_terrain_correction_equal(a.native(), a.native())).toBe(
        1
      );
      expect(
        core.getHeightStatistics().correctionComparedSamples -
          before.correctionComparedSamples
      ).toBe(4);
      expect(core.getHeightGridMemory()).toEqual(memory);
      expect(a.state.getSnapshot()).toBe(state);
    } finally {
      a.dispose();
      b.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s Object.is cell equality and numeric bounds equality independently of drawing revisions',
  async (wasm) => {
    const core = await createCore(wasm),
      a = createTerrain(core, 'sphere'),
      b = createTerrain(core, 'sphere'),
      empty = createTerrain(core, 'sphere');
    const words = [0x80000000, 0x7fc01234, 0x7f800000, 0x3f800000];
    const input = {
      ...grid,
      values: new Float32Array(new Uint32Array(words).buffer),
      validity: new Uint8Array([1, 0, 0, 1]),
    };
    try {
      a.set(input);
      expect(core.api.gm_terrain_correction_equal(0, a.native())).toBe(-1);
      expect(
        core.api.gm_terrain_correction_equal(empty.native(), empty.native())
      ).toBe(-1);
      expect(
        core.api.gm_terrain_correction_equal(a.native(), empty.native())
      ).toBe(-1);
      for (const changed of [
        words,
        [0, ...words.slice(1)],
        [words[0], 0xff800001, words[2], words[3]],
        [words[0], words[1], 0xff800000, words[3]],
        [words[0], words[1], words[2], 0],
      ]) {
        const values = new Float32Array(new Uint32Array(changed).buffer);
        b.set({ ...input, values, bounds: { ...input.bounds, west: 0 } });
        const expected = input.values.every((value, index) =>
          Object.is(value, values[index])
        );
        const first = input.values.findIndex(
          (value, index) => !Object.is(value, values[index])
        );
        for (const observing of [false, true]) {
          core.setHeightObservation(observing);
          const before = core.getHeightStatistics();
          expect(
            core.api.gm_terrain_correction_equal(a.native(), b.native())
          ).toBe(Number(expected));
          const after = core.getHeightStatistics();
          expect(
            after.correctionComparedSamples - before.correctionComparedSamples
          ).toBe(observing ? (first < 0 ? 4 : first + 1) : 0);
          expect({
            ...after,
            correctionComparedSamples: before.correctionComparedSamples,
          }).toEqual(before);
        }
      }
      for (const metadata of [
        { bounds: { ...grid.bounds, east: 3 } },
        { tilingScheme: 'web-mercator' as const },
        { sampleLocation: 'cell-centers' as const },
      ]) {
        b.set({ ...input, ...metadata });
        const before = core.getHeightStatistics().correctionComparedSamples;
        expect(
          core.api.gm_terrain_correction_equal(a.native(), b.native())
        ).toBe(0);
        expect(core.getHeightStatistics().correctionComparedSamples).toBe(
          before
        );
      }
      b.set({ ...input, validity: new Uint8Array([1, 0, 0, 0]) });
      const before = core.getHeightStatistics().correctionComparedSamples;
      expect(core.api.gm_terrain_correction_equal(a.native(), b.native())).toBe(
        0
      );
      expect(
        core.getHeightStatistics().correctionComparedSamples - before
      ).toBe(4);
    } finally {
      empty.dispose();
      a.dispose();
      b.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'compares maximum %s halo payloads after their public factory closes without reading shared arrays',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm }),
      scope = attachHeightGridFactory(factory, undefined, undefined),
      core = scope.core,
      a = createTerrain(core, 'sphere'),
      b = createTerrain(core, 'sphere'),
      c = createTerrain(core, 'sphere');
    const count = 1028 * 1028;
    try {
      const bytes = new TextEncoder().encode(
        ('0,'.repeat(1023) + '0\n').repeat(1024)
      );
      const decoder = factory.createTxt(1024, 1024, bytes.length);
      decoder.write(bytes);
      while (!decoder.step(65536, 16384)) {}
      const raw = decoder.take();
      decoder.release();
      const halo = factory.createHalo([
        null,
        null,
        null,
        null,
        raw,
        null,
        null,
        null,
        null,
      ]);
      raw.release();
      while (!halo.step(65536)) {}
      const samples = halo.take();
      halo.release();
      const geometry = {
        width: 1024,
        height: 1024,
        halo: 2 as const,
        tilingScheme: 'equirectangular' as const,
        sampleLocation: 'cell-centers' as const,
        bounds: grid.bounds,
      };
      const descriptor = factory.createGrid(samples, geometry);
      samples.release();
      const input = {
        sourceId: 'offsets',
        id: 'shared',
        revision: '1',
        unit: 'meters' as const,
        verticalReference: 'sphere',
        data: descriptor,
      };
      a.set(input);
      b.set({ ...input, id: 'second' });
      descriptor.release();
      factory.release();
      expect(core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 2,
        sampleBytes: count * 5,
      });
      core.memory.grow(1);
      core.setHeightObservation(true);
      const before = core.getHeightStatistics().correctionComparedSamples;
      const memory = core.getHeightGridMemory();
      expect(core.api.gm_terrain_correction_equal(a.native(), b.native())).toBe(
        1
      );
      expect(core.getHeightStatistics().correctionComparedSamples).toBe(before);
      expect(core.getHeightGridMemory()).toEqual(memory);
      const values = new Float32Array(count),
        validity = new Uint8Array(count).fill(1);
      c.set({ ...grid, ...geometry, values, validity });
      expect(core.api.gm_terrain_correction_equal(a.native(), c.native())).toBe(
        1
      );
      expect(
        core.getHeightStatistics().correctionComparedSamples - before
      ).toBe(count);
      values[count - 1] = -0;
      c.set({ ...grid, ...geometry, values, validity });
      expect(core.api.gm_terrain_correction_equal(a.native(), c.native())).toBe(
        0
      );
      expect(
        core.getHeightStatistics().correctionComparedSamples - before
      ).toBe(count * 2);
      expect(core.getElevationMemory().sampleReferences).toBe(2);
      a.dispose();
      expect(core.getElevationMemory().sampleReferences).toBe(1);
      expect(core.api.gm_terrain_correction_equal(b.native(), b.native())).toBe(
        1
      );
    } finally {
      c.dispose();
      b.dispose();
      a.dispose();
      scope.dispose();
      factory.release();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
