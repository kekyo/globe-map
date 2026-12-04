// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';

it.each(['scalar', 'simd'] as const)(
  'publishes an attribute snapshot after a smaller %s query used the native minimum output allocation',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      expect(store.getState('custom')).toBeUndefined();
      store.add([
        { id: 'custom', lng: 0, lat: 0, z: 0, attributes: { name: 'visible' } },
      ]);
      const observer = store.observe('custom', ['attributes']);
      const off = observer.subscribe(() => {});
      expect(observer.getSnapshot()?.attributes).toEqual({ name: 'visible' });
      off();
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'evaluates %s interpolation and selectively publishes shared snapshots',
  async (variant) => {
    const core = await createCore(variant);
    const store = createPointStore(core);
    store.setObservationEnabled(true);
    store.add([
      { id: 'move', lng: 179, lat: 0, z: 0, attributes: { name: 'A' } },
      { id: 'still', lng: 0, lat: 0, z: 0 },
    ]);
    const current = store.observe('move', ['current', 'interpolation']);
    const target = store.observe('move', ['target']);
    const attrs = store.observe('move', ['attributes']);
    let currentCalls = 0,
      targetCalls = 0,
      attributeCalls = 0;
    const off = current.subscribe(() => currentCalls++);
    const offTarget = target.subscribe(() => targetCalls++);
    const offAttrs = attrs.subscribe(() => attributeCalls++);
    const originalAttrs = attrs.getSnapshot();
    store.updateMany(
      [
        {
          id: 'move',
          lng: {
            value: 181,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
          z: {
            value: 100,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
        },
      ],
      100
    );
    store.advance(100);
    expect(store.getState('move')).toMatchObject({
      current: { lng: 179, lat: 0, z: 0 },
      target: { lng: 181, lat: 0, z: 100 },
      interpolation: {
        lng: { interpolation: { durationMs: 1000, startTimeMs: 100 } },
      },
    });
    const originalTarget = target.getSnapshot();
    const targets = targetCalls,
      attributes = attributeCalls;
    expect(store.getState('move', 600)!.current).toEqual({
      lng: 180,
      lat: 0,
      z: 50,
    });
    expect(store.getState('move')!.current.lng).toBe(179);
    store.advance(600);
    expect(current.getSnapshot()!.current).toEqual({ lng: 180, lat: 0, z: 50 });
    expect(target.getSnapshot()).toBe(originalTarget);
    expect(attrs.getSnapshot()).toBe(originalAttrs);
    expect(targetCalls).toBe(targets);
    expect(attributeCalls).toBe(attributes);
    store.updateMany([{ id: 'move', attributes: { name: 'B' } }], 600);
    store.advance(600);
    expect(store.getState('move')!.interpolation).toBeDefined();
    expect(attributeCalls).toBe(attributes + 1);
    store.advance(1100);
    expect(
      current.getSnapshot()!.interpolation!.lng.interpolation
    ).toBeUndefined();
    expect(current.getSnapshot()!.current!.lng).toBe(181);
    expect(store.moving()).toBe(false);
    const calls = currentCalls;
    store.advance(1200);
    expect(currentCalls).toBe(calls);
    const shared = store.observe('move', ['interpolation', 'current']);
    const offShared = shared.subscribe(() => {});
    expect(shared.getSnapshot()).toBe(current.getSnapshot());
    expect(store.observationStats().subscriptions).toBe(3);
    off();
    offShared();
    offTarget();
    offAttrs();
    expect(store.observationStats().subscriptions).toBe(0);
    const before = store.observationStats();
    store.updateMany(
      [
        {
          id: 'move',
          lng: {
            value: 190,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
        },
      ],
      1200
    );
    store.advance(1500);
    expect(store.observationStats().snapshots).toBe(before.snapshots);
    store.dispose();
  }
);

it('keeps the ordinary query at the last evaluated position time when another feature changes', async () => {
  const store = createPointStore(await createCore('scalar'));
  store.add([
    { id: 'a', lng: 0, lat: 0, z: 0 },
    { id: 'b', lng: 0, lat: 0, z: 0 },
  ]);
  store.updateMany(
    [
      {
        id: 'a',
        lng: {
          value: 10,
          interpolation: { mode: 'feedback', durationMs: 1000 },
        },
      },
    ],
    100
  );
  store.advance(100);
  store.updateMany([{ id: 'b', lng: 20 }], 500);
  expect(store.getState('a')).toMatchObject({
    timestampMs: 100,
    current: { lng: 0 },
  });
  expect(store.getState('a', 600)).toMatchObject({
    timestampMs: 600,
    current: { lng: 5 },
  });
  store.dispose();
});

it.each(['scalar', 'simd'] as const)(
  'retargets from the %s current position and rejects invalid durations atomically',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    store.updateMany(
      [
        {
          id: 1,
          lng: {
            value: 10,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
        },
      ],
      0
    );
    store.advance(500);
    store.updateMany(
      [
        {
          id: 1,
          lng: {
            value: 25,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
        },
      ],
      500
    );
    store.advance(1000);
    expect(store.getState(1)!.current.lng).toBe(15);
    const before = store.getState(1);
    expect(() =>
      store.updateMany(
        [
          { id: 1, z: 100 },
          {
            id: 1,
            lng: {
              value: 0,
              interpolation: { mode: 'feedback', durationMs: -1 },
            },
          },
        ],
        1000
      )
    ).toThrow(RangeError);
    expect(store.getState(1)).toEqual(before);
    const observed = store.observe(1, ['current']);
    const received: unknown[] = [];
    const off = observed.subscribe(() => received.push(observed.getSnapshot()));
    store.remove([1]);
    store.advance(1000);
    expect(received.at(-1)).toBeUndefined();
    store.add([{ id: 1, lng: 70, lat: 0, z: 0 }]);
    store.advance(1000);
    expect(observed.getSnapshot()!.generation).not.toBe(before!.generation);
    expect(observed.getSnapshot()!.current!.lng).toBe(70);
    store.dispose();
    expect(observed.getSnapshot()).toBeUndefined();
    off();
  }
);

it('bounds observation output by selected IDs and shares duplicate subscribers', async () => {
  const samples: unknown[] = [];
  for (const count of [10, 10000]) {
    const { createMeter } = await import('../src/measurement');
    const meter = createMeter(() => 0);
    const store = createPointStore(await createCore('scalar', meter));
    store.setObservationEnabled(true);
    store.add(
      Array.from({ length: count }, (_, id) => ({
        id,
        lng: id * 0.00001,
        lat: 0,
        z: 0,
      }))
    );
    const observer = store.observe(0, ['current']);
    const off = observer.subscribe(() => {});
    const duplicate = store.observe(0, ['current']);
    const offDuplicate = duplicate.subscribe(() => {});
    store.updateMany(
      [
        {
          id: 0,
          lng: {
            value: 1,
            interpolation: { mode: 'feedback', durationMs: 1000 },
          },
        },
      ],
      0
    );
    const before = store.observationStats();
    const sample = {
      pointCount: count,
      transformedPoints: 0,
      interpolationEvaluations: 0,
      memoryGrowths: 0,
      memoryBytes: 0,
    };
    meter.enabled = true;
    meter.begin(500, sample);
    store.advance(500);
    const frame = meter.end(sample)!;
    meter.enabled = false;
    const after = store.observationStats();
    expect(after.subscriptions).toBe(1);
    expect(after.records - before.records).toBe(1);
    expect(after.snapshots - before.snapshots).toBe(1);
    expect(after.notifications - before.notifications).toBe(2);
    expect(frame.wasmCalls).toBe(2);
    expect(duplicate.getSnapshot()).toBe(observer.getSnapshot());
    samples.push({
      count,
      bytes: after.bytes - before.bytes,
      wasmCalls: frame.wasmCalls,
      records: after.records - before.records,
    });
    off();
    offDuplicate();
    const empty = store.observationStats();
    store.advance(700);
    expect(store.observationStats()).toEqual(empty);
    store.dispose();
  }
  const { writeFile } = await import('node:fs/promises');
  await writeFile(
    'artifacts/step4-stage2-output.json',
    JSON.stringify(samples, null, 2)
  );
});

it('disconnects a source before cleanup and never redirects late input to a reused source ID', async () => {
  const { createPointSourceState } = await import('../src/point-source');
  const core = await createCore('scalar');
  let old!: ReturnType<typeof createPointSourceState>;
  old = createPointSourceState(
    { id: 'vehicles', type: 'points' },
    core,
    () => {},
    () => old.dispose()
  );
  let commands!: import('../src/types').PointCommands;
  let cleanups = 0;
  const off = old.source.connect((input) => {
    commands = input;
    return () => {
      cleanups++;
      expect(commands.add([])).toBe(false);
    };
  });
  expect(commands.add([{ id: 1, lng: 1, lat: 0, z: 0 }])).toBe(true);
  old.source.release();
  let next!: ReturnType<typeof createPointSourceState>;
  next = createPointSourceState(
    { id: 'vehicles', type: 'points' },
    core,
    () => {},
    () => next.dispose()
  );
  next.source.add([{ id: 1, lng: 50, lat: 0, z: 0 }]);
  expect(commands.updateMany([{ id: 1, lng: 100 }])).toBe(false);
  expect(next.source.getPointState(1)!.current.lng).toBe(50);
  off();
  expect(cleanups).toBe(1);
  next.dispose();
});

it.each(['scalar', 'simd'] as const)(
  'releases %s point observers and command receivers across twenty source lifecycles',
  async (variant) => {
    const { createPointSourceState } = await import('../src/point-source');
    const core = await createCore(variant);
    let cleanups = 0;
    for (let cycle = 1; cycle <= 20; cycle++) {
      let state!: ReturnType<typeof createPointSourceState>;
      state = createPointSourceState(
        { id: 'cycle-' + cycle, type: 'points' },
        core,
        () => {},
        () => state.dispose()
      );
      const { source, store } = state;
      source.add([{ id: 'vehicle', lng: cycle, lat: 0, z: 0 }]);
      const observer = source.observePoint('vehicle', ['current']);
      const off = observer.subscribe(() => {});
      expect(store.observationStats().subscriptions).toBe(1);
      off();
      expect(store.observationStats().subscriptions).toBe(0);
      source.connect(() => () => {
        cleanups++;
      });
      source.release();
      expect(source.getState().disposed).toBe(true);
      expect(cleanups).toBe(cycle);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s deletion and final transition notifications across output growth',
  async (variant) => {
    const core = await createCore(variant);
    const { createPointTransport } = await import('../src/point-transport');
    const L = await import('../src/layout');
    const owner = core.api.gm_state_create();
    const transport = createPointTransport(core, owner);
    try {
      const id = 'id'.repeat(200);
      expect(
        core.api.gm_state_apply(
          owner,
          transport.encode(L.ADD, [{ id, lng: 0, lat: 0, z: 0 }], 0)
        )
      ).toBe(0);
      const token = transport.subscribe(id, L.FIELD_ALL, 0);
      const needed = core.api.gm_state_drain(owner);
      expect(needed).toBeGreaterThan(256);
      const pointer = core.api.gm_state_reserve(owner, 1, needed);
      expect(core.api.gm_state_drain(owner)).toBe(needed);
      expect(core.api.gm_state_drain(owner)).toBe(L.HEADER);
      expect(
        core.api.gm_state_apply(
          owner,
          transport.encode(
            L.UPDATE,
            [
              {
                id,
                lng: {
                  value: 10,
                  interpolation: { mode: 'feedback', durationMs: 10 },
                },
                attributes: { value: 'large'.repeat(300) },
              },
            ],
            0
          )
        )
      ).toBe(0);
      core.api.gm_state_tick(owner, 10);
      const finalSize = core.api.gm_state_drain(owner);
      expect(finalSize).toBeGreaterThan(needed);
      const finalPointer = core.api.gm_state_reserve(owner, 1, finalSize);
      expect(core.api.gm_state_drain(owner)).toBe(finalSize);
      let view = new DataView(core.memory.buffer, finalPointer);
      expect(view.getFloat64(L.HEADER + L.OUT_CURRENT, true)).toBe(10);
      expect(
        view.getFloat64(L.HEADER + L.OUT_ITEMS + L.VALUE_DURATION, true)
      ).toBe(0);
      expect(
        core.api.gm_state_apply(owner, transport.encode(L.REMOVE, [{ id }], 0))
      ).toBe(0);
      core.api.gm_state_drain(owner);
      view = new DataView(core.memory.buffer, finalPointer);
      expect(view.getUint32(4, true)).toBe(1);
      expect(view.getUint32(L.HEADER + L.OUT_EXISTS, true)).toBe(0);
      expect(core.api.gm_state_drain(owner)).toBe(L.HEADER);
      core.api.gm_state_unsubscribe(owner, token);
      expect(pointer).toBeGreaterThan(0);
    } finally {
      core.api.gm_state_destroy(owner);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'owns %s layer identities and distinguishes replacement generations',
  async (variant) => {
    const { createLayerIds } = await import('../src/layer-ids');
    const registry = createLayerIds(await createCore(variant));
    const first = registry.add('地物');
    expect(registry.get('地物')).toBe(first);
    expect(() => registry.add('地物')).toThrow(RangeError);
    expect(() => registry.add('')).toThrow(RangeError);
    expect(registry.get('')).toBe(0);
    expect(registry.remove('地物')).toBe(first);
    expect(registry.get('地物')).toBe(0);
    expect(registry.add('地物')).toBeGreaterThan(first);
    registry.dispose();
    registry.dispose();
    expect(() => registry.get('地物')).toThrow();
  }
);
