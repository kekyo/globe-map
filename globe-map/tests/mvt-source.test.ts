// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';
import { storeMvtTileGeometry } from '../src/mvt-geometry.ts';
import {
  createMvtBuildingReservation,
  indexMvtBuildings,
} from '../src/mvt-buildings.ts';
import { createMeter } from '../src/measurement.ts';
import { createVectorCollection } from '../src/vector-collection.ts';
import {
  indexMvtTile,
  decodeMvtLayer,
  indexMvtPointFeatures,
} from '../src/mvt-decoding.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createCamera } from './camera-fixture.ts';
import { defaultQuality } from '../src/quality.ts';
import { stationTile } from './station-tile.ts';

afterEach(() => vi.unstubAllGlobals());

it('reads resident tile coordinates and original feature IDs from the dataset after heap growth', async () => {
  const bytes = Uint8Array.from(
    await readFile(new URL('./fixtures/mvt/survey.mvt', import.meta.url))
  );
  const core = await createCore('scalar');
  const tile = decodeMvtLayer(
    indexMvtTile(bytes).get('survey areas'),
    { z: 0, x: 0, y: 0 },
    'survey areas'
  );
  const stored = storeMvtTileGeometry(core, tile);
  try {
    expect(
      stored.data.part.data.coordinates.buffer === core.memory.buffer
    ).toBe(true);
    expect(stored.data.tilePoints.buffer === core.memory.buffer).toBe(true);
    core.memory.grow(1);
    expect(stored.data.part.data.coordinates).toEqual(
      tile.part.data.coordinates
    );
    expect(stored.data.part.data.paths).toEqual(tile.part.data.paths);
    expect(stored.data.originalIds).toEqual(tile.originalIds);
  } finally {
    stored.dispose();
  }
});

it('shares a physical MVT and keeps the same named layer visible when a sibling view closes', async () => {
  const core = await createCore('scalar');
  const data = createGlobeDataState(core, 'sphere');
  const source = data.addSource({
    id: 'base',
    type: 'mvt-xyz',
    urlTemplate: '/tiles/{z}/{x}/{y}.mvt',
    minZoom: 0,
    maxZoom: 0,
  });
  const open = () =>
    createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {},
      'sphere',
      data
    );
  const builds = () => core.doubles(core.api.gm_vector_observe(0), 5)[2];
  const before = builds();
  const a = open(),
    b = open();
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const bytes = Uint8Array.from(
    await readFile(new URL('./fixtures/mvt/survey.mvt', import.meta.url))
  );
  const load = vi.fn(async () => new Response(bytes));
  vi.stubGlobal('fetch', load);
  try {
    for (const view of [a, b]) {
      view.addLayer({
        id: 'areas',
        source,
        sourceLayer: 'survey areas',
        type: 'fill',
      });
      view.select(camera, 1, defaultQuality, () => true);
    }
    await vi.waitFor(() => {
      a.advance(performance.now());
      b.advance(performance.now());
      expect(source.getState()).toMatchObject({ loading: false, dataCount: 3 });
    });
    const ids = a.getMvtFeatures(source).getFeatureIds('survey areas', 0, 20);
    expect(ids).toHaveLength(3);
    expect(
      b.getMvtFeatures(source).getFeatureIds('survey areas', 0, 20)
    ).toEqual(ids);
    expect(builds() - before).toBe(1);
    a.dispose();
    expect(
      b.getMvtFeatures(source).getFeature('survey areas', ids[0])?.originalId
    ).toBeDefined();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    a.dispose();
    b.dispose();
    data.dispose();
    camera.dispose();
  }
});

it('shares one tile across independent named layers, publishes original features and releases the last display', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12_000_000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const bytes = Uint8Array.from(
    await readFile(new URL('./fixtures/mvt/survey.mvt', import.meta.url))
  );
  const load = vi.fn(async () => new Response(bytes));
  vi.stubGlobal('fetch', load);
  try {
    const source = engine.addSource({
      id: 'base',
      type: 'mvt-xyz',
      urlTemplate: '/tiles/{z}/{x}/{y}.mvt',
      minZoom: 0,
      maxZoom: 0,
      attributions: [{ text: 'Survey' }],
    });
    const area = engine.addLayer({
      id: 'areas',
      source,
      sourceLayer: 'survey areas',
      type: 'fill',
    });
    const lines = engine.addLayer({
      id: 'lines',
      source,
      sourceLayer: 'survey areas',
      type: 'line',
    });
    const water = engine.addLayer({
      id: 'water',
      source,
      sourceLayer: 'water',
      type: 'line',
    });
    expect(engine.getSources()).toEqual([source]);
    expect(area.source).toBe(source);
    expect(area.sourceLayer).toBe('survey areas');
    expect(engine.getAttributions()).toEqual([{ text: 'Survey' }]);
    engine.select(camera, 1, defaultQuality, () => true);
    expect(source.getState().loading).toBe(true);
    await vi.waitFor(() => {
      engine.advance(performance.now());
      expect(source.getState()).toMatchObject({
        dataCount: 4,
        loading: false,
        error: undefined,
      });
    });
    expect(load).toHaveBeenCalledTimes(1);
    const ids = source.getFeatureIds('survey areas', 0, 100);
    expect(
      ids.map((id) => source.getFeature('survey areas', id)?.originalId)
    ).toEqual([9, 10, 11]);
    expect(source.getFeature('survey areas', ids[0])?.pointIds).toHaveLength(2);
    expect(
      source.getFeature('water', source.getFeatureIds('water', 0, 1)[0])
        ?.properties.ele
    ).toBe(375);
    expect(() => source.release()).toThrow();
    expect(lines.getDisplayedFeatureIds()).toEqual([ids[1]]);
    lines.setFeatureFilter(['==', ['geometry-type'], 'polygon']);
    expect(lines.getDisplayedFeatureIds()).toEqual([]);
    expect(area.getDisplayedFeatureIds()).toEqual([ids[2]]);
    expect(() => lines.setFeatureFilter(['!', 2])).toThrow();
    expect(lines.getDisplayedFeatureIds()).toEqual([]);
    lines.setFeatureFilter(null);
    expect(lines.getDisplayedFeatureIds()).toEqual([ids[1]]);
    expect(load).toHaveBeenCalledTimes(1);
    area.release();
    expect(source.getFeatureIds('survey areas', 0, 100)).toHaveLength(3);
    lines.release();
    expect(source.getFeatureIds('survey areas', 0, 100)).toHaveLength(0);
    water.release();
    expect(engine.getAttributions()).toEqual([]);
    source.release();
    expect(source.getState().disposed).toBe(true);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('reads TileJSON only for visible displays and discards a superseded tile response', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12_000_000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const credits = [{ text: 'Survey' }];
  const published = [
    { text: '© Data' },
    { text: 'Survey & Co.', url: 'https://tiles.test/osm/license' },
    { text: 'Contributors' },
  ];
  let release!: (r: Response) => void, signal!: AbortSignal;
  const load = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('.json'))
      return Response.json({
        tilejson: '3.0.0',
        attribution:
          '&copy; Data <a href="license"><b>Survey</b> &amp; Co.</a> ' +
          '<a href="data:,unlinked">Contributors</a><script>ignored</script>',
        tiles: ['./tiles/{z}/{x}/{y}.mvt'],
        minzoom: 0,
        maxzoom: 0,
        vector_layers: [{ id: 'water' }],
      });
    signal = init.signal!;
    return await new Promise<Response>((done) => {
      release = done;
    });
  });
  vi.stubGlobal('fetch', load);
  try {
    const source = engine.addSource({
      id: 'catalog',
      type: 'mvt-xyz',
      tileJsonUrl: 'https://tiles.test/osm/tilejson.json',
      attributions: credits,
    });
    const layer = engine.addLayer({
      id: 'water',
      source,
      sourceLayer: 'water',
      type: 'fill',
      visible: false,
    });
    engine.select(camera, 1, defaultQuality, () => true);
    expect(load).not.toHaveBeenCalled();
    const snapshot = engine.observeAttributions();
    const onCredits = vi.fn(() => snapshot.getSnapshot());
    snapshot.subscribe(onCredits);
    layer.setState({ visible: true });
    expect(onCredits).toHaveLastReturnedWith(credits);
    await vi.waitFor(() => {
      engine.select(camera, 1, defaultQuality, () => true);
      expect(load.mock.calls.map((c) => c[0])).toEqual([
        'https://tiles.test/osm/tilejson.json',
        'https://tiles.test/osm/tiles/0/0/0.mvt',
      ]);
    });
    expect(onCredits).toHaveLastReturnedWith(published);
    expect(source.attributions).toEqual(published);
    layer.setState({ visible: false });
    expect(onCredits).toHaveLastReturnedWith([]);
    expect(signal.aborted).toBe(true);
    release(new Response('late malformed data'));
    await new Promise<void>((done) => setImmediate(done));
    engine.advance(performance.now());
    expect(source.getState()).toMatchObject({
      dataCount: 0,
      error: undefined,
      loading: false,
    });
    expect(engine.pending()).toBe(false);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('keeps TileJSON loading through tile publication and reports a retryable failure before notifying the map', async () => {
  const core = await createCore('scalar');
  const errors: (string | undefined)[] = [];
  const engine = createLayerEngine(
    core,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {
      errors.push(source.getState().error?.message);
    }
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12_000_000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const source = engine.addSource({
    id: 'survey',
    type: 'mvt-xyz',
    tileJsonUrl: '/catalog.json',
  });
  const load = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        tilejson: '3.0.0',
        minzoom: 0,
        maxzoom: 0,
        tiles: ['/{z}/{x}/{y}.mvt'],
      })
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', load);
  try {
    engine.addLayer({
      id: 'area',
      source,
      sourceLayer: 'survey areas',
      type: 'fill',
    });
    const select = () => engine.select(camera, 1, defaultQuality, () => true);
    select();
    await vi.waitFor(() =>
      expect(source.getState().error?.message).toContain('503')
    );
    expect(errors).toEqual([source.getState().error?.message]);
    const states: boolean[] = [];
    source
      .observeState()
      .subscribe(() => states.push(source.getState().loading));
    source.retry();
    await vi.waitFor(() => {
      select();
      engine.advance(performance.now());
      expect(load).toHaveBeenCalledTimes(3);
      expect(engine.pending()).toBe(false);
    });
    expect(states).toEqual([true, false]);
    expect(source.getState()).toMatchObject({ error: undefined, dataCount: 0 });
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('cancels tiles outside the new camera view, shares remaining demand with icons, and aborts on map disposal', async () => {
  const core = await createCore('scalar');
  const gl = {
    getParameter: () => 4096,
    isContextLost: () => true,
  } as unknown as WebGL2RenderingContext;
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
  const view = { lng: -112.5, lat: 22, z: 100_000, bearing: 0, pitch: 0 };
  const camera = createCamera(core, view, 400, 300, 45);
  const seen = new Map<string, AbortSignal>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const signal = init.signal!;
    seen.set(url, signal);
    return await new Promise<Response>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
    );
  });
  try {
    const source = engine.addSource({
      id: 'survey',
      type: 'mvt-xyz',
      urlTemplate: '/{z}/{x}/{y}.mvt',
      minZoom: 3,
      maxZoom: 3,
    });
    const image = await engine.addIcon({
      id: 'pin',
      image: {
        width: 1,
        height: 1,
        data: new Uint8ClampedArray(4).fill(255),
      } as ImageData,
    });
    const fill = engine.addLayer({
      id: 'areas',
      source,
      sourceLayer: 'areas',
      type: 'fill',
    });
    engine.addLayer({
      id: 'pins',
      source,
      sourceLayer: 'pins',
      type: 'icons',
      style: { image, width: 8, height: 8 },
    });
    engine.select(camera, 1, defaultQuality, () => true);
    const first = [...seen.values()];
    expect(first.length).toBeGreaterThan(0);
    fill.release();
    expect(first.every((signal) => !signal.aborted)).toBe(true);
    camera.update({ ...view, lng: 112.5 }, 400, 300);
    engine.select(camera, 1, defaultQuality, () => true);
    await vi.waitFor(() => expect(seen.size).toBeGreaterThan(first.length));
    expect(first.every((signal) => signal.aborted)).toBe(true);
    expect([...seen.values()].some((signal) => !signal.aborted)).toBe(true);
    engine.dispose();
    expect([...seen.values()].every((signal) => signal.aborted)).toBe(true);
    expect(source.getState().disposed).toBe(true);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('cancels hidden basemap discovery and transfers and retries against the advertised TileJSON template', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    { getParameter: () => 4096 } as unknown as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12_000_000, bearing: 0, pitch: 0 },
    400,
    300,
    45
  );
  const urls: string[] = [];
  const signals: AbortSignal[] = [];
  let failMetadata = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    urls.push(url);
    if (url.endsWith('.json')) {
      if (failMetadata) return new Response(null, { status: 503 });
      return Response.json({
        tilejson: '3.0.0',
        tiles: ['./v/{z}/{x}/{y}.mvt'],
        minzoom: 0,
        maxzoom: 0,
        vector_layers: [{ id: 'water' }],
      });
    }
    signals.push(init.signal!);
    return await new Promise<Response>((_, reject) =>
      init.signal!.addEventListener(
        'abort',
        () => reject(init.signal!.reason),
        { once: true }
      )
    );
  });
  try {
    const source = engine.addSource({
      id: 'osm',
      type: 'mvt-xyz',
      tileJsonUrl: 'https://tiles.test/catalog.json',
      attributions: [{ text: 'Survey' }],
    });
    const base = engine.addLayer({
      id: 'basemap',
      type: 'mvt',
      source,
      visible: false,
    });
    const select = () => engine.select(camera, 1, defaultQuality, () => true);
    select();
    expect(urls).toEqual([]);
    base.setState({ visible: true });
    select();
    await vi.waitFor(() =>
      expect(source.getState().error?.message).toContain('503')
    );
    failMetadata = false;
    source.retry();
    await vi.waitFor(() => {
      select();
      expect(signals.length).toBeGreaterThan(0);
    });
    expect(new Set(urls)).toEqual(
      new Set([
        'https://tiles.test/catalog.json',
        'https://tiles.test/v/0/0/0.mvt',
      ])
    );
    expect(engine.getAttributions()).toEqual([{ text: 'Survey' }]);
    expect(() => source.release()).toThrow();
    base.setState({ visible: false });
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(engine.getAttributions()).toEqual([]);
    expect(source.getState().loading).toBe(false);
    base.release();
    source.release();
    expect(() => base.setTheme('dark')).toThrow();
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('keeps physical layer metadata within its wire size and reopens it from the resident heap', async () => {
  const input = new Uint8Array(
    await readFile(new URL('./fixtures/mvt/survey.mvt', import.meta.url))
  );
  const name = 'survey areas';
  const block = indexMvtTile(input).get(name)!;
  const tile = decodeMvtLayer(block, { z: 0, x: 0, y: 0 }, name);
  const core = await createCore('scalar');
  const allocate = vi.spyOn(core, 'allocate');
  const stored = storeMvtTileGeometry(core, tile, {
    block,
    decode: decodeMvtLayer,
    indexPoints: indexMvtPointFeatures,
  });
  try {
    expect(allocate.mock.calls[0][0]).toBeLessThanOrEqual(
      tile.part.data.coordinates.byteLength +
        tile.tilePoints.byteLength +
        block.byteLength
    );
    expect(stored.data.part.data.features).toEqual(tile.part.data.features);
    input.fill(0);
    core.memory.grow(1);
    // Force the same path as eviction of weak metadata without relying on GC timing.
    const expired = vi
      .spyOn(WeakRef.prototype, 'deref')
      .mockReturnValue(undefined);
    const coordinateCopies = vi.spyOn(Float64Array, 'from');
    try {
      expect(stored.data.part.data.paths).toEqual(tile.part.data.paths);
      expect(stored.data.part.data.features).toEqual(tile.part.data.features);
      expect(stored.data.points).toEqual(tile.points);
      expect(stored.data.originalIds).toEqual(tile.originalIds);
      expect(coordinateCopies).not.toHaveBeenCalled();
    } finally {
      coordinateCopies.mockRestore();
      expired.mockRestore();
    }
  } finally {
    stored.dispose();
    allocate.mockRestore();
  }
  expect(() => stored.data.part.data.features).toThrow(/disposed/);
});

it('prepares indexed station buildings after heap growth without reopening the parent layer', async () => {
  const group = 'buildings',
    address = { z: 14, x: 8192, y: 8192 };
  const block = indexMvtTile(stationTile(2048, 2048)).get(group)!;
  const core = await createCore('scalar');
  const decode = vi.fn(decodeMvtLayer);
  const owner = storeMvtTileGeometry(
    core,
    decodeMvtLayer(block, address, group),
    {
      block,
      decode,
      indexPoints: indexMvtPointFeatures,
    }
  );
  try {
    const buildings = indexMvtBuildings(owner.data, 5)(address);
    core.memory.grow(1);
    const expired = vi
      .spyOn(WeakRef.prototype, 'deref')
      .mockReturnValue(undefined);
    try {
      const parts = buildings.map((b) => b.part.data);
      expect(
        parts.flatMap((p) => p.features.map((f) => f.properties.top))
      ).toEqual([5, 5, 5]);
      expect(
        parts.flatMap((p) => p.paths).filter((p) => p.kind === 'hole')
      ).toHaveLength(1);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      expired.mockRestore();
    }
  } finally {
    owner.dispose();
  }
});

it('indexes a resident building block without storing its attributes twice', async () => {
  const address = { z: 14, x: 8192, y: 8192 };
  const block = indexMvtTile(stationTile(2048, 2048)).get('buildings')!;
  const tile = decodeMvtLayer(block, address, 'buildings');
  const { part } = indexMvtBuildings(tile, 17)(address)[0];
  const meter = createMeter(() => 0);
  meter.enabled = true;
  const core = await createCore('scalar', meter);
  const owner = storeMvtTileGeometry(
    core,
    { ...tile, part },
    undefined,
    createMvtBuildingReservation(1024 * 1024)
  );
  const buildings = createVectorCollection(core);
  try {
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    try {
      const { measurement } = meter.measureInput(() =>
        buildings.replace([owner.data.part], () => {})
      );
      expect(measurement!.operations.gm_vector_metadata?.calls ?? 0).toBe(0);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
    core.memory.grow(1);
    const expired = vi
      .spyOn(WeakRef.prototype, 'deref')
      .mockReturnValue(undefined);
    try {
      for (const feature of part.data.features) {
        expect(buildings.owner(feature.id)!.properties(feature.id)).toEqual(
          feature.properties
        );
        expect(buildings.feature(feature.id)).toMatchObject(feature);
      }
    } finally {
      expired.mockRestore();
    }
  } finally {
    buildings.dispose();
    owner.dispose();
  }
});

it('reads just the painted point attributes after eviction, including after a heap resize', async () => {
  const bytes = await readFile(
    new URL('./fixtures/mvt/survey.mvt', import.meta.url)
  );
  const group = 'survey areas',
    address = { z: 0, x: 0, y: 0 };
  const block = indexMvtTile(bytes).get(group)!;
  const tile = decodeMvtLayer(block, address, group);
  const core = await createCore('scalar'),
    decode = vi.fn(decodeMvtLayer);
  const owner = storeMvtTileGeometry(core, tile, {
    block,
    decode,
    indexPoints: indexMvtPointFeatures,
  });
  const expired = vi
    .spyOn(WeakRef.prototype, 'deref')
    .mockReturnValue(undefined);
  try {
    const feature = tile.part.data.features[0];
    for (let i = 0; i < 2; i++) {
      core.memory.grow(1);
      expect(owner.data.pointFeature!(0)).toMatchObject({
        id: feature.id,
        properties: feature.properties,
      });
    }
    expect(decode).not.toHaveBeenCalled();
    expect(owner.data.part.data.paths).toEqual(tile.part.data.paths);
    expect(owner.data.originalIds).toEqual(tile.originalIds);
  } finally {
    expired.mockRestore();
    owner.dispose();
  }
  expect(() => owner.data.pointFeature!(0)).toThrow(/disposed/);
});

it.each(['scalar', 'simd'] as const)(
  'reverses the automatic building scale from the current frame (%s)',
  async (mode) => {
    const core = await createCore(mode);
    const engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
    try {
      const source = engine.addSource({
        id: 'base',
        type: 'mvt-xyz',
        urlTemplate: '/scene/{z}/{x}/{y}',
        maxZoom: 0,
      });
      const base = engine.addLayer({ id: 'map', source, type: 'mvt' });
      const duration = { mode: 'feedback' as const, durationMs: 1000 };
      engine.advance(100);
      base.setBuildingMode('flat', duration, 100);
      engine.advance(500);
      expect(base.getBuildingScale()).toBeCloseTo(0.6, 5);
      base.setBuildingMode('extruded', duration, 600);
      engine.advance(1100);
      expect(base.getBuildingScale()).toBeCloseTo(0.8, 5);
      engine.advance(1600);
      expect(base.getBuildingScale()).toBe(1);
      expect(() => base.setBuildingHighlight('part', '#bad')).toThrow();
      base.setBuildingMode('flat', undefined, 1600);
      expect(base.getBuildingScale()).toBe(0);
    } finally {
      engine.dispose();
    }
  }
);
