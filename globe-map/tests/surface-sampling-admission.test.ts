// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestGlobe } from './globe-fixture.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
} from '../src/height-grid-factory.ts';
import type { CoordinateCore } from '../src/core.ts';

beforeEach(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      devicePixelRatio: 1,
      matchMedia: () => new EventTarget(),
    })
  );
  // Keep acquisition/restoration real; this fixture never executes a draw callback.
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1)
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Only DOM/GL are supplied. Native factories, map owners and rollback stay real.
const surface = (
  antialias: boolean,
  colorSamples: number[],
  depthSamples: number[]
) => {
  const state = { extension: true, lost: false, generation: 0, compile: true };
  const programs = new Set<{ generation: number }>();
  const shaders = new Set<{ generation: number }>();
  const obsoleteDeletes: number[] = [];
  const gl = {
    RENDERBUFFER: 0x8d41,
    RGBA8: 0x8058,
    DEPTH_COMPONENT32F: 0x8cac,
    SAMPLES: 0x80a9,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
    getContextAttributes: () => ({ antialias }),
    getInternalformatParameter: (
      target: number,
      format: number,
      name: number
    ) => {
      expect([target, name]).toEqual([0x8d41, 0x80a9]);
      expect([0x8058, 0x8cac]).toContain(format);
      return new Int32Array(format === 0x8058 ? colorSamples : depthSamples);
    },
    // The default framebuffer can differ from the lazily allocated scene target.
    getParameter: () => 0,
    getExtension: vi.fn((name: string) =>
      name === 'OES_shader_multisample_interpolation' && state.extension
        ? {}
        : null
    ),
    isContextLost: () => state.lost,
    createShader: vi.fn(() => {
      const value = { generation: state.generation };
      shaders.add(value);
      return value;
    }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => state.compile,
    getShaderInfoLog: () => 'Fixture refused the restored background shader.',
    deleteShader: (value: { generation: number }) => {
      if (!state.lost) shaders.delete(value);
    },
    createProgram: vi.fn(() => {
      const value = { generation: state.generation };
      programs.add(value);
      return value;
    }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: (value: { generation: number }) => {
      // Lost contexts ignore deletion; restored contexts must not receive old handles.
      if (state.lost) return;
      if (value.generation !== state.generation)
        obsoleteDeletes.push(value.generation);
      programs.delete(value);
    },
    getUniformLocation: () => null,
    createFramebuffer: vi.fn(() => ({})),
    createRenderbuffer: vi.fn(() => ({})),
    createTexture: vi.fn(() => ({})),
  };
  const canvas = Object.assign(new EventTarget(), {
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => gl,
  });
  const lose = (): void => {
    state.lost = true;
    programs.clear();
    shaders.clear();
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  };
  const restore = (): void => {
    state.lost = false;
    ++state.generation;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
  };
  return {
    canvas,
    gl,
    state,
    programs,
    shaders,
    obsoleteDeletes,
    lose,
    restore,
  };
};

const memory = (core: CoordinateCore) => ({
  atlas: core.getAtlasMemory(),
  requests: core.getRequestMemory(),
  geometry: core.getGeometryMemory(),
  composition: core.getCompositionMemory(),
  draw: core.getDrawMemory(),
  attributes: core.getAttributeMemory(),
  elevation: core.getElevationMemory(),
});
const view = { lng: 0, lat: 0, z: 2000, bearing: 0 };

it.each(['scalar', 'simd'] as const)(
  'rejects unsupported %s scene MSAA before GPU allocation and preserves the shared factory',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const before = memory(inspection.core);
    const p = surface(true, [8, 4, 2], [4, 2]);
    p.state.extension = false;
    let globe: Awaited<ReturnType<typeof createTestGlobe>> | undefined;
    try {
      await expect(
        (async () => {
          globe = await createTestGlobe(
            p.canvas as unknown as HTMLCanvasElement,
            { heightGridFactory: factory, stars: { enabled: false }, view },
            undefined
          );
          return globe;
        })()
      ).rejects.toThrow(/OES_shader_multisample_interpolation/);
      expect(p.gl.createShader).not.toHaveBeenCalled();
      expect(p.gl.createProgram).not.toHaveBeenCalled();
      expect(p.gl.createFramebuffer).not.toHaveBeenCalled();
      expect(p.gl.createRenderbuffer).not.toHaveBeenCalled();
      expect(p.gl.createTexture).not.toHaveBeenCalled();
      expect(memory(inspection.core)).toEqual(before);
      // The rejected map lease must not close or poison its external factory.
      p.state.extension = true;
      globe = await createTestGlobe(
        p.canvas as unknown as HTMLCanvasElement,
        { heightGridFactory: factory, stars: { enabled: false }, view },
        undefined
      );
      expect(globe.map.getView()).toMatchObject(view);
      globe.map.release();
      expect(memory(inspection.core)).toEqual(before);
      expect(p.programs.size).toBe(0);
      expect(p.shaders.size).toBe(0);
    } finally {
      try {
        globe?.map.release();
      } finally {
        inspection.dispose();
        factory.release();
      }
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts %s single-sample scene targets without enabling an MSAA dependency',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const before = memory(inspection.core);
    try {
      // No-AA contexts and AA contexts without a common attachment sample count
      // both select zero. Context AA alone must not cause a capability rejection.
      for (const antialias of [false, true]) {
        const p = surface(antialias, [4], antialias ? [2] : [4]);
        p.state.extension = false;
        const globe = await createTestGlobe(
          p.canvas as unknown as HTMLCanvasElement,
          {
            heightGridFactory: factory,
            antialias,
            stars: { enabled: false },
            view,
          },
          undefined
        );
        try {
          expect(globe.map.getRenderingInfo().contextLost).toBe(false);
          expect(globe.map.getView()).toMatchObject(view);
          expect(
            p.gl.getExtension.mock.calls.filter(
              ([name]) => name === 'OES_shader_multisample_interpolation'
            )
          ).toHaveLength(0);
          expect(p.gl.createFramebuffer).not.toHaveBeenCalled();
          expect(p.gl.createRenderbuffer).not.toHaveBeenCalled();
        } finally {
          globe.map.release();
        }
        expect(p.programs.size).toBe(0);
        expect(p.shaders.size).toBe(0);
        expect(memory(inspection.core)).toEqual(before);
      }
    } finally {
      inspection.dispose();
      factory.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'reports rejected %s restoration and can recover after capability returns',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const before = memory(inspection.core);
    const p = surface(true, [4], [4]);
    let globe: Awaited<ReturnType<typeof createTestGlobe>> | undefined;
    try {
      globe = await createTestGlobe(
        p.canvas as unknown as HTMLCanvasElement,
        { heightGridFactory: factory, stars: { enabled: false }, view },
        undefined
      );
      const errors: Error[] = [],
        restored: string[] = [];
      globe.map.on('error', (value) => errors.push(value));
      globe.map.on('contextrestored', () => restored.push('restored'));
      p.lose();
      const previousAllocations = p.gl.createShader.mock.calls.length;
      p.state.extension = false;
      p.restore();
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toMatch(/OES_shader_multisample_interpolation/);
      expect(restored).toEqual([]);
      expect(globe.map.getRenderingInfo().contextLost).toBe(true);
      expect(p.gl.createShader.mock.calls).toHaveLength(previousAllocations);
      expect(p.programs.size).toBe(0);
      // A subsequent browser loss/restore cycle retries with newly enabled capability.
      p.lose();
      p.state.extension = true;
      p.restore();
      expect(restored).toEqual(['restored']);
      expect(errors).toHaveLength(1);
      expect(globe.map.getRenderingInfo().contextLost).toBe(false);
      expect(globe.map.getView()).toMatchObject(view);
      expect(p.obsoleteDeletes).toEqual([]);
    } finally {
      try {
        globe?.map.release();
        expect(p.programs.size).toBe(0);
        expect(p.shaders.size).toBe(0);
        expect(memory(inspection.core)).toEqual(before);
      } finally {
        inspection.dispose();
        factory.release();
      }
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'disposes a rejected %s restoration without deleting an old-generation program',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const inspection = attachHeightGridFactory(factory, wasm, undefined);
    const before = memory(inspection.core);
    const p = surface(true, [4], [4]);
    let globe: Awaited<ReturnType<typeof createTestGlobe>> | undefined;
    try {
      globe = await createTestGlobe(
        p.canvas as unknown as HTMLCanvasElement,
        { heightGridFactory: factory, stars: { enabled: false }, view },
        undefined
      );
      const errors: Error[] = [],
        restored: string[] = [];
      globe.map.on('error', (value) => errors.push(value));
      globe.map.on('contextrestored', () => restored.push('restored'));
      p.lose();
      p.state.extension = false;
      // Also reject the existing background compile path on the predecessor.
      // This reaches its failed-restore disposal behavior without a new API/import.
      // With preflight, rejection occurs earlier and this compile is never attempted.
      p.state.compile = false;
      p.restore();
      expect(errors).toHaveLength(1);
      expect(restored).toEqual([]);
      expect(globe.map.getRenderingInfo().contextLost).toBe(true);
      globe.map.release();
      expect(p.obsoleteDeletes).toEqual([]);
      expect(p.programs.size).toBe(0);
      expect(p.shaders.size).toBe(0);
      expect(memory(inspection.core)).toEqual(before);
    } finally {
      try {
        globe?.map.release();
      } finally {
        inspection.dispose();
        factory.release();
      }
    }
  }
);
