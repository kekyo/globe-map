// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createRasterDisplay } from '../src/raster-display.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { createDrawFrame } from '../src/draw-frame.ts';
import { defaultQuality } from '../src/quality.ts';
import type { createSceneTarget } from '../src/scene-target.ts';

afterEach(() => vi.unstubAllGlobals());

it.each(['Map', 'Array.from'] as const)(
  'releases resident packets without allocating a cleanup %s',
  async (allocation) => {
    const core = await createCore('scalar');
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      deleteTexture: () => {},
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      display.prepare(camera, geometry);
      expect(core.getPacketMemory().activeRows).toBeGreaterThan(0);
      const originalMap = globalThis.Map;
      const originalFrom = Array.from;
      let failure: unknown;
      try {
        if (allocation === 'Map')
          globalThis.Map = new Proxy(originalMap, {
            construct: () => {
              throw new Error('cleanup Map refused');
            },
          });
        else
          Array.from = () => {
            throw new Error('cleanup array refused');
          };
        display.lose();
      } catch (error) {
        failure = error;
      } finally {
        globalThis.Map = originalMap;
        Array.from = originalFrom;
      }
      expect(failure).toBeUndefined();
      expect(core.getPacketMemory().activeRows).toBe(0);
      expect(core.getPacketMemory().uvBytes).toBe(0);
      geometry.dispose();
      expect(core.getMeshMemory().meshes).toBe(0);
    } finally {
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getPacketMemory())).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'draws from %s resident packets and preserves unchanged UV resources without JS tile decoding',
  async (variant) => {
    const raw = await createCore(variant);
    const tiles = vi.fn(raw.api.gm_images_tiles),
      location = vi.fn(raw.api.gm_tile_location),
      uv = vi.fn(raw.api.gm_mesh_uv);
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_tiles: tiles,
        gm_tile_location: location,
        gm_mesh_uv: uv,
      },
    };
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      deleteBuffer: () => {},
      deleteVertexArray: () => {},
      deleteTexture: () => {},
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    try {
      core.setPacketObservation(true);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      const binding = registration.packetSource();
      expect(registration.packetSource()).toBe(binding);
      display.prepare(camera, geometry);
      const first = core.getPacketStatistics();
      expect(first.uvBuilds).toBeGreaterThan(0);
      expect(first.commits).toBe(1);
      expect(core.getPacketMemory().activeRows).toBeGreaterThan(0);
      display.prepare(camera, geometry);
      const second = core.getPacketStatistics();
      expect(second.uvBuilds).toBe(first.uvBuilds);
      expect(second.intersectionTests).toBe(first.intersectionTests);
      expect(second.unchangedPrepares).toBe(first.unchangedPrepares + 1);
      expect(tiles).not.toHaveBeenCalled();
      expect(location).not.toHaveBeenCalled();
      expect(uv).not.toHaveBeenCalled();
      source.lose();
      expect(binding.current()).toBe(false);
      expect(registration.packetSource()).not.toBe(binding);
      display.prepare(camera, geometry);
      expect(core.getPacketStatistics().commits).toBe(2);
      source.dispose();
      expect(binding.current()).toBe(false);
      expect(() => registration.packetSource()).toThrow(/disposed/);
    } finally {
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getPacketMemory())).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(Object.values(core.getMeshMemory())).toEqual([0, 0]);
    expect(Object.values(core.getGeometryMemory())).toEqual([0, 0, 0, 0]);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each([
  ['scalar', 'texture'],
  ['simd', 'texture'],
  ['scalar', 'configuration'],
  ['simd', 'configuration'],
  ['scalar', 'unregister'],
  ['simd', 'unregister'],
  ['scalar', 'lose'],
  ['simd', 'lose'],
] as const)(
  'recovers %s packet acceptance after %s interrupts texture retention',
  async (variant, scenario) => {
    const core = await createCore(variant);
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      deleteTexture: () => {},
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    try {
      core.setPacketObservation(true);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      const binding = registration.packetSource(),
        retain = binding.textures.retain;
      let retained = 0;
      const spy = vi
        .spyOn(binding.textures, 'retain')
        .mockImplementation((id) => {
          ++retained;
          if (retained === 2) {
            if (scenario === 'texture')
              throw new Error('texture lease refused');
            if (scenario === 'configuration')
              source.source.setConfiguration({
                ...source.source.getConfiguration(),
                urlTemplate: '/replacement/{z}/{x}/{y}',
              });
            else if (scenario === 'unregister') registration.dispose();
            else display.lose();
          }
          return retain(id);
        });
      if (scenario === 'texture')
        expect(() => display.prepare(camera, geometry)).toThrow(
          'texture lease refused'
        );
      else display.prepare(camera, geometry);
      expect(retained).toBe(2);
      expect(core.getPacketStatistics().commits).toBe(0);
      expect(core.getPacketMemory().activeRows).toBe(0);
      const before = core.getPacketStatistics();
      spy.mockRestore();
      if (scenario === 'unregister') {
        expect(binding.current()).toBe(false);
        expect(() => registration.packetSource()).toThrow(/disposed/);
      } else {
        if (scenario === 'configuration') {
          expect(binding.current()).toBe(false);
          expect(registration.packetSource()).not.toBe(binding);
          source.select(camera, 1, defaultQuality);
          await new Promise((resolve) => setImmediate(resolve));
          source.prepare(camera);
        }
        display.prepare(camera, geometry);
        expect(core.getPacketStatistics().commits).toBe(1);
        expect(core.getPacketMemory().activeRows).toBeGreaterThan(0);
        if (scenario === 'texture') {
          expect(core.getPacketStatistics().uvBuilds).toBe(before.uvBuilds);
          expect(core.getPacketStatistics().candidateReuses).toBe(1);
        }
      }
    } finally {
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getPacketMemory())).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(Object.values(core.getMeshMemory())).toEqual([0, 0]);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each(['array', 'buffer', 'upload', 'growth', 'frame'] as const)(
  'retries packet GPU %s and keeps unchanged draws free of resource reconstruction',
  async (scenario) => {
    const native = await createCore('scalar');
    const core = { ...native, api: { ...native.api } };
    let reject = true,
      arrayAttempts = 0,
      bufferAttempts = 0,
      uploadAttempts = 0;
    const arrays: WebGLVertexArrayObject[] = [],
      buffers: WebGLBuffer[] = [],
      textures: WebGLTexture[] = [],
      deletedArrays: WebGLVertexArrayObject[] = [],
      deletedBuffers: WebGLBuffer[] = [],
      deletedTextures: WebGLTexture[] = [];
    const draw = vi.fn(),
      textureUpload = vi.fn();
    const gl = {
      SAMPLES: 0x80a9,
      getParameter: (name: number) => (name === 0x80a9 ? 0 : 4096),
      getExtension: () => null,
      createVertexArray: () => {
        ++arrayAttempts;
        if (reject && scenario === 'array' && arrayAttempts === 2) return null;
        const value = {};
        arrays.push(value);
        return value;
      },
      createBuffer: () => {
        ++bufferAttempts;
        if (reject && scenario === 'buffer' && bufferAttempts === 3)
          return null;
        const value = {};
        buffers.push(value);
        return value;
      },
      createTexture: () => {
        const value = {};
        textures.push(value);
        return value;
      },
      deleteVertexArray: (value: WebGLVertexArrayObject) =>
        deletedArrays.push(value),
      deleteBuffer: (value: WebGLBuffer) => deletedBuffers.push(value),
      deleteTexture: (value: WebGLTexture) => deletedTextures.push(value),
      bindVertexArray: () => {},
      bindBuffer: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      bufferData: (_target: number, data: ArrayBufferView) => {
        expect(data.buffer).toBe(core.memory.buffer);
        ++uploadAttempts;
        if (reject && scenario === 'upload' && uploadAttempts === 3)
          throw new Error('UV upload refused');
        if (reject && scenario === 'growth' && uploadAttempts === 1) {
          const allocation = core.allocate(
            core.memory.buffer.byteLength + 1024
          );
          core.api.free(allocation);
        }
      },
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
      getUniformLocation: (_program: WebGLProgram, name: string) => name,
      useProgram: () => {},
      uniform3fv: (name: string, values: Float32Array) => {
        expect(values.buffer).toBe(core.memory.buffer);
        expect([...values].every(Number.isFinite)).toBe(true);
        if (name !== 'imageProjection' && name !== 'uvTransform') return;
        if (name === 'imageProjection') expect([...values]).toEqual([0, 0, 0]);
        else {
          expect(values[0]).toBeGreaterThan(0);
          expect(values[0]).toBeLessThanOrEqual(1);
          for (const offset of [values[1], values[2]]) {
            expect(offset).toBeGreaterThanOrEqual(0);
            expect(offset + values[0]).toBeLessThanOrEqual(1);
          }
        }
      },
      uniform3f: () => {},
      uniform1f: () => {},
      uniform1i: () => {},
      uniform2f: () => {},
      uniform2fv: (_name: string, values: Float32Array) => {
        expect(values.buffer).toBe(core.memory.buffer);
        expect([...values].every(Number.isFinite)).toBe(true);
      },
      uniform2i: () => {},
      uniform4f: () => {},
      uniform4i: () => {},
      uniformMatrix3fv: (
        _name: string,
        _transpose: boolean,
        values: Float32Array
      ) => {
        expect(values.buffer).toBe(core.memory.buffer);
        expect(values.length).toBe(9);
      },
      enable: () => {},
      disable: () => {},
      depthFunc: () => {},
      depthMask: () => {},
      blendFuncSeparate: () => {},
      activeTexture: () => {},
      bindTexture: () => {},
      texImage2D: textureUpload,
      texParameteri: () => {},
      generateMipmap: () => {},
      drawElements: draw,
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    const drawFrame = createDrawFrame(core);
    const local = vi.fn(core.api.gm_camera_local);
    core.api.gm_camera_local = local;
    const framePrepare = core.api.gm_draw_frame_prepare;
    core.api.gm_draw_frame_prepare = (...args) =>
      reject && scenario === 'frame' ? -1 : framePrepare(...args);
    const render = () => {
      const frame = drawFrame.prepare(camera, { mode: 'none' });
      display.render(
        frame,
        defaultQuality,
        1,
        geometry,
        {} as ReturnType<typeof createSceneTarget>
      );
    };
    try {
      core.setPacketObservation(true);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      display.prepare(camera, geometry);
      if (scenario === 'growth') render();
      else {
        expect(render).toThrow();
        expect(draw).not.toHaveBeenCalled();
        if (scenario === 'frame') {
          expect(arrays.length).toBe(0);
          expect(buffers.length).toBe(0);
        }
        reject = false;
        render();
      }
      const count = core.getPacketMemory().activeRows;
      expect(draw).toHaveBeenCalledTimes(count);
      expect(textureUpload).toHaveBeenCalledTimes(2);
      const first = {
        arrays: arrays.length,
        buffers: buffers.length,
        uploads: uploadAttempts,
        uvBuilds: core.getPacketStatistics().uvBuilds,
      };
      display.prepare(camera, geometry);
      render();
      expect(draw).toHaveBeenCalledTimes(count * 2);
      expect(textureUpload).toHaveBeenCalledTimes(2);
      expect({
        arrays: arrays.length,
        buffers: buffers.length,
        uploads: uploadAttempts,
        uvBuilds: core.getPacketStatistics().uvBuilds,
      }).toEqual(first);
      expect(local).not.toHaveBeenCalled();
    } finally {
      drawFrame.dispose();
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getDrawMemory())).toEqual([0, 0]);
    expect(deletedArrays.length).toBe(arrays.length);
    expect(new Set(deletedArrays)).toEqual(new Set(arrays));
    expect(deletedBuffers.length).toBe(buffers.length);
    expect(new Set(deletedBuffers)).toEqual(new Set(buffers));
    expect(deletedTextures.length).toBe(textures.length);
    expect(new Set(deletedTextures)).toEqual(new Set(textures));
    expect(Object.values(core.getPacketMemory())).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(Object.values(core.getMeshMemory())).toEqual([0, 0]);
  }
);

it.each([
  ['scalar', 'native'],
  ['simd', 'native'],
  ['scalar', 'lease'],
  ['simd', 'lease'],
  ['scalar', 'commit'],
  ['simd', 'commit'],
  ['scalar', 'growth'],
  ['simd', 'growth'],
  ['scalar', 'source-dispose'],
  ['simd', 'source-dispose'],
  ['scalar', 'display-dispose'],
  ['simd', 'display-dispose'],
] as const)(
  'preserves packet ownership through %s %s during geometry replacement',
  async (variant, scenario) => {
    const raw = await createCore(variant);
    let pointer = 0,
      reject = false;
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_packets_create: () => (pointer = raw.api.gm_packets_create()),
        gm_packets_prepare: (
          ...args: Parameters<typeof raw.api.gm_packets_prepare>
        ) =>
          reject && scenario === 'native'
            ? -2
            : raw.api.gm_packets_prepare(...args),
        gm_packets_commit: (
          ...args: Parameters<typeof raw.api.gm_packets_commit>
        ) =>
          reject && scenario === 'commit'
            ? -1
            : raw.api.gm_packets_commit(...args),
      },
    };
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      deleteBuffer: () => {},
      deleteVertexArray: () => {},
      deleteTexture: () => {},
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    try {
      core.setPacketObservation(true);
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      display.prepare(camera, geometry);
      const oldRows = core.api.gm_packets_rows(pointer, 0),
        oldCount = core.api.gm_packets_count(pointer, 0),
        oldPatches = [...geometry.patches()];
      camera.update(
        { lng: 180, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
        800,
        600
      );
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      source.prepare(camera);
      const retired = oldPatches.find(
        (patch) => !geometry.patches().includes(patch)
      )!;
      expect(retired).toBeDefined();
      expect(retired.mesh.vertices.length).toBeGreaterThan(0);
      let retained = 0;
      for (const patch of geometry.patches()) {
        if (oldPatches.includes(patch)) continue;
        const retain = patch.retain;
        vi.spyOn(patch, 'retain').mockImplementation(() => {
          ++retained;
          if (reject && scenario === 'lease' && retained === 2)
            throw new Error('lease refused');
          if (reject && retained === 1) {
            if (scenario === 'growth') {
              const allocation = core.allocate(
                core.memory.buffer.byteLength + 1024
              );
              core.api.free(allocation);
            } else if (scenario === 'source-dispose') source.dispose();
            else if (scenario === 'display-dispose') display.dispose();
          }
          return retain();
        });
      }
      reject = true;
      if (['native', 'lease', 'commit'].includes(scenario)) {
        expect(() => display.prepare(camera, geometry)).toThrow();
        expect(core.api.gm_packets_rows(pointer, 0)).toBe(oldRows);
        expect(core.api.gm_packets_count(pointer, 0)).toBe(oldCount);
        expect(retired.mesh.vertices.length).toBeGreaterThan(0);
        const failed = core.getPacketStatistics();
        reject = false;
        display.prepare(camera, geometry);
        if (scenario !== 'native') {
          expect(core.getPacketStatistics().uvBuilds).toBe(failed.uvBuilds);
          expect(core.getPacketStatistics().candidateReuses).toBe(
            failed.candidateReuses + 1
          );
        }
        expect(core.getPacketStatistics().commits).toBe(2);
      } else {
        display.prepare(camera, geometry);
        expect(retained).toBeGreaterThan(0);
        if (scenario === 'growth')
          expect(core.getPacketStatistics().commits).toBe(2);
        else {
          expect(core.getPacketStatistics().commits).toBe(1);
          expect(core.getPacketMemory().activeRows).toBe(0);
          expect(core.getPacketMemory().candidateRows).toBe(0);
        }
      }
      expect(() => retired.mesh.vertices).toThrow(/disposed/);
    } finally {
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
    }
    expect(Object.values(core.getPacketMemory())).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(Object.values(core.getMeshMemory())).toEqual([0, 0]);
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);

it('picks the previous bitmap at the start of a fade after it leaves the image store', async () => {
  const core = await createCore('scalar');
  const gl = {
    getParameter: () => 4096,
    getExtension: () => null,
    deleteTexture: () => {},
  } as unknown as WebGL2RenderingContext;
  vi.stubGlobal('fetch', async () => new Response('image'));
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 512,
    height: 512,
    close() {},
  }));
  const view = { lng: 4, lat: 2, z: 75000000, bearing: 0, pitch: 0 };
  const camera = createCamera(core, view, 800, 600, 45);
  const source = createRasterSourceState(
    {
      id: 'raster',
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 512,
      minZoom: 0,
      maxZoom: 8,
    },
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const placement = () => ({ mode: 'terrain' as const });
  const registration = source.registerDisplay('ground', () => true, placement);
  const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
  const display = createRasterDisplay(
    gl,
    registration,
    placement,
    undefined,
    undefined,
    300,
    true
  );
  const prepare = async (time: number) => {
    geometry.select(camera, 1, defaultQuality);
    geometry.prepare(camera);
    source.select(camera, 1, defaultQuality);
    await new Promise((resolve) => setImmediate(resolve));
    source.prepare(camera);
    display.prepare(camera, geometry, time);
  };
  const u = (view.lng + 180) / 360,
    v = (1 - Math.asinh(Math.tan((view.lat * Math.PI) / 180)) / Math.PI) / 2;
  try {
    await prepare(0);
    display.prepare(camera, geometry, 500);
    const previous = display.presentedImage(u, v);
    expect(previous).toBeDefined();
    camera.update({ ...view, z: 500000 }, 800, 600);
    await prepare(600);
    // The source can evict a bitmap while the display still owns its GL texture.
    const binding = registration.packetSource(),
      find = binding.image;
    vi.spyOn(binding, 'image').mockImplementation((id) => {
      const bitmap = find(id);
      if (bitmap === previous) throw new Error('Previous bitmap was evicted.');
      return bitmap;
    });
    expect(display.presentedImage(u, v)).toBe(previous);
    display.prepare(camera, geometry, 650);
    const current = display.presentedImage(u, v);
    expect(current).toBeDefined();
    expect(current).not.toBe(previous);
    display.prepare(camera, geometry, 950);
    expect(display.presentedImage(u, v)).toBe(current);
  } finally {
    display.dispose();
    geometry.dispose();
    registration.dispose();
    source.dispose();
    camera.dispose();
  }
});
