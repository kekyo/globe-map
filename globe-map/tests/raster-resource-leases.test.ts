// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createRasterTextures } from '../src/raster-textures.ts';
import { defaultQuality } from '../src/quality.ts';
import { createMeter } from '../src/measurement.ts';
import { RASTER_PLANES } from '../src/layout.ts';

it.each([
  ['scalar', false],
  ['scalar', true],
  ['simd', false],
  ['simd', true],
] as const)(
  'uploads only %s drawing attributes and accounts for bytes across heap growth=%s',
  async (variant, grow) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const transferred = vi.spyOn(meter, 'upload');
    const core = await createCore(variant, meter);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const uploads: {
      target: number;
      bytes: number;
      offset: number;
      values: number[];
    }[] = [];
    const attributes = new Map<number, number>();
    const gl = {
      ARRAY_BUFFER: 1,
      ELEMENT_ARRAY_BUFFER: 2,
      createBuffer: () => ({}),
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      bindBuffer: () => {},
      bufferData: (target: number, data: Float32Array | Uint32Array) => {
        expect(data.buffer).toBe(core.memory.buffer);
        uploads.push({
          target,
          bytes: data.byteLength,
          offset: data.byteOffset,
          values: [...data],
        });
        if (grow && uploads.length === 1) {
          const allocation = core.allocate(
            core.memory.buffer.byteLength + 1024
          );
          core.api.free(allocation);
        }
      },
      enableVertexAttribArray: () => {},
      vertexAttribPointer: (
        attribute: number,
        _size: number,
        _type: number,
        _normalized: boolean,
        _stride: number,
        offset: number
      ) => attributes.set(attribute, offset),
      deleteVertexArray: () => {},
      deleteBuffer: () => {},
    } as unknown as WebGL2RenderingContext;
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const patch = geometry.patches()[0];
      const vertices = patch.mesh.vertices.slice();
      const count = vertices.length / RASTER_PLANES;
      const expectedOffset = patch.mesh.vertices.byteOffset + 3 * count * 4;
      const buffers = patch.buffers();
      expect(uploads).toHaveLength(2);
      expect(uploads[0]).toMatchObject({
        target: 1,
        bytes: count * 44,
        offset: expectedOffset,
      });
      expect(uploads[0].values).toEqual([...vertices.subarray(3 * count)]);
      expect(uploads[1].values).toEqual([...patch.mesh.indices]);
      expect([...attributes.keys()]).toEqual([
        3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      for (const [attribute, offset] of attributes)
        expect(uploads[0].values.slice(offset / 4, offset / 4 + count)).toEqual(
          [...vertices.subarray(attribute * count, (attribute + 1) * count)]
        );
      expect(transferred.mock.calls).toEqual([
        ['full', count * 44],
        ['full', patch.mesh.indices.byteLength],
      ]);
      expect(patch.buffers()).toBe(buffers);
      expect(uploads).toHaveLength(2);
    } finally {
      geometry.dispose();
      camera.dispose();
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s patch resources until the last independent user releases them',
  async (variant) => {
    const core = await createCore(variant);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const deletedBuffers: WebGLBuffer[] = [],
      deletedArrays: WebGLVertexArrayObject[] = [];
    const gl = {
      createBuffer: () => ({}),
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      bindBuffer: () => {},
      bufferData: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      deleteBuffer: (buffer: WebGLBuffer) => deletedBuffers.push(buffer),
      deleteVertexArray: (vao: WebGLVertexArrayObject) =>
        deletedArrays.push(vao),
    } as unknown as WebGL2RenderingContext;
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    let first: (() => void) | undefined, second: (() => void) | undefined;
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const patch = geometry.patches()[0],
        buffers = patch.buffers();
      first = patch.retain();
      second = patch.retain();
      geometry.dispose();
      patch.dispose();
      expect(deletedBuffers).toEqual([]);
      expect(deletedArrays).toEqual([]);
      expect(core.getGeometryMemory().owners).toBe(0);
      expect(core.getMeshMemory().meshes).toBe(1);
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      try {
        expect(patch.mesh.vertices.buffer).toBe(core.memory.buffer);
        expect(patch.buffers()).toBe(buffers);
      } finally {
        core.api.free(allocation);
      }
      first();
      first();
      expect(deletedBuffers).toEqual([]);
      second();
      second();
      expect(deletedBuffers).toEqual([buffers.vertices, buffers.indices]);
      expect(deletedArrays).toEqual([buffers.vao]);
      expect(() => patch.buffers()).toThrow(/disposed/);
      expect(() => patch.retain()).toThrow(/disposed/);
    } finally {
      first?.();
      second?.();
      geometry.dispose();
      camera.dispose();
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it.each(['allocation', 'upload'] as const)(
  'retries patch GPU preparation after partial %s failure without leaking resources',
  async (failure) => {
    const core = await createCore('scalar');
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const deletedBuffers = vi.fn(),
      deletedArrays = vi.fn();
    let reject = true,
      buffers = 0;
    const gl = {
      createBuffer: () => {
        ++buffers;
        return reject && failure === 'allocation' && buffers === 2 ? null : {};
      },
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      bindBuffer: () => {},
      bufferData: () => {
        if (reject && failure === 'upload') throw new Error('upload refused');
      },
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      deleteBuffer: deletedBuffers,
      deleteVertexArray: deletedArrays,
    } as unknown as WebGL2RenderingContext;
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      const patch = geometry.patches()[0];
      expect(() => patch.buffers()).toThrow();
      expect(deletedBuffers).toHaveBeenCalledTimes(
        failure === 'allocation' ? 1 : 2
      );
      reject = false;
      const next = patch.buffers();
      expect(next.vertices).toBeTruthy();
      expect(next.indices).toBeTruthy();
      expect(next.vao).toBeTruthy();
      expect(patch.buffers()).toBe(next);
    } finally {
      geometry.dispose();
      camera.dispose();
    }
    expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
  }
);

it('retains a shared texture across source usage changes and resolves a bitmap only for upload', () => {
  const deleted = vi.fn(),
    upload = vi.fn(),
    bound = vi.fn();
  const gl = {
    getExtension: () => null,
    createTexture: () => ({}),
    deleteTexture: deleted,
    activeTexture: () => {},
    bindTexture: bound,
    texImage2D: upload,
    texParameteri: () => {},
    generateMipmap: () => {},
  } as unknown as WebGL2RenderingContext;
  const textures = createRasterTextures(gl, undefined);
  const image = { width: 256, height: 256 } as ImageBitmap;
  const resolve = vi.fn(() => image);
  const first = textures.retain(7),
    second = textures.retain(7);
  textures.bind(7, resolve, defaultQuality);
  const texture = bound.mock.calls[0][1];
  expect(resolve).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0][5]).toBe(image);
  textures.prepare([]);
  first();
  first();
  expect(deleted).not.toHaveBeenCalled();
  textures.bind(
    7,
    () => {
      throw new Error('bitmap already released');
    },
    defaultQuality
  );
  expect(bound.mock.calls.at(-1)![1]).toBe(texture);
  second();
  second();
  expect(deleted).toHaveBeenCalledExactlyOnceWith(texture);
  textures.dispose();
  expect(deleted).toHaveBeenCalledOnce();
});

it('makes old texture releases harmless after explicit invalidation and same-ID replacement', () => {
  const deleted = vi.fn();
  const gl = {
    getExtension: () => null,
    createTexture: () => ({}),
    deleteTexture: deleted,
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    generateMipmap: () => {},
  } as unknown as WebGL2RenderingContext;
  const image = { width: 1, height: 1 } as ImageBitmap;
  const old = createRasterTextures(gl, undefined),
    releaseOld = old.retain(1);
  old.bind(1, () => image, defaultQuality);
  old.dispose();
  const next = createRasterTextures(gl, undefined),
    releaseNext = next.retain(1);
  next.bind(1, () => image, defaultQuality);
  next.prepare([]);
  releaseOld();
  releaseOld();
  expect(deleted).toHaveBeenCalledOnce();
  releaseNext();
  expect(deleted).toHaveBeenCalledTimes(2);
  next.dispose();
  expect(deleted).toHaveBeenCalledTimes(2);
});

it('preserves a texture lease while a failed upload is cleaned up and retried', () => {
  const deleted = vi.fn();
  let reject = true;
  const gl = {
    getExtension: () => null,
    createTexture: () => ({}),
    deleteTexture: deleted,
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {
      if (reject) throw new Error('upload refused');
    },
    texParameteri: () => {},
    generateMipmap: () => {},
  } as unknown as WebGL2RenderingContext;
  const textures = createRasterTextures(gl, undefined),
    release = textures.retain(1);
  const image = { width: 1, height: 1 } as ImageBitmap;
  try {
    expect(() => textures.bind(1, () => image, defaultQuality)).toThrow(
      'upload refused'
    );
    expect(deleted).toHaveBeenCalledOnce();
    textures.prepare([]);
    reject = false;
    textures.bind(1, () => image, defaultQuality);
    textures.prepare([]);
    expect(deleted).toHaveBeenCalledOnce();
    release();
    expect(deleted).toHaveBeenCalledTimes(2);
  } finally {
    release();
    textures.dispose();
  }
});
