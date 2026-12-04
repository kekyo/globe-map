// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestGlobe } from './globe-fixture.ts';
import { createGlobeDataRuntime } from '../src/globe-data.ts';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
  heightSamplesPointer,
} from '../src/height-grid-factory.ts';
import { createMeter } from '../src/measurement.ts';
import { createGlobeData } from '../src/index.ts';
import { readVectorFixture } from './vector-fixture.ts';

// Keep native map/height lifetimes real; this surface only supports initialization.
// Rendering and visual assertions use the Playwright MCP drivers separately.
beforeEach(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      devicePixelRatio: 1,
      matchMedia: () => new EventTarget(),
    })
  );
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', function () {
    return { observe: () => {}, disconnect: () => {} };
  });
  vi.stubGlobal('getComputedStyle', () => ({
    width: '800px',
    height: '600px',
    boxSizing: 'content-box',
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const surface = () =>
  Object.assign(new EventTarget(), {
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: vi.fn(() => ({
      RENDERBUFFER: 0x8d41,
      RGBA8: 0x8058,
      DEPTH_COMPONENT32F: 0x8cac,
      SAMPLES: 0x80a9,
      getContextAttributes: () => ({ antialias: false }),
      getInternalformatParameter: () => new Int32Array([4, 2]),
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      deleteShader: () => {},
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteProgram: () => {},
      getUniformLocation: () => null,
      getExtension: () => null,
      isContextLost: () => false,
    })),
  });
const view = { lng: 0, lat: 0, z: 2000, bearing: 0 };

it('keeps displayed point heights and history playheads independent while live inputs remain shared', async () => {
  const data = await createGlobeData();
  const fleet = data.addSource({ type: 'points', id: 'fleet' });
  fleet.add([
    {
      id: 'bus',
      lng: 7,
      lat: 0,
      z: 42,
      placement: { mode: 'absolute', reference: 'local' },
    },
  ]);
  const history = data.createPointHistory(
    [0, 1].map((i) => ({
      kind: 'sample' as const,
      id: 'bus',
      utcTimeMs: i * 100,
      endUtcTimeMs: (i + 1) * 100,
      segment: null,
      point: { id: 'bus', lng: i, lat: 0, z: 15, attributes: {} },
    }))
  );
  const a = await data.createGlobeMap(
      surface() as unknown as HTMLCanvasElement,
      { view }
    ),
    b = await data.createGlobeMap(surface() as unknown as HTMLCanvasElement, {
      view,
      verticalReference: 'local',
    });
  try {
    const first = a.getPointView(fleet),
      second = b.getPointView(fleet);
    const observed = second.observePoint('bus', ['current', 'height']);
    const unsubscribe = observed.subscribe(() => {});
    b.setHeightScene({
      verticalReference: 'local',
      terrain: null,
      corrections: [],
    });
    a.setHeightScene({
      verticalReference: 'sphere',
      terrain: null,
      corrections: [],
    });
    expect(first.getPointHeight('bus')?.status).toBe('reference-mismatch');
    expect(second.getPointHeight('bus')?.position?.z).toBe(42);
    expect(observed.getSnapshot()?.height?.position?.z).toBe(42);
    const left = first.createHistoryDisplay(),
      right = second.createHistoryDisplay();
    left.seek(history, 0);
    right.seek(history, 100);
    expect(first.getPoint('bus')?.lng).toBe(0);
    expect(second.getPoint('bus')?.lng).toBe(1);
    expect(fleet.getPoint('bus')?.lng).toBe(7);
    right.release();
    a.release();
    fleet.update({ id: 'bus', lng: 10 });
    second.followSource();
    expect(second.getPoint('bus')?.lng).toBe(10);
    unsubscribe();
  } finally {
    a.release();
    b.release();
    data.release();
  }
});

it('registers terrain and a correction before either canvas and retains selected samples independently', async () => {
  const data = await createGlobeData(),
    foreign = await createGlobeData();
  const grid = {
    sourceId: 'land',
    id: 'hill',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    width: 2,
    height: 2,
    halo: 0,
    sampleLocation: 'nodes',
    tilingScheme: 'equirectangular',
    bounds: { west: -1, east: 1, north: 1, south: -1 },
    values: new Float32Array(4).fill(82),
    validity: new Uint8Array(4).fill(1),
  } as const;
  const terrain = data.registerTerrain(grid);
  const { sourceId, id, revision, verticalReference, ...offsets } = grid;
  const correction = data.registerHeightCorrection({
    id: 'offset',
    revision,
    fromReference: 'local',
    toReference: verticalReference,
    mode: 'grid',
    grid: offsets,
  });
  const other = foreign.registerTerrain(grid);
  grid.values.fill(-100);
  const a = await data.createGlobeMap(
      surface() as unknown as HTMLCanvasElement,
      { view }
    ),
    b = await data.createGlobeMap(surface() as unknown as HTMLCanvasElement, {
      view,
    });
  try {
    a.setTerrain(terrain);
    b.setHeightScene({ verticalReference, terrain, corrections: [correction] });
    expect(() => b.setTerrain(other)).toThrow();
    terrain.release();
    correction.release();
    expect(() => a.setTerrain(terrain)).toThrow();
    expect(() => b.setHeightCorrections([correction])).toThrow();
    a.release();
    expect(b.getTerrainState()).toMatchObject({
      sourceId,
      gridId: id,
      minimumMeters: 82,
    });
    b.setTerrain(null);
    expect(b.getTerrainState().active).toBe(false);
  } finally {
    a.release();
    b.release();
    data.release();
    foreign.release();
  }
});

it('uses one road index for four independent views and retains it until the last view closes', async () => {
  const factory = await createHeightGridFactory({ wasm: 'scalar' });
  const inspection = attachHeightGridFactory(factory, undefined, undefined);
  const data = await createGlobeData({ heightGridFactory: factory });
  const foreign = await createGlobeData({ heightGridFactory: factory });
  const { core } = inspection;
  const counts = () => core.doubles(core.api.gm_vector_observe(0), 5).slice();
  const before = counts();
  const maps = [];
  try {
    const roads = data.addSource({ type: 'vector', id: 'roads' });
    const other = foreign.addSource({ type: 'vector', id: 'roads' });
    const parts = (await readVectorFixture('transportation-index')).map(
      (part) => ({ group: '', data: part })
    );
    roads.replaceGeometryParts(parts);
    const registered = counts();
    expect(registered[2] - before[2]).toBe(15);
    for (const lng of [0, 20, 40, 60]) {
      const map = await data.createGlobeMap(
        surface() as unknown as HTMLCanvasElement,
        { view: { ...view, lng } }
      );
      maps.push(map);
      expect(map.getView().lng).toBe(lng);
      expect(
        map.addLayer({ type: 'line', id: 'streets', source: roads }).source
      ).toBe(roads);
      expect(() =>
        map.addLayer({ type: 'line', id: 'foreign', source: other })
      ).toThrow();
    }
    expect(counts()[0]).toBe(registered[0]);
    expect(counts()[2]).toBe(registered[2]);
    expect(() => data.removeSource('roads')).toThrow();
    maps.shift()!.release();
    roads.replaceGeometryParts(parts);
    expect(maps[0].getLayers()[0].source).toBe(roads);
    data.release();
    await expect(
      data.createGlobeMap(surface() as unknown as HTMLCanvasElement, { view })
    ).rejects.toThrow();
    expect(roads.getGeometryState().featureCount).toBe(2206);
    for (const map of maps) map.release();
    expect(counts()[0]).toBe(before[0]);
  } finally {
    for (const map of maps) map.release();
    data.release();
    foreign.release();
    inspection.dispose();
    factory.release();
  }
});

it.each(['scalar', 'simd'] as const)(
  'shares the external %s height heap across maps without releasing external samples',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const job = factory.createTxt(1, 1, 2);
    job.write(new TextEncoder().encode('42'));
    job.step(4, 1);
    const samples = job.take();
    job.release();
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const first = await createTestGlobe(
      surface() as unknown as HTMLCanvasElement,
      { heightGridFactory: factory, stars: { enabled: false }, view },
      { meter, beforeFrame: () => {}, afterFrame: () => {} }
    );
    try {
      expect(first.core.variant).toBe(wasm);
      expect(first.core.memory).toBe(inspection.core.memory);
      expect(heightSamplesPointer(first.core, samples)).toBeGreaterThan(0);
      const input = meter.measureInput(() => {
        const candidate = first.map.data.heightGrids.createTxt(1, 1, 2);
        candidate.write(new TextEncoder().encode('-0'));
        candidate.step(4, 1);
        return candidate.take();
      });
      expect(input.measurement).toMatchObject({
        work: { elevationInputBytes: 2 },
        operations: { gm_elevation_txt_step: { calls: 1 } },
      });
      first.map.release();
      expect(() => input.value.read()).toThrow(/disposed/);
      expect(samples.read().values[0]).toBe(42);
      const second = await createTestGlobe(
        surface() as unknown as HTMLCanvasElement,
        {
          wasm: 'auto',
          heightGridFactory: factory,
          stars: { enabled: false },
          view,
        },
        undefined
      );
      try {
        expect(second.core.memory).toBe(first.core.memory);
        expect(heightSamplesPointer(second.core, samples)).toBeGreaterThan(0);
      } finally {
        second.map.release();
      }
    } finally {
      first.map.release();
      inspection.dispose();
      factory.release();
    }
    expect(first.core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects a mismatched or closed %s factory before acquiring GL',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const canvas = surface();
    await expect(
      createTestGlobe(
        canvas as unknown as HTMLCanvasElement,
        {
          wasm: wasm === 'scalar' ? 'simd' : 'scalar',
          heightGridFactory: factory,
          view,
        },
        undefined
      )
    ).rejects.toThrow(/backend/);
    expect(canvas.getContext).not.toHaveBeenCalled();
    factory.release();
    await expect(
      createTestGlobe(
        canvas as unknown as HTMLCanvasElement,
        { heightGridFactory: factory, view },
        undefined
      )
    ).rejects.toThrow(/disposed|closed/);
    expect(canvas.getContext).not.toHaveBeenCalled();
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s dataset height leases alive across a retryable native close',
  async (wasm) => {
    const meter = createMeter(() => 0);
    const { data, open } = await createGlobeDataRuntime({ wasm }, meter);
    const globe = open(
      surface() as unknown as HTMLCanvasElement,
      { stars: { enabled: false }, view },
      undefined
    );
    const job = data.heightGrids.createTxt(1, 1, 2);
    job.write(new TextEncoder().encode('42'));
    job.step(4, 1);
    const samples = job.take();
    job.release();
    data.createPointLiveHistory({}, data.createPointLiveHistoryBudget(100000));
    let fail = true;
    const call = meter.call;
    const injected = vi
      .spyOn(meter, 'call')
      .mockImplementation(<T>(name: string, operation: () => T): T =>
        name === 'gm_live_history_close' && fail
          ? (1 as T)
          : call(name, operation)
      );
    try {
      globe.map.release();
      expect(() => data.release()).toThrow(/allocation/);
      expect(samples.read().values[0]).toBe(42);
      expect(globe.core.getElevationMemory().sampleBlocks).toBe(1);
      fail = false;
      data.release();
      expect(() => samples.read()).toThrow(/disposed/);
      expect(globe.core.getElevationMemory().currentBytes).toBe(0);
    } finally {
      fail = false;
      globe.map.release();
      data.release();
      injected.mockRestore();
    }
  }
);

it('notifies a view returning to an already observed live source and detaches reentrant replacements', async () => {
  const data = await createGlobeData();
  const fleet = data.addSource({ id: 'fleet', type: 'points' });
  fleet.add([{ id: 'car', lng: 9, lat: 0, z: 0 }]);
  const open = () =>
    data.createGlobeMap(surface() as unknown as HTMLCanvasElement, { view });
  const a = await open(),
    b = await open();
  try {
    const detail = a.getPointView(fleet),
      overview = b.getPointView(fleet);
    overview.observePoint('car', ['current']).subscribe(() => {});
    const watch = detail.observePoint('car', ['current']);
    const seen: (number | undefined)[] = [];
    watch.subscribe(() => seen.push(watch.getSnapshot()?.current?.lng));
    const track = data.createPointHistory([
      {
        kind: 'sample',
        id: 'car',
        utcTimeMs: 0,
        endUtcTimeMs: null,
        segment: null,
        point: { id: 'car', lng: 24, lat: 0, z: 0, attributes: {} },
      },
    ]);
    detail.createHistoryDisplay().seek(track, 0);
    // Trigger a synchronous observation capture in this initialization-only canvas fixture.
    detail.observePoint('car', ['current']).subscribe(() => {})();
    expect(seen.at(-1)).toBe(24);
    detail.followSource();
    expect(seen.at(-1)).toBe(9);
    const observe = detail.observePoint('car', ['height']);
    observe.subscribe(() => {
      if (!observe.getSnapshot()) return;
      data.removeSource('fleet');
      data
        .addSource({ id: 'fleet', type: 'points' })
        .add([{ id: 'car', lng: 37, lat: 0, z: 0 }]);
    });
    expect(watch.getSnapshot()).toBeUndefined();
    expect(() => b.getPointView(fleet)).toThrow();
    const replacement = data.getSource('fleet')!;
    if (replacement.type !== 'points')
      throw new Error('Expected replacement points');
    expect(b.getPointView(replacement).getPoint('car')?.lng).toBe(37);
  } finally {
    a.release();
    b.release();
    data.release();
  }
});
