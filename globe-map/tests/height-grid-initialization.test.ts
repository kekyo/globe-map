// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestGlobe } from './globe-fixture.ts';
import {
  createHeightGridFactory,
  attachHeightGridFactory,
} from '../src/height-grid-factory.ts';
import { createMeter } from '../src/measurement.ts';

beforeEach(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      devicePixelRatio: 1,
      matchMedia: () => new EventTarget(),
    })
  );
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', function () {
    return { observe: () => {}, disconnect: () => {} };
  });
  vi.stubGlobal('getComputedStyle', () => ({
    width: '800px',
    height: '600px',
    boxSizing: 'content-box',
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  }));
});
afterEach(() => vi.unstubAllGlobals());

// Real native map owners, with only the non-rendering GL/DOM boundary supplied.
const surface = () =>
  Object.assign(new EventTarget(), {
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => ({
      RENDERBUFFER: 0x8d41,
      RGBA8: 0x8058,
      DEPTH_COMPONENT32F: 0x8cac,
      SAMPLES: 0x80a9,
      getContextAttributes: () => ({ antialias: false }),
      getInternalformatParameter: () => new Int32Array([4, 2]),
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      deleteShader: () => {},
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteProgram: () => {},
      getUniformLocation: () => null,
      getExtension: () => null,
      isContextLost: () => false,
    }),
  });

it.each(['scalar', 'simd'] as const)(
  'preserves the %s external height heap after invalid view input',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const core = inspection.core;
    const before = {
      atlas: core.getAtlasMemory(),
      requests: core.getRequestMemory(),
      geometry: core.getGeometryMemory(),
      composition: core.getCompositionMemory(),
      draw: core.getDrawMemory(),
      attributes: core.getAttributeMemory(),
    };
    try {
      await expect(
        createTestGlobe(
          surface() as unknown as HTMLCanvasElement,
          {
            heightGridFactory: factory,
            stars: { enabled: false },
            view: { lng: NaN, lat: 0, z: 2000, bearing: 0 },
          },
          undefined
        )
      ).rejects.toThrow(RangeError);
      expect({
        atlas: core.getAtlasMemory(),
        requests: core.getRequestMemory(),
        geometry: core.getGeometryMemory(),
        composition: core.getCompositionMemory(),
        draw: core.getDrawMemory(),
        attributes: core.getAttributeMemory(),
      }).toEqual(before);
    } finally {
      inspection.dispose();
      factory.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases earlier %s map owners when lighting admission fails on a shared height heap',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const core = inspection.core;
    const meter = createMeter(() => 0),
      call = meter.call;
    // This is the native allocation refusal, before any draw frame is created.
    meter.call = <T>(name: string, operation: () => T): T =>
      name === 'gm_draw_frame_create' ? (0 as T) : call(name, operation);
    const before = {
      atlas: core.getAtlasMemory(),
      requests: core.getRequestMemory(),
      geometry: core.getGeometryMemory(),
      composition: core.getCompositionMemory(),
      draw: core.getDrawMemory(),
      attributes: core.getAttributeMemory(),
    };
    try {
      await expect(
        createTestGlobe(
          surface() as unknown as HTMLCanvasElement,
          {
            heightGridFactory: factory,
            stars: { enabled: false },
            view: { lng: 0, lat: 0, z: 2000, bearing: 0 },
          },
          { meter, beforeFrame: () => {}, afterFrame: () => {} }
        )
      ).rejects.toThrow('Draw frame allocation failed');
      expect({
        atlas: core.getAtlasMemory(),
        requests: core.getRequestMemory(),
        geometry: core.getGeometryMemory(),
        composition: core.getCompositionMemory(),
        draw: core.getDrawMemory(),
        attributes: core.getAttributeMemory(),
      }).toEqual(before);
    } finally {
      inspection.dispose();
      factory.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rolls back %s observer registration and retries on the same external factory',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const core = inspection.core;
    const originalJob = factory.createTxt(1, 1, 2);
    originalJob.write(new Uint8Array([52, 50]));
    expect(originalJob.step(4, 1)).toBe(true);
    const original = originalJob.take();
    originalJob.release();
    let observed = 0,
      disconnected = 0,
      refuse = true;
    const rejected = new Error(
      'Resize observer registration refused after acceptance.'
    );
    vi.stubGlobal('ResizeObserver', function () {
      let registered = false;
      return {
        observe: () => {
          registered = true;
          observed++;
          if (refuse) throw rejected;
        },
        disconnect: () => {
          disconnected++;
          if (registered) observed--;
          registered = false;
        },
      };
    });
    const before = {
      atlas: core.getAtlasMemory(),
      requests: core.getRequestMemory(),
      geometry: core.getGeometryMemory(),
      composition: core.getCompositionMemory(),
      draw: core.getDrawMemory(),
      attributes: core.getAttributeMemory(),
      elevation: core.getElevationMemory(),
    };
    let retry: Awaited<ReturnType<typeof createTestGlobe>> | undefined;
    try {
      await expect(
        createTestGlobe(
          surface() as unknown as HTMLCanvasElement,
          {
            heightGridFactory: factory,
            stars: { enabled: false },
            view: { lng: 0, lat: 0, z: 2000, bearing: 0 },
          },
          undefined
        )
      ).rejects.toBe(rejected);
      const failed = {
        atlas: core.getAtlasMemory(),
        requests: core.getRequestMemory(),
        geometry: core.getGeometryMemory(),
        composition: core.getCompositionMemory(),
        draw: core.getDrawMemory(),
        attributes: core.getAttributeMemory(),
        elevation: core.getElevationMemory(),
      };
      const afterFailure = { observed, disconnected };
      expect(original.read().values[0]).toBe(42);
      refuse = false;
      retry = await createTestGlobe(
        surface() as unknown as HTMLCanvasElement,
        {
          heightGridFactory: factory,
          stars: { enabled: false },
          view: { lng: 0, lat: 0, z: 2000, bearing: 0 },
        },
        undefined
      );
      expect(retry.map.getView()).toMatchObject({ lng: 0, lat: 0, z: 2000 });
      retry.map.release();
      const afterRetry = {
        atlas: core.getAtlasMemory(),
        requests: core.getRequestMemory(),
        geometry: core.getGeometryMemory(),
        composition: core.getCompositionMemory(),
        draw: core.getDrawMemory(),
        attributes: core.getAttributeMemory(),
        elevation: core.getElevationMemory(),
      };
      expect({ failed, afterRetry, afterFailure, observed }).toEqual({
        failed: before,
        afterRetry: before,
        afterFailure: { observed: 0, disconnected: 1 },
        observed: 0,
      });
      expect(original.read().values[0]).toBe(42);
    } finally {
      retry?.map.release();
      original.release();
      originalJob.release();
      inspection.dispose();
      factory.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);
