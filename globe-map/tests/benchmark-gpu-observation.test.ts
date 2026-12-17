// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createGpuObservation } from '../src/gpu-observation.ts';

it('separates draw types and measures logical storage on different texture units across intervals', async () => {
  const context = {
    TEXTURE_2D: 1,
    TEXTURE0: 2,
    TEXTURE1: 3,
    RGBA32F: 4,
    RGBA8: 5,
    RGBA: 6,
    UNSIGNED_BYTE: 7,
    getExtension: () => null,
    createProgram: () => ({}),
    deleteProgram: () => {},
    getUniformLocation: () => null,
    bindTexture: () => {},
    activeTexture: () => {},
    texStorage2D: () => {},
    texImage2D: () => {},
    generateMipmap: () => {},
    deleteTexture: () => {},
    drawArrays: vi.fn(),
    drawArraysInstanced: vi.fn(),
    drawElements: vi.fn(),
    drawElementsInstanced: vi.fn(),
  };
  const observed = createGpuObservation(
    context as unknown as WebGL2RenderingContext
  );
  const gl = observed.context;
  const packet = {},
    image = {};
  gl.bindTexture(gl.TEXTURE_2D, packet);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 3, 2);
  const first = observed.start();
  observed.begin(15);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, image);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, {
    width: 5,
    height: 3,
  } as ImageBitmap);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0);
  gl.deleteTexture(packet);
  const program = gl.createProgram();
  gl.getUniformLocation(program, 'color');
  gl.drawArrays(1, 0, 3);
  gl.drawArraysInstanced(1, 0, 3, 1);
  gl.drawElements(1, 2, 0, 1);
  gl.drawElementsInstanced(1, 2, 0, 1, 1);
  observed.end();
  const result = await first.stop();
  expect(result).toMatchObject({
    status: 'complete',
    drawArrays: 1,
    drawElements: 1,
    drawArraysInstanced: 1,
    drawElementsInstanced: 1,
    textureBytesAtStart: 96,
    textureBytes: 72,
    peakTextureBytes: 168,
    programs: 1,
    programCreations: 1,
    uniformLookups: 1,
    samples: [{ at: 15, ms: null, status: 'unsupported' }],
  });
  expect(result.submitMs).toBeGreaterThanOrEqual(0);
  expect(context.drawArrays).toHaveBeenCalledExactlyOnceWith(1, 0, 3);
  gl.drawArrays(1, 0, 3);
  const second = observed.start();
  gl.deleteTexture(image);
  gl.deleteProgram(program);
  expect(await second.stop()).toMatchObject({
    drawArrays: 0,
    textureBytesAtStart: 72,
    peakTextureBytes: 72,
    textureBytes: 0,
    programs: 0,
    programCreations: 0,
    samples: [],
  });
  expect(await first.stop()).toEqual(result);
});

it('interrupts a pending query drain, deletes old queries and reopens the timer after restoration', async () => {
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    getParameter: () => false,
    QUERY_RESULT_AVAILABLE: 3,
    QUERY_RESULT: 4,
    createQuery: () => ({}),
    beginQuery: () => {},
    endQuery: () => {},
    getQueryParameter: (_: unknown, kind: number) =>
      kind === 3 ? ready : 500_000,
    deleteQuery: vi.fn(),
  };
  let ready = false;
  vi.stubGlobal('requestAnimationFrame', () => 42);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const observed = createGpuObservation(
      gl as unknown as WebGL2RenderingContext
    );
    const active = observed.start();
    observed.begin(1);
    observed.end();
    const pending = active.stop();
    observed.lose();
    expect(await pending).toMatchObject({
      status: 'context-lost',
      samples: [{ at: 1, status: 'cancelled', ms: null }],
    });
    expect(gl.deleteQuery).toHaveBeenCalledTimes(1);
    expect(() => observed.start()).toThrow();
    observed.restore();
    ready = true;
    const next = observed.start();
    observed.begin(2);
    observed.end();
    expect(await next.stop()).toMatchObject({
      status: 'complete',
      samples: [{ at: 2, status: 'ready', ms: 0.5 }],
    });
    observed.dispose();
    expect(gl.deleteQuery).toHaveBeenCalledTimes(2);
    expect(() => observed.start()).toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
