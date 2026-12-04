// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createValueStore } from '../src/value-store';
import { createIconGeometry } from '../src/icon-geometry';
import { createCamera } from '../src/camera';
import type { InterpolationOptions, LngLat } from '../src/types';

const prediction: InterpolationOptions = {
  mode: 'feedforward',
  durationMs: 1000,
  easing: { type: 'linear' },
};
const arrival: InterpolationOptions = {
  mode: 'feedback',
  durationMs: 1000,
  easing: { type: 'linear' },
};

it.each(['scalar', 'simd'] as const)(
  'reaches the resolved %s spherical endpoint at a rounded completion timestamp',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    const start = 24.1,
      end = start + 1000;
    try {
      store.add([{ id: 1, lng: 2, lat: 0, z: 0 }]);
      store.updateMany(
        [
          {
            id: 1,
            horizontal: {
              path: 'great-circle',
              value: { lng: 20, lat: 30 },
              interpolation: arrival,
            },
          },
        ],
        start
      );
      const resolved =
        store.getState(1)!.interpolation.horizontal!.resolvedTarget;
      expect(store.getState(1, end)?.interpolation.horizontal).toMatchObject({
        current: resolved,
        interpolation: undefined,
      });
      store.advance(end);
      expect(store.getState(1)?.interpolation.horizontal?.current).toEqual(
        resolved
      );
      expect(store.moving()).toBe(false);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'predicts %s endpoints from input history and preserves history on settings-only updates',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        { id: 1, lng: { value: 0, interpolation: prediction }, lat: 0, z: 0 },
      ]);
      store.updateMany([{ id: 1, lng: 10 }], 0);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 0,
        target: 10,
        resolvedTarget: 20,
      });
      store.updateMany([{ id: 1, lng: 20 }], 600);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 12,
        target: 20,
        resolvedTarget: 30,
        interpolation: { from: 12, to: 30 },
      });
      store.updateMany(
        [
          {
            id: 1,
            lng: { interpolation: { ...prediction, durationMs: 2000 } },
          },
        ],
        600
      );
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 12,
        target: 20,
        resolvedTarget: 30,
      });
      store.advance(2600);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 30,
        target: 20,
        resolvedTarget: 30,
        interpolation: undefined,
      });
      expect(store.moving()).toBe(false);
      store.updateMany([{ id: 1, lng: 20 }], 2600);
      expect(store.getState(1)?.interpolation.lng.interpolation).toMatchObject({
        from: 30,
        to: 20,
      });
      store.updateMany([{ id: 1, lng: { interpolation: null } }], 2600);
      expect(store.getState(1)?.interpolation.lng).toMatchObject({
        current: 20,
        target: 20,
        resolvedTarget: 20,
      });
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains continuous %s longitude revolutions and unconstrained latitude endpoints',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([{ id: 1, lng: 179, lat: 80, z: -10 }]);
      store.updateMany(
        [
          {
            id: 1,
            lng: { value: 181, interpolation: arrival },
            lat: { value: 89, interpolation: prediction },
            z: { value: 10, interpolation: arrival },
          },
        ],
        0
      );
      expect(store.getState(1, 500)?.current).toEqual({
        lng: 180,
        lat: 89,
        z: 0,
      });
      store.advance(1000);
      expect(store.getState(1)?.interpolation.lat).toMatchObject({
        current: 90,
        target: 89,
        resolvedTarget: 98,
      });
      store.updateMany([{ id: 1, lng: 1261 }], 1000);
      expect(store.getState(1, 1500)?.current.lng).toBe(721);
      store.advance(2000);
      expect(store.getState(1)?.current.lng).toBe(1261);
      store.updateMany([{ id: 1, lat: 85 }], 2000);
      expect(store.getState(1)?.interpolation.lat.interpolation).toMatchObject({
        from: 90,
        to: 81,
      });
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'follows %s shortest spherical arcs and combines independent height without entering the Earth',
  async (variant) => {
    const core = await createCore(variant),
      store = createPointStore(core);
    const camera = createCamera(
      core,
      { pitch: 0, lng: 180, lat: 0, z: 12000000, bearing: 0 },
      800,
      600,
      45
    );
    const clock = core.api.gm_clock_create();
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
      core,
      store.nativePoints(),
      values.nativeOwner(),
      0
    );
    try {
      store.add([{ id: 1, lng: 179, lat: 0, z: 0 }]);
      store.updateMany(
        [
          {
            id: 1,
            horizontal: {
              path: 'great-circle',
              value: { lng: -179, lat: 0 },
              interpolation: arrival,
            },
            z: { value: 1000, interpolation: { ...arrival, durationMs: 500 } },
          },
        ],
        0
      );
      expect(store.getState(1, 500)?.current.lng).toBeCloseTo(180, 10);
      expect(store.getState(1, 500)?.current.z).toBe(1000);
      for (const t of [0, 100, 500, 1000]) {
        store.advance(t);
        const state = store.getState(1)!;
        geometry.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
        const frame = geometry.frame();
        expect(frame.indexCount).toBe(6);
        const angle = ((state.current.lng - 180) * Math.PI) / 180;
        const depth =
          6378137 + 12000000 - (6378137 + state.current.z) * Math.cos(angle);
        // Final clip coordinates are floats; one metre bounds rounding at this distance.
        expect(Math.abs(frame.corners[3] - depth)).toBeLessThan(1);
        expect(state.current.z).toBeGreaterThanOrEqual(0);
      }
      expect(store.getState(1)?.current.lng).toBeCloseTo(181, 10);
      expect(store.getState(1)?.interpolation.horizontal).toMatchObject({
        target: { lng: -179, lat: 0 },
        resolvedTarget: { lng: 181, lat: 0 },
        interpolation: undefined,
      });
    } finally {
      geometry.dispose();
      values.dispose();
      core.api.gm_clock_destroy(clock);
      camera.dispose();
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps a directed %s predictive arc beyond 180 degrees and retargets continuously',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        {
          id: 1,
          horizontal: {
            path: 'great-circle',
            value: { lng: 0, lat: 0 },
            interpolation: prediction,
          },
          z: 0,
        },
      ]);
      store.updateMany(
        [
          {
            id: 1,
            horizontal: { path: 'great-circle', value: { lng: 100, lat: 0 } },
          },
        ],
        0
      );
      for (const [time, lng] of [
        [250, 50],
        [500, 100],
        [1000, 200],
      ])
        expect(store.getState(1, time)?.current.lng).toBeCloseTo(lng, 10);
      store.updateMany(
        [
          {
            id: 1,
            horizontal: {
              path: 'great-circle',
              interpolation: { ...prediction, durationMs: 500 },
            },
          },
        ],
        250
      );
      expect(store.getState(1)?.current.lng).toBeCloseTo(50, 10);
      expect(store.getState(1, 750)?.current.lng).toBeCloseTo(200, 10);
      store.advance(750);
      expect(store.getState(1)?.interpolation.horizontal?.target).toEqual({
        lng: 100,
        lat: 0,
      });
      expect(
        store.getState(1)?.interpolation.horizontal?.resolvedTarget.lng
      ).toBeCloseTo(200, 10);
      expect(store.moving()).toBe(false);
    } finally {
      store.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'resolves %s polar, coincident and antipodal arcs independently of frames and query order',
  async (variant) => {
    const cases: [LngLat, LngLat][] = [
      [
        { lng: 0, lat: 89 },
        { lng: 180, lat: 89 },
      ],
      [
        { lng: 10, lat: 20 },
        { lng: 10, lat: 20 },
      ],
      [
        { lng: 0, lat: 0 },
        { lng: 180, lat: 0 },
      ],
      [
        { lng: 0, lat: 0 },
        { lng: 180 - 1e-9, lat: 1e-9 },
      ],
      [
        { lng: 30, lat: 90 },
        { lng: -160, lat: 20 },
      ],
    ];
    const store = createPointStore(await createCore(variant));
    try {
      store.add(cases.map(([point], id) => ({ id, ...point, z: 0 })));
      store.updateMany(
        cases.map(([, value], id) => ({
          id,
          horizontal: {
            path: 'great-circle' as const,
            value,
            interpolation: arrival,
          },
        })),
        0
      );
      const direct = store.getStates(
        cases.map((_, id) => id),
        800
      );
      store.getStates([0, 1, 2, 3, 4], 900);
      store.getStates([0, 1, 2, 3, 4], 100);
      store.advance(300);
      store.advance(500);
      expect(store.getStates([0, 1, 2, 3, 4], 800)).toEqual(direct);
      expect(store.getState(0, 500)?.current).toMatchObject({
        lng: 0,
        lat: 90,
      });
      expect(store.getState(2, 500)?.current.lng).toBeCloseTo(90, 10);
      expect(store.getState(3, 500)?.current.lat).toBeCloseTo(45, 3);
      for (const [id, [, end]] of cases.entries()) {
        const p = store.getState(id, 1000)!.current;
        expect(Math.cos((p.lng * Math.PI) / 180)).toBeCloseTo(
          Math.cos((end.lng * Math.PI) / 180),
          12
        );
        expect(Math.sin((p.lng * Math.PI) / 180)).toBeCloseTo(
          Math.sin((end.lng * Math.PI) / 180),
          12
        );
        expect(p.lat).toBeCloseTo(end.lat, 12);
      }
    } finally {
      store.dispose();
    }
  }
);

it('chooses the first least-parallel axis for a polar antipode despite trigonometric roundoff', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([{ id: 1, lng: 30, lat: 90, z: 0 }]);
    store.updateMany(
      [
        {
          id: 1,
          horizontal: {
            path: 'great-circle',
            value: { lng: 60, lat: -90 },
            interpolation: arrival,
          },
        },
      ],
      0
    );
    expect(store.getState(1, 500)?.current.lng).toBeCloseTo(0, 10);
    expect(store.getState(1, 500)?.current.lat).toBeCloseTo(0, 10);
  } finally {
    store.dispose();
  }
});

it('switches paths at the command time and rejects mixed horizontal specifications atomically', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    store.updateMany(
      [{ id: 1, lng: { value: 20, interpolation: arrival } }],
      0
    );
    store.updateMany(
      [
        {
          id: 1,
          horizontal: {
            path: 'great-circle',
            value: { lng: 30, lat: 0 },
            interpolation: arrival,
          },
        },
      ],
      250
    );
    expect(store.getState(1)?.current.lng).toBe(5);
    expect(store.getState(1, 750)?.current.lng).toBeCloseTo(17.5, 10);
    const before = store.getState(1);
    const invalid = {
      id: 1,
      lng: 50,
      horizontal: {
        path: 'great-circle' as const,
        value: { lng: 100, lat: 0 },
      },
    };
    // @ts-expect-error Horizontal and independent coordinate inputs are mutually exclusive.
    expect(() => store.updateMany([{ id: 1, z: 5 }, invalid], 750)).toThrow(
      RangeError
    );
    expect(store.getState(1)).toEqual(before);
    store.updateMany(
      [{ id: 1, lng: { value: 50, interpolation: arrival } }],
      750
    );
    expect(store.getState(1)?.current.lng).toBeCloseTo(17.5, 10);
    expect(store.getState(1)?.interpolation.horizontal).toBeUndefined();
    expect(store.getState(1, 1250)?.current.lng).toBeCloseTo(33.75, 10);
  } finally {
    store.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'extends %s spherical overshoot along the arc and retains its direction at an antipodal retarget',
  async (variant) => {
    const store = createPointStore(await createCore(variant));
    try {
      store.add([
        { id: 1, lng: 0, lat: 0, z: 0 },
        { id: 2, lng: 0, lat: 0, z: 0 },
      ]);
      store.updateMany(
        [
          {
            id: 1,
            horizontal: {
              path: 'great-circle',
              value: { lng: 100, lat: 0 },
              interpolation: { ...arrival, easing: { type: 'back' } },
            },
          },
          {
            id: 2,
            horizontal: {
              path: 'great-circle',
              value: { lng: 180, lat: 0 },
              interpolation: prediction,
            },
          },
        ],
        0
      );
      const overshoot = 100 * (1 + 2.70158 * (-0.3) ** 3 + 1.70158 * 0.3 ** 2);
      expect(store.getState(1, 700)?.current.lng).toBeCloseTo(overshoot, 10);
      expect(store.getState(2, 500)?.current.lng).toBeCloseTo(180, 10);
      expect(store.getState(2, 1000)?.current.lng).toBeCloseTo(360, 10);
      // The back curve is returning west at this command time. Exactly antipodal
      // endpoints inherit that direction, without a frame at the retarget time.
      store.updateMany(
        [
          {
            id: 1,
            horizontal: {
              path: 'great-circle',
              value: { lng: overshoot - 180, lat: 0 },
              interpolation: arrival,
            },
          },
        ],
        700
      );
      expect(store.getState(1, 1200)?.current.lng).toBeCloseTo(
        overshoot - 90,
        9
      );
      const before = store.getState(1);
      store.updateMany([{ id: 1, horizontal: { path: 'great-circle' } }], 700);
      expect(store.getState(1)).toEqual(before);
    } finally {
      store.dispose();
    }
  }
);

it('preserves spherical settings across growth, resets reused generations, and applies repeated IDs in order', async () => {
  const core = await createCore('scalar'),
    store = createPointStore(core);
  try {
    store.add([
      {
        id: 1,
        horizontal: {
          path: 'great-circle',
          value: { lng: 0, lat: 0 },
          interpolation: prediction,
        },
        z: 0,
      },
    ]);
    store.updateMany(
      [
        {
          id: 1,
          horizontal: { path: 'great-circle', value: { lng: 10, lat: 0 } },
        },
        {
          id: 1,
          horizontal: { path: 'great-circle', value: { lng: 20, lat: 0 } },
        },
      ],
      0
    );
    expect(
      store.getState(1)?.interpolation.horizontal?.resolvedTarget.lng
    ).toBeCloseTo(30, 10);
    store.add(
      Array.from({ length: 300 }, (_, i) => ({
        id: i + 2,
        lng: 0,
        lat: 0,
        z: 0,
      }))
    );
    const allocation = core.allocate(16 * 1024 * 1024);
    expect(store.getState(1, 500)?.current.lng).toBeCloseTo(15, 10);
    core.api.free(allocation);
    store.updateMany(
      [{ id: 1, horizontal: { path: 'great-circle', interpolation: null } }],
      500
    );
    expect(store.getState(1)?.interpolation.horizontal).toMatchObject({
      current: { lng: 20, lat: 0 },
      target: { lng: 20, lat: 0 },
      resolvedTarget: { lng: 20, lat: 0 },
      configuration: undefined,
      interpolation: undefined,
    });
    store.remove([1]);
    store.add([{ id: 1, lng: 50, lat: 0, z: 0 }]);
    expect(store.getState(1)?.interpolation.horizontal).toBeUndefined();
    store.updateMany([{ id: 1, lng: 60 }], 500);
    expect(store.getState(1)?.current.lng).toBe(60);
  } finally {
    store.dispose();
  }
});
