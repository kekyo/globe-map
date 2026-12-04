// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera, RADIUS } from './camera-fixture.ts';
import { createViewState } from '../src/view-state';
import { createLayerEngine } from '../src/layer-engine';

const limits = { minAltitude: 100, maxAltitude: 50_000_000 };
const maximum = (z: number) =>
  Math.max(0, (Math.asin(RADIUS / (RADIUS + z)) * 180) / Math.PI - 0.1);

it.each(['scalar', 'simd'] as const)(
  'keeps the %s center ray on Earth at all altitude limits without moving the camera position',
  async (variant) => {
    const core = await createCore(variant);
    for (const z of [100, 12_000_000, 50_000_000]) {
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
        { lng: 139.7, lat: 35.7, z, bearing: 23, pitch: 90 },
        limits,
        800,
        600,
        45
      );
      engine.attachView(view);
      try {
        expect(view.getView()).toMatchObject({
          lng: 139.7,
          lat: 35.7,
          z,
          bearing: 23,
        });
        expect(view.getView().pitch).toBeCloseTo(maximum(z), 12);
        const center = view.camera.unproject({ x: 400, y: 300 });
        expect(center).not.toBeNull();
        expect(view.camera.project(center!)?.x).toBeCloseTo(400, 5);
        expect(view.camera.project(center!)?.y).toBeCloseTo(300, 5);
        expect(center).not.toEqual({ lng: 139.7, lat: 35.7 });
        view.tilt(-100, 0);
        expect(view.getView().pitch).toBe(0);
        expect(view.camera.unproject({ x: 400, y: 300 })?.lng).toBeCloseTo(
          139.7,
          8
        );
        expect(view.camera.unproject({ x: 400, y: 300 })?.lat).toBeCloseTo(
          35.7,
          8
        );
        const before = view.getView();
        expect(() => view.setView({ lng: 0, pitch: NaN }, 0)).toThrow(
          RangeError
        );
        expect(view.getView()).toEqual(before);
      } finally {
        engine.dispose();
      }
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'constrains %s pitch throughout altitude arcs, direct scaling and pitch retargeting',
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
      { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 80 },
      limits,
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      const transition = { mode: 'feedback', durationMs: 1000 } as const;
      view.setView(
        {
          lng: { value: 20, interpolation: transition },
          z: {
            value: 100,
            interpolation: {
              ...transition,
              path: { type: 'arc', height: 49_999_900 },
            },
          },
          pitch: { value: 90, interpolation: transition },
        },
        0
      );
      for (let time = 0; time <= 1000; time += 25) {
        const state = view.read(time);
        expect(state.pitch.current).toBeLessThanOrEqual(
          maximum(state.z.current) + 1e-12
        );
        engine.advance(time);
        expect(view.getView().pitch).toBe(state.pitch.current);
        expect(view.camera.unproject({ x: 400, y: 300 })).not.toBeNull();
      }
      view.setView({ pitch: { value: 0, interpolation: transition } }, 1000);
      const before = view.read(1250).pitch.current;
      view.tilt(2, 1250);
      expect(view.getView().pitch).toBeCloseTo(before + 2, 10);
      expect(view.read(undefined).pitch.configuration).toBeUndefined();
      const position = view.getView();
      view.scaleAltitude(500_000, 1250);
      expect(view.getView()).toMatchObject({
        lng: position.lng,
        lat: position.lat,
        bearing: position.bearing,
        z: 50_000_000,
      });
      expect(view.getView().pitch).toBeCloseTo(maximum(50_000_000), 12);
      expect(view.camera.unproject({ x: 400, y: 300 })).not.toBeNull();
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves picked anchors during %s pitched pan and zoom and keeps the basis orthogonal',
  async (variant) => {
    const core = await createCore(variant);
    const camera = createCamera(
      core,
      { lng: 139.7, lat: 35.7, z: 1_000_000, bearing: 37, pitch: 40 },
      800,
      600,
      45
    );
    try {
      const anchor = { x: 450, y: 350 },
        location = camera.unproject(anchor)!;
      expect(location).not.toBeNull();
      const moved = camera.pan(20, 10, anchor);
      camera.update(moved, 800, 600);
      expect(camera.project(location)?.x).toBeCloseTo(470, 6);
      expect(camera.project(location)?.y).toBeCloseTo(360, 6);
      for (const z of [500_000, 2_000_000, 20_000_000]) {
        const at = { x: 400, y: 300 },
          picked = camera.unproject(at)!;
        const zoomed = camera.zoom(z, at);
        camera.update(zoomed, 800, 600);
        expect(camera.project(picked)?.x).toBeCloseTo(at.x, 5);
        expect(camera.project(picked)?.y).toBeCloseTo(at.y, 5);
        expect(camera.view.pitch).toBeLessThanOrEqual(maximum(z) + 1e-12);
      }
      const vectors = [camera.right, camera.up, camera.back];
      for (const a of vectors) {
        expect(Math.hypot(...a)).toBeCloseTo(1, 12);
        for (const b of vectors)
          if (a !== b)
            expect(a.reduce((sum, v, i) => sum + v * b[i], 0)).toBeCloseTo(
              0,
              12
            );
      }
    } finally {
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'covers the visible tilted sphere with %s tiles, including near-horizon views',
  async (variant) => {
    const { selectTiles } = await import('./selection-fixture.ts');
    const core = await createCore(variant);
    for (const z of [100, 12_000_000, 50_000_000])
      for (const tilingScheme of ['web-mercator', 'equirectangular'] as const) {
        const camera = createCamera(
          core,
          { lng: 139.7, lat: 35.7, z, bearing: 37, pitch: 90 },
          800,
          600,
          45
        );
        try {
          const selected = selectTiles(
            camera,
            {
              tilingScheme,
              urlTemplate: '/{z}/{x}/{y}',
              tileSize: 256,
              minZoom: 0,
              maxZoom: 3,
            },
            1,
            new Set(),
            { geometryErrorPixels: 0.075, tileResolutionScale: 1 }
          );
          let checked = 0;
          for (let y = 50; y < 600; y += 50)
            for (let x = 50; x < 800; x += 50) {
              const point = camera.unproject({ x, y });
              if (
                !point ||
                (tilingScheme === 'web-mercator' &&
                  Math.abs(point.lat) >= 85.0511287798066)
              )
                continue;
              const u = ((((point.lng + 180) % 360) + 360) % 360) / 360;
              const v =
                tilingScheme === 'equirectangular'
                  ? (90 - point.lat) / 180
                  : (1 -
                      Math.asinh(Math.tan((point.lat * Math.PI) / 180)) /
                        Math.PI) /
                    2;
              expect(
                selected.tiles.some(
                  (tile) =>
                    Math.floor(
                      u *
                        2 ** tile.z *
                        (tilingScheme === 'equirectangular' ? 2 : 1)
                    ) === tile.x && Math.floor(v * 2 ** tile.z) === tile.y
                ),
                JSON.stringify({ z, tilingScheme, point })
              ).toBe(true);
              checked++;
            }
          expect(checked).toBeGreaterThan(0);
        } finally {
          camera.dispose();
        }
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'follows a picked point during simultaneous %s heading and pitch changes, including a round trip',
  async (variant) => {
    const core = await createCore(variant);
    for (const lat of [-80, 0, 80])
      for (const z of [100, 1_000_000, 12_000_000]) {
        const engine = createLayerEngine(
          core,
          {} as WebGL2RenderingContext,
          () => {},
          () => {},
          () => {}
        );
        const initial = {
          lng: 899.7,
          lat,
          z,
          bearing: 37,
          pitch: maximum(z) / 4,
        };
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
        const origin = { x: 415, y: 325 },
          anchor = view.camera.unproject(origin)!;
        let previous = origin;
        try {
          expect(anchor).not.toBeNull();
          for (const progress of [0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25, 0]) {
            // Derive reachable pointer positions from independently specified camera views.
            const next = {
              ...initial,
              lng: initial.lng + (progress * z) / 12_000_000,
              lat: initial.lat - (progress * Math.sign(lat) * z) / 24_000_000,
              bearing: initial.bearing + progress * 5,
              pitch: initial.pitch + (progress * maximum(z)) / 8,
            };
            const expected = createCamera(core, next, 800, 600, 45);
            const destination = expected.project(anchor)!;
            expected.dispose();
            expect(destination).not.toBeNull();
            view.orient(
              next.bearing - view.getView().bearing,
              next.pitch - view.getView().pitch,
              previous,
              destination,
              0
            );
            const actual = view.camera.project(anchor)!;
            expect(actual).not.toBeNull();
            expect(
              Math.hypot(actual.x - destination.x, actual.y - destination.y)
            ).toBeLessThan(0.00001);
            expect(view.getView().z).toBe(z);
            expect(view.getView().bearing).toBeCloseTo(next.bearing, 10);
            expect(view.getView().pitch).toBeCloseTo(next.pitch, 10);
            previous = destination;
          }
          expect(view.getView().lng).toBeCloseTo(initial.lng, 8);
          expect(view.getView().lat).toBeCloseTo(initial.lat, 8);
        } finally {
          engine.dispose();
        }
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses the %s pan fallback outside the globe or canvas and recovers at latitude limits',
  async (variant) => {
    const core = await createCore(variant);
    for (const [origin, destination] of [
      [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
      ],
      [
        { x: 400, y: 300 },
        { x: 400, y: -40 },
      ],
      [
        { x: -20, y: 300 },
        { x: 400, y: 300 },
      ],
    ])
      for (const [bearing, pitch] of [
        [0, 2],
        [15, 0],
      ]) {
        const engine = createLayerEngine(
          core,
          {} as WebGL2RenderingContext,
          () => {},
          () => {},
          () => {}
        );
        const initial = {
          lng: 899.7,
          lat: 35.7,
          z: 12_000_000,
          bearing: 37,
          pitch: 5,
        };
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
          const panned = view.camera.pan(
            destination.x - origin.x,
            destination.y - origin.y,
            origin
          );
          view.orient(bearing, pitch, origin, destination, 0);
          expect(view.getView().lng).toBeCloseTo(panned.lng, 10);
          expect(view.getView().lat).toBeCloseTo(
            Math.max(-85.0511287798066, Math.min(85.0511287798066, panned.lat)),
            10
          );
          expect(view.getView()).toMatchObject({
            z: initial.z,
            bearing: initial.bearing + bearing,
            pitch: initial.pitch + pitch,
          });
        } finally {
          engine.dispose();
        }
      }
    for (const hemisphere of [-1, 1]) {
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
        {
          lng: 899.7,
          lat: hemisphere * 84,
          z: 12_000_000,
          bearing: 0,
          pitch: 0,
        },
        limits,
        800,
        600,
        45
      );
      engine.attachView(view);
      let previous = { x: 400, y: 300 };
      try {
        for (let step = 0; step < 12; step++) {
          const next = { x: previous.x, y: previous.y + hemisphere * 5 };
          view.orient(0, 0.05, previous, next, 0);
          previous = next;
          expect(Math.abs(view.getView().lat)).toBeLessThanOrEqual(
            85.0511287798066
          );
        }
        expect(view.getView().lat).toBeCloseTo(
          hemisphere * 85.0511287798066,
          10
        );
        view.orient(
          0,
          -0.05,
          previous,
          { x: previous.x, y: previous.y - hemisphere * 5 },
          0
        );
        expect(Math.abs(view.getView().lat)).toBeLessThan(85.0511287798066);
      } finally {
        engine.dispose();
      }
    }
  }
);

it('evaluates anchored orientation at command time, retains unrelated interpolation and rejects invalid input atomically', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      {} as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {}
    );
  const initial = {
    lng: 139.7,
    lat: 35.7,
    z: 1_000_000,
    bearing: 37,
    pitch: 20,
  };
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
  const transition = { mode: 'feedback', durationMs: 1000 } as const;
  try {
    view.setView(
      {
        lng: { value: 140, interpolation: transition },
        lat: { value: 36, interpolation: transition },
        z: { value: 2_000_000, interpolation: transition },
        bearing: { value: 47, interpolation: transition },
        pitch: { value: 30, interpolation: transition },
      },
      0
    );
    const current = view.read(500),
      origin = { x: 450, y: 350 },
      destination = { x: 440, y: 340 };
    const sampled = createCamera(
      core,
      {
        lng: current.lng.current,
        lat: current.lat.current,
        z: current.z.current,
        bearing: current.bearing.current,
        pitch: current.pitch.current,
      },
      800,
      600,
      45
    );
    const anchor = sampled.unproject(origin)!;
    sampled.dispose();
    view.orient(0, 2, origin, destination, 500);
    const actual = view.camera.project(anchor)!;
    expect(
      Math.hypot(actual.x - destination.x, actual.y - destination.y)
    ).toBeLessThan(0.00001);
    const state = view.read(undefined);
    expect(state.lng.configuration).toBeUndefined();
    expect(state.lat.configuration).toBeUndefined();
    expect(state.pitch.configuration).toBeUndefined();
    expect(state.z).toEqual(current.z);
    expect(state.bearing).toEqual(current.bearing);
    const unchanged = view.getView();
    for (const command of [
      () => view.orient(NaN, 0, origin, destination, 500),
      () => view.orient(0, Infinity, origin, destination, 500),
      () => view.orient(0, 0, { x: NaN, y: 350 }, destination, 500),
      () => view.orient(0, 0, origin, { x: 440, y: Infinity }, 500),
      () => view.orient(0, 0, origin, destination, 499),
    ]) {
      expect(command).toThrow(RangeError);
      expect(view.getView()).toEqual(unchanged);
    }
    view.orient(0, 0, origin, origin, 500);
    expect(view.getView()).toEqual(unchanged);
  } finally {
    engine.dispose();
  }
});
