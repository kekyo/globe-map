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

const terrainView = { lng: 45, lat: 45, z: 1000000, bearing: 0 };
const terrainSource = {
  sourceId: 'dem',
  verticalReference: 'sphere',
  encoding: 'gsi-txt',
  minimumMeters: -100,
  maximumMeters: 200,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  tileSize: 2,
  minZoom: 1,
  maxZoom: 1,
  bounds: { west: 0, north: 90, east: 90, south: 0 },
} as const;

// Each 2 × 2 tile is a constant 42 m in its input datum.
it.each([
  [
    'terrarium',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNo0GIAIgYIBQAUpgKpj+SdUgAAAABJRU5ErkJggg==',
  ],
  [
    'terrain-rgb',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGNg7HBh7HBhgFAAFW4DNa3xy/wAAAAASUVORK5CYII=',
  ],
  [
    'gsi-png',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgEMgAIQgFAAuOAeHCuN4eAAAAAElFTkSuQmCC',
  ],
  ['gsi-txt', null],
] as const)(
  'terrain provider converts %s into the map datum before publication',
  async (encoding, base64) => {
    using data = await createGlobeData();
    using map = await data.createGlobeMap(
      Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
      { view: terrainView }
    );
    using builder = data.heightGrids.createModel({
      width: 2,
      height: 2,
      halo: 0,
      bounds: terrainSource.bounds,
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
    });
    builder.writeRows([
      [5, 5],
      [5, 5],
    ]);
    while (!builder.step(4)) {}
    using model = builder.take();
    const load = vi.fn(async () =>
      base64
        ? new Uint8Array(Buffer.from(base64, 'base64'))
        : new TextEncoder().encode('42,42\n42,42')
    );
    using provider = map.createTerrainProvider({
      ...terrainSource,
      encoding,
      verticalReference: 'local',
      correction: { model, toReference: 'sphere' },
      load,
    });
    model.release();
    expect(map.getTerrainState()).toMatchObject({
      active: true,
      sourceId: 'dem',
      maximumMeters: null,
    });
    const changed = vi.fn();
    provider.observeState().subscribe(changed);
    await expect.poll(() => provider.getState().loading).toBe(false);
    expect(provider.getState()).toMatchObject({ ready: 1, error: null });
    expect(load).toHaveBeenCalledExactlyOnceWith(
      { z: 1, x: 2, y: 0, bounds: terrainSource.bounds },
      expect.any(AbortSignal)
    );
    expect(map.getTerrainState()).toMatchObject({
      minimumMeters: 47,
      maximumMeters: 47,
    });
    expect(changed).toHaveBeenCalled();
    provider.release();
    expect(map.getTerrainState().active).toBe(false);
  }
);

it('terrain provider separates failed, missing and partial tiles and retains the last good samples on retry', async () => {
  using data = await createGlobeData();
  using map = await data.createGlobeMap(
    Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
    { view: terrainView }
  );
  const load = vi
    .fn<() => Promise<Uint8Array | null>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(new TextEncoder().encode('e,e\ne,e'))
    .mockResolvedValueOnce(new TextEncoder().encode('42,e\ne,1'))
    .mockResolvedValueOnce(null);
  using provider = map.createTerrainProvider({ ...terrainSource, load });
  await expect.poll(() => provider.getState().loading).toBe(false);
  expect(provider.getState()).toMatchObject({ failed: 1, error: 'offline' });
  for (let i = 0; i < 2; i++) {
    provider.retry();
    await expect.poll(() => provider.getState().loading).toBe(false);
    expect(provider.getState()).toMatchObject({
      noData: 1,
      failed: 0,
      error: null,
    });
  }
  const off = map.observeTerrain().subscribe(() => {
    if (map.getTerrainState().maximumMeters === 42) throw new Error('observer');
  });
  provider.retry();
  await expect.poll(() => provider.getState().loading).toBe(false);
  off();
  expect(map.getTerrainState()).toMatchObject({
    minimumMeters: 1,
    maximumMeters: 42,
  });
  provider.retry();
  await expect.poll(() => provider.getState().loading).toBe(false);
  expect(map.getTerrainState().maximumMeters).toBe(42);
  expect(load).toHaveBeenCalledTimes(5);
});

it('terrain provider ignores superseded results and aborts on terrain removal or map release', async () => {
  using data = await createGlobeData();
  using map = await data.createGlobeMap(
    Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
    { view: terrainView }
  );
  let finish!: (bytes: Uint8Array) => void;
  const late = new Promise<Uint8Array>((resolve) => {
    finish = resolve;
  });
  const signals: AbortSignal[] = [];
  const start = () =>
    map.createTerrainProvider({
      ...terrainSource,
      load: async (_, signal) => {
        signals.push(signal);
        return await late;
      },
    });
  using first = start();
  await expect.poll(() => signals.length).toBe(1);
  expect(() =>
    map.createTerrainProvider({
      ...terrainSource,
      verticalReference: 'local',
      load: async () => null,
    })
  ).toThrow();
  expect(signals[0].aborted).toBe(false);
  using second = start();
  await expect.poll(() => signals.length).toBe(2);
  expect(signals[0].aborted).toBe(true);
  first.release();
  expect(map.getTerrainState().active).toBe(true);
  map.setTerrain(null);
  expect(signals[1].aborted).toBe(true);
  expect(second.getState().disposed).toBe(true);
  using last = start();
  await expect.poll(() => signals.length).toBe(3);
  map.release();
  expect(signals[2].aborted).toBe(true);
  finish(new TextEncoder().encode('42,42\n42,42'));
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(last.getState()).toMatchObject({ disposed: true, loading: false });
});

it('terrain provider keeps the last admitted revision on failed preparation and releases all samples after retry', async () => {
  const meter = createMeter(() => 0);
  const { data, open } = await createGlobeDataRuntime(
    { wasm: 'scalar' },
    meter
  );
  const { map, core } = open(
    Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
    { stars: { enabled: false }, view: terrainView },
    undefined
  );
  const call = meter.call;
  // Registration validates a temporary scene first. Reject the subsequent
  // application to the live view while keeping the old terrain committed.
  let reject = false,
    attempts = 0;
  vi.spyOn(meter, 'call').mockImplementation(
    <T>(name: string, operation: () => T): T =>
      name === 'gm_terrain_prepared_apply' && reject && ++attempts % 2 === 0
        ? (0 as T)
        : call(name, operation)
  );
  try {
    let height = 10;
    using provider = map.createTerrainProvider({
      ...terrainSource,
      load: async () =>
        new TextEncoder().encode(`${height},${height}\n${height},${height}`),
    });
    await expect.poll(() => provider.getState().loading).toBe(false);
    expect(map.getTerrainState().maximumMeters).toBe(10);
    height = 25;
    reject = true;
    provider.retry();
    await expect.poll(() => provider.getState().loading).toBe(false);
    expect(map.getTerrainState().maximumMeters).toBe(10);
    expect(provider.getState().disposed).toBe(false);
    expect(provider.getState().error).not.toBeNull();
    reject = false;
    provider.retry();
    await expect.poll(() => provider.getState().loading).toBe(false);
    expect(map.getTerrainState().maximumMeters).toBe(25);
  } finally {
    map.release();
    data.release();
  }
  expect(core.getElevationMemory().currentBytes).toBe(0);
  expect(core.getHeightGridMemory().descriptors).toBe(0);
});

it.each(['success', 'missing', 'failure', 'settle'] as const)(
  'retries a refused %s report without fetching the result a second time',
  async (operation) => {
    const meter = createMeter(() => 0);
    const { data, open } = await createGlobeDataRuntime(
      { wasm: 'scalar' },
      meter
    );
    const { map, core } = open(
      Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
      { stars: { enabled: false }, view: terrainView },
      undefined
    );
    const call = meter.call;
    let rejected = false;
    vi.spyOn(meter, 'call').mockImplementation(
      <T>(name: string, run: () => T): T => {
        if (!rejected && name === 'gm_elevation_acquisition_' + operation) {
          rejected = true;
          return -7 as T;
        }
        return call(name, run);
      }
    );
    const load = vi.fn(async () => {
      if (operation === 'failure') throw new Error('offline');
      if (operation === 'missing') return null;
      return new TextEncoder().encode('42,42\n42,42');
    });
    try {
      using terrain = map.createTerrainProvider({ ...terrainSource, load });
      await expect.poll(() => terrain.getState().error).toContain('-7');
      terrain.retry();
      await expect.poll(() => terrain.getState().loading).toBe(false);
      expect(load).toHaveBeenCalledTimes(1);
      expect(terrain.getState()).toMatchObject({
        noData: operation === 'missing' ? 1 : 0,
        failed: operation === 'failure' ? 1 : 0,
        error: operation === 'failure' ? 'offline' : null,
      });
      if (operation === 'success' || operation === 'settle')
        expect(map.getTerrainState().maximumMeters).toBe(42);
    } finally {
      map.release();
      data.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['decode', 'publication'] as const)(
  'preserves a replacement selected during %s and releases the old terrain',
  async (phase) => {
    const meter = createMeter(() => 0);
    const { data, open } = await createGlobeDataRuntime(
      { wasm: 'simd' },
      meter
    );
    const { map, core } = open(
      Object.assign(surface(), { height: 600 }) as unknown as HTMLCanvasElement,
      { stars: { enabled: false }, view: terrainView },
      undefined
    );
    const replace = () =>
      map.createTerrainProvider({
        ...terrainSource,
        sourceId: 'new',
        load: async () => new TextEncoder().encode('17,17\n17,17'),
      });
    const call = meter.call;
    vi.spyOn(meter, 'call').mockImplementation(
      <T>(name: string, run: () => T): T => {
        if (phase === 'decode' && name === 'gm_elevation_png_parse_step')
          queueMicrotask(replace);
        return call(name, run);
      }
    );
    const terrain = map.observeTerrain();
    if (phase === 'publication')
      terrain.subscribe(() => {
        if (terrain.getSnapshot().maximumMeters === 42) replace();
      });
    try {
      using original = map.createTerrainProvider({
        ...terrainSource,
        encoding: 'terrarium',
        load: async () =>
          new Uint8Array(
            Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNo0GIAIgYIBQAUpgKpj+SdUgAAAABJRU5ErkJggg==',
              'base64'
            )
          ),
      });
      await expect.poll(() => original.getState().disposed).toBe(true);
      original.release();
      await expect.poll(() => map.getTerrainState().maximumMeters).toBe(17);
      expect(map.getTerrainState().sourceId).toBe('new');
    } finally {
      map.release();
      data.release();
    }
    await expect.poll(() => core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
