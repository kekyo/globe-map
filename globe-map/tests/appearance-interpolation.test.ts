// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { createCore } from '../src/core';
import { createLayerEngine } from '../src/layer-engine';
import { createPointStore } from '../src/points';
import type { InterpolationOptions } from '../src/types';

const arrival: InterpolationOptions = { mode: 'feedback', durationMs: 1000 };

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

it.each(['scalar', 'simd'] as const)(
  'animates independent %s layer appearance without transforming a shared source',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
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
    try {
      const source = engine.addSource({ id: 'data', type: 'points' });
      source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      const first = engine.addLayer({
        id: 'first',
        type: 'icons',
        source,
        opacity: { value: 0, interpolation: arrival },
        style: {
          image,
          height: 8,
          width: { value: 8, interpolation: arrival },
          color: [1, 0, 0, 1],
        },
      });
      const second = engine.addLayer({
        id: 'second',
        type: 'icons',
        source,
        style: { image, height: 8, color: [0, 0, 1, 1], width: 20 },
      });
      const before = engine.statistics().transformedPoints;
      first.setState({ opacity: 1 }, 0);
      first.setStyle(
        { width: 16, color: { value: [0, 1, 0, 0.5], interpolation: arrival } },
        0
      );
      second.setStyle(
        { width: { value: 0, interpolation: { ...arrival, durationMs: 500 } } },
        0
      );
      engine.advance(500);
      expect(first.getState()).toMatchObject({
        opacity: 0.5,
        style: { width: 12, color: [0.5, 0.5, 0, 0.75] },
      });
      expect(second.getState().style).toMatchObject({
        width: 0,
        color: [0, 0, 1, 1],
      });
      expect(engine.statistics().transformedPoints).toBe(before);
      const snapshot = first.getState();
      expect(first.getInterpolationState(750).opacity.current).toBe(0.75);
      expect(first.getState()).toBe(snapshot);
      first.setStyle(
        {
          color: [
            { value: 1, interpolation: { ...arrival, durationMs: 500 } },
            {},
            {},
            {},
          ],
        },
        500
      );
      engine.advance(1000);
      expect(first.getState()).toMatchObject({
        opacity: 1,
        style: { width: 16, color: [1, 1, 0, 0.5] },
      });
      expect(engine.moving()).toBe(false);
      expect(engine.statistics().transformedPoints).toBe(before);
    } finally {
      engine.dispose();
    }
  }
);

it('publishes all appearance snapshots at the same time and retains unconstrained endpoints through clamping', async () => {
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
  try {
    const source = engine.addSource({ id: 'data', type: 'points' });
    const a = engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'a',
      type: 'icons',
      source,
      opacity: 0.8,
    });
    const b = engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'b',
      type: 'icons',
      source,
      opacity: 0,
    });
    a.setState(
      {
        opacity: {
          value: 1,
          interpolation: { ...arrival, mode: 'feedforward' },
        },
      },
      0
    );
    b.setState({ opacity: { value: 1, interpolation: arrival } }, 0);
    let other = -1;
    a.observeState().subscribe(() => {
      other = b.getState().opacity;
    });
    const observer = a.observeInterpolation();
    expect(a.observeInterpolation()).toBe(observer);
    let notifications = 0;
    const off = observer.subscribe(() => {
      notifications++;
    });
    engine.advance(1000);
    expect(other).toBe(1);
    expect(observer.getSnapshot().opacity).toMatchObject({
      current: 1,
      target: 1,
      resolvedTarget: 1.2,
      interpolation: undefined,
    });
    expect(notifications).toBeGreaterThan(0);
    const previous = observer.getSnapshot();
    expect(() => a.setStyle({ width: 100, color: [0, 0, 0, 2] }, 1000)).toThrow(
      RangeError
    );
    expect(observer.getSnapshot()).toBe(previous);
    a.release();
    const next = engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'a',
      type: 'icons',
      source,
    });
    expect(next.getInterpolationState().opacity.configuration).toBeUndefined();
    expect(() => a.setState({ opacity: 0 }, 1000)).toThrow();
    off();
  } finally {
    engine.dispose();
  }
});

it('preserves empty attribute updates and only creates numeric state when interpolation is requested', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([
      {
        id: 1,
        lng: 0,
        lat: 0,
        z: 0,
        attributes: { number: { value: 10 }, name: 'station' },
      },
    ]);
    expect(store.getState(1)?.interpolation.attributes).toEqual({});
    const before = store.getState(1);
    store.updateMany(
      [{ id: 1, attributes: { number: {}, name: {}, missing: {} } }],
      0
    );
    expect(store.getState(1)).toEqual(before);
    store.updateMany(
      [
        {
          id: 1,
          attributes: { number: { value: 20, interpolation: arrival } },
        },
      ],
      0
    );
    expect(store.getState(1, 500)?.attributes.number).toBe(15);
    expect(() =>
      store.updateMany(
        [
          {
            id: 1,
            z: 2,
            attributes: {
              number: { value: 'wrong', interpolation: arrival } as never,
            },
          },
        ],
        0
      )
    ).toThrow(RangeError);
    expect(store.getState(1)?.target.z).toBe(0);
  } finally {
    store.dispose();
  }
});

it('rejects null display values without changing metadata or numeric history', async () => {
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
  try {
    const source = engine.addSource({ id: 'points', type: 'points' });
    for (const invalid of [
      { opacity: null },
      { style: null },
      { style: { width: null } },
      { style: { color: null } },
    ]) {
      expect(() =>
        engine.addLayer({
          id: 'invalid',
          type: 'icons',
          source,
          style: { image, width: 8, height: 8 },
          ...invalid,
        } as never)
      ).toThrow(RangeError);
    }
    const layer = engine.addLayer({
      style: { image, width: 8, height: 8 },
      id: 'valid',
      type: 'icons',
      source,
    });
    const before = layer.getState();
    for (const patch of [{ opacity: null }, { visible: null }, { title: null }])
      expect(() => layer.setState(patch as never, 0)).toThrow(RangeError);
    expect(() => layer.setStyle({ width: null } as never, 0)).toThrow(
      RangeError
    );
    expect(layer.getState()).toBe(before);
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'retains %s attribute histories through heap growth and discards them on ID reuse',
  async (variant) => {
    const core = await createCore(variant),
      store = createPointStore(core);
    let allocation = 0;
    try {
      store.add(
        Array.from({ length: 1500 }, (_, id) => ({
          id,
          lng: 0,
          lat: 0,
          z: 0,
          attributes: { value: { value: 0, interpolation: arrival } },
        }))
      );
      const observation = store.observe(1499, ['attributes', 'interpolation']);
      const off = observation.subscribe(() => {});
      const before = core.memory.buffer;
      allocation = core.allocate(before.byteLength + 1024);
      expect(core.memory.buffer).not.toBe(before);
      const coordinates = store.statistics().coordinates;
      store.updateMany(
        Array.from({ length: 1500 }, (_, id) => ({
          id,
          attributes: { value: 10 },
        })),
        0
      );
      store.advance(500);
      expect(observation.getSnapshot()?.attributes?.value).toBe(5);
      expect(store.getState(0, 750)?.attributes.value).toBe(7.5);
      expect(store.statistics().coordinates).toBe(coordinates);
      store.remove([1499]);
      store.add([
        { id: 1499, lng: 0, lat: 0, z: 0, attributes: { value: 20 } },
      ]);
      store.advance(1000);
      expect(observation.getSnapshot()?.attributes?.value).toBe(20);
      expect(observation.getSnapshot()?.interpolation?.attributes).toEqual({});
      expect(store.moving()).toBe(false);
      off();
    } finally {
      if (allocation) core.api.free(allocation);
      store.dispose();
    }
  }
);

it('retains opacity motion while visibility is discrete and keeps raster requests until the effective fade reaches zero', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({
      id: 'raster',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: '/{z}/{x}/{y}',
      minZoom: 0,
      maxZoom: 0,
      tileSize: 256,
      attributions: [{ text: 'Imagery' }],
    });
    const layer = engine.addLayer({ id: 'raster', type: 'raster', source });
    layer.setState({ opacity: { value: 0, interpolation: arrival } }, 0);
    engine.advance(500);
    expect(layer.getState().opacity).toBe(0.5);
    expect(engine.getAttributions()).toEqual(source.attributions);
    layer.setState({ visible: false }, 500);
    engine.advance(750);
    expect(layer.getState().opacity).toBe(0.25);
    layer.setState({ visible: true }, 750);
    expect(engine.getAttributions()).toEqual(source.attributions);
    engine.advance(1000);
    expect(engine.getAttributions()).toEqual([]);
    expect(engine.moving()).toBe(false);
    expect(layer.getInterpolationState().opacity.configuration).toMatchObject(
      arrival
    );
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'interpolates only explicitly configured %s numeric attributes and discards history on type changes',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        {
          id: 1,
          lng: 0,
          lat: 0,
          z: 0,
          attributes: {
            temperature: { value: 10, interpolation: arrival },
            name: 'station',
            count: 1,
          },
        },
      ]);
      const observer = store.observe(1, ['attributes', 'interpolation']);
      const off = observer.subscribe(() => {});
      const coordinates = store.statistics().coordinates;
      store.updateMany(
        [{ id: 1, attributes: { temperature: 20, count: 2 } }],
        0
      );
      expect(store.getState(1, 500)?.attributes).toEqual({
        temperature: 15,
        name: 'station',
        count: 2,
      });
      expect(store.getState(1)?.attributes.temperature).toBe(10);
      store.advance(500);
      expect(observer.getSnapshot()?.attributes?.temperature).toBe(15);
      expect(store.statistics().coordinates).toBe(coordinates);
      store.updateMany(
        [{ id: 1, attributes: { temperature: 'unavailable' } }],
        500
      );
      store.advance(600);
      expect(
        store.getState(1)?.interpolation.attributes.temperature
      ).toBeUndefined();
      expect(store.getState(1)?.attributes.temperature).toBe('unavailable');
      store.updateMany(
        [
          {
            id: 1,
            attributes: {
              temperature: 30,
              added: { value: 5, interpolation: arrival },
            },
          },
        ],
        600
      );
      expect(store.getState(1)?.attributes.temperature).toBe(30);
      expect(store.getState(1)?.attributes.added).toBe(5);
      store.updateMany([{ id: 1, removeAttributes: ['added'] }], 600);
      expect(store.getState(1)?.interpolation.attributes.added).toBeUndefined();
      store.advance(2000);
      expect(store.moving()).toBe(false);
      expect(store.statistics().coordinates).toBe(coordinates);
      off();
    } finally {
      store.dispose();
    }
  }
);

it('validates ordered numeric attribute updates on working copies before applying any changes', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([
      {
        id: 1,
        lng: 0,
        lat: 0,
        z: 0,
        attributes: {
          number: {
            value: 0,
            interpolation: { ...arrival, mode: 'feedforward' },
          },
        },
      },
    ]);
    store.updateMany(
      [
        { id: 1, attributes: { number: 10 } },
        { id: 1, attributes: { number: 20 } },
      ],
      0
    );
    expect(store.getState(1)?.interpolation.attributes.number).toMatchObject({
      target: 20,
      resolvedTarget: 30,
    });
    const before = store.getState(1);
    expect(() =>
      store.updateMany(
        [
          { id: 1, z: 10 },
          { id: 1, attributes: { number: { value: 1e308 } } },
        ],
        500
      )
    ).toThrow(RangeError);
    expect(store.getState(1)).toEqual(before);
    store.updateMany(
      [
        {
          id: 1,
          attributes: {
            number: { interpolation: { ...arrival, durationMs: 500 } },
          },
        },
      ],
      500
    );
    expect(store.getState(1, 750)?.attributes.number).toBe(17.5);
    store.advance(1000);
    expect(store.getState(1)?.attributes.number).toBe(20);
  } finally {
    store.dispose();
  }
});
