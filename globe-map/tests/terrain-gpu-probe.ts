// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Logical API-requested storage; driver padding and physical allocation are excluded. */
export interface GPUResourceUsage {
  /** Live objects created since probe installation. */
  readonly count: number;
  /** Known logical bytes currently held by these objects. */
  readonly bytes: number;
  /** Live storage definitions whose format/size could not be measured. */
  readonly unknownStorage: number;
}
/** Detached counters since reset plus current resource ownership. */
export interface TerrainGPUSnapshot {
  /** Observed WebGL method calls since reset. */
  readonly calls: Readonly<Record<string, number>>;
  /** Requested logical storage, including replacements, since reset. */
  readonly allocatedBytes: number;
  /** Replaced/deleted logical storage since reset. */
  readonly releasedBytes: number;
  /** Current resource ownership; reset does not discard it. */
  readonly live: Readonly<
    Record<
      'buffers' | 'textures' | 'renderbuffers' | 'framebuffers',
      GPUResourceUsage
    >
  >;
  /** Maximum simultaneous known bytes, object count and unknown-storage count
   * since reset, updated after every observed API call. Each field has its own
   * maximum; driver-private replacement overlap and physical VRAM are excluded. */
  readonly peak: GPUResourceUsage;
  /** Framebuffers/renderbuffers plus textures observed as framebuffer attachments.
   * Textures stay classified until deletion or loss, including after detachment.
   * Peaks start at first attachment, exclude imagery/atlas-only storage and do
   * not account for unobserved allocation overlap before that classification. */
  readonly targets: {
    /** Current target-classified logical ownership. */
    readonly live: GPUResourceUsage;
    /** Independent maxima since reset, including transient observed targets. */
    readonly peak: GPUResourceUsage;
    /** Subset of live target ownership held by attachment textures. */
    readonly textures: GPUResourceUsage;
    /** Requested sample counts of allocated live renderbuffers (zero is single-sample). */
    readonly samples: readonly number[];
  };
  /** Draw method invocations since reset. */
  readonly drawCalls: number;
  /** Draw invocations while every color channel was masked off. */
  readonly depthDrawCalls: number;
  /** Capability only; timing queries are deliberately left to a separate measurement. */
  readonly timerQuery: {
    readonly supported: boolean;
    readonly measured: false;
  };
}
/** Installs a test-only logical resource probe before renderer creation.
 * @param gl Context to observe through disposal and subsequent renderer remounts.
 * @returns Counter reset, detached snapshots and idempotent method restoration.
 * @remarks This observes API requests, not physical GPU allocation or deferred deletion.
 * Valid WebGL calls are assumed; it never consumes getError or waits for the GPU.
 * Texture accounting covers the renderer's uncompressed 2D/cube paths, not 3D/compressed data.
 * Install before creating measured resources and keep it through renderer disposal. */
export const createTerrainGPUProbe = (gl: WebGL2RenderingContext) => {
  if (installed.has(gl)) throw new Error('A GPU probe is already installed.');
  installed.add(gl);
  const objects = {
    buffers: new Map<object, Storage>(),
    textures: new Map<object, Storage>(),
    renderbuffers: new Map<object, Storage>(),
    framebuffers: new Map<object, Storage>(),
  };
  let peak = { count: 0, bytes: 0, unknownStorage: 0 };
  let targetPeak = { count: 0, bytes: 0, unknownStorage: 0 };
  const targetTextures = new Map<object, Storage>();
  const currentTargets = () => {
    const total = { count: 0, bytes: 0, unknownStorage: 0 };
    for (const group of [
      objects.framebuffers,
      objects.renderbuffers,
      targetTextures,
    ]) {
      total.count += group.size;
      for (const storage of group.values()) {
        total.bytes += storage.bytes;
        total.unknownStorage += storage.unknown;
      }
    }
    return total;
  };
  const currentTotal = () => {
    const total = { count: 0, bytes: 0, unknownStorage: 0 };
    for (const group of Object.values(objects)) {
      total.count += group.size;
      for (const storage of group.values()) {
        total.bytes += storage.bytes;
        total.unknownStorage += storage.unknown;
      }
    }
    return total;
  };
  const original = new Map<string, PropertyDescriptor | undefined>();
  let calls: Record<string, number> = {},
    allocatedBytes = 0,
    releasedBytes = 0,
    drawCalls = 0,
    depthDrawCalls = 0,
    restored = false;
  let colorMask = Array.from(gl.getParameter(gl.COLOR_WRITEMASK) as boolean[]);
  let unit = Number(gl.getParameter(gl.ACTIVE_TEXTURE)),
    vao: object | null = null,
    renderbuffer: object | null = null;
  const buffers = new Map<number, object | null>(),
    elements = new Map<object | null, object | null>(),
    textures = new Map<number, Map<number, object | null>>();
  const supported =
    gl.getSupportedExtensions()?.includes('EXT_disjoint_timer_query_webgl2') ??
    false;
  const formats = new Map<number, number>();
  // Sized formats describe logical bits per texel, not driver padding/compression.
  // https://registry.khronos.org/webgl/specs/latest/2.0/#TEXTURE_TYPES_FORMATS_FROM_DOM_ELEMENTS_TABLE
  for (const [bytes, names] of formatGroups)
    for (const name of names.split(' ')) {
      const value = Reflect.get(gl, name);
      if (typeof value === 'number') formats.set(value, bytes);
    }
  const wrap = (
    name: string,
    observe: (args: unknown[], result: unknown) => void
  ) => {
    const method = Reflect.get(gl, name) as (...args: unknown[]) => unknown;
    if (typeof method !== 'function') return;
    original.set(name, Object.getOwnPropertyDescriptor(gl, name));
    Object.defineProperty(gl, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        calls[name] = (calls[name] ?? 0) + 1;
        const result = Reflect.apply(method, gl, args);
        observe(args, result);
        const total = currentTotal();
        peak.count = Math.max(peak.count, total.count);
        peak.bytes = Math.max(peak.bytes, total.bytes);
        peak.unknownStorage = Math.max(
          peak.unknownStorage,
          total.unknownStorage
        );
        const targets = currentTargets();
        targetPeak.count = Math.max(targetPeak.count, targets.count);
        targetPeak.bytes = Math.max(targetPeak.bytes, targets.bytes);
        targetPeak.unknownStorage = Math.max(
          targetPeak.unknownStorage,
          targets.unknownStorage
        );
        return result;
      },
    });
  };
  const record = (map: Map<object, Storage>, value: unknown) => {
    if (value && typeof value === 'object')
      map.set(value, {
        bytes: 0,
        unknown: 0,
        levels: new Map(),
        base: 0,
        max: 1000,
        immutable: null,
        samples: undefined,
      });
  };
  const erase = (map: Map<object, Storage>, value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const storage = map.get(value);
    if (storage) {
      releasedBytes += storage.bytes;
      map.delete(value);
      if (map === objects.textures) targetTextures.delete(value);
    }
  };
  const replace = (storage: Storage, bytes: number, unknown: number) => {
    releasedBytes += storage.bytes;
    allocatedBytes += bytes;
    storage.bytes = bytes;
    storage.unknown = unknown;
  };
  const normalized = (target: number) =>
    target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X &&
    target < gl.TEXTURE_CUBE_MAP_POSITIVE_X + 6
      ? gl.TEXTURE_CUBE_MAP
      : target;
  const texture = (target: number) => {
    const value = textures.get(unit)?.get(normalized(target));
    return value ? objects.textures.get(value) : undefined;
  };
  const pixelBytes = (
    format: number,
    type: number | undefined
  ): number | null => {
    const sized = formats.get(format);
    if (sized !== undefined) return sized;
    if (type === undefined) return null;
    if (
      (
        [
          gl.UNSIGNED_SHORT_5_6_5,
          gl.UNSIGNED_SHORT_4_4_4_4,
          gl.UNSIGNED_SHORT_5_5_5_1,
        ] as number[]
      ).includes(type)
    )
      return 2;
    if (
      (
        [
          gl.UNSIGNED_INT_2_10_10_10_REV,
          gl.UNSIGNED_INT_10F_11F_11F_REV,
          gl.UNSIGNED_INT_5_9_9_9_REV,
          gl.UNSIGNED_INT_24_8,
        ] as number[]
      ).includes(type)
    )
      return 4;
    if (type === gl.FLOAT_32_UNSIGNED_INT_24_8_REV && type !== undefined)
      return 8;
    const channels =
      format === gl.RGBA
        ? 4
        : format === gl.RGB
          ? 3
          : format === gl.RG || format === gl.LUMINANCE_ALPHA
            ? 2
            : (
                  [
                    gl.RED,
                    gl.ALPHA,
                    gl.LUMINANCE,
                    gl.DEPTH_COMPONENT,
                  ] as number[]
                ).includes(format)
              ? 1
              : 0;
    const width =
      type === gl.UNSIGNED_BYTE || type === gl.BYTE
        ? 1
        : type === gl.UNSIGNED_SHORT ||
            type === gl.SHORT ||
            type === gl.HALF_FLOAT
          ? 2
          : type === gl.UNSIGNED_INT || type === gl.INT || type === gl.FLOAT
            ? 4
            : 0;
    return channels && width ? channels * width : null;
  };
  const level = (
    storage: Storage,
    face: number,
    index: number,
    width: number,
    height: number,
    bytes: number | null
  ) => {
    const key = `${face}:${index}`,
      previous = storage.levels.get(key);
    if (previous) {
      storage.bytes -= previous.bytes;
      storage.unknown -= Number(previous.pixelBytes === null);
      releasedBytes += previous.bytes;
    }
    const size = bytes === null ? 0 : width * height * bytes;
    storage.levels.set(key, { width, height, pixelBytes: bytes, bytes: size });
    storage.bytes += size;
    storage.unknown += Number(bytes === null);
    allocatedBytes += size;
  };
  const loss = () => {
    for (const map of Object.values(objects)) {
      for (const value of map.values()) releasedBytes += value.bytes;
      map.clear();
    }
    buffers.clear();
    elements.clear();
    textures.clear();
    targetTextures.clear();
    vao = renderbuffer = null;
    unit = gl.TEXTURE0;
    colorMask = [true, true, true, true];
  };
  gl.canvas.addEventListener('webglcontextlost', loss);
  for (const [singular, plural] of [
    ['Buffer', 'buffers'],
    ['Texture', 'textures'],
    ['Renderbuffer', 'renderbuffers'],
    ['Framebuffer', 'framebuffers'],
  ] as const) {
    wrap(`create${singular}`, (_args, result) =>
      record(objects[plural], result)
    );
    wrap(`delete${singular}`, (args) => erase(objects[plural], args[0]));
  }
  wrap('bindBuffer', (args) => {
    const target = Number(args[0]),
      value = args[1] as object | null;
    if (target === gl.ELEMENT_ARRAY_BUFFER) elements.set(vao, value);
    else buffers.set(target, value);
  });
  for (const name of ['bindBufferBase', 'bindBufferRange'])
    wrap(name, (args) =>
      buffers.set(Number(args[0]), args[2] as object | null)
    );
  wrap('bindVertexArray', (args) => {
    vao = args[0] as object | null;
  });
  wrap('deleteVertexArray', (args) => {
    elements.delete(args[0] as object);
    if (vao === args[0]) vao = null;
  });
  wrap('bufferData', (args) => {
    const target = Number(args[0]),
      bound =
        target === gl.ELEMENT_ARRAY_BUFFER
          ? elements.get(vao)
          : buffers.get(target),
      storage = bound ? objects.buffers.get(bound) : undefined;
    if (!storage) return;
    const data = args[1];
    let bytes = 0;
    if (typeof data === 'number') bytes = data;
    else if (ArrayBuffer.isView(data)) {
      const stride = Number(Reflect.get(data, 'BYTES_PER_ELEMENT') ?? 1),
        offset = Number(args[3] ?? 0),
        length = Number(args[4] ?? 0);
      bytes = length ? length * stride : data.byteLength - offset * stride;
    } else if (data && typeof data === 'object')
      bytes = Number(Reflect.get(data, 'byteLength') ?? 0);
    replace(storage, Math.max(0, bytes), 0);
  });
  wrap('activeTexture', (args) => {
    unit = Number(args[0]);
  });
  wrap('bindTexture', (args) => {
    let bindings = textures.get(unit);
    if (!bindings) textures.set(unit, (bindings = new Map()));
    bindings.set(Number(args[0]), args[1] as object | null);
  });
  // Classification follows actual attachment use, not texture dimensions or
  // texStorage2D, which the unrelated icon atlas also uses.
  // https://registry.khronos.org/webgl/specs/latest/1.0/#5.14.6
  wrap('framebufferTexture2D', (args) => {
    const object = args[3] as object | null;
    const storage = object ? objects.textures.get(object) : undefined;
    if (object && storage) targetTextures.set(object, storage);
  });
  wrap('texParameteri', (args) => {
    const storage = texture(Number(args[0]));
    if (!storage) return;
    if (args[1] === gl.TEXTURE_BASE_LEVEL) storage.base = Number(args[2]);
    if (args[1] === gl.TEXTURE_MAX_LEVEL) storage.max = Number(args[2]);
  });
  // Source dimensions and explicit-size overloads follow the WebGL/DOM declarations.
  // https://registry.khronos.org/webgl/specs/latest/1.0/#5.14.8
  wrap('texImage2D', (args) => {
    const target = Number(args[0]),
      storage = texture(target);
    if (!storage) return;
    let width: number, height: number, type: number;
    if (args.length === 6) {
      const source = args[5] as Record<string, number>;
      width =
        source.videoWidth ??
        source.naturalWidth ??
        source.displayWidth ??
        source.width;
      height =
        source.videoHeight ??
        source.naturalHeight ??
        source.displayHeight ??
        source.height;
      type = Number(args[4]);
    } else {
      width = Number(args[3]);
      height = Number(args[4]);
      type = Number(args[7]);
    }
    const bytes =
      Number.isFinite(width) && Number.isFinite(height)
        ? pixelBytes(Number(args[2]), type)
        : null;
    level(storage, target, Number(args[1]), width, height, bytes);
  });
  wrap('texStorage2D', (args) => {
    const target = Number(args[0]),
      storage = texture(target);
    if (!storage) return;
    replace(storage, 0, 0);
    storage.levels.clear();
    storage.immutable = Number(args[1]);
    const faces =
      target === gl.TEXTURE_CUBE_MAP
        ? Array.from(
            { length: 6 },
            (_, i) => gl.TEXTURE_CUBE_MAP_POSITIVE_X + i
          )
        : [target];
    const bytes = pixelBytes(Number(args[2]), undefined);
    for (const face of faces)
      for (let i = 0; i < storage.immutable; i++)
        level(
          storage,
          face,
          i,
          Math.max(1, Math.floor(Number(args[3]) / 2 ** i)),
          Math.max(1, Math.floor(Number(args[4]) / 2 ** i)),
          bytes
        );
  });
  wrap('generateMipmap', (args) => {
    const target = Number(args[0]),
      storage = texture(target);
    if (!storage) return;
    const faces =
      target === gl.TEXTURE_CUBE_MAP
        ? Array.from(
            { length: 6 },
            (_, i) => gl.TEXTURE_CUBE_MAP_POSITIVE_X + i
          )
        : [target];
    for (const face of faces) {
      const base = storage.levels.get(`${face}:${storage.base}`);
      if (!base) continue;
      const end = Math.min(
        storage.max,
        storage.base + Math.floor(Math.log2(Math.max(base.width, base.height))),
        storage.immutable === null ? Infinity : storage.immutable - 1
      );
      for (let i = storage.base + 1; i <= end; i++)
        level(
          storage,
          face,
          i,
          Math.max(1, Math.floor(base.width / 2 ** (i - storage.base))),
          Math.max(1, Math.floor(base.height / 2 ** (i - storage.base))),
          base.pixelBytes
        );
    }
  });
  wrap('bindRenderbuffer', (args) => {
    renderbuffer = args[1] as object | null;
  });
  for (const name of ['renderbufferStorage', 'renderbufferStorageMultisample'])
    wrap(name, (args) => {
      const storage = renderbuffer
        ? objects.renderbuffers.get(renderbuffer)
        : undefined;
      if (!storage) return;
      const multi = name === 'renderbufferStorageMultisample',
        offset = multi ? 1 : 0,
        bytes = pixelBytes(Number(args[1 + offset]), undefined);
      storage.samples = multi ? Number(args[1]) : 0;
      replace(
        storage,
        bytes === null
          ? 0
          : Number(args[2 + offset]) *
              Number(args[3 + offset]) *
              Math.max(1, multi ? Number(args[1]) : 1) *
              bytes,
        Number(bytes === null)
      );
    });
  wrap('colorMask', (args) => {
    colorMask = args.map(Boolean);
  });
  for (const name of [
    'drawElements',
    'drawArrays',
    'drawElementsInstanced',
    'drawArraysInstanced',
    'drawRangeElements',
  ])
    wrap(name, () => {
      drawCalls++;
      if (colorMask.every((value) => !value)) depthDrawCalls++;
    });
  for (const name of [
    'bufferSubData',
    'texSubImage2D',
    'blitFramebuffer',
    'clear',
  ])
    wrap(name, () => {});
  const usage = (map: Map<object, Storage>): GPUResourceUsage =>
    Object.freeze({
      count: map.size,
      bytes: [...map.values()].reduce((sum, value) => sum + value.bytes, 0),
      unknownStorage: [...map.values()].reduce(
        (sum, value) => sum + value.unknown,
        0
      ),
    });
  return {
    /** Starts a new difference interval and resets peaks to current ownership. */
    reset: (): void => {
      calls = {};
      allocatedBytes = releasedBytes = drawCalls = depthDrawCalls = 0;
      peak = currentTotal();
      targetPeak = currentTargets();
    },
    /** Returns independent immutable accounting; no GPU query or synchronization occurs. */
    snapshot: (): TerrainGPUSnapshot =>
      Object.freeze({
        calls: Object.freeze({ ...calls }),
        allocatedBytes,
        releasedBytes,
        live: Object.freeze({
          buffers: usage(objects.buffers),
          textures: usage(objects.textures),
          renderbuffers: usage(objects.renderbuffers),
          framebuffers: usage(objects.framebuffers),
        }),
        peak: Object.freeze({ ...peak }),
        targets: Object.freeze({
          live: Object.freeze(currentTargets()),
          peak: Object.freeze({ ...targetPeak }),
          textures: usage(targetTextures),
          samples: Object.freeze(
            [...objects.renderbuffers.values()].flatMap((storage) =>
              storage.samples === undefined ? [] : [storage.samples]
            )
          ),
        }),
        drawCalls,
        depthDrawCalls,
        timerQuery: Object.freeze({ supported, measured: false as const }),
      }),
    /** Removes wrappers/listeners without deleting resources; final snapshots remain readable. */
    restore: (): void => {
      if (restored) return;
      restored = true;
      for (const [name, value] of original) {
        if (value) Object.defineProperty(gl, name, value);
        else Reflect.deleteProperty(gl, name);
      }
      gl.canvas.removeEventListener('webglcontextlost', loss);
      installed.delete(gl);
    },
  };
};
interface Storage {
  bytes: number;
  unknown: number;
  readonly levels: Map<
    string,
    { width: number; height: number; pixelBytes: number | null; bytes: number }
  >;
  base: number;
  max: number;
  immutable: number | null;
  samples: number | undefined;
}
const installed = new WeakSet<WebGL2RenderingContext>();
const formatGroups: readonly (readonly [number, string])[] = [
  [1, 'R8 R8_SNORM R8UI R8I STENCIL_INDEX8'],
  [
    2,
    'R16F R16UI R16I RG8 RG8_SNORM RG8UI RG8I RGB565 RGBA4 RGB5_A1 DEPTH_COMPONENT16',
  ],
  [3, 'RGB8 SRGB8 RGB8_SNORM RGB8UI RGB8I DEPTH_COMPONENT24'],
  [
    4,
    'R32F R32UI R32I RG16F RG16UI RG16I R11F_G11F_B10F RGB9_E5 RGBA8 SRGB8_ALPHA8 RGBA8_SNORM RGBA8UI RGBA8I RGB10_A2 RGB10_A2UI DEPTH_COMPONENT32F DEPTH24_STENCIL8',
  ],
  [6, 'RGB16F RGB16UI RGB16I'],
  [8, 'RG32F RG32UI RG32I RGBA16F RGBA16UI RGBA16I DEPTH32F_STENCIL8'],
  [12, 'RGB32F RGB32UI RGB32I'],
  [16, 'RGBA32F RGBA32UI RGBA32I'],
];
