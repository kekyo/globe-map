// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { createTerrain } from '../src/terrain.ts';
import { createCamera } from './camera-fixture.ts';
import { selectTiles } from './selection-fixture.ts';

const runtime = vi.hoisted(() => ({
  core: undefined as CoordinateCore | undefined,
}));

// Keep terrain selection and observation real; only browser setup is replaced.
vi.mock('../src/globe.ts', () => ({
  createGlobeView: (
    _canvas: unknown,
    _options: unknown,
    _hooks: unknown,
    core: CoordinateCore,
    _state: unknown,
    data: GlobeData,
    release: () => void
  ) => {
    runtime.core = core;
    return { core, map: { data, ...releaseMethods(release) } };
  },
}));

it.each(['scalar', 'simd'] as const)(
  'records %s terrain summary work separately from ABI calls and other ownership',
  async (wasm) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm, view: { lng: 0.125, lat: 0.875, z: 20000, bearing: 0 } },
      () => {},
      () => {}
    );
    expect(observed.terrainSummaryStatistics).toBeTypeOf('function');
    const core = runtime.core!;
    const terrain = createTerrain(core, 'sphere');
    const camera = createCamera(
      core,
      { lng: 0.125, lat: 0.875, z: 20000, bearing: 0, pitch: 0 },
      1000,
      800,
      45
    );
    const bounds = { west: 0, north: 1, east: 1, south: 0 };
    const select = () =>
      selectTiles(
        camera,
        {
          tilingScheme: 'equirectangular',
          urlTemplate: '/{z}/{x}/{y}',
          tileSize: 256,
          minZoom: 0,
          maxZoom: 14,
        },
        1,
        new Set(),
        { geometryErrorPixels: 0.075, tileResolutionScale: 1 },
        0,
        terrain.native(),
        true
      );
    try {
      terrain.set({
        sourceId: 'benchmark-summary',
        revision: '1',
        verticalReference: 'sphere',
        minimumMeters: -200,
        maximumMeters: 3000,
        retainPrevious: false,
        grids: [
          {
            id: 'grid',
            parentId: null,
            level: 0,
            bounds,
            grid: {
              sourceId: 'benchmark-summary',
              id: 'grid',
              revision: '1',
              verticalReference: 'sphere',
              unit: 'meters',
              tilingScheme: 'equirectangular',
              sampleLocation: 'nodes',
              halo: 0,
              width: 2,
              height: 2,
              bounds,
              values: new Float32Array([0, 0, 0, 10]),
              validity: new Uint8Array(4).fill(1),
            },
          },
        ],
      });
      const initial = observed.terrainSummaryStatistics();
      const off = observed.measureInput(select);
      expect(off.measurement).toBeUndefined();
      expect(observed.terrainSummaryStatistics()).toEqual(initial);
      observed.setRecording(true);
      const on = observed.measureInput(select);
      expect(on.value).toEqual(off.value);
      expect(on.measurement?.operations.gm_select.calls).toBe(1);
      const recorded = observed.terrainSummaryStatistics();
      expect(recorded.querySamples).toBeGreaterThan(initial.querySamples);
      expect(recorded).toEqual(core.getTerrainSummaryStatistics());
      expect(observed.resources().terrainSummary).toEqual({
        summaries: 0,
        summaryReferences: 0,
        referenceBytes: 0,
        currentBytes: 0,
        peakBytes: 0,
      });
      const elevation = observed.resources().elevation;
      const model = observed.resources().elevationModel;
      expect(
        observed.measureInput(() => {
          observed.terrainSummaryStatistics();
          observed.resources();
          observed.resetTerrainSummaryPeaks();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      expect(observed.terrainSummaryStatistics()).toEqual(recorded);
      expect(observed.resources().elevation).toEqual(elevation);
      expect(observed.resources().elevationModel).toEqual(model);
      observed.setRecording(false);
      expect(observed.measureInput(select).value).toEqual(off.value);
      expect(observed.terrainSummaryStatistics()).toEqual(recorded);
      observed.setRecording(true);
      observed.setRecording(true);
      expect(select()).toEqual(off.value);
      expect(observed.terrainSummaryStatistics().querySamples).toBe(
        recorded.querySamples * 2
      );
      console.info(
        JSON.stringify({
          scenario: 'terrain-summary-benchmark',
          variant: wasm,
          samplesPerSelection: recorded.querySamples,
          observedSelections: 2,
          totalQuerySamples: observed.terrainSummaryStatistics().querySamples,
          summaryMemory: observed.resources().terrainSummary,
        })
      );
    } finally {
      terrain.dispose();
      camera.dispose();
      observed.map.release();
    }
    expect(observed.resources().terrainSummary.currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
