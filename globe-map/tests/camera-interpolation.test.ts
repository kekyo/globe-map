// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createLayerEngine } from '../src/layer-engine';
import { createViewState } from '../src/view-state';
import { createCamera } from '../src/camera';

const limits = { minAltitude: 100, maxAltitude: 50000000 };
const settings = { mode: 'feedback' as const, durationMs: 1000 };
const initial = { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 350 };

it.each(['scalar', 'simd'] as const)(
  'scales only gesture-time altitude in the %s camera and preserves other intervals',
  async (variant) => {
    const core = await createCore(variant),
      engine = createLayerEngine(
        core,
        {} as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
    const view = createViewState(
      core,
      engine.clock,
      { ...initial, bearing: 0 },
      limits,
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      view.setView(
        {
          lng: { value: 20, interpolation: settings },
          lat: { value: 10, interpolation: settings },
          z: { value: 6000000, interpolation: settings },
          bearing: { value: 90, interpolation: settings },
        },
        0
      );
      view.scaleAltitude(0.5, 500);
      expect(view.getView()).toEqual({
        pitch: 0,
        lng: 10,
        lat: 5,
        z: 4500000,
        bearing: 45,
      });
      expect(view.read(undefined).z.configuration).toBeUndefined();
      expect(view.read(undefined).z.interpolation).toBeUndefined();
      for (const key of ['lng', 'lat', 'bearing'] as const)
        expect(view.read(undefined)[key].interpolation?.startTimeMs).toBe(0);
      engine.advance(1000);
      expect(view.getView()).toEqual({
        pitch: 0,
        lng: 20,
        lat: 10,
        z: 4500000,
        bearing: 90,
      });
      for (const invalid of [0, -1, NaN, Infinity, Number.MAX_VALUE]) {
        const before = view.getView();
        expect(() => view.scaleAltitude(invalid, 1000)).toThrow(RangeError);
        expect(view.getView()).toEqual(before);
      }
      view.scaleAltitude(1000, 1000);
      expect(view.getView().z).toBe(limits.maxAltitude);
      view.scaleAltitude(1e-9, 1000);
      expect(view.getView().z).toBe(limits.minAltitude);
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'interpolates the %s camera with shortest heading, predicted input deltas and continuous revolutions',
  async (variant) => {
    const core = await createCore(variant),
      engine = createLayerEngine(
        core,
        {} as WebGL2RenderingContext,
        () => {},
        () => {},
        () => {}
      );
    const view = createViewState(
      core,
      engine.clock,
      initial,
      limits,
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      const pointer = view.camera.pointer;
      view.setView(
        {
          lng: { value: 20, interpolation: settings },
          lat: { value: 100, interpolation: settings },
          z: { value: 1, interpolation: settings },
          bearing: { value: 10, interpolation: settings },
        },
        0
      );
      engine.advance(500);
      expect(view.getView()).toMatchObject({
        lng: 10,
        z: 6000050,
        bearing: 360,
      });
      expect(view.getView().lat).toBeCloseTo(85.0511287798066 / 2, 10);
      expect(view.read(undefined).bearing).toMatchObject({
        target: 10,
        resolvedTarget: 370,
        path: 'shortest',
      });
      expect(view.read(750).lng.current).toBe(15);
      expect(view.getView().lng).toBe(10);
      engine.advance(1000);
      view.setView(
        {
          bearing: {
            value: 40,
            interpolation: { ...settings, mode: 'feedforward' },
          },
        },
        1000
      );
      engine.advance(1500);
      expect(view.getView().bearing).toBe(400);
      expect(view.read(undefined).bearing).toMatchObject({
        target: 40,
        resolvedTarget: 430,
      });
      view.setView(
        {
          bearing: { value: 1080, path: 'continuous', interpolation: settings },
        },
        1500
      );
      engine.advance(2000);
      expect(view.getView().bearing).toBe(740);
      expect(view.read(undefined).bearing.path).toBe('continuous');
      engine.advance(2500);
      expect(view.getView().bearing).toBe(1080);
      expect(engine.moving()).toBe(false);
      expect(view.camera.pointer).toBe(pointer);
    } finally {
      engine.dispose();
    }
  }
);

it('uses a positive half-turn tie and changes angular paths without advancing input history', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
  const view = createViewState(
    core,
    engine.clock,
    { ...initial, bearing: 0 },
    limits,
    800,
    600,
    45
  );
  engine.attachView(view);
  try {
    view.setView({ bearing: { value: 180, interpolation: settings } }, 0);
    expect(view.read(500).bearing.current).toBe(90);
    view.setView(
      {
        bearing: {
          value: -90,
          interpolation: { ...settings, mode: 'feedforward' },
        },
      },
      500
    );
    expect(view.read(undefined).bearing).toMatchObject({
      current: 90,
      target: -90,
      resolvedTarget: 360,
    });
    view.setView({ bearing: { path: 'continuous' } }, 500);
    expect(view.read(undefined).bearing).toMatchObject({
      current: 90,
      target: -90,
      resolvedTarget: -360,
    });
    const before = view.read(undefined);
    expect(() => view.setView({ lng: 20, z: NaN }, 500)).toThrow(RangeError);
    expect(() =>
      view.setView({ bearing: { path: 'unknown' } as never }, 500)
    ).toThrow(RangeError);
    expect(view.read(undefined)).toEqual(before);
  } finally {
    engine.dispose();
  }
});

it('evaluates the gesture-time camera before panning and preserves untouched altitude and heading intervals', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
  const view = createViewState(
    core,
    engine.clock,
    { ...initial, bearing: 0 },
    limits,
    800,
    600,
    45
  );
  engine.attachView(view);
  try {
    view.setView(
      {
        lng: { value: 10, interpolation: settings },
        lat: { value: 5, interpolation: settings },
        z: { value: 6000000, interpolation: settings },
        bearing: { value: 90, interpolation: settings },
      },
      0
    );
    const expected = createCamera(
      core,
      { pitch: 0, lng: 5, lat: 2.5, z: 9000000, bearing: 45 },
      800,
      600,
      45
    );
    const origin = { x: 500, y: 330 },
      destination = { x: 520, y: 340 },
      anchor = expected.unproject(origin)!;
    const moved = expected.pan(20, 10, origin);
    expected.dispose();
    view.pan(20, 10, origin, 500);
    expect(view.getView().lng).toBeCloseTo(moved.lng, 10);
    expect(view.getView().lat).toBeCloseTo(moved.lat, 10);
    expect(view.getView()).toMatchObject({ z: 9000000, bearing: 45 });
    expect(view.camera.project(anchor)?.x).toBeCloseTo(destination.x, 7);
    expect(view.camera.project(anchor)?.y).toBeCloseTo(destination.y, 7);
    expect(view.read(undefined).lng.configuration).toBeUndefined();
    expect(view.read(undefined).z.interpolation?.startTimeMs).toBe(0);
    engine.advance(1000);
    expect(view.getView()).toMatchObject({
      pitch: 0,
      lng: moved.lng,
      lat: moved.lat,
      z: 6000000,
      bearing: 90,
    });
  } finally {
    engine.dispose();
  }
});

it('resizes the projection without restarting intervals and accepts deferred camera changes after a common scene snapshot', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
  const view = createViewState(
    core,
    engine.clock,
    { ...initial, bearing: 0 },
    limits,
    800,
    600,
    45
  );
  engine.attachView(view);
  try {
    const source = engine.addSource({ id: 'moving', type: 'points' });
    source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
    source.update({ id: 1, lng: { value: 10, interpolation: settings } }, 0);
    view.setView({ lng: { value: 10, interpolation: settings } }, 0);
    view.resize(1600, 600);
    let enabled = false,
      updated = false;
    const snapshots: number[] = [];
    source.observePoint(1, ['current']).subscribe(() => {
      if (!enabled || updated) return;
      updated = true;
      snapshots.push(view.getView().lng);
      view.setView({ lng: 20 }, 500);
      snapshots.push(view.getView().lng);
    });
    enabled = true;
    engine.advance(500);
    expect(snapshots).toEqual([5, 5]);
    expect(view.camera.project({ lng: 5, lat: 0 })).toEqual({ x: 800, y: 300 });
    expect(view.read(undefined).lng.interpolation?.startTimeMs).toBe(0);
    engine.advance(750);
    expect(view.getView().lng).toBe(8.75);
  } finally {
    engine.dispose();
  }
});

it('uses the operation-time altitude for wheel scaling and preserves untouched items at a centered anchor', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
  const view = createViewState(
    core,
    engine.clock,
    { ...initial, bearing: 0 },
    limits,
    800,
    600,
    45
  );
  engine.attachView(view);
  try {
    view.setView(
      {
        lng: { value: 10, interpolation: settings },
        z: { value: 6000000, interpolation: settings },
        bearing: { value: 90, interpolation: settings },
      },
      0
    );
    view.zoomBy(0.5, { x: 400, y: 300 }, 500);
    expect(view.getView()).toMatchObject({ lng: 5, z: 4500000, bearing: 45 });
    expect(view.read(undefined).z.configuration).toBeUndefined();
    expect(view.read(undefined).lng.interpolation?.startTimeMs).toBe(0);
    expect(view.read(undefined).bearing.interpolation?.startTimeMs).toBe(0);
    view.rotate(15, 750);
    expect(view.getView().bearing).toBe(82.5);
    expect(view.read(undefined).bearing.configuration).toBeUndefined();
    engine.advance(5000);
    expect(view.getView()).toMatchObject({
      lng: 10,
      z: 4500000,
      bearing: 82.5,
    });
    expect(engine.moving()).toBe(false);
    const before = view.getView();
    expect(() =>
      view.zoomBy(Number.MAX_VALUE, { x: 400, y: 300 }, 5000)
    ).toThrow(RangeError);
    expect(view.getView()).toEqual(before);
  } finally {
    engine.dispose();
  }
});

it('animates numeric camera targets and accumulates relative input from the current view', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const view = createViewState(
    core,
    engine.clock,
    { ...initial, bearing: 0 },
    limits,
    800,
    600,
    45,
    { durationMs: 200 }
  );
  engine.attachView(view);
  try {
    view.setView({ lng: 20, lat: 10, z: 6000000, bearing: 20, pitch: 4 }, 0);
    expect(view.getView()).toEqual({ ...initial, bearing: 0 });
    engine.advance(100);
    const halfway = view.getView();
    expect(halfway.lng).toBeGreaterThan(0);
    expect(halfway.lng).toBeLessThan(20);
    view.rotate(30, 100);
    view.tilt(2, 100);
    view.scaleAltitude(0.5, 100);
    expect(view.getView()).toEqual(halfway);
    expect(view.read(undefined).bearing.target).toBe(50);
    view.setView({ lat: { value: -4, interpolation: null } }, 110);
    expect(view.getView().lat).toBe(-4);
    engine.advance(300);
    expect(view.getView()).toEqual({
      lng: 20,
      lat: -4,
      z: 3000000,
      bearing: 50,
      pitch: 6,
    });
  } finally {
    engine.dispose();
  }
});
