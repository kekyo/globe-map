// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade } from '../src/core.ts';
import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import { defaultQuality } from '../src/quality';
import { createLayerEngine } from '../src/layer-engine';
import type { PointSource, RasterSource } from '../src/types';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
beforeEach(() => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

it.each(['source', 'layer'] as const)(
  'releases a removed raster layer before its clock when a %s observer disposes the map',
  async (trigger) => {
    const raw = await createCore('scalar');
    let clockAlive = true;
    const release = vi.fn((pointer: number) => {
      expect(
        clockAlive,
        'Layer values must not outlive their shared timeline'
      ).toBe(true);
      raw.api.gm_values_destroy(pointer);
    });
    const core = Object.assign(createCoreFacade(raw, undefined), {
      api: {
        ...raw.api,
        gm_values_destroy: release,
        gm_clock_destroy: (pointer: number) => {
          clockAlive = false;
          raw.api.gm_clock_destroy(pointer);
        },
      },
    });
    const engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
    const source = engine.addSource({
      id: 'tiles',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: '/tiles/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
    const layer = engine.addLayer({ id: 'surface', type: 'raster', source });
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      engine.select(camera, 1, defaultQuality, () => true);
      expect(source.getState().loading).toBe(true);
      if (trigger === 'source')
        source.observeState().subscribe(() => {
          if (!source.getState().loading) engine.dispose();
        });
      else
        layer.observeState().subscribe(() => {
          if (layer.getState().disposed) engine.dispose();
        });
      layer.release();
      expect(layer.getState().disposed).toBe(true);
      expect(source.getState().disposed).toBe(true);
      expect(release).toHaveBeenCalledTimes(1);
      expect(clockAlive).toBe(false);
    } finally {
      engine.dispose();
      camera.dispose();
    }
  }
);

it('validates registrations atomically and counts shared source data only once', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'test-image',
    image: {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray(4).fill(255),
    } as ImageData,
  });
  const foreign = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({ id: 'data', type: 'points' });
  source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
  const other = foreign.addSource({ id: 'data', type: 'points' });
  expect(() =>
    engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'display',
      type: 'icons',
      source: other,
    })
  ).toThrow(RangeError);
  expect(() =>
    engine.addLayer({
      id: 'display',
      type: 'raster',
      source: source as unknown as RasterSource,
    })
  ).toThrow(RangeError);
  expect(() =>
    engine.addLayer({
      id: 'display',
      type: 'icons',
      source,
      style: { image, height: 8, width: NaN },
    })
  ).toThrow(RangeError);
  expect(() =>
    engine.addLayer(
      {
        style: { image, width: 8, height: 8 },
        id: 'display',
        type: 'icons',
        source,
      },
      'missing'
    )
  ).toThrow(RangeError);
  expect(engine.getLayers()).toEqual([]);
  const first = engine.addLayer({
    style: { image, width: 8, height: 8 },
    id: 'display',
    type: 'icons',
    source,
  });
  engine.addLayer({
    style: { image, width: 8, height: 8 },
    id: 'other',
    type: 'icons',
    source,
  });
  expect(engine.statistics().pointCount).toBe(1);
  expect(() => source.release()).toThrow(RangeError);
  first.release();
  first.release();
  expect(engine.getLayers().map((layer) => layer.id)).toEqual(['other']);
  expect(() => engine.addSource({ id: 'data', type: 'points' })).toThrow(
    RangeError
  );
  expect(() =>
    engine.addSource({
      id: 'invalid',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: 'bad',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 2,
    })
  ).toThrow(RangeError);
  const valid = engine.addSource({ id: 'invalid', type: 'points' });
  expect(engine.getSource('invalid')).toBe(valid);
  engine.removeLayer('other');
  source.release();
  const replacement = engine.addSource({ id: 'data', type: 'points' });
  expect(() =>
    engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'stale',
      type: 'icons',
      source,
    })
  ).toThrow(RangeError);
  source.release();
  expect(engine.getSource('data')).toBe(replacement as PointSource);
  engine.dispose();
  foreign.dispose();
});

it('fetches shared raster data once and retains it when one display is removed', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const fetcher = vi.fn(async () => new Response(new Blob()));
  const close = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 256,
    height: 256,
    close,
  }));
  try {
    const source = engine.addSource({
      id: 'tiles',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: '/tiles/{z}/{x}/{y}.png',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
    const first = engine.addLayer({ id: 'first', type: 'raster', source });
    engine.addLayer({ id: 'second', type: 'raster', source });
    const camera = createCamera(
      core,
      { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
      800,
      600,
      45
    );
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fetcher).toHaveBeenCalledTimes(1);
    first.release();
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    engine.removeLayer('second');
    source.release();
    expect(close).toHaveBeenCalledTimes(1);
    camera.dispose();
  } finally {
    engine.dispose();
    vi.unstubAllGlobals();
  }
});

it('publishes stable layer settings independently of feature updates and validates patches atomically', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  const image = await engine.addIcon({
    id: 'test-image',
    image: {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray(4).fill(255),
    } as ImageData,
  });
  const list = engine.observeLayers(),
    listChanged = vi.fn();
  list.subscribe(listChanged);
  const source = engine.addSource({
    id: 'data',
    type: 'points',
    attributions: [{ text: 'Places', url: 'https://example.com/places' }],
  });
  expect(() =>
    engine.addSource({
      id: 'bad',
      type: 'points',
      attributions: [{ text: 'Unsafe', url: 'javascript:alert(1)' }],
    })
  ).toThrow(RangeError);
  const sourceState = source.observeState(),
    sourceChanged = vi.fn();
  sourceState.subscribe(sourceChanged);
  const first = engine.addLayer({
    style: { image, width: 8, height: 8 },
    id: 'first',
    type: 'icons',
    source,
    title: 'First',
  });
  const second = engine.addLayer({
    style: { image, width: 8, height: 8 },
    id: 'second',
    type: 'icons',
    source,
  });
  const listSnapshot = list.getSnapshot();
  const observer = first.observeState(),
    changed = vi.fn();
  observer.subscribe(changed);
  const initial = observer.getSnapshot();
  first.setState({ visible: true, opacity: 1 });
  first.setStyle({ width: 8 });
  expect(observer.getSnapshot()).toBe(initial);
  expect(changed).not.toHaveBeenCalled();
  expect(() => first.setState({ title: 'Changed', opacity: 2 })).toThrow(
    RangeError
  );
  expect(() => first.setStyle({ width: 10, color: [1, 0, 0, NaN] })).toThrow(
    RangeError
  );
  expect(first.getState()).toBe(initial);
  const color: [number, number, number, number] = [0, 1, 0, 1];
  first.setStyle({ color, width: 16 });
  color[0] = 1;
  expect(first.getState().style.color).toEqual([0, 1, 0, 1]);
  source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
  expect(sourceState.getSnapshot()).toMatchObject({
    dataCount: 1,
    loading: false,
    error: undefined,
  });
  const previous = sourceState.getSnapshot();
  source.update({ id: 1, lng: 10 });
  engine.advance(0);
  expect(sourceState.getSnapshot()).toBe(previous);
  expect(list.getSnapshot()).toBe(listSnapshot);
  expect(listChanged).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(engine.getAttributions()).toEqual(source.attributions);
  first.setState({ visible: false });
  second.setState({ opacity: 0 });
  expect(engine.getAttributions()).toEqual([]);
  let updates = 0,
    cleanups = 0;
  const point = source.observePoint(1, ['current']);
  point.subscribe(() => updates++);
  const disconnect = source.connect((commands) => {
    commands.updateMany([{ id: 1, lng: 20 }]);
    return () => {
      cleanups++;
    };
  });
  engine.advance(1);
  expect(point.getSnapshot()?.current?.lng).toBe(20);
  expect(updates).toBe(2); // Initial publication, then one shared source advance.
  expect(cleanups).toBe(0);
  disconnect();
  expect(cleanups).toBe(1);
  second.setState({ opacity: 0.5 });
  expect(engine.getAttributions()).toEqual(source.attributions);
  engine.moveLayer('second');
  expect(list.getSnapshot()).toBe(listSnapshot);
  first.release();
  expect(observer.getSnapshot().disposed).toBe(true);
  expect(() => first.setState({ visible: true })).toThrow();
  second.release();
  source.release();
  expect(sourceState.getSnapshot().disposed).toBe(true);
  expect(sourceChanged).toHaveBeenCalledTimes(2);
  engine.dispose();
});

it('suspends hidden raster requests, isolates source failures and retries without losing cached data', async () => {
  const core = await createCore('scalar');
  const failures: Error[] = [];
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    (error) => failures.push(error)
  );
  const requests: {
    signal: AbortSignal;
    resolve: (value: Response) => void;
  }[] = [];
  vi.stubGlobal(
    'fetch',
    (_url: string, options: { signal: AbortSignal }) =>
      new Promise<Response>((resolve) =>
        requests.push({ signal: options.signal, resolve })
      )
  );
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 256,
    height: 256,
    close,
  }));
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    800,
    600,
    45
  );
  try {
    const source = engine.addSource({
      id: 'images',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: '/tiles/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
    const first = engine.addLayer({
      id: 'first',
      type: 'raster',
      source,
      visible: false,
    });
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(requests).toHaveLength(0);
    const second = engine.addLayer({ id: 'second', type: 'raster', source });
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(source.getState().loading).toBe(true);
    second.setState({ visible: false });
    expect(requests[0].signal.aborted).toBe(true);
    expect(source.getState().loading).toBe(false);
    requests[0].resolve(new Response());
    await new Promise<void>((resolve) => setImmediate(resolve));
    first.setState({ visible: true });
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    requests[1].resolve(new Response(null, { status: 503 }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(source.getState()).toMatchObject({
      loading: false,
      dataCount: 0,
      error: { sourceId: 'images' },
    });
    expect(failures).toHaveLength(1);
    source.retry();
    await new Promise<void>((resolve) => setImmediate(resolve));
    requests[2].resolve(new Response());
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(source.getState()).toMatchObject({
      loading: false,
      dataCount: 1,
      error: undefined,
    });
    first.setState({ opacity: 0 });
    expect(source.getState().dataCount).toBe(1);
    expect(close).toHaveBeenCalledTimes(1); // The cancelled response alone was discarded.
  } finally {
    engine.dispose();
    camera.dispose();
    vi.unstubAllGlobals();
  }
});
