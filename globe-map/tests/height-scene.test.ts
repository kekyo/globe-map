// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createCoreFacade,
  createCore,
  type CoordinateCore,
} from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createCamera } from '../src/camera.ts';
import { defaultQuality } from '../src/quality.ts';
import { createViewState } from '../src/view-state.ts';
import type { HeightGrid } from '../src/terrain-types.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
const grid = (reference: string, value: number): HeightGrid => ({
  sourceId: 'test',
  id: 'ground',
  revision: '1',
  verticalReference: reference,
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: -1, east: 1, north: 1, south: -1 },
  values: new Float32Array(4).fill(value),
  validity: new Uint8Array(4).fill(1),
});

it.each(['scalar', 'simd'] as const)(
  'switches the whole height scene before publication while preserving raw coordinates and stable input tokens (%s)',
  async (mode) => {
    const core = await createCore(mode),
      engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'old'
      );
    const source = engine.addSource({ id: 'points', type: 'points' });
    try {
      source.add([
        {
          id: 'old',
          lng: 0,
          lat: 0,
          z: 10,
          placement: { mode: 'absolute', reference: 'old' },
        },
        {
          id: 'new',
          lng: 0,
          lat: 0,
          z: 20,
          placement: { mode: 'absolute', reference: 'new' },
        },
        {
          id: 'model',
          lng: 0,
          lat: 0,
          z: 30,
          placement: {
            mode: 'absolute',
            reference: 'input',
            correctionId: 'convert',
          },
        },
        {
          id: 'ground',
          lng: 0,
          lat: 0,
          z: 5,
          placement: { mode: 'relative-to-terrain' },
        },
      ]);
      engine.advance(12);
      const raw = source.getPointStates(['old', 'new', 'model', 'ground']);
      const old = engine.getPointView(source).observePoint('old', ['height']),
        next = engine.getPointView(source).observePoint('new', ['height']);
      old.subscribe(() => {});
      next.subscribe(() => {});
      const observations: unknown[] = [];
      const terrainObserver = engine.observeTerrain();
      terrainObserver.subscribe(() => {
        if (!terrainObserver.getSnapshot().disposed)
          observations.push([
            terrainObserver.getSnapshot().verticalReference,
            old.getSnapshot()?.height?.status,
            next.getSnapshot()?.height?.status,
          ]);
      });
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: grid('new', 50),
        corrections: [
          {
            id: 'convert',
            revision: '1',
            fromReference: 'input',
            toReference: 'new',
            mode: 'approximate',
          },
        ],
      });
      expect(observations).toEqual([['new', 'reference-mismatch', 'resolved']]);
      expect(
        engine
          .getPointView(source)
          .getPointHeights(['old', 'new', 'model', 'ground'])
          .map((x) => x?.status)
      ).toEqual([
        'reference-mismatch',
        'resolved',
        'resolved',
        'surface-unavailable',
      ]);
      expect(source.getPointState('new')?.current.z).toBe(20);
      expect(source.getPointStates(['old', 'new', 'model', 'ground'])).toEqual(
        raw
      );
      const revision = engine.getTerrainState().revision;
      engine.setHeightScene({
        verticalReference: 'old',
        terrain: null,
        corrections: [],
      });
      expect(engine.getTerrainState().revision).toBeGreaterThan(revision);
      expect(
        engine
          .getPointView(source)
          .getPointHeights(['old', 'new', 'model', 'ground'])
          .map((x) => x?.status)
      ).toEqual([
        'resolved',
        'reference-mismatch',
        'correction-unavailable',
        'resolved',
      ]);
      source.add([
        {
          id: 'later',
          lng: 0,
          lat: 0,
          z: 40,
          placement: { mode: 'absolute', reference: 'new' },
        },
      ]);
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: null,
        corrections: [],
      });
      expect(engine.getPointView(source).getPointHeight('later')?.status).toBe(
        'resolved'
      );
      expect(source.getPointStates(['old', 'new', 'model', 'ground'])).toEqual(
        raw
      );
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid references, extreme terrain and native allocation failure without changing observations (%s)',
  async (mode) => {
    const original = await createCore(mode);
    let fail = false;
    const core: CoordinateCore = Object.assign(
      createCoreFacade(original, undefined),
      {
        api: {
          ...original.api,
          gm_height_context_create: (token: number) =>
            fail ? 0 : original.api.gm_height_context_create(token),
        },
      }
    );
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'old'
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
    const source = engine.addSource({ id: 'p', type: 'points' });
    source.add([
      {
        id: 'a',
        lng: 0,
        lat: 0,
        z: 10,
        placement: { mode: 'absolute', reference: 'old' },
      },
    ]);
    try {
      engine.setHeightScene({
        verticalReference: 'old',
        terrain: grid('old', 300),
        corrections: [],
      });
      const accepted = engine.getTerrainState(),
        height = engine.getPointView(source).getPointHeight('a'),
        raw = source.getPointState('a'),
        camera = view.getView(),
        notify = vi.fn();
      engine.observeTerrain().subscribe(notify);
      for (const scene of [
        { verticalReference: 'unknown', terrain: null, corrections: [] },
        {
          verticalReference: 'new',
          terrain: grid('new', 10000),
          corrections: [],
        },
        {
          verticalReference: 'new',
          terrain: null,
          corrections: [
            {
              id: 'bad',
              revision: '1',
              fromReference: 'input',
              toReference: 'other',
              mode: 'approximate' as const,
            },
          ],
        },
      ])
        expect(() => engine.setHeightScene(scene)).toThrow();
      fail = true;
      expect(() =>
        engine.setHeightScene({
          verticalReference: 'new',
          terrain: grid('new', 200),
          corrections: [],
        })
      ).toThrow(/allocation/);
      expect(engine.getTerrainState()).toBe(accepted);
      expect(engine.getPointView(source).getPointHeight('a')).toEqual(height);
      expect(source.getPointState('a')).toEqual(raw);
      expect(view.getView()).toEqual(camera);
      expect(notify).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  }
);

it('publishes a reentrant replacement as a complete later generation and permits disposal', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'first'
    );
  const source = engine.addSource({ id: 'p', type: 'points' });
  source.add([
    {
      id: 'a',
      lng: 0,
      lat: 0,
      z: 1,
      placement: { mode: 'absolute', reference: 'second' },
    },
  ]);
  const observer = engine.getPointView(source).observePoint('a', ['height']);
  let replaced = false;
  engine.observeTerrain().subscribe(() => {
    if (engine.observeTerrain().getSnapshot().disposed || replaced) return;
    replaced = true;
    engine.setHeightScene({
      verticalReference: 'third',
      terrain: null,
      corrections: [],
    });
    expect(engine.getPointView(source).getPointHeight('a')?.status).toBe(
      'reference-mismatch'
    );
  });
  const states: string[] = [];
  observer.subscribe(() =>
    states.push(observer.getSnapshot()?.height?.status ?? 'absent')
  );
  states.length = 0;
  try {
    engine.setHeightScene({
      verticalReference: 'second',
      terrain: null,
      corrections: [],
    });
    expect(engine.getTerrainState().verticalReference).toBe('third');
    engine.advance(1);
    expect(states).toEqual(['reference-mismatch']);
    engine.observeTerrain().subscribe(() => engine.dispose());
    expect(() =>
      engine.setHeightScene({
        verticalReference: 'fourth',
        terrain: null,
        corrections: [],
      })
    ).not.toThrow();
    expect(source.getState().disposed).toBe(true);
  } finally {
    engine.dispose();
  }
});

it('snapshots terrain and correction heap views together before either candidate grows memory', async () => {
  const original = await createCore('scalar'),
    bytes = original.allocate(40);
  let grow = false;
  const core: CoordinateCore = Object.assign(
    createCoreFacade(original, undefined),
    {
      api: {
        ...original.api,
        gm_terrain_create: () => {
          if (grow) {
            grow = false;
            original.memory.grow(1);
          }
          return original.api.gm_terrain_create();
        },
      },
    }
  );
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {},
    'old'
  );
  try {
    original.floats(bytes, 8).set([100, 100, 100, 100, 50, 50, 50, 50]);
    new Uint8Array(original.memory.buffer, bytes + 32, 8).fill(1);
    const terrain = {
      ...grid('new', 100),
      values: original.floats(bytes, 4),
      validity: new Uint8Array(original.memory.buffer, bytes + 32, 4),
    };
    const correction = {
      unit: terrain.unit,
      tilingScheme: terrain.tilingScheme,
      width: 2,
      height: 2,
      sampleLocation: terrain.sampleLocation,
      halo: terrain.halo,
      bounds: terrain.bounds,
      values: original.floats(bytes + 16, 4),
      validity: new Uint8Array(original.memory.buffer, bytes + 36, 4),
    };
    const source = engine.addSource({ id: 'p', type: 'points' });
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
    grow = true;
    engine.setHeightScene({
      verticalReference: 'new',
      terrain,
      corrections: [
        {
          id: 'offset',
          revision: '1',
          fromReference: 'input',
          toReference: 'new',
          mode: 'grid',
          grid: correction,
        },
      ],
    });
    expect(engine.getTerrainState().maximumMeters).toBe(100);
    expect(engine.getPointView(source).getPointHeight('a')?.position?.z).toBe(
      150
    );
    engine.setHeightCorrections([
      {
        id: 'offset',
        revision: '2',
        fromReference: 'input',
        toReference: 'new',
        mode: 'approximate',
      },
    ]);
    expect(() => engine.setTerrain(grid('old', 0))).toThrow(/reference/);
    engine.setTerrain(grid('new', 200));
    expect(engine.getTerrainState().maximumMeters).toBe(200);
  } finally {
    engine.dispose();
    original.api.free(bytes);
  }
});

it('preflights aggregate observation allocation before replacing a successful scene', async () => {
  const original = await createCore('scalar');
  let fail = false;
  const core: CoordinateCore = Object.assign(
    createCoreFacade(original, undefined),
    {
      api: {
        ...original.api,
        gm_state_reserve: (owner: number, kind: number, bytes: number) =>
          fail && kind === 1
            ? 0
            : original.api.gm_state_reserve(owner, kind, bytes),
      },
    }
  );
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {},
    'old'
  );
  try {
    const source = engine.addSource({ id: 'p', type: 'points' });
    source.add(
      Array.from({ length: 10 }, (_, id) => ({
        id,
        lng: 0,
        lat: 0,
        z: id,
        placement: { mode: 'absolute' as const, reference: 'old' },
      }))
    );
    engine.setHeightScene({
      verticalReference: 'old',
      terrain: null,
      corrections: [],
    });
    const observers = Array.from({ length: 10 }, (_, id) =>
      engine.getPointView(source).observePoint(id, ['height'])
    );
    const notices = vi.fn();
    observers.forEach((observer) => observer.subscribe(notices));
    notices.mockClear();
    const before = observers.map((observer) => observer.getSnapshot()),
      terrain = engine.getTerrainState();
    fail = true;
    expect(() =>
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: null,
        corrections: [],
      })
    ).toThrow(/output allocation/);
    fail = false;
    expect(engine.getTerrainState()).toBe(terrain);
    expect(observers.map((observer) => observer.getSnapshot())).toEqual(before);
    expect(engine.getPointView(source).getPointHeight(0)?.status).toBe(
      'resolved'
    );
    expect(notices).not.toHaveBeenCalled();
  } finally {
    engine.dispose();
  }
});

it('rebinds camera borrowers before releasing old terrain and leaves the numeric camera target unchanged', async () => {
  const original = await createCore('scalar');
  let bound = 0;
  const released: number[] = [];
  const core: CoordinateCore = Object.assign(
    createCoreFacade(original, undefined),
    {
      api: {
        ...original.api,
        gm_camera_bind_surface: (
          camera: number,
          surface: number,
          terrain: number,
          clearance: number
        ) => {
          const result = original.api.gm_camera_bind_surface(
            camera,
            surface,
            terrain,
            clearance
          );
          if (result) bound = terrain;
          return result;
        },
        gm_terrain_destroy: (owner: number) => {
          expect(owner).not.toBe(bound);
          released.push(owner);
          original.api.gm_terrain_destroy(owner);
        },
      },
    }
  );
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {},
    'old'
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
  try {
    engine.setHeightScene({
      verticalReference: 'old',
      terrain: grid('old', 2000),
      corrections: [],
    });
    expect(view.getView().z).toBe(2100);
    expect(view.read(undefined).z.target).toBe(1000);
    const first = bound;
    engine.setHeightScene({
      verticalReference: 'new',
      terrain: grid('new', 3000),
      corrections: [],
    });
    expect(view.getView().z).toBe(3100);
    expect(view.read(undefined).z.target).toBe(1000);
    expect(released).toContain(first);
    engine.setHeightScene({
      verticalReference: 'sphere',
      terrain: null,
      corrections: [],
    });
    expect(view.getView().z).toBe(1000);
    expect(bound).toBe(0);
  } finally {
    bound = 0;
    engine.dispose();
  }
});

it('preserves pending updates and in-progress interpolation when a height observer changes the scene', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'old'
    );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  try {
    const source = engine.addSource({ id: 'p', type: 'points' });
    source.add([
      {
        id: 'a',
        lng: 0,
        lat: 0,
        z: 10,
        placement: { mode: 'absolute', reference: 'old' },
      },
    ]);
    engine.advance(0);
    source.update(
      {
        id: 'a',
        z: {
          value: 30,
          interpolation: {
            mode: 'feedback',
            durationMs: 1000,
            easing: { type: 'linear' },
          },
        },
      },
      0
    );
    engine.advance(500);
    const observer = engine.getPointView(source).observePoint('a', ['height']);
    let updated = false;
    observer.subscribe(() => {
      if (updated || observer.getSnapshot()?.height?.status !== 'resolved')
        return;
      updated = true;
      const raw = source.getPointState('a');
      source.update(
        { id: 'a', placement: { mode: 'absolute', reference: 'new' } },
        500
      );
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: null,
        corrections: [],
      });
      expect(source.getPointState('a')).toEqual(raw);
      expect(engine.getPointView(source).getPointHeight('a')?.status).toBe(
        'reference-mismatch'
      );
    });
    engine.setHeightScene({
      verticalReference: 'old',
      terrain: null,
      corrections: [],
    });
    expect(updated).toBe(true);
    expect(source.getPointState('a')?.current.z).toBe(20);
    expect(
      source.getPointState('a')?.interpolation.z?.configuration?.durationMs
    ).toBe(1000);
    engine.advance(600);
    engine.select(camera, 1, defaultQuality, () => true);
    engine.prepare(camera);
    expect(engine.getPointView(source).getPointHeight('a')).toMatchObject({
      status: 'resolved',
      placement: { reference: 'new' },
    });
    expect(source.getPointState('a')?.target.z).toBe(30);
    expect(source.getPointState('a')?.current.z).toBe(22);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});
