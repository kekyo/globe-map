// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createTerrainGPUProbe } from './terrain-gpu-probe.ts';

it('retains simultaneous logical peaks even when transient storage is deleted before a snapshot', () => {
  const gl = context(),
    probe = createTerrainGPUProbe(gl);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Mutable storage can be resized; texStorage2D would prohibit redefinition.
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    4,
    4,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, 256, gl.STATIC_DRAW);
  gl.deleteBuffer(buffer);
  expect(probe.snapshot().live.buffers.bytes).toBe(0);
  expect(probe.snapshot().peak).toEqual({
    count: 2,
    bytes: 320,
    unknownStorage: 0,
  });
  const before = probe.snapshot();
  probe.reset();
  expect(probe.snapshot().peak).toEqual({
    count: 1,
    bytes: 64,
    unknownStorage: 0,
  });
  expect(before.peak.bytes).toBe(320);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    8,
    4,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );
  expect(probe.snapshot().peak.bytes).toBe(128);
  gl.deleteTexture(texture);
  expect(probe.snapshot().peak.bytes).toBe(128);
  probe.reset();
  expect(probe.snapshot().peak).toEqual({
    count: 0,
    bytes: 0,
    unknownStorage: 0,
  });
  probe.restore();
});
const context = () => {
  const gl = {
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    TEXTURE_2D: 0x0de1,
    TEXTURE_CUBE_MAP: 0x8513,
    TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
    TEXTURE0: 0x84c0,
    ACTIVE_TEXTURE: 0x84e0,
    COLOR_WRITEMASK: 0x0c23,
    RENDERBUFFER: 0x8d41,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    RGBA16F: 0x881a,
    RGB: 0x1907,
    DEPTH_COMPONENT32F: 0x8cac,
    UNSIGNED_BYTE: 0x1401,
    FLOAT: 0x1406,
    UNSIGNED_SHORT_5_6_5: 0x8363,
    TEXTURE_BASE_LEVEL: 0x813c,
    TEXTURE_MAX_LEVEL: 0x813d,
    canvas: new EventTarget(),
    getSupportedExtensions: () => ['EXT_disjoint_timer_query_webgl2'],
    getParameter: (name: number) =>
      name === 0x0c23 ? [true, true, true, true] : 0x84c0,
    createBuffer: vi.fn(() => ({})),
    createTexture: vi.fn(() => ({})),
    createRenderbuffer: vi.fn(() => ({})),
    createFramebuffer: vi.fn(() => ({})),
    createVertexArray: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    deleteTexture: vi.fn(),
    deleteRenderbuffer: vi.fn(),
    deleteFramebuffer: vi.fn(),
    deleteVertexArray: vi.fn(),
    bindBuffer: vi.fn(),
    bindBufferBase: vi.fn(),
    bindBufferRange: vi.fn(),
    bindTexture: vi.fn(),
    bindRenderbuffer: vi.fn(),
    bindFramebuffer: vi.fn(),
    framebufferTexture2D: vi.fn(),
    bindVertexArray: vi.fn(),
    activeTexture: vi.fn(),
    colorMask: vi.fn(),
    bufferData: vi.fn(),
    bufferSubData: vi.fn(),
    texImage2D: vi.fn(),
    texStorage2D: vi.fn(),
    texSubImage2D: vi.fn(),
    texParameteri: vi.fn(),
    generateMipmap: vi.fn(),
    renderbufferStorage: vi.fn(),
    renderbufferStorageMultisample: vi.fn(),
    drawElements: vi.fn(),
    drawArrays: vi.fn(),
    drawElementsInstanced: vi.fn(),
    drawArraysInstanced: vi.fn(),
    drawRangeElements: vi.fn(),
  };
  return gl as unknown as WebGL2RenderingContext;
};
it('separates target storage from imagery, retaining attachment ownership through detach, resize, reset and loss', () => {
  const gl = context(),
    probe = createTerrainGPUProbe(gl);
  const framebuffer = gl.createFramebuffer()!,
    color = gl.createRenderbuffer()!;
  const image = gl.createTexture()!,
    resolved = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, image);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 100, 100);
  gl.bindTexture(gl.TEXTURE_2D, resolved);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    8,
    4,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );
  gl.bindRenderbuffer(gl.RENDERBUFFER, color);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, 8, 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    resolved,
    0
  );
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    resolved,
    0
  );
  expect(probe.snapshot().targets).toEqual({
    live: { count: 3, bytes: 640, unknownStorage: 0 },
    peak: { count: 3, bytes: 640, unknownStorage: 0 },
    textures: { count: 1, bytes: 128, unknownStorage: 0 },
    samples: [4],
  });
  const first = probe.snapshot();
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    null,
    0
  );
  gl.deleteFramebuffer(framebuffer);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    16,
    4,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );
  expect(probe.snapshot().targets.live).toEqual({
    count: 2,
    bytes: 768,
    unknownStorage: 0,
  });
  gl.deleteRenderbuffer(color);
  expect(probe.snapshot().targets.peak.bytes).toBe(768);
  probe.reset();
  expect(probe.snapshot().targets.peak).toEqual({
    count: 1,
    bytes: 256,
    unknownStorage: 0,
  });
  expect(first.targets.live.bytes).toBe(640);
  expect(first.targets.samples).toEqual([4]);
  gl.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(probe.snapshot().targets.live).toEqual({
    count: 0,
    bytes: 0,
    unknownStorage: 0,
  });
  expect(probe.snapshot().targets.textures.count).toBe(0);
  expect(probe.snapshot().targets.samples).toEqual([]);
  const replacement = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, replacement);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 100, 100);
  expect(probe.snapshot().targets.live.bytes).toBe(0);
  gl.deleteTexture(replacement);
  probe.restore();
});
it('tracks logical buffer reallocations, source subranges, reset and VAO element bindings without losing disposal accounting', () => {
  const gl = context(),
    probe = createTerrainGPUProbe(gl),
    a = gl.createBuffer()!,
    b = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, a);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(8), gl.STATIC_DRAW, 2, 3);
  expect(probe.snapshot().live.buffers).toMatchObject({ count: 2, bytes: 12 });
  const first = probe.snapshot();
  probe.reset();
  gl.bufferData(gl.ARRAY_BUFFER, 64, gl.DYNAMIC_DRAW);
  expect(probe.snapshot()).toMatchObject({
    allocatedBytes: 64,
    releasedBytes: 12,
    live: { buffers: { bytes: 64, count: 2 } },
  });
  expect(first.live.buffers.bytes).toBe(12);
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, a);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
  gl.bufferData(
    gl.ELEMENT_ARRAY_BUFFER,
    new Uint16Array(10),
    gl.STATIC_DRAW,
    2,
    0
  );
  gl.bindVertexArray(vao);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 8, gl.STATIC_DRAW);
  expect(probe.snapshot().live.buffers.bytes).toBe(24);
  gl.deleteBuffer(a);
  gl.deleteBuffer(a);
  gl.deleteBuffer(b);
  expect(probe.snapshot().live.buffers).toMatchObject({ count: 0, bytes: 0 });
  probe.restore();
});
it('counts image mip levels, immutable storage, independent texture units, packed formats and multisample color/depth targets', () => {
  const gl = context(),
    probe = createTerrainGPUProbe(gl),
    image = gl.createTexture()!,
    other = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, image);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, {
    width: 4,
    height: 2,
  } as ImageBitmap);
  gl.generateMipmap(gl.TEXTURE_2D);
  expect(probe.snapshot().live.textures.bytes).toBe(44);
  gl.activeTexture(gl.TEXTURE0 + 1);
  gl.bindTexture(gl.TEXTURE_2D, other);
  gl.texStorage2D(gl.TEXTURE_2D, 2, gl.RGBA16F, 4, 4);
  expect(probe.snapshot().live.textures.bytes).toBe(204);
  gl.activeTexture(gl.TEXTURE0);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGB,
    4,
    2,
    0,
    gl.RGB,
    gl.UNSIGNED_SHORT_5_6_5,
    null
  );
  expect(probe.snapshot().live.textures.bytes).toBe(188);
  const framebuffer = gl.createFramebuffer()!,
    depth = gl.createRenderbuffer()!,
    color = gl.createRenderbuffer()!;
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorageMultisample(
    gl.RENDERBUFFER,
    4,
    gl.DEPTH_COMPONENT32F,
    10,
    20
  );
  gl.bindRenderbuffer(gl.RENDERBUFFER, color);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 10, 20);
  expect(probe.snapshot().live.renderbuffers).toMatchObject({
    count: 2,
    bytes: 4000,
  });
  expect(probe.snapshot().live.framebuffers).toMatchObject({
    count: 1,
    bytes: 0,
  });
  gl.deleteTexture(image);
  gl.deleteTexture(other);
  gl.deleteRenderbuffer(depth);
  gl.deleteRenderbuffer(color);
  gl.deleteFramebuffer(framebuffer);
  for (const usage of Object.values(probe.snapshot().live))
    expect(usage).toEqual({ count: 0, bytes: 0, unknownStorage: 0 });
  probe.restore();
});
it('counts masked depth draws, preserves original calls, supports reset/remount and restores exact methods without GPU timing', () => {
  const gl = context(),
    original = gl.drawElements,
    probe = createTerrainGPUProbe(gl);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.colorMask(false, false, false, false);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, 2);
  gl.colorMask(true, false, false, false);
  gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 2);
  gl.drawRangeElements(gl.TRIANGLES, 0, 2, 3, gl.UNSIGNED_SHORT, 0);
  expect(probe.snapshot()).toMatchObject({
    drawCalls: 5,
    depthDrawCalls: 2,
    timerQuery: { supported: true, measured: false },
  });
  expect(original).toHaveBeenCalledWith(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  probe.reset();
  expect(probe.snapshot().drawCalls).toBe(0);
  const buffer = gl.createBuffer()!;
  gl.deleteBuffer(buffer);
  const next = gl.createBuffer()!;
  expect(probe.snapshot().live.buffers.count).toBe(1);
  gl.deleteBuffer(next);
  probe.restore();
  probe.restore();
  expect(gl.drawElements).toBe(original);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  expect(probe.snapshot().drawCalls).toBe(0);
});
it('reports unknown storage explicitly and releases logical owners on context loss', () => {
  const gl = context(),
    probe = createTerrainGPUProbe(gl),
    texture = gl.createTexture()!,
    buffer = gl.createBuffer()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, 0xdead, 4, 4);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, 16, gl.STATIC_DRAW);
  expect(probe.snapshot().live.textures.unknownStorage).toBe(1);
  probe.reset();
  gl.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(probe.snapshot().releasedBytes).toBe(16);
  for (const usage of Object.values(probe.snapshot().live))
    expect(usage.count).toBe(0);
  expect(probe.snapshot().peak).toEqual({
    count: 2,
    bytes: 16,
    unknownStorage: 1,
  });
  probe.reset();
  expect(probe.snapshot().peak).toEqual({
    count: 0,
    bytes: 0,
    unknownStorage: 0,
  });
  probe.restore();
});

it('counts all cube faces but does not grow immutable storage when regenerating mipmaps', () => {
  const gl = context();
  gl.getSupportedExtensions = () => [];
  const probe = createTerrainGPUProbe(gl),
    cube = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 2, gl.RGBA8, 4, 4);
  expect(probe.snapshot().live.textures.bytes).toBe(480);
  probe.reset();
  gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  expect(probe.snapshot()).toMatchObject({
    allocatedBytes: 96,
    releasedBytes: 96,
    live: { textures: { count: 1, bytes: 480, unknownStorage: 0 } },
    timerQuery: { supported: false, measured: false },
  });
  gl.deleteTexture(cube);
  expect(probe.snapshot().live.textures.bytes).toBe(0);
  probe.restore();
});
