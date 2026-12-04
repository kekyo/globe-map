// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointHeightCorrection } from '../src/height-context-types.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';

const geometry = {
  width: 2,
  height: 2,
  halo: 0 as const,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  bounds: { west: -1, north: 1, east: 1, south: -1 },
};
const correction = (revision: string): PointHeightCorrection => ({
  id: 'offset',
  revision,
  fromReference: 'datum',
  toReference: 'sphere',
  mode: 'grid',
  grid: {
    ...geometry,
    unit: 'meters',
    values: new Float32Array(4).fill(40),
    validity: new Uint8Array(4).fill(1),
  },
});

for (const wasm of ['scalar', 'simd'] as const)
  for (const phase of ['clone', 'compare', 'table'] as const)
    it(`preserves ${wasm} accepted shared corrections when native ${phase} rejects a candidate`, async () => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined);
      let reject = false;
      const core: CoordinateCore = {
        ...scope.core,
        api: {
          ...scope.core.api,
          gm_height_grid_clone_shared: (pointer) =>
            reject && phase === 'clone'
              ? 0
              : scope.core.api.gm_height_grid_clone_shared(pointer),
          gm_terrain_correction_equal: (a, b) =>
            reject && phase === 'compare'
              ? -1
              : scope.core.api.gm_terrain_correction_equal(a, b),
          gm_height_context_replace: (pointer, records, count) =>
            reject && phase === 'table'
              ? 0
              : scope.core.api.gm_height_context_replace(
                  pointer,
                  records,
                  count
                ),
        },
      };
      const owner = createPointHeightContext(core, 'sphere'),
        bytes = new TextEncoder().encode('40,40\n40,40'),
        job = factory.createTxt(2, 2, bytes.length);
      try {
        job.write(bytes);
        while (!job.step(64, 4)) {}
        const samples = job.take(),
          data = factory.createGrid(samples, geometry);
        samples.release();
        job.release();
        const input: PointHeightCorrection = {
          ...correction('1'),
          mode: 'grid',
          grid: { unit: 'meters', data },
        };
        owner.setCorrections([input]);
        const before = core.getHeightGridMemory(),
          samplesBefore = core.getElevationMemory();
        const pointer = owner.native(),
          key = owner.modelId('offset'),
          revision = core.api.gm_height_context_model_revision(pointer, key);
        const next = { ...input, revision: phase === 'compare' ? '1' : '2' };
        reject = true;
        expect(() => owner.setCorrections([next])).toThrow();
        expect(owner.native()).toBe(pointer);
        expect(core.api.gm_height_context_model_revision(pointer, key)).toBe(
          revision
        );
        expect(core.getHeightGridMemory()).toEqual(before);
        expect(core.getElevationMemory().currentBytes).toBe(
          samplesBefore.currentBytes
        );
        expect(core.getElevationMemory().sampleReferences).toBe(
          samplesBefore.sampleReferences
        );
        reject = false;
        owner.setCorrections([next]);
        const output = core.allocate(40);
        try {
          core.doubles(output, 3).set([0, 0, 100]);
          expect(
            core.api.gm_height_context_sample_many(
              pointer,
              key,
              owner.referenceId('datum'),
              output,
              1,
              output + 24,
              output + 32
            )
          ).toBe(1);
          expect(core.doubles(output + 24, 1)[0]).toBe(140);
        } finally {
          core.api.free(output);
        }
        data.release();
      } finally {
        owner.dispose();
        job.release();
        scope.dispose();
        factory.release();
      }
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    });

it.each(['scalar', 'simd'] as const)(
  'rejects %s synchronous correction replacement from an input getter',
  async (wasm) => {
    const core = await createCore(wasm),
      owner = createPointHeightContext(core, 'sphere');
    try {
      owner.setCorrections([correction('1')]);
      const key = owner.modelId('offset'),
        revision = core.api.gm_height_context_model_revision(
          owner.native(),
          key
        );
      let nested: unknown,
        reads = 0;
      const input = {
        ...correction('1'),
        get id() {
          reads++;
          try {
            owner.setCorrections([correction('nested')]);
          } catch (error) {
            nested = error;
          }
          return 'offset';
        },
      };
      owner.setCorrections([input]);
      expect(reads).toBe(1);
      expect(nested).toBeInstanceOf(Error);
      expect((nested as Error).message).toMatch(/busy/i);
      expect(
        core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(revision);
    } finally {
      owner.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

for (const wasm of ['scalar', 'simd'] as const)
  for (const closed of ['context', 'input'] as const)
    it(`cancels ${wasm} shared correction admission when its ${closed} closes during cloning`, async () => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined);
      let hook: (() => void) | undefined,
        closedContext = false,
        replacedAfterClosure = 0;
      const core: CoordinateCore = {
        ...scope.core,
        api: {
          ...scope.core.api,
          gm_height_grid_clone_shared: (pointer) => {
            const clone = scope.core.api.gm_height_grid_clone_shared(pointer);
            const callback = hook;
            hook = undefined;
            callback?.();
            return clone;
          },
          gm_height_context_replace: (pointer, records, count) => {
            // Guard this unsafe call in the RED fixture: a disposed context must
            // never be passed to native replacement after the clone callback.
            if (closedContext) {
              replacedAfterClosure++;
              return 0;
            }
            return scope.core.api.gm_height_context_replace(
              pointer,
              records,
              count
            );
          },
        },
      };
      const owner = createPointHeightContext(core, 'sphere');
      const bytes = new TextEncoder().encode('40,40\n40,40'),
        job = factory.createTxt(2, 2, bytes.length);
      try {
        job.write(bytes);
        while (!job.step(64, 4)) {}
        const samples = job.take(),
          data = factory.createGrid(samples, geometry);
        samples.release();
        job.release();
        owner.setCorrections([correction('1')]);
        const pointer = owner.native(),
          key = owner.modelId('offset'),
          revision = core.api.gm_height_context_model_revision(pointer, key);
        hook = () => {
          if (closed === 'input') data.release();
          else {
            closedContext = true;
            owner.dispose();
            expect(() => owner.native()).toThrow(/disposed/i);
          }
        };
        expect(() =>
          owner.setCorrections([
            {
              ...correction('2'),
              mode: 'grid',
              grid: { unit: 'meters', data },
            },
          ])
        ).toThrow(/disposed|closed/i);
        expect(replacedAfterClosure).toBe(0);
        if (closed === 'input') {
          expect(owner.native()).toBe(pointer);
          expect(core.api.gm_height_context_model_revision(pointer, key)).toBe(
            revision
          );
          owner.setCorrections([correction('2')]);
        } else expect(() => owner.setCorrections([])).toThrow(/disposed/i);
        data.release();
      } finally {
        owner.dispose();
        job.release();
        scope.dispose();
        factory.release();
      }
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getElevationMemory().currentBytes).toBe(0);
    });
