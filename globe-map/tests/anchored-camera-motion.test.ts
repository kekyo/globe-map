// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createViewState } from '../src/view-state.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps a tilted ground anchor fixed through zoom, pan and orientation in %s',
  async (wasm) => {
    const core = await createCore(wasm),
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
        z: 1000000,
        bearing: 37,
        pitch: 40,
      },
      anchor = { x: 600, y: 200 };
    const view = createViewState(
      core,
      engine.clock,
      initial,
      { minAltitude: 100, maxAltitude: 50000000 },
      800,
      600,
      45,
      { durationMs: 200 }
    );
    engine.attachView(view);
    try {
      const ground = view.camera.unproject(anchor)!;
      view.zoomBy(0.5, anchor, 0);
      view.zoomBy(0.5, anchor, 0);
      expect(view.read(undefined).z.target).toBe(250000);
      expect(view.getView().z).toBe(1000000);
      const sample =
        200 * (1 - Math.sqrt(1 - Math.log(0.625) / Math.log(0.25)));
      for (const time of [sample, 100, 200]) {
        const query = view.read(time);
        engine.advance(time);
        expect(view.getView().z).toBeCloseTo(query.z.current, 6);
        expect(view.getView().lng).toBeCloseTo(query.lng.current, 10);
        if (time === sample) expect(view.getView().z).toBeCloseTo(625000, 5);
        const p = view.camera.project(ground)!;
        expect(Math.hypot(p.x - anchor.x, p.y - anchor.y)).toBeLessThan(0.001);
      }
      view.pan(40, 20, anchor, 200);
      engine.advance(300);
      const halfway = view.camera.project(ground)!;
      expect(halfway.x).toBeCloseTo(630, 3);
      expect(halfway.y).toBeCloseTo(215, 3);
      engine.advance(400);
      const origin = { x: 640, y: 220 },
        dest = { x: 610, y: 250 };
      view.orient(20, 3, origin, dest, 400);
      engine.advance(500);
      const p = view.camera.project(ground)!;
      expect(p.x).toBeCloseTo(617.5, 3);
      expect(p.y).toBeCloseTo(242.5, 3);
      engine.advance(600);
      expect(view.getView().bearing).toBe(57);
      expect(view.moving()).toBe(false);
      const atRest = view.getView();
      view.pan(30, 0, origin, 600);
      view.pan(-30, 0, origin, 600);
      engine.advance(800);
      expect(view.getView()).toEqual(atRest);
      view.orient(10, 2, origin, origin, 800);
      view.orient(-10, -2, origin, origin, 800);
      engine.advance(1000);
      expect(view.getView()).toEqual(atRest);
    } finally {
      engine.dispose();
    }
  }
);
