// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import { createCoreFacade, type CoordinateCore } from '../src/core.ts';
import type { PointHeightCorrection } from '../src/height-context-types.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

const geometry = {
  width: 2,
  height: 2,
  halo: 0 as const,
  tilingScheme: 'equirectangular' as const,
  sampleLocation: 'nodes' as const,
  bounds: { west: -1, north: 1, east: 1, south: -1 },
};
const ground = (height: number): HeightGrid => ({
  ...geometry,
  sourceId: 'ground',
  id: 'ground',
  revision: '1',
  verticalReference: 'sphere',
  unit: 'meters',
  values: new Float32Array(4).fill(height),
  validity: new Uint8Array(4).fill(1),
});
const legacyCorrection = (
  height: number,
  revision: string
): PointHeightCorrection => ({
  id: 'offset',
  revision,
  fromReference: 'input',
  toReference: 'sphere',
  mode: 'grid',
  grid: {
    ...geometry,
    unit: 'meters',
    values: new Float32Array(4).fill(height),
    validity: new Uint8Array(4).fill(1),
  },
});

for (const wasm of ['scalar', 'simd'] as const)
  for (const shared of ['ground', 'correction'] as const)
    it(`copies every ${wasm} legacy scene input before its shared ${shared} clone grows the heap`, async () => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined);
      let grow = false,
        growth = 0;
      const core: CoordinateCore = Object.assign(
        createCoreFacade(scope.core, undefined),
        {
          api: {
            ...scope.core.api,
            gm_height_grid_clone_shared: (pointer: number) => {
              if (grow) {
                grow = false;
                core.memory.grow(1);
                growth++;
              }
              return scope.core.api.gm_height_grid_clone_shared(pointer);
            },
          },
        }
      );
      const engine = createLayerEngine(
        core,
        {
          getParameter: () => 4096,
          isContextLost: () => true,
        } as unknown as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {},
        'sphere'
      );
      const bytes = core.allocate(20);
      try {
        const source = engine.addSource({ id: 'points', type: 'points' });
        source.add([
          {
            id: 'a',
            lng: 0,
            lat: 0,
            z: 100,
            placement: {
              mode: 'absolute',
              reference: 'input',
              correctionId: 'offset',
            },
          },
        ]);
        engine.setHeightScene({
          verticalReference: 'sphere',
          terrain: ground(7),
          corrections: [legacyCorrection(10, '1')],
        });
        expect(
          engine.getPointView(source).getPointHeight('a')?.position?.z
        ).toBe(110);
        const value = shared === 'ground' ? 3 : 40;
        const text = new TextEncoder().encode(
            `${value},${value}\n${value},${value}`
          ),
          job = factory.createTxt(2, 2, text.length);
        job.write(text);
        while (!job.step(64, 4)) {}
        const samples = job.take(),
          data = factory.createGrid(samples, geometry);
        samples.release();
        job.release();
        const borrowedValues = core.floats(bytes, 4),
          borrowedMask = new Uint8Array(core.memory.buffer, bytes + 16, 4);
        borrowedValues.fill(shared === 'ground' ? 40 : 3);
        borrowedMask.fill(1);
        const legacy = {
          ...geometry,
          unit: 'meters' as const,
          values: borrowedValues,
          validity: borrowedMask,
        };
        let notified = 0;
        const unsubscribe = engine.observeTerrain().subscribe(() => {
          if (engine.getTerrainState().disposed) return;
          notified++;
          data.retain().release();
          data.release();
          expect(
            engine.getPointView(source).getPointHeight('a')?.position?.z
          ).toBe(140);
        });
        grow = true;
        engine.setHeightScene({
          verticalReference: 'sphere',
          terrain:
            shared === 'ground'
              ? {
                  sourceId: 'ground',
                  id: 'ground',
                  revision: '2',
                  verticalReference: 'sphere',
                  unit: 'meters',
                  data,
                }
              : { ...ground(3), ...legacy, revision: '2' },
          corrections: [
            {
              ...legacyCorrection(40, '2'),
              mode: 'grid',
              grid: shared === 'correction' ? { unit: 'meters', data } : legacy,
            },
          ],
        });
        unsubscribe();
        expect(growth).toBe(1);
        expect(borrowedValues.byteLength).toBe(0);
        expect(notified).toBe(1);
        expect(
          engine.getPointView(source).getPointHeight('a')?.position?.z
        ).toBe(140);
        expect(source.getPointState('a')?.current).toEqual({
          lng: 0,
          lat: 0,
          z: 100,
        });
        expect(engine.getTerrainState().maximumMeters).toBe(3);
        factory.release();
        expect(
          engine.getPointView(source).getPointHeight('a')?.position?.z
        ).toBe(140);
      } finally {
        engine.dispose();
        core.api.free(bytes);
        scope.dispose();
        factory.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
      expect(core.getHeightGridMemory().descriptors).toBe(0);
    });

for (const wasm of ['scalar', 'simd'] as const)
  for (const intervening of ['dispose', 'replace'] as const)
    it(`rejects a stale ${wasm} prepared correction scene after ${intervening}`, async () => {
      const factory = await createHeightGridFactory({ wasm }),
        scope = attachHeightGridFactory(factory, undefined, undefined);
      const owner = createPointHeightContext(scope.core, 'sphere');
      try {
        owner.setCorrections([legacyCorrection(10, '1')]);
        const candidate = owner.prepareScene(
          'sphere',
          [legacyCorrection(40, '2')],
          []
        );
        if (intervening === 'dispose') owner.dispose();
        else owner.setCorrections([legacyCorrection(60, '3')]);
        expect(() => candidate.commit()).toThrow(/disposed|changed/i);
        candidate.dispose();
        if (intervening === 'replace') {
          const bytes = scope.core.allocate(40);
          try {
            scope.core.doubles(bytes, 3).set([0, 0, 100]);
            expect(
              scope.core.api.gm_height_context_sample_many(
                owner.native(),
                owner.modelId('offset'),
                owner.referenceId('input'),
                bytes,
                1,
                bytes + 24,
                bytes + 32
              )
            ).toBe(1);
            expect(scope.core.doubles(bytes + 24, 1)[0]).toBe(160);
          } finally {
            scope.core.api.free(bytes);
          }
        }
      } finally {
        owner.dispose();
        scope.dispose();
        factory.release();
      }
      expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
    });
