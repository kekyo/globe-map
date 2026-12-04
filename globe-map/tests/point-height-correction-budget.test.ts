// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createTerrain, type Terrain } from '../src/terrain.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointHeightCorrection } from '../src/height-context-types.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type { HeightGridDescriptor } from '../src/height-grid-factory-types.ts';

const limit = 64 * 1024 * 1024;
const bounds = { west: 0, north: 1, east: 1, south: 0 };

const sample = (
  core: CoordinateCore,
  owner: number,
  model: number,
  reference: number
) => {
  const bytes = core.allocate(40);
  try {
    core.doubles(bytes, 3).set([0.5, 0.5, 100]);
    expect(
      core.api.gm_height_context_sample_many(
        owner,
        model,
        reference,
        bytes,
        1,
        bytes + 24,
        bytes + 32
      )
    ).toBe(1);
    return {
      height: core.doubles(bytes + 24, 1)[0],
      status: core.integers(bytes + 32, 1)[0],
    };
  } finally {
    core.api.free(bytes);
  }
};

const constantTerrain = (
  core: CoordinateCore,
  width: number,
  height: number,
  nonuniform: boolean
) => {
  const terrain = createTerrain(core, 'sphere');
  const values = new Float32Array(width * height).fill(40);
  if (nonuniform) values[values.length - 1] = 1000;
  try {
    terrain.set({
      sourceId: 'budget',
      id: 'offsets',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      sampleLocation: 'cell-centers',
      halo: 0,
      width,
      height,
      bounds,
      values,
      validity: new Uint8Array(values.length).fill(1),
    });
    return terrain;
  } catch (error) {
    terrain.dispose();
    throw error;
  }
};

for (const variant of ['scalar', 'simd'] as const) {
  for (const kind of ['constant', 'summary'] as const)
    it(`rejects ${variant} native ${kind} correction collections above 64 MiB atomically`, async () => {
      const core = await createCore(variant);
      const count = kind === 'constant' ? 12 : 9;
      const terrains: Terrain[] = [];
      const context = core.api.gm_height_context_create(1);
      const records = core.allocate((count + 1) * 16);
      try {
        for (let i = 0; i <= count; i++) {
          const terrain = constantTerrain(
            core,
            kind === 'constant' ? 1024 : 1,
            kind === 'constant' ? 1024 : 1048576,
            kind === 'summary'
          );
          terrains.push(terrain);
          core
            .integers(records + i * 16, 4)
            .set([i + 1, 2, 2, terrain.native()]);
        }
        const costs = terrains.map(
          (terrain) =>
            core.doubles(core.api.gm_terrain_info(terrain.native()), 10)[5]
        );
        const acceptedBytes = costs
          .slice(0, count)
          .reduce((sum, value) => sum + value, 0);
        const rejectedBytes = acceptedBytes + costs[count];
        expect(acceptedBytes).toBeLessThanOrEqual(limit);
        expect(
          core.api.gm_height_context_replace(context, records, count)
        ).toBe(1);
        // The existing wire ABI has no exported aggregate-revision getter.
        const revision = core.integers(context, 2)[1];
        const dependencies = terrains
          .slice(0, count)
          .map((_, i) =>
            core.api.gm_height_context_model_revision(context, i + 1)
          );
        const gridMemory = core.getHeightGridMemory();
        const summaryMemory = core.getTerrainSummaryMemory();
        expect(sample(core, context, 1, 2)).toEqual({ height: 140, status: 1 });
        console.info(
          JSON.stringify({
            scenario: 'native-correction-budget',
            variant,
            kind,
            acceptedModels: count,
            rejectedModels: count + 1,
            acceptedBytes,
            rejectedBytes,
            summaryMemory,
          })
        );
        expect(
          core.api.gm_height_context_replace(context, records, count + 1)
        ).toBe(0);
        expect(rejectedBytes).toBeGreaterThan(limit);
        expect(core.integers(context, 2)[1]).toBe(revision);
        expect(
          terrains
            .slice(0, count)
            .map((_, i) =>
              core.api.gm_height_context_model_revision(context, i + 1)
            )
        ).toEqual(dependencies);
        expect(
          core.api.gm_height_context_model_revision(context, count + 1)
        ).toBe(0);
        expect(sample(core, context, 1, 2)).toEqual({ height: 140, status: 1 });
        expect(sample(core, context, count + 1, 2).status).toBe(3);
        expect(core.getHeightGridMemory()).toEqual(gridMemory);
        expect(core.getTerrainSummaryMemory()).toEqual(summaryMemory);
        // Physical sharing does not remove a model's logical byte charge.
        for (let i = 0; i <= count; i++)
          core
            .integers(records + i * 16, 4)
            .set([i + 1, 2, 2, terrains[0].native()]);
        expect(
          core.api.gm_height_context_replace(context, records, count + 1)
        ).toBe(0);
        expect(core.integers(context, 2)[1]).toBe(revision);
        expect(sample(core, context, count, 2)).toEqual({
          height: 140,
          status: 1,
        });
      } finally {
        core.api.gm_height_context_destroy(context);
        core.api.free(records);
        for (const terrain of terrains) terrain.dispose();
      }
      expect(core.getHeightGridMemory().descriptors).toBe(0);
      expect(core.getTerrainSummaryMemory().currentBytes).toBe(0);
    });

  it(`accepts exactly 64 MiB of ${variant} native corrections and rejects one extra sample`, async () => {
    const core = await createCore(variant);
    const probe = constantTerrain(core, 1, 1, false);
    const overhead =
      core.doubles(core.api.gm_terrain_info(probe.native()), 10)[5] - 5;
    probe.dispose();
    // Derive descriptor overhead from the ABI instead of duplicating its layout.
    const count = Array.from({ length: 50 }, (_, i) => i + 13).find(
      (value) => (limit - value * overhead) % 5 === 0
    )!;
    expect(count).toBeDefined();
    const terrains: Terrain[] = [];
    const empty = core.api.gm_terrain_create();
    const context = core.api.gm_height_context_create(1);
    const records = core.allocate((count + 2) * 16);
    let extra: Terrain | undefined;
    try {
      let remaining = (limit - count * overhead) / 5;
      let finalCount = 0;
      for (let i = 0; i < count; i++) {
        const samples = Math.floor(remaining / (count - i));
        expect(samples).toBeGreaterThan(0);
        expect(samples + 1).toBeLessThanOrEqual(1048576);
        finalCount = samples;
        remaining -= samples;
        const terrain = constantTerrain(core, 1, samples, false);
        terrains.push(terrain);
        core.integers(records + i * 16, 4).set([i + 1, 2, 2, terrain.native()]);
      }
      expect(
        terrains.reduce(
          (sum, terrain) =>
            sum +
            core.doubles(core.api.gm_terrain_info(terrain.native()), 10)[5],
          0
        )
      ).toBe(limit);
      // Empty terrain and explicit approximation remain admissible at the cap.
      core
        .integers(records + count * 16, 8)
        .set([count + 1, 2, 2, empty, count + 2, 0xffffffff, 1, 0]);
      expect(
        core.api.gm_height_context_replace(context, records, count + 2)
      ).toBe(1);
      expect(sample(core, context, count + 1, 2).status).toBe(3);
      expect(sample(core, context, count + 2, 0xffffffff)).toEqual({
        height: 100,
        status: 1,
      });
      const revision = core.integers(context, 2)[1];
      const dependency = core.api.gm_height_context_model_revision(
        context,
        count
      );
      extra = constantTerrain(core, 1, finalCount + 1, false);
      core
        .integers(records + (count - 1) * 16, 4)
        .set([count, 2, 2, extra.native()]);
      console.info(
        JSON.stringify({
          scenario: 'native-correction-exact-cap',
          variant,
          models: count + 2,
          overhead,
          acceptedBytes: limit,
          rejectedBytes: limit + 5,
        })
      );
      expect(
        core.api.gm_height_context_replace(context, records, count + 2)
      ).toBe(0);
      expect(core.integers(context, 2)[1]).toBe(revision);
      expect(core.api.gm_height_context_model_revision(context, count)).toBe(
        dependency
      );
      expect(sample(core, context, count, 2)).toEqual({
        height: 140,
        status: 1,
      });
    } finally {
      core.api.gm_height_context_destroy(context);
      core.api.free(records);
      core.api.gm_terrain_destroy(empty);
      extra?.dispose();
      for (const terrain of terrains) terrain.dispose();
    }
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getTerrainSummaryMemory().currentBytes).toBe(0);
  });
}

for (const wasm of ['scalar', 'simd'] as const)
  for (const format of ['raw', 'shared'] as const)
    for (const operation of ['setCorrections', 'prepareScene'] as const)
      it(`bounds ${wasm} ${format} ${operation} summary charges before replacing corrections`, async () => {
        const factory = await createHeightGridFactory({ wasm });
        const scope = attachHeightGridFactory(factory, undefined, undefined);
        const terrains = new Set<number>(),
          contexts = new Set<number>();
        let replacements = 0;
        const core: CoordinateCore = {
          ...scope.core,
          api: {
            ...scope.core.api,
            gm_terrain_create: () => {
              const pointer = scope.core.api.gm_terrain_create();
              if (pointer) terrains.add(pointer);
              return pointer;
            },
            gm_terrain_destroy: (pointer) => {
              scope.core.api.gm_terrain_destroy(pointer);
              terrains.delete(pointer);
            },
            gm_height_context_create: (reference) => {
              const pointer =
                scope.core.api.gm_height_context_create(reference);
              if (pointer) contexts.add(pointer);
              return pointer;
            },
            gm_height_context_destroy: (pointer) => {
              scope.core.api.gm_height_context_destroy(pointer);
              contexts.delete(pointer);
            },
            gm_height_context_replace: (pointer, records, count) => {
              replacements++;
              return scope.core.api.gm_height_context_replace(
                pointer,
                records,
                count
              );
            },
          },
        };
        const owner = createPointHeightContext(core, 'sphere');
        const values = new Float32Array(1048576).fill(40);
        values[values.length - 1] = 1000;
        const geometry = {
          tilingScheme: 'equirectangular' as const,
          sampleLocation: 'cell-centers' as const,
          width: 1,
          height: values.length,
          halo: 0 as const,
          bounds,
        };
        let data: HeightGridDescriptor | undefined;
        const replace = (input: readonly PointHeightCorrection[]) => {
          if (operation === 'setCorrections') owner.setCorrections(input);
          else owner.prepareScene('sphere', input, []).commit()();
        };
        try {
          if (format === 'shared') {
            const encoded = new TextEncoder().encode(
              '40\n'.repeat(values.length - 1) + '1000'
            );
            const job = factory.createTxt(1, values.length, encoded.length);
            try {
              job.write(encoded);
              while (!job.step(65536, 16384)) {}
              const samples = job.take();
              try {
                data = factory.createGrid(samples, geometry);
              } finally {
                samples.release();
              }
            } finally {
              job.release();
            }
            // Public metadata overrides must not change collection admission.
            Object.defineProperty(data, 'info', {
              value: () => {
                throw new Error(
                  'Public descriptor info must not determine admission.'
                );
              },
            });
          }
          const grid = data
            ? { unit: 'meters' as const, data }
            : {
                ...geometry,
                unit: 'meters' as const,
                values,
                validity: new Uint8Array(values.length).fill(1),
              };
          const nine: PointHeightCorrection[] = Array.from(
            { length: 9 },
            (_, i) => ({
              id: `offset-${i}`,
              revision: '1',
              fromReference: 'input-datum',
              toReference: 'sphere',
              mode: 'grid',
              grid,
            })
          );
          // The snapshot preflight remains below the cap even for ten models.
          expect(10 * (values.length * 5 + 512)).toBeLessThan(limit);
          core.setTerrainSummaryObservation(true);
          replace(nine);
          const key = owner.modelId('offset-0');
          const reference = owner.referenceId('input-datum');
          const firstRevision = core.api.gm_height_context_model_revision(
            owner.native(),
            key
          );
          replace(nine);
          if (operation === 'setCorrections')
            expect(
              core.api.gm_height_context_model_revision(owner.native(), key)
            ).toBe(firstRevision);
          const next = nine.map((model) => ({ ...model, revision: '2' }));
          replace(next);
          expect(sample(core, owner.native(), key, reference)).toEqual({
            height: 140,
            status: 1,
          });
          const pointer = owner.native();
          const revision = core.integers(pointer, 2)[1];
          const dependency = core.api.gm_height_context_model_revision(
            pointer,
            key
          );
          const extraKey = owner.modelId('offset-9');
          const acceptedBytes = [...terrains].reduce(
            (sum, terrain) =>
              sum + core.doubles(core.api.gm_terrain_info(terrain), 10)[5],
            0
          );
          expect(acceptedBytes).toBeLessThanOrEqual(limit);
          expect(acceptedBytes * 2).toBeGreaterThan(limit);
          const gridMemory = core.getHeightGridMemory();
          const elevationMemory = core.getElevationMemory();
          const summaryMemory = core.getTerrainSummaryMemory();
          const beforeTerrains = new Set(terrains),
            beforeContexts = new Set(contexts);
          const beforeReplacements = replacements;
          console.info(
            JSON.stringify({
              scenario: 'public-correction-summary-budget',
              wasm,
              format,
              operation,
              acceptedBytes,
              summaryMemory,
              snapshotBytesForTen: 10 * (values.length * 5 + 512),
            })
          );
          expect(() =>
            replace([...next, { ...next[0], id: 'offset-9' }])
          ).toThrow(/64 MiB/);
          expect(replacements).toBe(beforeReplacements);
          expect(owner.native()).toBe(pointer);
          expect(core.integers(pointer, 2)[1]).toBe(revision);
          expect(core.api.gm_height_context_model_revision(pointer, key)).toBe(
            dependency
          );
          expect(
            core.api.gm_height_context_model_revision(pointer, extraKey)
          ).toBe(0);
          expect(sample(core, pointer, key, reference)).toEqual({
            height: 140,
            status: 1,
          });
          expect(sample(core, pointer, extraKey, reference).status).toBe(3);
          expect(terrains).toEqual(beforeTerrains);
          expect(contexts).toEqual(beforeContexts);
          expect(core.getHeightGridMemory()).toEqual(gridMemory);
          expect(core.getElevationMemory()).toEqual(elevationMemory);
          expect({
            ...core.getTerrainSummaryMemory(),
            peakBytes: summaryMemory.peakBytes,
          }).toEqual(summaryMemory);
          expect(summaryMemory.summaries).toBe(format === 'shared' ? 1 : 9);
          expect(summaryMemory.summaryReferences).toBe(
            format === 'shared' ? 10 : 9
          );
          expect(summaryMemory.referenceBytes).toBe(
            summaryMemory.currentBytes * (format === 'shared' ? 10 : 1)
          );
          expect(summaryMemory.currentBytes).toBeGreaterThan(0);
        } finally {
          owner.dispose();
          data?.release();
          scope.dispose();
          factory.release();
        }
        expect(terrains.size).toBe(0);
        expect(contexts.size).toBe(0);
        expect(core.getHeightGridMemory().descriptors).toBe(0);
        expect(core.getElevationMemory().currentBytes).toBe(0);
        expect(core.getTerrainSummaryMemory().currentBytes).toBe(0);
      });
