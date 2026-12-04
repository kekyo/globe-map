// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createPointTransport } from '../src/point-transport';
import { createLayerEngine } from '../src/layer-engine';
import type { PointCommands, PointSnapshotInput } from '../src/types';
import * as L from '../src/layout';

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
  'replaces a complete %s snapshot atomically while retaining continuous identities',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        { id: 1, lng: 1, lat: 2, z: 3, attributes: { removed: true } },
        { id: '1', lng: 4, lat: 5, z: 6 },
      ]);
      const generation = store.getState(1)!.generation;
      expect(
        store.replace([
          { id: 1, lng: 10, lat: 20, z: 30, attributes: { fresh: 'yes' } },
          { id: 'new', lng: -180, lat: -90, z: -1 },
        ])
      ).toBe(true);
      expect(store.size()).toBe(2);
      expect(store.getState('1')).toBeUndefined();
      expect(store.getState(1)).toMatchObject({
        generation,
        current: { lng: 10, lat: 20, z: 30 },
        target: { lng: 10, lat: 20, z: 30 },
        attributes: { fresh: 'yes' },
      });
      expect(store.getState(1)!.attributes).not.toHaveProperty('removed');
      store.replace([{ id: 1, lng: 10, lat: 20, z: 30 }]);
      expect(store.getState(1)!.attributes).toEqual({});
      expect(store.getState(1)!.generation).toBe(generation);
      expect(store.replace([])).toBe(true);
      expect(store.size()).toBe(0);
      expect(store.replace([])).toBe(false);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s identities and values across snapshot growth and slot reuse',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      const before = Array.from({ length: 300 }, (_, id) => ({
        id,
        lng: id,
        lat: 10,
        z: 0,
        attributes: { number: id },
      }));
      store.replace(before);
      const generation = store.getState(299)!.generation;
      const after = Array.from({ length: 700 }, (_, index) => {
        const id = index + 200;
        return { id, lng: id + 1, lat: 20, z: 5, attributes: { number: -id } };
      });
      store.replace(after);
      expect(store.size()).toBe(after.length);
      expect(store.getState(100)).toBeUndefined();
      expect(store.getState(299)!.generation).toBe(generation);
      for (const point of after) {
        expect(store.getState(point.id)).toMatchObject({
          current: { lng: point.lng, lat: point.lat, z: point.z },
          attributes: point.attributes,
        });
      }
      expect(store.replace([...after].reverse())).toBe(false);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'places %s snapshots immediately after clock advancement and clears all interpolation',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        {
          id: 'moving',
          horizontal: { path: 'great-circle', value: { lng: 0, lat: 0 } },
          z: 0,
          attributes: {
            n: {
              value: 0,
              interpolation: { mode: 'feedback', durationMs: 100000 },
            },
          },
        },
      ]);
      store.updateMany(
        [
          {
            id: 'moving',
            horizontal: {
              path: 'great-circle',
              value: { lng: 80, lat: 20 },
              interpolation: { mode: 'feedback', durationMs: 100000 },
            },
            z: {
              value: 100,
              interpolation: { mode: 'feedback', durationMs: 100000 },
            },
            attributes: { n: 10 },
          },
        ],
        0
      );
      store.advance(50000);
      store.replace([
        { id: 'moving', lng: -10, lat: 30, z: 2, attributes: { n: 4 } },
      ]);
      expect(store.getState('moving')).toMatchObject({
        timestampMs: 50000,
        current: { lng: -10, lat: 30, z: 2 },
        target: { lng: -10, lat: 30, z: 2 },
        attributes: { n: 4 },
        interpolation: {
          horizontal: undefined,
          lng: { configuration: undefined, interpolation: undefined },
          lat: { configuration: undefined, interpolation: undefined },
          z: { configuration: undefined, interpolation: undefined },
          attributes: {},
        },
      });
      expect(store.moving()).toBe(false);
      store.advance(100000);
      expect(store.get('moving')).toEqual({
        id: 'moving',
        lng: -10,
        lat: 30,
        z: 2,
      });
      expect(() => store.updateMany([{ id: 'moving', z: 3 }], 49999)).toThrow();
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s replacements without changing data, existence or generation',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      const point = {
        id: 'existing',
        lng: 1,
        lat: 2,
        z: 3,
        attributes: { n: 7 },
      };
      store.add([point]);
      const before = store.getState('existing');
      for (const batch of [
        [
          { ...point, lng: 5 },
          { ...point, id: 'bad', lat: 91 },
        ],
        [
          { ...point, id: 'duplicate' },
          { ...point, id: 'duplicate' },
        ],
        [{ ...point, id: Infinity }],
        [{ ...point, z: NaN }],
        [{ ...point, attributes: { invalid: Infinity } }],
        [{ ...point, attributes: { invalid: {} } }],
        [{ ...point, lng: { value: 2, interpolation: null } }],
        [{ ...point, resetGeneration: 'yes' }],
        [{ ...point, removeAttributes: ['n'] }],
        [{ id: 'missing-coordinate', lng: 1, lat: 2 }],
      ]) {
        expect(() =>
          store.replace(batch as unknown as readonly PointSnapshotInput[])
        ).toThrow(RangeError);
        expect(store.getState('existing')).toEqual(before);
        expect(store.size()).toBe(1);
      }
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'does not publish or transform identical %s snapshots, including reordered attributes',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      const point = {
        id: 'a',
        lng: 1,
        lat: 2,
        z: 3,
        attributes: { a: 1, b: true },
      };
      store.replace([point]);
      const observer = store.observe('a', [
        'current',
        'attributes',
        'interpolation',
      ]);
      const changed = vi.fn();
      observer.subscribe(changed);
      const before = observer.getSnapshot();
      const stats = store.statistics();
      const calls = changed.mock.calls.length;
      store.advance(50000);
      expect(store.replace([{ ...point, attributes: { b: true, a: 1 } }])).toBe(
        false
      );
      store.advance(50000);
      expect(observer.getSnapshot()).toBe(before);
      expect(changed).toHaveBeenCalledTimes(calls);
      expect(store.statistics()).toEqual(stats);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'publishes only the completed %s source count and skips drawing identical replacements',
  async (variant) => {
    const draw = vi.fn();
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      draw,
      () => {},
      () => {}
    );
    let unsubscribe = () => {};
    try {
      const source = engine.addSource({ id: 'data', type: 'points' });
      source.add([{ id: 'old', lng: 0, lat: 0, z: 0 }]);
      const observed: unknown[] = [];
      unsubscribe = source.observeState().subscribe(() => {
        observed.push({
          count: source.getPointCount(),
          old: source.getPoint('old'),
          a: source.getPoint('a'),
          b: source.getPoint('b'),
        });
      });
      const points = [
        { id: 'a', lng: 1, lat: 2, z: 3 },
        { id: 'b', lng: 4, lat: 5, z: 6 },
      ];
      source.replace(points);
      expect(observed).toEqual([
        { count: 2, old: undefined, a: points[0], b: points[1] },
      ]);
      draw.mockClear();
      source.replace(points);
      expect(draw).not.toHaveBeenCalled();
      expect(observed).toHaveLength(1);
      source.replace([]);
      expect(observed.at(-1)).toEqual({
        count: 0,
        old: undefined,
        a: undefined,
        b: undefined,
      });
    } finally {
      unsubscribe();
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s layer overrides unless a snapshot explicitly resets a feature generation',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    try {
      const image = await engine.addIcon({
        id: 'pin',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray(4),
        } as ImageData,
      });
      const source = engine.addSource({ id: 'data', type: 'points' });
      const point = { id: 'a', lng: 1, lat: 2, z: 3 };
      source.replace([point]);
      const first = engine.addLayer({
        id: 'first',
        type: 'icons',
        source,
        style: { image, width: 8, height: 8 },
      });
      const second = engine.addLayer({
        id: 'second',
        type: 'icons',
        source,
        style: { image, width: 8, height: 8 },
      });
      first.setFeatureStyles([{ id: 'a', opacity: 0.3 }], 0);
      second.setFeatureStyles([{ id: 'a', opacity: 0.6 }], 0);
      const generation = source.getPointState('a')!.generation;
      source.replace([{ ...point, lng: 2 }]);
      expect(source.getPointState('a')!.generation).toBe(generation);
      expect(first.getFeatureStyle('a')!.opacity).toBe(0.3);
      expect(second.getFeatureStyle('a')!.opacity).toBe(0.6);
      source.replace([{ ...point, resetGeneration: true }]);
      expect(source.getPointState('a')!.generation).not.toBe(generation);
      expect(first.getFeatureStyle('a')!.opacity).toBe(1);
      expect(second.getFeatureStyle('a')!.opacity).toBe(1);
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'supersedes deferred %s updates without allowing an older publication to continue',
  async (variant) => {
    const engine = createLayerEngine(
      await createCore(variant),
      gl,
      () => {},
      () => {},
      () => {}
    );
    try {
      const trigger = engine.addSource({ id: 'trigger', type: 'points' });
      const source = engine.addSource({ id: 'data', type: 'points' });
      trigger.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
      source.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
      let enabled = false;
      trigger.observePoint('a', ['current']).subscribe(() => {
        if (!enabled) return;
        enabled = false;
        source.update(
          { id: 'a', lng: 99, attributes: { obsolete: true } },
          50000
        );
        source.replace([
          { id: 'a', lng: 7, lat: 8, z: 9, attributes: { fresh: true } },
        ]);
      });
      const observer = source.observePoint('a', ['current', 'attributes']);
      const notices: unknown[] = [];
      observer.subscribe(() => notices.push(observer.getSnapshot()));
      notices.length = 0;
      trigger.update({ id: 'a', z: 1 }, 0);
      enabled = true;
      engine.advance(50000);
      expect(source.getPointState('a')!.current.lng).toBe(7);
      expect(notices).toEqual([]);
      engine.advance(50001);
      expect(source.getPointState('a')).toMatchObject({
        current: { lng: 7, lat: 8, z: 9 },
        attributes: { fresh: true },
      });
      expect(notices).toHaveLength(1);
    } finally {
      engine.dispose();
    }
  }
);

it('guards complete snapshots with the input connection lifetime', async () => {
  const engine = createLayerEngine(
    await createCore('scalar'),
    gl,
    () => {},
    () => {},
    () => {}
  );
  try {
    const source = engine.addSource({ id: 'data', type: 'points' });
    let commands!: PointCommands;
    const disconnect = source.connect((input) => {
      commands = input;
      return () => {};
    });
    expect(commands.replace([{ id: 1, lng: 1, lat: 2, z: 3 }])).toBe(true);
    disconnect();
    expect(commands.replace([])).toBe(false);
    expect(source.getPointCount()).toBe(1);
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'validates every %s replacement record in native code before removing any existing point',
  async (variant) => {
    const core = await createCore(variant);
    const owner = core.api.gm_state_create();
    const transport = createPointTransport(core, owner);
    try {
      const before = { id: 'original', lng: 1, lat: 2, z: 3 };
      expect(
        core.api.gm_state_apply(owner, transport.encode(L.ADD, [before], 0))
      ).toBe(0);
      const bytes = transport.encode(
        L.REPLACE,
        [{ ...before, id: 'replacement' }],
        0
      );
      const pointer = core.api.gm_state_reserve(owner, 0, bytes);
      new DataView(core.memory.buffer).setFloat64(
        pointer + L.HEADER + L.ITEMS + L.ITEM_SIZE + L.ITEM_VALUE,
        91,
        true
      );
      expect(core.api.gm_state_apply(owner, bytes)).toBeLessThan(0);
      expect(core.api.gm_state_count(owner)).toBe(1);
      expect(
        transport
          .query(['original', 'replacement'], undefined)
          .map((point) => point?.id)
      ).toEqual(['original', undefined]);
    } finally {
      core.api.gm_state_destroy(owner);
    }
  }
);
