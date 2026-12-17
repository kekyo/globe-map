// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGpuTimer, type GpuSample } from './gpu-timer.ts';

/** Current ownership on a single observed WebGL context. */
export interface GpuResources {
  /** Logical RGBA8, RGBA32F, R32F and R32UI 2D bytes, including mipmaps and scene color.
   * Excludes depth, renderbuffers, buffers, Wasm and implementation overhead. */
  readonly textureBytes: number;
  /** Successfully created programs not yet deleted. */
  readonly programs: number;
}

/** Per-view counts and CPU submission time for one explicit interval. */
export interface GpuMeasurement extends GpuResources {
  /** Why the interval ended. Interrupted queries carry no elapsed time. */
  readonly status: 'complete' | 'context-lost' | 'released';
  /** Number of non-indexed draw commands. */
  readonly drawArrays: number;
  /** Number of indexed draw commands. */
  readonly drawElements: number;
  /** Number of non-indexed instanced commands. */
  readonly drawArraysInstanced: number;
  /** Number of indexed instanced commands. */
  readonly drawElementsInstanced: number;
  /** Cumulative CPU milliseconds inside the four draw calls. */
  readonly submitMs: number;
  /** Logical texture capacity when the interval began. */
  readonly textureBytesAtStart: number;
  /** Highest simultaneous logical texture capacity during this interval. */
  readonly peakTextureBytes: number;
  /** Number of successful program creations during this interval. */
  readonly programCreations: number;
  /** Number of uniform location queries during this interval. */
  readonly uniformLookups: number;
  /** GPU elapsed queries in frame order, with explicit reasons for missing durations. */
  readonly samples: readonly GpuSample[];
}

/** Handle for an interval created by one observed view. */
export interface GpuMeasurementSession {
  /** Stops counting immediately and waits asynchronously for submitted queries.
   * @returns The same measurement on repeated calls, including after context loss or release. */
  readonly stop: () => Promise<GpuMeasurement>;
}

type Draw =
  | 'drawArrays'
  | 'drawElements'
  | 'drawArraysInstanced'
  | 'drawElementsInstanced';
interface Texture {
  readonly width: number;
  readonly height: number;
  readonly pixelBytes: number;
  readonly bytes: number;
}

/** Measures the display's shape packets and reference imagery on a dedicated
 * benchmark context. Depth, renderbuffer and driver allocations are excluded.
 * @param gl Context owned exclusively by the view. The original methods remain unchanged.
 * @returns A private WebGL facade, frame hooks and view-local observation controls. */
export const createGpuObservation = (gl: WebGL2RenderingContext) => {
  const entries = new Map<WebGLTexture, Texture>();
  const bindings = new Map<number, WebGLTexture | null>();
  const programs = new Set<WebGLProgram>();
  let unit: number = gl.TEXTURE0,
    textureBytes = 0;
  let lost = false,
    disposed = false;
  const resources = (): GpuResources => ({
    textureBytes,
    programs: programs.size,
  });
  const counters = () => ({
    drawArrays: 0,
    drawElements: 0,
    drawArraysInstanced: 0,
    drawElementsInstanced: 0,
    submitMs: 0,
    textureBytesAtStart: textureBytes,
    peakTextureBytes: textureBytes,
    programCreations: 0,
    uniformLookups: 0,
  });
  let recording: ReturnType<typeof counters> | undefined;
  let timer: ReturnType<typeof createGpuTimer> | undefined;
  let interrupt: ((reason: 'context-lost' | 'released') => void) | undefined;
  const allocate = (
    width: number,
    height: number,
    pixelBytes: number,
    levels: number
  ) => {
    const texture = bindings.get(unit);
    if (!texture) return;
    let w = width,
      h = height,
      bytes = 0;
    for (let i = 0; i < levels; i++) {
      bytes += w * h * pixelBytes;
      if (w === 1 && h === 1) break;
      w = Math.max(1, Math.floor(w / 2));
      h = Math.max(1, Math.floor(h / 2));
    }
    textureBytes += bytes - (entries.get(texture)?.bytes ?? 0);
    entries.set(texture, { width, height, pixelBytes, bytes });
    if (recording)
      recording.peakTextureBytes = Math.max(
        recording.peakTextureBytes,
        textureBytes
      );
  };
  const draw =
    (name: Draw) =>
    (...args: number[]) => {
      const current = recording;
      if (!current) return Reflect.apply(gl[name], gl, args);
      const start = performance.now();
      Reflect.apply(gl[name], gl, args);
      current.submitMs += performance.now() - start;
      current[name]++;
    };
  const tracked: Partial<WebGL2RenderingContext> = {
    drawArrays: draw('drawArrays'),
    drawElements: draw('drawElements'),
    drawArraysInstanced: draw('drawArraysInstanced'),
    drawElementsInstanced: draw('drawElementsInstanced'),
    activeTexture: (next) => {
      gl.activeTexture(next);
      unit = next;
    },
    bindTexture: (target, texture) => {
      gl.bindTexture(target, texture);
      if (target === gl.TEXTURE_2D) bindings.set(unit, texture);
    },
    texStorage2D: (target, levels, format, width, height) => {
      gl.texStorage2D(target, levels, format, width, height);
      if (target !== gl.TEXTURE_2D) return;
      if (format === gl.RGBA32F) allocate(width, height, 16, levels);
      else if (format === gl.RGBA8 || format === gl.R32F || format === gl.R32UI)
        allocate(width, height, 4, levels);
    },
    texImage2D: (...args: unknown[]) => {
      Reflect.apply(gl.texImage2D, gl, args);
      if (args[0] !== gl.TEXTURE_2D || args[1] !== 0 || args[2] !== gl.RGBA)
        return;
      // Raster tiles use ImageBitmap; glyph images use a canvas.
      if (args.length === 6 && args[4] === gl.UNSIGNED_BYTE) {
        const image = args[5] as ImageBitmap | HTMLCanvasElement;
        allocate(image.width, image.height, 4, 1);
      } else if (args.length >= 9 && args[7] === gl.UNSIGNED_BYTE)
        allocate(Number(args[3]), Number(args[4]), 4, 1);
    },
    generateMipmap: (target) => {
      gl.generateMipmap(target);
      const texture = bindings.get(unit);
      const entry = texture && entries.get(texture);
      if (target === gl.TEXTURE_2D && entry)
        allocate(
          entry.width,
          entry.height,
          entry.pixelBytes,
          1 + Math.floor(Math.log2(Math.max(entry.width, entry.height)))
        );
    },
    deleteTexture: (texture) => {
      gl.deleteTexture(texture);
      if (!texture) return;
      textureBytes -= entries.get(texture)?.bytes ?? 0;
      entries.delete(texture);
      for (const [key, bound] of bindings)
        if (bound === texture) bindings.delete(key);
    },
    createProgram: () => {
      const program = gl.createProgram();
      if (program) {
        programs.add(program);
        if (recording) recording.programCreations++;
      }
      return program;
    },
    deleteProgram: (program) => {
      gl.deleteProgram(program);
      if (program) programs.delete(program);
    },
    getUniformLocation: (program, name) => {
      if (recording) recording.uniformLookups++;
      return gl.getUniformLocation(program, name);
    },
  };
  // WebGL's native accessors and methods require the original context as receiver.
  // Do not patch the application's context, even during an active measurement.
  const methods = new Map<PropertyKey, unknown>();
  const context = new Proxy(gl, {
    get: (target, key) => {
      if (Object.hasOwn(tracked, key)) return Reflect.get(tracked, key);
      if (methods.has(key)) return methods.get(key);
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      const method = value.bind(target);
      methods.set(key, method);
      return method;
    },
  });
  const start = (timeoutMs = 5000): GpuMeasurementSession => {
    if (lost || disposed)
      throw new Error('GPU observation needs a live context.');
    if (interrupt) throw new Error('GPU measurement is active or draining.');
    let frame: number | undefined;
    const owner = createGpuTimer(
      gl,
      {
        now: () => performance.now(),
        nextFrame: async () =>
          await new Promise<void>((resolve) => {
            frame = requestAnimationFrame(() => {
              frame = undefined;
              resolve();
            });
          }),
        scheduleTimeout: (callback, ms) => {
          const id = setTimeout(callback, ms);
          return () => {
            clearTimeout(id);
            if (frame !== undefined) cancelAnimationFrame(frame);
          };
        },
      },
      timeoutMs
    );
    const stats = counters();
    recording = stats;
    timer = owner;
    let status: GpuMeasurement['status'] = 'complete';
    let final: GpuResources | undefined;
    const freeze = () => {
      if (final) return;
      final = resources();
      recording = undefined;
      timer = undefined;
    };
    const cancel = (reason: 'context-lost' | 'released') => {
      freeze();
      status = reason;
      interrupt = undefined;
      owner.dispose();
    };
    interrupt = cancel;
    const finish = async (): Promise<GpuMeasurement> => {
      freeze();
      try {
        const samples = await owner.drain();
        return { ...stats, ...final!, status, samples };
      } finally {
        owner.dispose();
        // A restored context may already be measuring its own frames.
        if (interrupt === cancel) interrupt = undefined;
      }
    };
    let result: Promise<GpuMeasurement> | undefined;
    return { stop: async () => await (result ??= finish()) };
  };
  const reset = (reason: 'context-lost' | 'released') => {
    interrupt?.(reason);
    bindings.clear();
    entries.clear();
    programs.clear();
    unit = gl.TEXTURE0;
    textureBytes = 0;
  };
  return {
    context,
    resources,
    start,
    begin: (at: number) => {
      timer?.poll();
      timer?.begin(at);
    },
    end: () => timer?.end(),
    lose: () => {
      lost = true;
      reset('context-lost');
    },
    restore: () => {
      lost = false;
    },
    dispose: () => {
      disposed = true;
      reset('released');
    },
  };
};
