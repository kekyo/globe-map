// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import { createViewState } from '../src/view-state.ts';

it('rejects terrain incompatible with camera clearance without changing the accepted ground or camera target', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const view = createViewState(
    core,
    engine.clock,
    { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 },
    { minAltitude: 100, maxAltitude: 10000 },
    800,
    600,
    45
  );
  engine.attachView(view);
  const grid: HeightGrid = {
    sourceId: 'test',
    id: 'terrain',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, east: 1, north: 1, south: -1 },
    values: new Float32Array(4).fill(6000),
    validity: new Uint8Array(4).fill(1),
  };
  try {
    engine.setTerrain(grid);
    const accepted = engine.getTerrainState();
    expect(view.getView().z).toBe(6100);
    expect(() =>
      engine.setTerrain({ ...grid, values: new Float32Array(4).fill(10000) })
    ).toThrow(/clearance/);
    expect(() =>
      engine.setTerrain({
        sourceId: 'test',
        revision: '2',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 10000,
        retainPrevious: false,
        grids: [
          {
            id: 'missing',
            parentId: null,
            level: 0,
            bounds: grid.bounds,
            grid: null,
          },
        ],
      })
    ).toThrow(/clearance/);
    expect(engine.getTerrainState()).toBe(accepted);
    expect(view.getView().z).toBe(6100);
    expect(view.read(undefined).z.target).toBe(1000);
    engine.setTerrain(null);
    expect(view.getView().z).toBe(1000);
  } finally {
    engine.dispose();
  }
});

it('publishes an accepted terrain revision atomically and retains it across graphics loss', async () => {
  const changed: boolean[] = [],
    engine = createLayerEngine(
      await createCore('scalar'),
      {
        getParameter: () => 4096,
        isContextLost: () => true,
      } as unknown as WebGL2RenderingContext,
      (value) => changed.push(value),
      () => {},
      () => {}
    );
  const grid: HeightGrid = {
    sourceId: 'test',
    id: 'terrain',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, east: 1, north: 1, south: -1 },
    values: new Float32Array([-100, 100, 200, 300]),
    validity: new Uint8Array([1, 1, 1, 1]),
  };
  try {
    engine.setTerrain(grid);
    const state = engine.getTerrainState();
    expect(state).toMatchObject({
      active: true,
      minimumMeters: -100,
      maximumMeters: 300,
    });
    expect(changed.at(-1)).toBe(true);
    expect(() =>
      engine.setTerrain({ ...grid, verticalReference: 'unknown' })
    ).toThrow();
    expect(engine.getTerrainState()).toBe(state);
    engine.lose();
    expect(engine.getTerrainState()).toBe(state);
    engine.setTerrain(null);
    expect(engine.getTerrainState()).toMatchObject({
      active: false,
      revision: 2,
    });
    const observer = engine.observeTerrain();
    engine.dispose();
    expect(observer.getSnapshot().disposed).toBe(true);
  } finally {
    engine.dispose();
  }
});

it('delivers a terrain replacement made from an observer on the next publication', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const grid: HeightGrid = {
    sourceId: 'test',
    id: 'terrain',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, east: 1, north: 1, south: -1 },
    values: new Float32Array(4),
    validity: new Uint8Array(4).fill(1),
  };
  const notices: string[] = [],
    observer = engine.observeTerrain();
  try {
    observer.subscribe(() => {
      const state = observer.getSnapshot();
      notices.push(`first:${state.revision}`);
      if (state.revision === 1)
        engine.setTerrain({
          ...grid,
          revision: '2',
          values: new Float32Array(4).fill(100),
        });
    });
    observer.subscribe(() =>
      notices.push(`second:${observer.getSnapshot().revision}`)
    );
    engine.setTerrain(grid);
    engine.advance(1);
    expect(engine.getTerrainState().maximumMeters).toBe(100);
    expect(notices).toEqual(['first:1', 'first:2', 'second:2']);
    engine.advance(2);
    expect(notices).toHaveLength(3);
  } finally {
    engine.dispose();
  }
});
