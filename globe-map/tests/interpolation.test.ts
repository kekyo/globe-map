// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import type { InterpolationOptions, InterpolationEasing } from '../src/types';

const feedback = (
  durationMs: number,
  easing: InterpolationEasing = { type: 'linear' }
): InterpolationOptions => ({ mode: 'feedback', durationMs, easing });

it.each(['scalar', 'simd'] as const)(
  'reaches the exact %s endpoint when the completion timestamp rounds down',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    const start = 24.1,
      end = start + 1000;
    try {
      store.add([{ id: 1, lng: 2, lat: 0, z: 0 }]);
      store.updateMany(
        [{ id: 1, lng: { value: 20, interpolation: feedback(1000) } }],
        start
      );
      expect(store.getState(1, end)?.interpolation.lng).toMatchObject({
        current: 20,
        interpolation: undefined,
      });
      store.advance(end);
      expect(store.getState(1)?.current.lng).toBe(20);
      expect(store.moving()).toBe(false);
      store.updateMany([{ id: 1, lng: 30 }], end);
      expect(store.getState(1)?.interpolation.lng.interpolation?.from).toBe(20);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s coordinate intervals independent and retargets at command time without a frame',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      store.updateMany(
        [
          {
            id: 1,
            lng: { value: 10, interpolation: feedback(1000) },
            z: {
              value: 100,
              interpolation: feedback(400, { type: 'quadratic', mode: 'in' }),
            },
          },
        ],
        0
      );
      store.updateMany([{ id: 1, z: { value: 125 } }], 200);
      expect(store.getState(1, 200)?.current).toEqual({
        lng: 2,
        lat: 0,
        z: 25,
      });
      expect(store.getState(1, 400)?.current).toEqual({
        lng: 4,
        lat: 0,
        z: 50,
      });
      expect(store.getState(1)?.interpolation.lng.interpolation).toMatchObject({
        from: 0,
        to: 10,
        startTimeMs: 0,
        durationMs: 1000,
      });
      store.updateMany(
        [
          { id: 1, lng: 20 },
          { id: 1, lng: 30 },
        ],
        250
      );
      expect(store.getState(1)?.interpolation.lng.interpolation).toMatchObject({
        from: 2.5,
        to: 30,
        startTimeMs: 250,
      });
      store.advance(750);
      expect(store.getState(1)?.current.lng).toBe(16.25);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s configuration after completion and supports settings-only changes, omission and clearing',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        {
          id: 1,
          lng: { value: 10, interpolation: feedback(100) },
          lat: 0,
          z: 0,
        },
      ]);
      expect(store.getState(1)?.current.lng).toBe(10);
      store.updateMany([{ id: 1, lng: 20 }], 0);
      store.advance(100);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 20,
        target: 20,
        resolvedTarget: 20,
        configuration: feedback(100),
        interpolation: undefined,
      });
      store.updateMany([{ id: 1, lng: 30 }], 100);
      const before = store.getState(1);
      store.updateMany([{ id: 1, lng: {} }], 125);
      expect(store.getState(1)).toEqual(before);
      store.updateMany([{ id: 1, lng: { interpolation: feedback(200) } }], 150);
      expect(store.getState(1)?.interpolation.lng.interpolation).toMatchObject({
        from: 25,
        to: 30,
        startTimeMs: 150,
        durationMs: 200,
      });
      store.updateMany([{ id: 1, lng: { interpolation: null } }], 200);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 30,
        target: 30,
        resolvedTarget: 30,
        configuration: undefined,
        interpolation: undefined,
      });
      store.updateMany(
        [{ id: 1, lng: { value: 50, interpolation: feedback(0) } }],
        200
      );
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 50,
        configuration: undefined,
      });
      expect(store.getState(1, 300)?.current.lng).toBe(50);
    } finally {
      store.dispose();
    }
  }
);

const curves: [InterpolationEasing, number][] = [
  [{ type: 'linear' }, 0.25],
  [{ type: 'ease' }, 0.0625],
  [{ type: 'ease', power: 4, mode: 'in' }, 1 / 256],
  [{ type: 'exponential' }, (0.5 * Math.expm1(2.5)) / Math.expm1(5)],
  [
    { type: 'exponential', exponent: 2, mode: 'out' },
    1 - Math.expm1(1.5) / Math.expm1(2),
  ],
  [{ type: 'quadratic' }, 0.125],
  [{ type: 'cubic', mode: 'out' }, 1 - 0.75 ** 3],
  [{ type: 'sine', amplitude: 2, mode: 'out' }, 2 * Math.sin(Math.PI / 8)],
  [
    { type: 'bounce' },
    1 - Math.abs(Math.cos((Math.PI * 3.5) / 4)) * 0.5 ** 0.75,
  ],
  [{ type: 'back' }, 1 + 2.70158 * (-0.75) ** 3 + 1.70158 * 0.75 ** 2],
  [
    { type: 'sigmoid' },
    (1 / (1 + Math.exp(2.5)) - 1 / (1 + Math.exp(5))) /
      (1 / (1 + Math.exp(-5)) - 1 / (1 + Math.exp(5))),
  ],
];

it.each(['scalar', 'simd'] as const)(
  'evaluates all %s easing curves with exact endpoints and independent coefficients',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add(curves.map((_, id) => ({ id, lng: 0, lat: 0, z: 0 })));
      store.updateMany(
        curves.map(([easing], id) => ({
          id,
          lng: { value: 1, interpolation: feedback(1000, easing) },
        })),
        0
      );
      for (const [id, [, value]] of curves.entries()) {
        expect(store.getState(id, 0)?.current.lng).toBe(0);
        expect(store.getState(id, 250)?.current.lng).toBeCloseTo(value, 12);
        expect(store.getState(id, 1000)?.current.lng).toBe(1);
        expect(store.getState(id)?.current.lng).toBe(0);
      }
      expect(store.getState(7, 999.999)?.current.lng).toBeCloseTo(2, 8);
      expect(store.getState(9, 700)?.current.lng).toBeGreaterThan(1);
      store.advance(1000);
      expect(store.moving()).toBe(false);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s batches and old times without changing state or prediction history',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
      store.updateMany(
        [{ id: 1, lng: { value: 10, interpolation: feedback(1000) } }],
        200
      );
      for (const interpolation of [
        feedback(-1),
        feedback(Infinity),
        feedback(100, { type: 'ease', power: 0 }),
        feedback(100, { type: 'sigmoid', mid: NaN }),
      ]) {
        const before = store.getState(1);
        expect(() =>
          store.updateMany(
            [
              { id: 1, z: 1 },
              { id: 1, lng: { value: 5, interpolation } },
            ],
            250
          )
        ).toThrow(RangeError);
        expect(store.getState(1)).toEqual(before);
      }
      expect(() => store.updateMany([{ id: 1, z: 1 }], 199)).toThrow(
        RangeError
      );
      store.advance(100); // rAF can precede the latest accepted command time.
      expect(store.getState(1)?.current.lng).toBe(0);
      store.advance(300);
      expect(() => store.updateMany([{ id: 1, z: 1 }], 299)).toThrow(
        RangeError
      );
      expect(store.getState(1, 250)?.current.lng).toBe(0.5);
      expect(store.getState(1)?.current.lng).toBe(1);
    } finally {
      store.dispose();
    }
  }
);

it('uses the latest accepted time across sources and publishes only after all sources are evaluated', async () => {
  const { createLayerEngine } = await import('../src/layer-engine');
  const engine = createLayerEngine(
    await createCore('scalar'),
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  try {
    const a = engine.addSource({ id: 'a', type: 'points' });
    const b = engine.addSource({ id: 'b', type: 'points' });
    for (const source of [a, b]) source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    a.update({ id: 1, lng: { value: 10, interpolation: feedback(1000) } }, 0);
    b.update({ id: 1, lng: { value: 20, interpolation: feedback(1000) } }, 0);
    const observed = a.observePoint(1, ['current']);
    let sampled: number | undefined;
    observed.subscribe(() => {
      sampled = b.getPointState(1)?.current.lng;
    });
    a.update({ id: 1, z: 1 }, 200);
    expect(() => b.update({ id: 1, z: 2 }, 199)).toThrow(RangeError);
    engine.advance(100);
    expect(sampled).toBe(4);
    expect(a.getPointState(1)?.current.lng).toBe(2);
    expect(b.getPointState(1)?.timestampMs).toBe(200);
    engine.advance(500);
    expect(sampled).toBe(10);
    expect(() => a.update({ id: 1, z: 1 }, 499)).toThrow(RangeError);
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'keeps extreme %s coefficients finite and preserves double precision over long uptimes',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      const extreme: InterpolationEasing[] = [
        { type: 'exponential', exponent: 1e300 },
        { type: 'sigmoid', k: 1e300, mid: 1e300 },
        { type: 'bounce', bounces: 1e300, decay: 2 },
        { type: 'ease', power: 1e300 },
        { type: 'sine', amplitude: 1e300 },
        { type: 'back', overshoot: 1e300 },
      ];
      store.add(extreme.map((_, id) => ({ id, lng: 0, lat: 0, z: 0 })));
      const start = 1e12;
      store.updateMany(
        extreme.map((easing, id) => ({
          id,
          lng: { value: 1, interpolation: feedback(1000, easing) },
        })),
        start
      );
      for (const time of [
        start,
        start + 0.125,
        start + 500,
        start + 999.875,
        start + 1000,
      ]) {
        for (const state of store.getStates(
          extreme.map((_, id) => id),
          time
        ))
          expect(Number.isFinite(state!.current.lng)).toBe(true);
      }
      store.updateMany(
        [{ id: 0, lng: { value: 0, interpolation: null } }],
        start
      );
      store.updateMany(
        [{ id: 0, lng: { value: 1, interpolation: feedback(1) } }],
        start
      );
      expect(store.getState(0, start + 0.125)?.current.lng).toBe(0.125);
      const before = store.getState(0);
      expect(() =>
        store.updateMany(
          [
            { id: 0, lng: 0.5 },
            {
              id: 0,
              lng: {
                value: 1e308,
                interpolation: feedback(1000, {
                  type: 'back',
                  overshoot: 1e300,
                }),
              },
            },
          ],
          start
        )
      ).toThrow(RangeError);
      expect(store.getState(0)).toEqual(before);
    } finally {
      store.dispose();
    }
  }
);
