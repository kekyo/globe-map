// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createViewState } from '../src/view-state.ts';
import { createGlobeDataState } from '../src/globe-data-state.ts';

it.each(['scalar', 'simd'] as const)(
  'centers the moving generation before frame publication in %s',
  async (variant) => {
    const core = await createCore(variant);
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
      { lng: 10, lat: 0, z: 2200, bearing: 53, pitch: 42 },
      { minAltitude: 100, maxAltitude: 50000000 },
      800,
      600,
      45
    );
    engine.attachView(view);
    try {
      const points = engine.addSource({ type: 'points', id: 'moving' });
      const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
      points.add([
        {
          id: 4,
          lng: { value: 179.98, interpolation },
          lat: { value: 35, interpolation },
          z: 0,
        },
      ]);
      engine.setCameraTracking({ source: points, id: 4 });
      points.update({ id: 4, lng: 180.02, lat: 35.03 }, 100);
      for (const time of [100, 113, 358, 629, 1100]) {
        engine.advance(time);
        const screen = view.camera.project(
          points.getPointState(4, time)!.current
        )!;
        expect(screen.x).toBeCloseTo(400, 4);
        expect(screen.y).toBeCloseTo(300, 4);
      }
      const last = view.getView();
      points.remove([4]);
      points.add([{ id: 4, lng: 50, lat: 0, z: 0 }]);
      engine.advance(1200);
      expect(view.getView()).toEqual(last);
    } finally {
      engine.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'tracks independently in two views through heading interpolation, cancellation and heading layer removal in %s',
  async (variant) => {
    const core = await createCore(variant);
    const data = createGlobeDataState(core, 'sphere');
    const gl = {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext;
    const open = (lng: number, z: number, bearing: number, pitch: number) => {
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'sphere',
        data
      );
      const view = createViewState(
        core,
        engine.clock,
        { lng, lat: 0, z, bearing, pitch },
        { minAltitude: 100, maxAltitude: 50_000_000 },
        800,
        600,
        45
      );
      engine.attachView(view);
      return { engine, view };
    };
    const west = open(-80, 2200, 350, 42),
      east = open(70, 4900, 73, 18);
    const pixels = {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray([255, 255, 255, 255]),
    } as ImageData;
    vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
    vi.stubGlobal('ImageData', {
      [Symbol.hasInstance]: (value: unknown) => value === pixels,
    });
    try {
      const image = await west.engine.addIcon({ id: 'marker', image: pixels });
      const points = data.addSource({ id: 'traffic', type: 'points' });
      const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
      points.add([
        { id: 'west', lng: { value: 179.98, interpolation }, lat: 35, z: 0 },
        { id: 'east', lng: -30, lat: { value: -15, interpolation }, z: 0 },
      ]);
      const arrows = {
        id: 'heading',
        type: 'icons' as const,
        source: points,
        style: { image, width: 24, height: 24, rotation: 350 },
      };
      const heading = west.engine.addLayer(arrows),
        otherHeading = east.engine.addLayer({
          ...arrows,
          style: { ...arrows.style, rotation: 73 },
        });
      west.engine.setCameraTracking({
        source: points,
        id: 'west',
        headingLayer: heading,
      });
      east.engine.setCameraTracking({ source: points, id: 'east' });
      expect(() =>
        west.engine.setCameraTracking({
          source: points,
          id: 'east',
          headingLayer: otherHeading,
        })
      ).toThrow(RangeError);
      points.updateMany(
        [
          { id: 'west', lng: 180.02 },
          { id: 'east', lat: -14.96 },
        ],
        100
      );
      heading.setFeatureStyles(
        [{ id: 'west', rotation: { value: 10, interpolation } }],
        100
      );

      const checkTarget = (
        scene: typeof west,
        lng: number,
        lat: number,
        bearing: number
      ) => {
        const pixel = scene.view.camera.project({ lng, lat })!;
        expect(pixel.x).toBeCloseTo(400, 4);
        expect(pixel.y).toBeCloseTo(300, 4);
        expect(
          ((scene.view.getView().bearing - bearing + 540) % 360) - 180
        ).toBeCloseTo(0, 6);
      };
      for (const time of [100, 119, 377, 571]) {
        const t = (time - 100) / 1000;
        east.engine.advance(time);
        west.engine.advance(time);
        checkTarget(west, 179.98 + 0.04 * t, 35, 350 + 20 * t);
        checkTarget(east, -30, -15 + 0.04 * t, 73);
      }
      const stopped = west.view.getView();
      west.engine.setCameraTracking(null);
      west.engine.advance(641);
      east.engine.advance(641);
      expect(west.view.getView()).toEqual(stopped);
      checkTarget(east, -30, -15 + 0.04 * 0.541, 73);

      west.engine.setCameraTracking({
        source: points,
        id: 'west',
        headingLayer: heading,
      });
      west.engine.advance(756);
      checkTarget(west, 179.98 + 0.04 * 0.656, 35, 350 + 20 * 0.656);
      const beforeRemoval = west.view.getView();
      heading.release();
      west.engine.addLayer(arrows);
      west.engine.advance(1100);
      east.engine.advance(1100);
      expect(west.view.getView()).toEqual(beforeRemoval);
      checkTarget(east, -30, -14.96, 73);
    } finally {
      west.engine.dispose();
      east.engine.dispose();
      data.dispose();
      vi.unstubAllGlobals();
    }
  }
);
