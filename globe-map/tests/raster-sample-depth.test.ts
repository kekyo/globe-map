// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import type { DrawFrame } from '../src/draw-frame.ts';

// These existing draw entry points need no native owner when geometry is empty.
// The fixture tests capability rejection and program ownership, not GPU pixels.
const probe = (samples: number, extensionAvailable: boolean) => {
  const state = { samples, extensionAvailable };
  const shaders = new Set<object>(),
    programs = new Set<object>();
  const events: string[] = [];
  const createShader = vi.fn(() => {
    events.push('shader');
    const value = {};
    shaders.add(value);
    return value;
  });
  const createProgram = vi.fn(() => {
    events.push('program');
    const value = {};
    programs.add(value);
    return value;
  });
  const getExtension = vi.fn((name: string) => {
    expect(name).toBe('OES_shader_multisample_interpolation');
    events.push('extension');
    return state.extensionAvailable ? {} : null;
  });
  const gl = {
    SAMPLES: 0x80a9,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    getParameter: (name: number) => {
      expect(name).toBe(0x80a9);
      events.push('samples');
      return state.samples;
    },
    // Context AA alone must not decide the bound framebuffer's shader mode.
    getContextAttributes: () => ({ antialias: samples === 0 }),
    getExtension,
    createShader,
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: (value: object) => {
      expect(shaders.delete(value)).toBe(true);
    },
    createProgram,
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: (value: object) => {
      expect(programs.delete(value)).toBe(true);
    },
    getUniformLocation: () => null,
    useProgram: () => {},
    uniform2fv: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    uniform3fv: () => {},
    uniformMatrix3fv: () => {},
    enable: () => {},
    disable: () => {},
    depthFunc: () => {},
    depthMask: () => {},
    colorMask: () => {},
    bindVertexArray: () => {},
  } as unknown as WebGL2RenderingContext;
  const data = new Float32Array(41);
  const frame: DrawFrame = {
    values: (first, count) => data.subarray(first, first + count),
  };
  const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
  const dispose = (): void => {
    geometry.dispose();
    expect(shaders.size).toBe(0);
    expect(programs.size).toBe(0);
  };
  return {
    state,
    events,
    geometry,
    frame,
    getExtension,
    createShader,
    createProgram,
    dispose,
  };
};

it.each(['renderDepth', 'renderBase'] as const)(
  'rejects unsupported multisample %s before allocating surface shader resources',
  (method) => {
    const p = probe(4, false);
    try {
      expect(() => p.geometry[method](p.frame)).toThrow(
        /OES_shader_multisample_interpolation/
      );
      expect(p.createShader).not.toHaveBeenCalled();
      expect(p.createProgram).not.toHaveBeenCalled();
    } finally {
      p.dispose();
    }
  }
);

it('renders a single-sample target without the optional extension even when context AA is true', () => {
  const p = probe(0, false);
  try {
    expect(() => {
      p.geometry.renderDepth(p.frame);
      p.geometry.renderBase(p.frame);
    }).not.toThrow();
    expect(p.getExtension).not.toHaveBeenCalled();
    expect(p.createProgram).toHaveBeenCalledTimes(2);
  } finally {
    p.dispose();
  }
});

it('acquires the supported multisample capability before compiling and releases both surface programs', () => {
  const p = probe(4, true);
  try {
    p.geometry.renderDepth(p.frame);
    p.geometry.renderBase(p.frame);
    expect(p.events.slice(0, 3)).toEqual(['samples', 'extension', 'shader']);
    expect(p.createProgram).toHaveBeenCalledTimes(2);
  } finally {
    p.dispose();
  }
});

it('reuses the ordinary ground shader until a visible vector display needs matching sample interpolation', () => {
  const p = probe(4, true);
  try {
    const vectorFrame = { ...p.frame, vectorSurface: true };
    p.geometry.renderDepth(p.frame);
    p.geometry.renderBase(p.frame);
    p.geometry.renderDepth(p.frame);
    expect(p.createProgram).toHaveBeenCalledTimes(2);
    p.geometry.renderDepth(vectorFrame);
    p.geometry.renderBase(vectorFrame);
    p.geometry.renderDepth(vectorFrame);
    expect(p.createProgram).toHaveBeenCalledTimes(4);
    p.geometry.renderDepth(p.frame);
    expect(p.createProgram).toHaveBeenCalledTimes(5);
  } finally {
    p.dispose();
  }
});

it('does not transfer one context capability to another map context', () => {
  const supported = probe(4, true),
    unsupported = probe(4, false);
  try {
    supported.geometry.renderDepth(supported.frame);
    expect(() => unsupported.geometry.renderDepth(unsupported.frame)).toThrow(
      /OES_shader_multisample_interpolation/
    );
    expect(unsupported.createShader).not.toHaveBeenCalled();
    expect(unsupported.createProgram).not.toHaveBeenCalled();
  } finally {
    supported.dispose();
    unsupported.dispose();
  }
});

it('reacquires capability after losing programs on the same restored context object', () => {
  const p = probe(4, true);
  try {
    p.geometry.renderDepth(p.frame);
    p.geometry.lose();
    const shaderAttempts = p.createShader.mock.calls.length;
    const programAttempts = p.createProgram.mock.calls.length;
    p.state.extensionAvailable = false;
    expect(() => p.geometry.renderDepth(p.frame)).toThrow(
      /OES_shader_multisample_interpolation/
    );
    expect(p.createShader).toHaveBeenCalledTimes(shaderAttempts);
    expect(p.createProgram).toHaveBeenCalledTimes(programAttempts);
    // A later supported restoration must not retain the rejected generation.
    p.state.extensionAvailable = true;
    p.geometry.renderDepth(p.frame);
    expect(p.createProgram).toHaveBeenCalledTimes(programAttempts + 1);
  } finally {
    p.dispose();
  }
});
