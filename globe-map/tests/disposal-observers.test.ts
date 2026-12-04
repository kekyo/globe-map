// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoreFacade, createCore } from '../src/core.ts';
import { createIconAppearance } from '../src/icon-appearance.ts';
import { createIconImages } from '../src/icon-images.ts';
import { createLayerAppearance } from '../src/layer-appearance.ts';
import { createPointSourceState } from '../src/point-source.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { createCamera } from '../src/camera.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { defaultQuality } from '../src/quality.ts';
import type { PointSource, RasterSource } from '../src/types.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
const tiles = {
  id: 'tiles',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/tiles/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};

beforeEach(() => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(['scalar', 'simd'] as const)(
  '%s terminal observer cleanup',
  (variant) => {
    it('releases an icon appearance before its terminal observer throws or reenters', async () => {
      const raw = await createCore(variant);
      const released = new Set<number>();
      const core = {
        ...raw,
        api: {
          ...raw.api,
          gm_values_destroy: (pointer: number) => {
            released.add(pointer);
            raw.api.gm_values_destroy(pointer);
          },
        },
      };
      const clock = core.api.gm_clock_create();
      const images = createIconImages(gl, () => {}, undefined, core);
      const image = await images.add({
        id: 'image',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray(4).fill(255),
        } as ImageData,
      });
      const owner = createIconAppearance(
        core,
        clock,
        {
          id: 'icons',
          type: 'icons',
          source: {} as PointSource,
          style: { image, width: 8, height: 8 },
        },
        images
      );
      const pointer = owner.nativeOwner(),
        failure = new Error('icon terminal observer');
      let calls = 0;
      owner.state.observer.subscribe(() => {
        calls++;
        owner.dispose();
        image.release();
        expect(released.has(pointer)).toBe(true);
        throw failure;
      });
      try {
        expect(() => owner.dispose()).toThrow(failure);
        expect(released.has(pointer)).toBe(true);
        expect(owner.state.observer.getSnapshot().disposed).toBe(true);
        expect(() => owner.dispose()).not.toThrow();
        expect(calls).toBe(1);
        expect(() => owner.nativeOwner()).toThrow(/disposed/);
      } finally {
        if (!released.has(pointer)) raw.api.gm_values_destroy(pointer);
        images.dispose();
        core.api.gm_clock_destroy(clock);
      }
    });

    it('finishes raster appearance disposal once even when its terminal observer throws', async () => {
      const core = await createCore(variant),
        clock = core.api.gm_clock_create();
      const owner = createLayerAppearance(core, clock, {
        id: 'surface',
        type: 'raster',
        source: {} as RasterSource,
      });
      const failure = new Error('raster terminal observer');
      let calls = 0;
      owner.state.observer.subscribe(() => {
        calls++;
        throw failure;
      });
      try {
        expect(() => owner.dispose()).toThrow(failure);
        expect(owner.state.observer.getSnapshot().disposed).toBe(true);
        expect(() => owner.dispose()).not.toThrow();
        expect(calls).toBe(1);
      } finally {
        core.api.gm_clock_destroy(clock);
      }
    });

    it.each(['connection', 'point'] as const)(
      'disconnects every connection and releases points after the first %s failure',
      async (firstFailure) => {
        const raw = await createCore(variant),
          destroyed = vi.fn((pointer: number) =>
            raw.api.gm_state_destroy(pointer)
          );
        const core = {
          ...raw,
          api: { ...raw.api, gm_state_destroy: destroyed },
        };
        const owner = createPointSourceState(
          { id: 'points', type: 'points' },
          core,
          () => {},
          () => {}
        );
        const source = owner.source,
          disconnected: number[] = [];
        source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
        source.connect(() => () => {
          disconnected.push(1);
          owner.dispose();
          throw undefined;
        });
        source.connect(() => () => {
          disconnected.push(2);
          throw new Error('second cleanup');
        });
        source.connect(() => () => {
          disconnected.push(3);
        });
        const pointFailure = new Error('point terminal observer');
        let pointCalls = 0,
          stateCalls = 0,
          caught = false,
          thrown: unknown,
          closing = false;
        source.observePoint(1, ['current']).subscribe(() => {
          if (closing) {
            pointCalls++;
            if (firstFailure === 'point') throw pointFailure;
          }
        });
        source.observeState().subscribe(() => {
          stateCalls++;
          throw new Error('source terminal observer');
        });
        closing = true;
        try {
          try {
            owner.dispose();
          } catch (error) {
            caught = true;
            thrown = error;
          }
          expect(caught).toBe(true);
          expect(thrown).toBe(
            firstFailure === 'point' ? pointFailure : undefined
          );
          expect(disconnected).toEqual([1, 2, 3]);
          expect(destroyed).toHaveBeenCalledTimes(1);
          expect(source.getState()).toMatchObject({
            dataCount: 0,
            disposed: true,
          });
          expect(pointCalls).toBe(1);
          expect(stateCalls).toBe(1);
          expect(() => source.getPointCount()).toThrow(/disposed/);
          expect(() => owner.dispose()).not.toThrow();
          expect(disconnected).toEqual([1, 2, 3]);
        } finally {
          owner.dispose();
        }
      }
    );

    it.each(['connection', 'point'] as const)(
      'releases removed point source borrowers before a %s callback disposes its map',
      async (trigger) => {
        const raw = await createCore(variant),
          states: number[] = [],
          contexts: number[] = [],
          releasedContexts = new Set<number>();
        let clockReleased = false;
        const core = Object.assign(createCoreFacade(raw, undefined), {
          api: {
            ...raw.api,
            gm_state_destroy: (pointer: number) => {
              states.push(pointer);
              raw.api.gm_state_destroy(pointer);
            },
            gm_height_context_destroy: (pointer: number) => {
              contexts.push(pointer);
              expect(states).toHaveLength(1);
              raw.api.gm_height_context_destroy(pointer);
              releasedContexts.add(pointer);
            },
            gm_clock_destroy: (pointer: number) => {
              expect(states).toHaveLength(1);
              raw.api.gm_clock_destroy(pointer);
              clockReleased = true;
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
        const source = engine.addSource({ id: 'points', type: 'points' });
        source.add([{ id: 1, lng: 0, lat: 0, z: 0 }]);
        const projection = engine.getPointView(source).createLiveProjection();
        const prepared = projection.prepare([], { interpolation: {} });
        let closing = false,
          callbacks = 0;
        if (trigger === 'connection')
          source.connect(() => () => {
            callbacks++;
            expect(source.getState()).toMatchObject({
              disposed: true,
              dataCount: 0,
            });
            engine.dispose();
            projection.release();
            prepared.release();
          });
        else
          source.observePoint(1, ['current']).subscribe(() => {
            if (closing) {
              callbacks++;
              expect(source.getState()).toMatchObject({
                disposed: true,
                dataCount: 0,
              });
              engine.dispose();
            }
          });
        closing = true;
        try {
          expect(() => source.release()).not.toThrow();
          expect(callbacks).toBe(1);
          expect(states).toHaveLength(1);
          expect(contexts).toHaveLength(1);
          expect(clockReleased).toBe(true);
          expect(source.getState().disposed).toBe(true);
          expect(() => prepared.apply('remove')).toThrow(/disposed/);
          expect(() => projection.release()).not.toThrow();
          expect(() => prepared.release()).not.toThrow();
          source.release();
          engine.dispose();
          expect(states).toHaveLength(1);
          expect(contexts).toHaveLength(1);
        } finally {
          try {
            engine.dispose();
          } catch {
            /* Preserve a failed ordering assertion for the test. */
          }
          // Failed ordering assertions leave the parent allocations alive in RED.
          for (const pointer of contexts)
            if (!releasedContexts.has(pointer))
              raw.api.gm_height_context_destroy(pointer);
          if (!clockReleased) raw.api.gm_clock_destroy(engine.clock);
        }
      }
    );
  }
);

it('releases the final raster texture cache when removing its display notifies a throwing source observer', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
  const texture = {},
    deleted = vi.fn();
  const graphics = {
    ...gl,
    getExtension: () => null,
    createTexture: () => texture,
    deleteTexture: deleted,
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    generateMipmap: () => {},
  } as unknown as WebGL2RenderingContext;
  const owner = createRasterSourceState(
    tiles,
    core,
    graphics,
    () => {},
    () => {},
    () => {}
  );
  const display = owner.registerDisplay(
    'surface',
    () => true,
    () => ({ mode: 'terrain' })
  );
  const failure = new Error('raster source observer');
  try {
    owner.select(camera, 1, defaultQuality);
    expect(owner.source.getState().loading).toBe(true);
    const textures = display.packetSource().textures;
    textures.bind(
      1,
      () => ({ width: 1, height: 1 }) as ImageBitmap,
      defaultQuality
    );
    owner.source.observeState().subscribe(() => {
      throw failure;
    });
    expect(() => display.dispose()).toThrow(failure);
    expect(deleted).toHaveBeenCalledExactlyOnceWith(texture);
    expect(() => textures.prepare([])).toThrow(/disposed/);
    expect(() => display.dispose()).not.toThrow();
  } finally {
    try {
      owner.dispose();
    } catch {
      /* The source observer intentionally throws at its terminal notification. */
    }
    camera.dispose();
  }
});
