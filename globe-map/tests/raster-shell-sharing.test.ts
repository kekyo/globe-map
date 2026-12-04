// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import type { CoordinateCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createDrawFrame } from '../src/draw-frame.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createSceneTarget } from '../src/scene-target.ts';
import { defaultQuality } from '../src/quality.ts';
import type { WasmVariant } from '../src/types.ts';

afterEach(() => vi.unstubAllGlobals());

// Existing public engine operations exercise actual native selection/packets.
// Mock GL verifies backing ownership and draw order, not pixels or GPU timing.
const probeGl = () => {
  const live = Object.fromEntries(
    [
      'Buffer',
      'VertexArray',
      'Texture',
      'Framebuffer',
      'Renderbuffer',
      'Program',
      'Shader',
    ].map((name) => [name, new Set<object>()])
  );
  const control = { failUpload: false, indexUploads: 0 };
  const imageOpacity: number[] = [];
  let color = true,
    opacity = 1;
  const values: Record<string, unknown> = {
    FRAMEBUFFER_COMPLETE: 9,
    SAMPLES: 10,
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
    getParameter: (name: number) => (name === values.SAMPLES ? 0 : 4096),
    getExtension: () => null,
    getContextAttributes: () => ({ antialias: false }),
    isContextLost: () => false,
    getInternalformatParameter: () => new Int32Array([0]),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_program: object, name: string) => name,
    colorMask: (...channels: boolean[]) => {
      color = channels.some(Boolean);
    },
    uniform1f: (name: string, value: number) => {
      if (name === 'opacity') opacity = value;
    },
    drawElements: () => {
      if (color) imageOpacity.push(opacity);
    },
    bufferData: (target: number) => {
      if (control.failUpload) {
        control.failUpload = false;
        throw new Error('Refused upload');
      }
      if (target === values.ELEMENT_ARRAY_BUFFER) ++control.indexUploads;
    },
    checkFramebufferStatus: () => values.FRAMEBUFFER_COMPLETE,
  };
  for (const [name, owners] of Object.entries(live)) {
    values['create' + name] = () => {
      const handle = {};
      owners.add(handle);
      return handle;
    };
    values['delete' + name] = (handle: object | null) => {
      if (handle)
        expect(owners.delete(handle), 'duplicate ' + name + ' release').toBe(
          true
        );
    };
  }
  let constant = 100;
  const gl = new Proxy(values, {
    get: (target, key) => {
      if (typeof key !== 'string') return Reflect.get(target, key);
      if (!(key in target))
        target[key] = /^[A-Z0-9_]+$/.test(key) ? ++constant : () => {};
      return target[key];
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, live, control, imageOpacity };
};

const fixture = async (
  variant: WasmVariant,
  shared:
    { core: CoordinateCore; probe: ReturnType<typeof probeGl> } | undefined
) => {
  // Initialize WASM before image-fetch stubs can intercept its loader.
  const native = shared?.core ?? (await createCore(variant));
  const geometry: {
    owner: number;
    shapes: {
      tile: number[];
      mesh: number;
      origin: Uint8Array;
      vertices: Uint8Array;
      indices: Uint8Array;
    }[];
  }[] = [];
  const core =
    shared?.core ??
    Object.assign(createCoreFacade(native, undefined), {
      api: {
        ...native.api,
        gm_geometry_patches: (owner: number) => {
          const pointer = native.api.gm_geometry_patches(owner);
          const count = native.doubles(
            native.api.gm_geometry_info(owner),
            8
          )[0];
          // Test-owned byte snapshots are taken synchronously; owner-local IDs and
          // addresses are kept separate from the exact generated shape comparison.
          const shapes = Array.from({ length: count }, (_, index) => {
            const address = pointer + index * 96,
              row = native.integers(address, 10);
            return {
              tile: [...row.slice(2, 6)],
              mesh: row[1],
              origin: new Uint8Array(
                native.memory.buffer,
                address + 40,
                24
              ).slice(),
              vertices: new Uint8Array(
                native.memory.buffer,
                row[8],
                row[6] * 14 * 4
              ).slice(),
              indices: new Uint8Array(
                native.memory.buffer,
                row[9],
                row[7] * 4
              ).slice(),
            };
          });
          geometry.push({ owner, shapes });
          return pointer;
        },
      },
    });
  const probe = shared?.probe ?? probeGl();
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
  const engine = createLayerEngine(
    core,
    probe.gl,
    () => {},
    () => {},
    () => {}
  );
  const source = engine.addSource({
    id: 'images',
    type: 'raster-xyz',
    tilingScheme: 'equirectangular',
    urlTemplate: '/{z}/{x}/{y}',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 0,
  });
  const scene = createSceneTarget(probe.gl),
    frame = createDrawFrame(core);
  const add = (id: string, height: number, opacity: number) =>
    engine.addLayer({
      id,
      type: 'raster',
      source,
      opacity,
      placement: { mode: 'constant', heightMeters: height },
    });
  const first = add('a', 1000, 0.25);
  const prepare = async () => {
    engine.select(camera, 1, defaultQuality, () => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    engine.prepare(camera);
  };
  const render = () => {
    scene.begin();
    probe.imageOpacity.length = 0;
    engine.render(
      frame.prepare(camera, { mode: 'none' }),
      defaultQuality,
      scene,
      'scene'
    );
  };
  core.setGeometryObservation(true);
  await prepare();
  render();
  return {
    core,
    probe,
    geometry,
    engine,
    camera,
    source,
    first,
    add,
    prepare,
    render,
    dispose: () => {
      engine.dispose();
      scene.dispose();
      frame.dispose();
      camera.dispose();
    },
  };
};

for (const variant of ['scalar', 'simd'] as const) {
  it(
    'shares ' +
      variant +
      ' shell payload/backing for a late member while retaining independent draws and selection owners',
    async () => {
      const f = await fixture(variant, undefined);
      try {
        const mesh = f.core.getMeshMemory(),
          work = f.core.getGeometryStatistics();
        const uploads = f.probe.control.indexUploads,
          logical = f.engine.geometryInfo();
        const owners = f.core.getGeometryMemory().owners;
        const original = f.geometry.at(-1)!;
        expect(f.probe.imageOpacity.length).toBeGreaterThan(0);
        const second = f.add('b', 1000, 0.75);
        await f.prepare();
        f.render();
        const late = f.geometry.at(-1)!;
        expect(late.owner).not.toBe(original.owner);
        expect(late.shapes.length).toBeGreaterThan(0);
        expect(
          late.shapes.map(({ tile, origin, vertices, indices }) => ({
            tile,
            origin,
            vertices,
            indices,
          }))
        ).toEqual(
          original.shapes.map(({ tile, origin, vertices, indices }) => ({
            tile,
            origin,
            vertices,
            indices,
          }))
        );
        expect(late.shapes.map((shape) => shape.mesh)).toEqual(
          original.shapes.map((shape) => shape.mesh)
        );
        expect(f.core.getGeometryStatistics().createdMeshes).toBe(
          work.createdMeshes
        );
        expect(f.core.getMeshMemory()).toEqual(mesh);
        expect(f.core.getGeometryMemory().owners).toBe(owners + 1);
        expect(
          f.core.getGeometryStatistics().selectionCalls - work.selectionCalls
        ).toBe(3);
        expect(f.engine.geometryInfo().tileCount).toBeGreaterThan(
          logical.tileCount
        );
        expect(f.probe.control.indexUploads).toBe(uploads);
        expect([...new Set(f.probe.imageOpacity)]).toEqual([0.25, 0.75]);
        f.engine.moveLayer('b', 'a');
        f.render();
        expect([...new Set(f.probe.imageOpacity)]).toEqual([0.75, 0.25]);
        f.first.release();
        await f.prepare();
        f.render();
        expect(f.core.getMeshMemory()).toEqual(mesh);
        expect(f.probe.control.indexUploads).toBe(uploads);
        expect([...new Set(f.probe.imageOpacity)]).toEqual([0.75]);
        second.setState({ visible: false }, 0);
        await f.prepare();
        expect(f.core.getMeshMemory().meshes).toBeLessThan(mesh.meshes);
        second.setState({ visible: true }, 0);
        await f.prepare();
        f.render();
        expect(f.core.getMeshMemory()).toEqual(mesh);
        expect(f.probe.control.indexUploads).toBeGreaterThan(uploads);
        // No dormant shape survives the last member; restoration owns fresh backing.
        f.engine.lose();
        await f.prepare();
        f.render();
        expect(f.core.getMeshMemory()).toEqual(mesh);
      } finally {
        f.dispose();
      }
      expect(f.core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
      expect(Object.values(f.core.getGeometryMemory())).toEqual([0, 0, 0, 0]);
      expect(
        Object.values(f.probe.live).every((owners) => owners.size === 0)
      ).toBe(true);
    }
  );

  it(
    'preserves a live ' +
      variant +
      ' member through a sibling upload failure and retry',
    async () => {
      const f = await fixture(variant, undefined);
      try {
        const mesh = f.core.getMeshMemory(),
          uploads = f.probe.control.indexUploads;
        const buffers = f.probe.live.Buffer.size;
        f.add('b', 1000, 0.75);
        await f.prepare();
        f.probe.control.failUpload = true;
        expect(f.render).toThrow('Refused upload');
        expect(f.probe.live.Buffer.size).toBe(buffers);
        expect(f.core.getMeshMemory()).toEqual(mesh);
        expect(f.probe.control.indexUploads).toBe(uploads);
        f.render();
        expect([...new Set(f.probe.imageOpacity)]).toEqual([0.25, 0.75]);
        expect(f.probe.control.indexUploads).toBe(uploads);
        f.first.release();
        f.render();
        expect(f.core.getMeshMemory()).toEqual(mesh);
      } finally {
        f.dispose();
      }
      expect(f.core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
      expect(
        Object.values(f.probe.live).every((owners) => owners.size === 0)
      ).toBe(true);
    }
  );

  it(
    'keeps distinct ' +
      variant +
      ' heights and maps independent even on one heap and GL context',
    async () => {
      const first = await fixture(variant, undefined);
      let second: Awaited<ReturnType<typeof fixture>> | undefined;
      try {
        const baseline = first.core.getMeshMemory().meshes;
        first.add('other-height', 2000, 0.5);
        await first.prepare();
        first.render();
        expect(first.core.getMeshMemory().meshes).toBeGreaterThan(baseline);
        const beforeOtherMap = first.core.getMeshMemory().meshes;
        const uploads = first.probe.control.indexUploads;
        second = await fixture(variant, {
          core: first.core,
          probe: first.probe,
        });
        expect(first.core.getMeshMemory().meshes).toBeGreaterThan(
          beforeOtherMap
        );
        expect(first.probe.control.indexUploads).toBeGreaterThan(uploads);
        second.dispose();
        second = undefined;
        first.render();
        expect(first.core.getMeshMemory().meshes).toBe(beforeOtherMap);
      } finally {
        second?.dispose();
        first.dispose();
      }
      expect(first.core.getMeshMemory()).toEqual({
        meshes: 0,
        exclusiveBytes: 0,
      });
      expect(
        Object.values(first.probe.live).every((owners) => owners.size === 0)
      ).toBe(true);
    }
  );
}
