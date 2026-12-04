// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointHeightCorrection } from '../src/height-context-types.ts';

const correction = (
  id: string,
  revision: string,
  offset: number
): PointHeightCorrection => ({
  id,
  revision,
  fromReference: 'input-datum',
  toReference: 'sphere',
  mode: 'grid',
  grid: {
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, north: 1, east: 1, south: -1 },
    values: new Float32Array(4).fill(offset),
    validity: new Uint8Array(4).fill(1),
  },
});

const sample = (
  core: CoordinateCore,
  owner: ReturnType<typeof createPointHeightContext>,
  key: number,
  reference: number
) => {
  const bytes = core.allocate(40);
  try {
    core.doubles(bytes, 3).set([0, 0, 100]);
    expect(
      core.api.gm_height_context_sample_many(
        owner.native(),
        key,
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

for (const wasm of ['scalar', 'simd'] as const)
  for (const operation of ['setCorrections', 'prepareScene'] as const)
    for (const registration of ['created', 'accepted'] as const)
      for (const after of [false, true])
        it(`preserves ${wasm} ${operation} corrections when ${registration} registration throws ${after ? 'after' : 'before'} insertion`, async () => {
          const original = await createCore(wasm);
          // Empty Terrain owners do not appear in grid payload statistics. Track
          // their native handles as well, so an unregistered empty owner cannot
          // disappear from the failure-atomicity assertion.
          const terrains = new Set<number>();
          const contexts = new Set<number>();
          let replacements = 0;
          const core: CoordinateCore = {
            ...original,
            api: {
              ...original.api,
              gm_terrain_create: () => {
                const pointer = original.api.gm_terrain_create();
                if (pointer) terrains.add(pointer);
                return pointer;
              },
              gm_terrain_destroy: (pointer) => {
                original.api.gm_terrain_destroy(pointer);
                terrains.delete(pointer);
              },
              gm_height_context_create: (reference) => {
                const pointer =
                  original.api.gm_height_context_create(reference);
                if (pointer) contexts.add(pointer);
                return pointer;
              },
              gm_height_context_destroy: (pointer) => {
                original.api.gm_height_context_destroy(pointer);
                contexts.delete(pointer);
              },
              gm_height_context_replace: (pointer, records, count) => {
                replacements++;
                return original.api.gm_height_context_replace(
                  pointer,
                  records,
                  count
                );
              },
            },
          };
          const owner = createPointHeightContext(core, 'sphere');
          const replace = (input: readonly PointHeightCorrection[]): void => {
            if (operation === 'setCorrections') owner.setCorrections(input);
            else owner.prepareScene('sphere', input, []).commit()();
          };
          const push = Array.prototype.push;
          const set = Map.prototype.set;
          try {
            owner.setCorrections([
              correction('changed', '1', 40),
              correction('unchanged', '1', -20),
            ]);
            const pointer = owner.native();
            const changed = owner.modelId('changed');
            const unchanged = owner.modelId('unchanged');
            const reference = owner.referenceId('input-datum');
            const revision = (key: number) =>
              core.api.gm_height_context_model_revision(owner.native(), key);
            // The aggregate revision has no exported WASM getter. This private
            // fixture reads GmHeightContext's documented-in-C leading uint32
            // fields (reference, revision); model dependencies and heights are
            // also verified independently through their native APIs below.
            const contextRevision = () => core.integers(owner.native(), 2)[1];
            const previousContextRevision = contextRevision();
            const previousRevision = revision(changed);
            const unchangedRevision = revision(unchanged);
            const beforeTerrains = [...terrains];
            const beforeContexts = [...contexts];
            const beforeMemory = core.getHeightGridMemory();
            const beforeReplacements = replacements;
            const refused = new Error('Correction registration refused');
            let intercepted = 0;
            let failure: unknown;
            try {
              if (registration === 'created') {
                Array.prototype.push = function (...items: unknown[]) {
                  if (
                    items.some(
                      (item) =>
                        item !== null &&
                        typeof item === 'object' &&
                        'native' in item &&
                        'setPrepared' in item &&
                        'state' in item
                    )
                  ) {
                    Array.prototype.push = push;
                    intercepted++;
                    if (after) push.apply(this, items);
                    throw refused;
                  }
                  return push.apply(this, items);
                };
              } else {
                Map.prototype.set = function (key, value) {
                  if (
                    value !== null &&
                    typeof value === 'object' &&
                    'model' in value &&
                    value.model !== null &&
                    typeof value.model === 'object' &&
                    value.model.id === 'changed' &&
                    value.model.revision === '2'
                  ) {
                    // Match definition metadata, not whether the candidate has
                    // already allocated its Terrain. Registration must be safe
                    // when moved ahead of native candidate construction.
                    Map.prototype.set = set;
                    intercepted++;
                    if (after) set.call(this, key, value);
                    throw refused;
                  }
                  return set.call(this, key, value);
                };
              }
              try {
                replace([
                  correction('changed', '2', 60),
                  correction('unchanged', '1', -20),
                ]);
              } catch (error) {
                failure = error;
              }
            } finally {
              Array.prototype.push = push;
              Map.prototype.set = set;
            }
            expect(intercepted).toBe(1);
            expect(failure).toBe(refused);
            expect(owner.native()).toBe(pointer);
            expect(sample(core, owner, changed, reference)).toEqual({
              height: 140,
              status: 1,
            });
            expect(sample(core, owner, unchanged, reference)).toEqual({
              height: 80,
              status: 1,
            });
            expect(revision(changed)).toBe(previousRevision);
            expect(revision(unchanged)).toBe(unchangedRevision);
            expect(contextRevision()).toBe(previousContextRevision);
            expect([...terrains]).toEqual(beforeTerrains);
            expect([...contexts]).toEqual(beforeContexts);
            expect(core.getHeightGridMemory()).toEqual(beforeMemory);
            expect(replacements).toBe(beforeReplacements);

            replace([
              correction('changed', '2', 60),
              correction('unchanged', '1', -20),
            ]);
            if (operation === 'setCorrections')
              expect(owner.native()).toBe(pointer);
            else expect(owner.native()).not.toBe(pointer);
            expect(sample(core, owner, changed, reference)).toEqual({
              height: 160,
              status: 1,
            });
            expect(sample(core, owner, unchanged, reference)).toEqual({
              height: 80,
              status: 1,
            });
            if (operation === 'setCorrections')
              expect(revision(changed)).toBeGreaterThan(previousRevision);
            else expect(revision(changed)).toBeGreaterThan(0);
            if (operation === 'setCorrections')
              expect(contextRevision()).toBe(previousContextRevision + 1);
            else expect(contextRevision()).toBeGreaterThan(0);
            expect(revision(unchanged)).toBe(unchangedRevision);
            expect(terrains.size).toBe(beforeTerrains.length);
            expect(contexts.size).toBe(beforeContexts.length);
            if (operation === 'setCorrections')
              expect([...contexts]).toEqual(beforeContexts);
            expect(core.getHeightGridMemory()).toEqual(beforeMemory);
            expect(replacements).toBe(beforeReplacements + 1);
          } finally {
            Array.prototype.push = push;
            Map.prototype.set = set;
            owner.dispose();
          }
          expect(terrains.size).toBe(0);
          expect(contexts.size).toBe(0);
          expect(core.getHeightGridMemory()).toEqual({
            descriptors: 0,
            descriptorBytes: 0,
            ownedPayloadBytes: 0,
            sharedPayloadReferenceBytes: 0,
          });
          expect(core.getElevationMemory().currentBytes).toBe(0);
        });
