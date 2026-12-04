// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createTerrain } from '../src/terrain.ts';
import { createCamera } from './camera-fixture.ts';
import { selectTiles } from './selection-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  'observes repeated local terrain work without changing %s selection or samples',
  async (variant) => {
    const meter = createMeter(() => performance.now());
    const core = await createCore(variant, meter);
    expect(core.getTerrainSummaryStatistics).toBeTypeOf('function');
    const initial = core.getTerrainSummaryStatistics();
    expect(initial).toEqual({
      builtSamples: 0,
      completedSummaries: 0,
      querySamples: 0,
      queryBlocks: 0,
      allocationAttempts: 0,
      retains: 0,
      releases: 0,
    });
    const emptyMemory = {
      summaries: 0,
      summaryReferences: 0,
      referenceBytes: 0,
      currentBytes: 0,
      peakBytes: 0,
    };
    expect(core.getTerrainSummaryMemory()).toEqual(emptyMemory);
    const terrain = createTerrain(core, 'sphere');
    const camera = createCamera(
      core,
      { lng: 0.125, lat: 0.875, z: 20000, bearing: 0, pitch: 0 },
      1000,
      800,
      45
    );
    const bounds = { west: 0, north: 1, east: 1, south: 0 };
    const values = new Float32Array(64 * 64);
    values[values.length - 1] = 1000;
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
        sourceId: 'summary-observation',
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
              sourceId: 'summary-observation',
              id: 'grid',
              revision: '1',
              verticalReference: 'sphere',
              unit: 'meters',
              tilingScheme: 'equirectangular',
              sampleLocation: 'nodes',
              halo: 0,
              width: 64,
              height: 64,
              bounds,
              values,
              validity: new Uint8Array(values.length).fill(1),
            },
          },
        ],
      });
      const expected = select();
      expect(expected.tiles.length).toBeGreaterThan(0);
      expect(expected.geometryLimited).toBe(false);
      const coordinates = new Float64Array([0.125, 1, 0.875, 0]);
      const sample = terrain.sample(coordinates);
      expect([...sample.heights]).toEqual([0, 1000]);
      expect([...sample.statuses]).toEqual([1, 1]);
      expect(core.getTerrainSummaryStatistics()).toEqual(initial);

      meter.enabled = true;
      core.setTerrainSummaryObservation(true);
      expect(select()).toEqual(expected);
      const first = core.getTerrainSummaryStatistics();
      expect(first.querySamples).toBeGreaterThan(0);
      expect(first).toEqual({ ...initial, querySamples: first.querySamples });
      expect(terrain.sample(coordinates)).toEqual(sample);
      expect(core.getTerrainSummaryStatistics()).toEqual(first);
      // A second facade shares observation without resetting or disabling it.
      const facade = createCoreFacade(core, undefined);
      expect(facade.getTerrainSummaryStatistics()).toEqual(first);
      core.setTerrainSummaryObservation(true);
      expect(select()).toEqual(expected);
      const second = core.getTerrainSummaryStatistics();
      expect(second.querySamples).toBe(first.querySamples * 2);
      expect(first.querySamples).toBeGreaterThan(0);
      expect(initial.querySamples).toBe(0);

      core.memory.grow(1);
      expect(core.getTerrainSummaryStatistics()).toEqual(second);
      expect(core.getTerrainSummaryMemory()).toEqual(emptyMemory);
      expect(
        meter.measureInput(() => {
          core.getTerrainSummaryStatistics();
          core.getTerrainSummaryMemory();
          core.resetTerrainSummaryPeaks();
          core.setTerrainSummaryObservation(false);
          core.setTerrainSummaryObservation(true);
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      expect(core.getTerrainSummaryStatistics()).toEqual(second);
      core.setTerrainSummaryObservation(false);
      expect(select()).toEqual(expected);
      expect(core.getTerrainSummaryStatistics()).toEqual(second);
      expect(terrain.sample(coordinates)).toEqual(sample);
      core.resetTerrainSummaryPeaks();
      expect(select()).toEqual(expected);
      expect(core.getTerrainSummaryStatistics()).toEqual(second);
      core.setTerrainSummaryObservation(true);
      expect(select()).toEqual(expected);
      expect(core.getTerrainSummaryStatistics().querySamples).toBe(
        first.querySamples * 3
      );
      console.info(
        JSON.stringify({
          scenario: 'terrain-summary-public',
          variant,
          gridNodes: values.length,
          samplesPerSelection: first.querySamples,
          observedSelections: 3,
          totalQuerySamples: core.getTerrainSummaryStatistics().querySamples,
          selectedTiles: expected.tiles.length,
          geometryLimited: expected.geometryLimited,
          summaryMemory: core.getTerrainSummaryMemory(),
        })
      );
    } finally {
      terrain.dispose();
      camera.dispose();
    }
    expect(core.getTerrainSummaryMemory()).toEqual(emptyMemory);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
