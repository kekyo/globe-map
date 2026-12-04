// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createDrawFrame } from '../src/draw-frame.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createRasterDisplay } from '../src/raster-display.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { createSceneTarget } from '../src/scene-target.ts';
import { defaultQuality } from '../src/quality.ts';
import type { WasmVariant } from '../src/types.ts';

afterEach(() => vi.unstubAllGlobals());

// This fixture observes API ownership and pass ordering, not rasterized pixels,
// multisample coverage, driver allocation, or physical VRAM.
const createGl = (antialias: boolean, sampleCounts: readonly number[]) => {
  const live = {
    framebuffers: new Set<object>(),
    renderbuffers: new Set<object>(),
    textures: new Set<object>(),
    buffers: new Set<object>(),
    arrays: new Set<object>(),
    programs: new Set<object>(),
    shaders: new Set<object>(),
  };
  const resolved = new Set<object>();
  const storage = new Map<object, number>();
  const renderbufferSamples = new Map<object, number>();
  const framebufferSamples = new Map<object, number>();
  // Two bounded witness cells track clear/copy isolation, not rasterized depth.
  // Only actual native VAO identities distinguish the ground draw from shells.
  const depths = new Map<object, number[]>();
  const colors = new Map<object, number[][]>();
  let scissored = false;
  let scissorBox = [0, 0, 64, 48];
  const events: {
    kind: string;
    framebuffer: object | null;
    color: readonly number[];
    depthMask: boolean;
    colorMask: readonly boolean[];
    clearDepth: number;
    opacity: number;
    blend: readonly number[];
    vertexArray: object | null;
    reading: object | null;
    depthValues: number[];
    colorValues: number[][];
    scissored: boolean;
    rectangle: readonly number[] | undefined;
  }[] = [];
  const control = {
    failRenderbuffer: false,
    onUpload: undefined as (() => void) | undefined,
    onDepthCopy: undefined as (() => void) | undefined,
    groundArrays: new Set<object>(),
    groundDepth: 1,
    allocations: 0,
    targetDeletes: 0,
  };
  let drawing: object | null = null,
    reading: object | null = null;
  let renderbuffer: object | null = null,
    texture: object | null = null;
  let vertexArray: object | null = null;
  let color = [0, 0, 0, 0],
    colorMask = [true, true, true, true];
  let depthMask = true,
    clearDepth = 0,
    opacity = 1,
    blend: number[] = [];
  const record = (kind: string): (typeof events)[number] => {
    const event: (typeof events)[number] = {
      kind,
      framebuffer: drawing,
      color: [...color],
      depthMask,
      colorMask: [...colorMask],
      clearDepth,
      opacity,
      blend: [...blend],
      vertexArray,
      reading,
      depthValues: drawing ? [...depths.get(drawing)!] : [],
      colorValues: drawing
        ? colors.get(drawing)!.map((value) => [...value])
        : [],
      scissored,
      rectangle: undefined,
    };
    events.push(event);
    return event;
  };
  const allocate = (kind: keyof typeof live): object => {
    const handle = {};
    live[kind].add(handle);
    return handle;
  };
  const remove = (kind: keyof typeof live, handle: object | null): void => {
    if (!handle) return;
    expect(live[kind].delete(handle), `duplicate ${kind} release`).toBe(true);
    storage.delete(handle);
    renderbufferSamples.delete(handle);
    framebufferSamples.delete(handle);
    if (kind === 'textures') resolved.delete(handle);
    if (kind === 'framebuffers') {
      depths.delete(handle);
      colors.delete(handle);
    }
    if (kind === 'framebuffers' || kind === 'renderbuffers')
      ++control.targetDeletes;
  };
  const values: Record<string, unknown> = {
    FRAMEBUFFER: 1,
    READ_FRAMEBUFFER: 2,
    DRAW_FRAMEBUFFER: 3,
    COLOR_BUFFER_BIT: 4,
    DEPTH_BUFFER_BIT: 8,
    FRAMEBUFFER_COMPLETE: 9,
    RGBA8: 10,
    DEPTH_COMPONENT32F: 11,
    SAMPLES: 12,
    SCISSOR_TEST: 13,
    drawingBufferWidth: 64,
    drawingBufferHeight: 48,
    getParameter: (name: number) =>
      name === values.SAMPLES
        ? drawing
          ? (framebufferSamples.get(drawing) ?? 0)
          : antialias
            ? 4
            : 0
        : 4096,
    getExtension: (name: string) =>
      name === 'OES_shader_multisample_interpolation' ? {} : null,
    getContextAttributes: () => ({ antialias }),
    getInternalformatParameter: () => new Int32Array(sampleCounts),
    checkFramebufferStatus: () => values.FRAMEBUFFER_COMPLETE,
    createFramebuffer: () => {
      const handle = allocate('framebuffers');
      depths.set(handle, [-1, -1]);
      colors.set(handle, [
        [9, 9, 9, 9],
        [9, 9, 9, 9],
      ]);
      return handle;
    },
    deleteFramebuffer: (handle: object | null) =>
      remove('framebuffers', handle),
    createRenderbuffer: () => {
      if (control.failRenderbuffer) {
        control.failRenderbuffer = false;
        return null;
      }
      return allocate('renderbuffers');
    },
    deleteRenderbuffer: (handle: object | null) =>
      remove('renderbuffers', handle),
    createTexture: () => allocate('textures'),
    deleteTexture: (handle: object | null) => remove('textures', handle),
    createBuffer: () => allocate('buffers'),
    deleteBuffer: (handle: object | null) => remove('buffers', handle),
    createVertexArray: () => allocate('arrays'),
    deleteVertexArray: (handle: object | null) => remove('arrays', handle),
    bindVertexArray: (handle: object | null) => {
      vertexArray = handle;
    },
    createShader: () => allocate('shaders'),
    deleteShader: (handle: object | null) => remove('shaders', handle),
    createProgram: () => allocate('programs'),
    deleteProgram: (handle: object | null) => remove('programs', handle),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_program: object, name: string) => name,
    bindFramebuffer: (target: number, handle: object | null) => {
      if (target === values.FRAMEBUFFER || target === values.DRAW_FRAMEBUFFER)
        drawing = handle;
      if (target === values.FRAMEBUFFER || target === values.READ_FRAMEBUFFER)
        reading = handle;
    },
    bindRenderbuffer: (_target: number, handle: object | null) => {
      renderbuffer = handle;
    },
    bindTexture: (_target: number, handle: object | null) => {
      texture = handle;
    },
    renderbufferStorageMultisample: (
      _target: number,
      samples: number,
      _format: number,
      width: number,
      height: number
    ) => {
      ++control.allocations;
      storage.set(renderbuffer!, width * height * 4 * Math.max(samples, 1));
      renderbufferSamples.set(renderbuffer!, samples);
    },
    framebufferRenderbuffer: (
      _target: number,
      _attachment: number,
      _renderbufferTarget: number,
      handle: object
    ) => {
      framebufferSamples.set(drawing!, renderbufferSamples.get(handle)!);
    },
    texStorage2D: (
      _target: number,
      _levels: number,
      _format: number,
      width: number,
      height: number
    ) => {
      ++control.allocations;
      resolved.add(texture!);
      storage.set(texture!, width * height * 4);
    },
    texImage2D: () => {
      const callback = control.onUpload;
      control.onUpload = undefined;
      callback?.();
    },
    colorMask: (...channels: boolean[]) => {
      colorMask = channels;
    },
    depthMask: (value: boolean) => {
      depthMask = value;
    },
    clearDepth: (value: number) => {
      clearDepth = value;
    },
    clearColor: (...channels: number[]) => {
      color = channels;
    },
    enable: (name: number) => {
      if (name === values.SCISSOR_TEST) scissored = true;
    },
    disable: (name: number) => {
      if (name === values.SCISSOR_TEST) scissored = false;
    },
    scissor: (...box: number[]) => {
      scissorBox = box;
    },
    clear: (mask: number) => {
      for (const cell of cells()) {
        if (mask & Number(values.DEPTH_BUFFER_BIT) && depthMask)
          depths.get(drawing!)![cell] = clearDepth;
        if (mask & Number(values.COLOR_BUFFER_BIT))
          for (let channel = 0; channel < 4; channel++)
            if (colorMask[channel])
              colors.get(drawing!)![cell][channel] = color[channel];
      }
      record(`clear:${mask}`);
    },
    uniform1f: (name: string, value: number) => {
      if (name === 'opacity') opacity = value;
    },
    blendFuncSeparate: (...factors: number[]) => {
      blend = factors;
    },
    drawElements: () => {
      const depth = colorMask.every((value) => !value);
      if (depth && depthMask)
        for (const cell of cells()) {
          const value = control.groundArrays.has(vertexArray!)
            ? control.groundDepth
            : 1000;
          depths.get(drawing!)![cell] = Math.max(
            depths.get(drawing!)![cell],
            value
          );
        }
      record(depth ? 'depth' : 'image');
    },
    drawArrays: () => record('composite'),
    blitFramebuffer: (...args: number[]) => {
      expect(reading).not.toBeNull();
      if (args[8] === values.DEPTH_BUFFER_BIT) {
        expect(args[9]).toBe(values.NEAREST);
        expect(framebufferSamples.get(reading!)).toBe(0);
        expect(framebufferSamples.get(drawing!)).toBe(0);
        expect(reading).not.toBe(drawing);
        const source = [...depths.get(reading!)!];
        for (const cell of cells()) depths.get(drawing!)![cell] = source[cell];
        record('depth-copy').rectangle = args.slice(0, 8);
        const callback = control.onDepthCopy;
        control.onDepthCopy = undefined;
        callback?.();
      } else {
        expect(args[8]).toBe(values.COLOR_BUFFER_BIT);
        record('resolve');
      }
    },
  };
  const cells = (): number[] =>
    [0, 1].filter((cell) => {
      if (!scissored) return true;
      const x = cell ? Number(values.drawingBufferWidth) - 1 : 0;
      const y = cell ? Number(values.drawingBufferHeight) - 1 : 0;
      return (
        x >= scissorBox[0] &&
        y >= scissorBox[1] &&
        x < scissorBox[0] + scissorBox[2] &&
        y < scissorBox[1] + scissorBox[3]
      );
    });
  // Unobserved GL calls are no-ops. Constants are distinct, stable fixture tokens.
  let nextConstant = 100;
  const gl = new Proxy(values, {
    get: (target, key) => {
      if (typeof key !== 'string') return Reflect.get(target, key);
      if (!(key in target))
        target[key] = /^[A-Z0-9_]+$/.test(key) ? ++nextConstant : () => {};
      return target[key];
    },
  }) as unknown as WebGL2RenderingContext;
  return {
    gl,
    live,
    events,
    control,
    targetCounts: () => [
      live.framebuffers.size,
      live.renderbuffers.size,
      resolved.size,
    ],
    targetBytes: () =>
      [...storage.values()].reduce((sum, bytes) => sum + bytes, 0),
    drawing: () => drawing,
    reading: () => reading,
    depthValues: (handle: object | null): number[] =>
      handle ? [...depths.get(handle)!] : [],
    resize: (width: number, height: number): void => {
      values.drawingBufferWidth = width;
      values.drawingBufferHeight = height;
    },
  };
};

const fixtureWithSamples = async (
  variant: WasmVariant,
  antialias: boolean,
  sampleCounts: readonly number[]
) => {
  const core = await createCore(variant);
  const probe = createGl(antialias, sampleCounts),
    { gl } = probe;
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
  const ground = createRasterGeometry(gl, 0, undefined, false, undefined);
  const drawFrame = createDrawFrame(core);
  const source = createRasterSourceState(
    {
      id: 'shared',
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
  const heights = [1000, 2000];
  const displays = heights.map((_height, index) =>
    createRasterDisplay(
      gl,
      source.registerDisplay(
        String(index),
        () => true,
        () => ({ mode: 'constant', heightMeters: heights[index] })
      ),
      () => ({ mode: 'constant', heightMeters: heights[index] }),
      undefined,
      undefined
    )
  );
  let scene = createSceneTarget(gl);
  const prepare = async (): Promise<void> => {
    ground.select(camera, 1, defaultQuality);
    ground.prepare(camera);
    for (const display of displays) display.select(camera, 1, defaultQuality);
    source.select(camera, 1, defaultQuality);
    await new Promise((resolve) => setImmediate(resolve));
    source.prepare(camera);
    for (const display of displays) display.prepare(camera, ground);
  };
  await prepare();
  scene.begin();
  const render = (index: number, opacity: number): void =>
    displays[index].render(
      drawFrame.prepare(camera, { mode: 'none' }),
      defaultQuality,
      opacity,
      ground,
      scene
    );
  return {
    ...probe,
    core,
    camera,
    ground,
    drawFrame,
    displays,
    source,
    heights,
    prepare,
    render,
    // Mirror the real engine: clear this frame's main target, then draw its ground.
    beginGroundFrame: (value: number): void => {
      scene.begin();
      gl.clearColor(0.1, 0.2, 0.3, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      probe.control.groundDepth = value;
      probe.control.groundArrays = new Set(
        ground.patches().map((patch) => patch.buffers().vao)
      );
      ground.renderDepth(drawFrame.prepare(camera, { mode: 'none' }));
    },
    scene: () => scene,
    replaceScene: (): void => {
      scene = createSceneTarget(gl);
      scene.begin();
    },
    dispose: (): void => {
      for (const display of displays) display.dispose();
      scene.dispose();
      ground.dispose();
      source.dispose();
      drawFrame.dispose();
      camera.dispose();
      vi.unstubAllGlobals();
      expect(Object.values(probe.live).every((set) => set.size === 0)).toBe(
        true
      );
      expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
      expect(core.getPacketMemory().activeRows).toBe(0);
    },
  };
};

const fixture = async (variant: WasmVariant, antialias: boolean) =>
  await fixtureWithSamples(variant, antialias, [4, 2]);

for (const variant of ['scalar', 'simd'] as const) {
  it(`shares one temporary attachment set across ordered ${variant} displays and releases the last user`, async () => {
    const f = await fixture(variant, true);
    try {
      const main = f.drawing();
      expect(f.targetCounts()).toEqual([2, 2, 1]);
      f.render(0, 0.25);
      f.render(1, 0.75);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      expect(
        f.events
          .filter((event) => event.kind === 'composite')
          .map((event) => event.framebuffer)
      ).toEqual([main, main]);
      const clears = f.events.filter(
        (event) =>
          event.kind ===
          `clear:${f.gl.COLOR_BUFFER_BIT | f.gl.DEPTH_BUFFER_BIT}`
      );
      expect(clears).toHaveLength(2);
      expect(clears[0].framebuffer).toBe(clears[1].framebuffer);
      for (const clear of clears)
        expect(clear).toMatchObject({
          color: [0, 0, 0, 0],
          depthMask: true,
          colorMask: [true, true, true, true],
          clearDepth: 0,
        });
      const groundArrays = f.ground
        .patches()
        .map((patch) => patch.buffers().vao);
      expect(groundArrays.length).toBeGreaterThan(0);
      let start = 0;
      for (const [index, opacity] of [
        [0, 0.25],
        [1, 0.75],
      ] as const) {
        const end = f.events.findIndex(
          (event, position) => position >= start && event.kind === 'composite'
        );
        expect(end).toBeGreaterThan(start);
        const pass = f.events.slice(start, end);
        const depth = pass.filter((event) => event.kind === 'depth');
        const shellCount = f.displays[index].getGeometryInfo().tileCount;
        expect(shellCount).toBeGreaterThan(0);
        expect(depth).toHaveLength(groundArrays.length + shellCount);
        expect(
          depth.slice(0, groundArrays.length).map((event) => event.vertexArray)
        ).toEqual(groundArrays);
        const shellArrays = depth
          .slice(groundArrays.length)
          .map((event) => event.vertexArray);
        expect(new Set(shellArrays).size).toBe(shellCount);
        expect(
          shellArrays.every(
            (array) => array !== null && !groundArrays.includes(array)
          )
        ).toBe(true);
        const images = pass.filter((event) => event.kind === 'image');
        expect(images.length).toBeGreaterThan(0);
        expect(images.every((event) => event.opacity === opacity)).toBe(true);
        start = end + 1;
      }
      const allocations = f.control.allocations;
      f.render(1, 0.75);
      f.render(0, 0.25);
      expect(f.control.allocations).toBe(allocations);
      f.heights[0] = 3000;
      await f.prepare();
      f.render(0, 0.25);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      f.displays[0].lose();
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      f.displays[1].lose();
      expect(f.targetCounts()).toEqual([2, 2, 1]);
    } finally {
      f.dispose();
    }
  });

  it(`does not allocate for empty ${variant} packets or compose an invalidated pass`, async () => {
    const f = await fixture(variant, false);
    try {
      f.displays[0].lose();
      f.displays[1].lose();
      f.render(0, 1);
      f.render(1, 1);
      expect(f.targetCounts()).toEqual([2, 2, 1]);
      await f.prepare();
      f.render(0, 0.5);
      const composites = f.events.filter(
        (event) => event.kind === 'composite'
      ).length;
      f.source.lose();
      f.render(1, 0.5);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(composites);
      const clears = f.events.filter((event) =>
        event.kind.startsWith('clear:')
      );
      const lastClear = clears[clears.length - 1];
      expect(lastClear.color).toEqual([0, 0, 0, 0]);
    } finally {
      f.dispose();
    }
  });

  it(`reallocates one ${variant} scratch on resize for AA off and on`, async () => {
    for (const antialias of [false, true]) {
      const f = await fixture(variant, antialias);
      try {
        f.render(0, 1);
        f.render(1, 1);
        const bytesPerPixel = 4 + 8 * (antialias ? 4 : 1);
        expect(f.targetBytes()).toBe(2 * 64 * 48 * bytesPerPixel);
        const allocations = f.control.allocations;
        f.resize(96, 32);
        f.scene().begin();
        f.render(0, 1);
        f.render(1, 1);
        expect(f.control.allocations - allocations).toBe(6);
        expect(f.targetCounts()).toEqual([4, 4, 2]);
        expect(f.targetBytes()).toBe(2 * 96 * 32 * bytesPerPixel);
      } finally {
        f.dispose();
      }
    }
  });

  it(`recovers a partial ${variant} scratch allocation without deleting the main target`, async () => {
    const f = await fixture(variant, true);
    try {
      const main = f.drawing();
      f.control.failRenderbuffer = true;
      expect(() => f.render(0, 1)).toThrow('allocation failed');
      expect(f.targetCounts()).toEqual([2, 2, 1]);
      expect(f.drawing()).toBe(main);
      f.render(0, 1);
      f.render(1, 1);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      expect(f.drawing()).toBe(main);
    } finally {
      f.dispose();
    }
  });

  it(`restores the main target after ${variant} image-upload failure and clears before retry`, async () => {
    const f = await fixture(variant, true);
    try {
      const main = f.drawing();
      const failure = new Error('controlled image upload failure');
      f.control.onUpload = () => {
        throw failure;
      };
      expect(() => f.render(0, 1)).toThrow(failure);
      expect(f.drawing()).toBe(main);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(0);
      f.render(0, 1);
      f.render(1, 1);
      expect(
        f.events.filter((event) => event.kind.startsWith('clear:'))
      ).toHaveLength(3);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
    } finally {
      f.dispose();
    }
  });

  it(`rejects a concurrent ${variant} borrower and main begin without disturbing the outer pass`, async () => {
    const f = await fixture(variant, false);
    try {
      f.control.onUpload = () => {
        expect(() => f.render(1, 1)).toThrow('already borrowed');
        expect(() => f.scene().begin()).toThrow('already borrowed');
      };
      f.render(0, 1);
      f.scene().begin();
      f.render(1, 1);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(2);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
    } finally {
      f.dispose();
    }
  });

  it(`defers final ${variant} display release until its synchronous borrow unwinds`, async () => {
    const f = await fixture(variant, false);
    try {
      f.control.onUpload = () => {
        f.displays[0].dispose();
        expect(f.targetCounts()).toEqual([4, 4, 2]);
      };
      f.render(0, 1);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(0);
      expect(f.targetCounts()).toEqual([2, 2, 1]);
      f.render(1, 1);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
    } finally {
      f.dispose();
    }
  });

  it(`preserves the original ${variant} failure when the parent is disposed during a borrow`, async () => {
    const f = await fixture(variant, false);
    try {
      const failure = new Error('original draw failure');
      f.control.onUpload = () => {
        f.scene().dispose();
        throw failure;
      };
      expect(() => f.render(0, 1)).toThrow(failure);
      expect(f.targetCounts()).toEqual([0, 0, 0]);
      const deletes = f.control.targetDeletes;
      f.displays[0].lose();
      f.displays[1].lose();
      expect(f.control.targetDeletes).toBe(deletes);
    } finally {
      f.dispose();
    }
  });

  it(`releases parent-owned ${variant} scratch before display loss and recreates only current targets`, async () => {
    const f = await fixture(variant, true);
    try {
      f.render(0, 1);
      f.render(1, 1);
      f.scene().dispose();
      expect(f.targetCounts()).toEqual([0, 0, 0]);
      const deletes = f.control.targetDeletes;
      for (const display of f.displays) display.lose();
      f.ground.lose();
      f.source.lose();
      expect(f.control.targetDeletes).toBe(deletes);
      // Mirrors target.dispose -> engine.lose before a fresh context generation.
      f.replaceScene();
      await f.prepare();
      f.render(0, 1);
      f.render(1, 1);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
    } finally {
      f.dispose();
    }
  });

  it(`keeps ${variant} scratch ownership local to each main target even on one context`, async () => {
    const f = await fixture(variant, false);
    const other = createSceneTarget(f.gl);
    try {
      f.render(0, 1);
      expect(() =>
        f.displays[1].render(
          f.drawFrame.prepare(f.camera, { mode: 'none' }),
          defaultQuality,
          1,
          f.ground,
          other
        )
      ).toThrow('Begin a scene frame');
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      other.begin();
      f.displays[1].render(
        f.drawFrame.prepare(f.camera, { mode: 'none' }),
        defaultQuality,
        1,
        f.ground,
        other
      );
      expect(f.targetCounts()).toEqual([8, 8, 4]);
      other.dispose();
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      const deletes = f.control.targetDeletes;
      f.displays[1].lose();
      expect(f.control.targetDeletes).toBe(deletes);
      f.scene().bind();
      f.render(0, 1);
    } finally {
      other.dispose();
      f.dispose();
    }
  });
}

for (const variant of ['scalar', 'simd'] as const) {
  it(`copies current main ${variant} depth for each single-sample shell without redrawing ground`, async () => {
    const f = await fixture(variant, false);
    try {
      f.beginGroundFrame(3);
      const main = f.drawing(),
        groundArrays = f.ground.patches().map((patch) => patch.buffers().vao);
      expect(groundArrays.length).toBeGreaterThan(0);
      expect(f.depthValues(main)).toEqual([3, 3]);
      f.events.length = 0;
      f.render(0, 0.25);
      f.render(1, 0.75);
      const copies = f.events.filter((event) => event.kind === 'depth-copy');
      expect(copies).toHaveLength(2);
      for (const copy of copies) {
        expect(copy.reading).toBe(main);
        expect(copy.framebuffer).not.toBe(main);
        expect(copy.depthValues).toEqual([3, 3]);
        expect(copy.colorValues).toEqual([
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ]);
      }
      expect(copies[0].framebuffer).toBe(copies[1].framebuffer);
      const depth = f.events.filter((event) => event.kind === 'depth');
      expect(depth).toHaveLength(
        f.displays.reduce(
          (count, display) => count + display.getGeometryInfo().tileCount,
          0
        )
      );
      expect(
        depth.every(
          (event) =>
            event.vertexArray !== null &&
            !groundArrays.includes(event.vertexArray)
        )
      ).toBe(true);
      expect(
        f.events.filter((event) => event.kind === 'image').length
      ).toBeGreaterThan(0);
      expect(
        f.events
          .filter((event) => event.kind === 'composite')
          .map((event) => event.framebuffer)
      ).toEqual([main, main]);
      expect(f.depthValues(main)).toEqual([3, 3]);
      expect(f.drawing()).toBe(main);
      expect(f.reading()).toBe(main);
    } finally {
      f.dispose();
    }
  });

  it(`uses actual ${variant} attachment samples rather than the requested AA flag`, async () => {
    for (const supported of [[], [4, 2]]) {
      const f = await fixtureWithSamples(variant, true, supported);
      try {
        f.beginGroundFrame(4);
        f.events.length = 0;
        const groundArrays = f.ground
          .patches()
          .map((patch) => patch.buffers().vao);
        f.render(0, 1);
        const copies = f.events.filter((event) => event.kind === 'depth-copy');
        expect(copies).toHaveLength(supported.length ? 0 : 1);
        const groundDraws = f.events.filter(
          (event) =>
            event.kind === 'depth' &&
            event.vertexArray !== null &&
            groundArrays.includes(event.vertexArray)
        );
        expect(groundDraws).toHaveLength(
          supported.length ? groundArrays.length : 0
        );
        expect(f.depthValues(f.drawing())).toEqual([4, 4]);
      } finally {
        f.dispose();
      }
    }
  });

  it(`clears and copies the full ${variant} target despite a prior bounded scissor`, async () => {
    const f = await fixture(variant, false);
    try {
      f.gl.enable(f.gl.SCISSOR_TEST);
      f.gl.scissor(0, 0, 1, 1);
      f.beginGroundFrame(5);
      const main = f.drawing();
      expect(f.depthValues(main)).toEqual([5, 5]);
      f.gl.enable(f.gl.SCISSOR_TEST);
      f.gl.scissor(0, 0, 1, 1);
      f.events.length = 0;
      f.render(0, 1);
      const cleared = f.events.find(
        (event) =>
          event.kind ===
          `clear:${f.gl.COLOR_BUFFER_BIT | f.gl.DEPTH_BUFFER_BIT}`
      );
      expect(cleared?.depthValues).toEqual([0, 0]);
      expect(cleared?.colorValues).toEqual([
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ]);
      const copy = f.events.find((event) => event.kind === 'depth-copy');
      expect(copy?.depthValues).toEqual([5, 5]);
      expect(copy?.scissored).toBe(false);
      expect(f.depthValues(main)).toEqual([5, 5]);
    } finally {
      f.dispose();
    }
  });

  it(`rejects stale ${variant} main dimensions then copies the new frame after resize`, async () => {
    const f = await fixture(variant, false);
    try {
      f.beginGroundFrame(2);
      f.render(0, 1);
      f.beginGroundFrame(6);
      f.events.length = 0;
      f.render(1, 1);
      expect(
        f.events.find((event) => event.kind === 'depth-copy')?.depthValues
      ).toEqual([6, 6]);
      const allocations = f.control.allocations;
      f.resize(96, 32);
      f.events.length = 0;
      expect(() => f.render(0, 1)).toThrow(
        'Begin the current scene frame before copying depth.'
      );
      expect(f.events).toHaveLength(0);
      expect(f.control.allocations).toBe(allocations);
      f.beginGroundFrame(7);
      const main = f.drawing();
      f.events.length = 0;
      f.render(0, 1);
      f.render(1, 1);
      for (const copy of f.events.filter(
        (event) => event.kind === 'depth-copy'
      )) {
        expect(copy.reading).toBe(main);
        expect(copy.depthValues).toEqual([7, 7]);
        expect(copy.rectangle).toEqual([0, 0, 96, 32, 0, 0, 96, 32]);
      }
      expect(
        f.events.filter((event) => event.kind === 'depth-copy')
      ).toHaveLength(2);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      expect(f.targetBytes()).toBe(2 * 96 * 32 * 12);
      expect(f.depthValues(main)).toEqual([7, 7]);
    } finally {
      f.dispose();
    }
  });

  it(`recovers ${variant} depth-copy failures and preserves release/disposal during the copy`, async () => {
    const f = await fixture(variant, false);
    try {
      f.beginGroundFrame(8);
      const main = f.drawing();
      f.events.length = 0;
      const failedCopy = new Error('controlled depth-copy failure');
      f.control.onDepthCopy = () => {
        throw failedCopy;
      };
      expect(() => f.render(0, 1)).toThrow(failedCopy);
      expect(f.drawing()).toBe(main);
      expect(f.reading()).toBe(main);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(0);
      expect(f.depthValues(main)).toEqual([8, 8]);
      f.render(0, 1);
      f.render(1, 1);
      expect(
        f.events.filter((event) => event.kind === 'composite')
      ).toHaveLength(2);
      f.events.length = 0;
      f.control.onDepthCopy = () => f.displays[0].dispose();
      f.render(0, 1);
      expect(
        f.events.filter(
          (event) =>
            event.kind === 'depth' ||
            event.kind === 'image' ||
            event.kind === 'composite'
        )
      ).toHaveLength(0);
      expect(f.targetCounts()).toEqual([4, 4, 2]);
      const parentFailure = new Error('parent disposed during copy');
      f.control.onDepthCopy = () => {
        f.scene().dispose();
        throw parentFailure;
      };
      expect(() => f.render(1, 1)).toThrow(parentFailure);
      expect(f.targetCounts()).toEqual([0, 0, 0]);
      const deletes = f.control.targetDeletes;
      f.displays[1].lose();
      expect(f.control.targetDeletes).toBe(deletes);
    } finally {
      f.dispose();
    }
  });
}
