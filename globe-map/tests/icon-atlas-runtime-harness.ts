// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createObservedTestView } from './globe-fixture.ts';
import type { FrameMeasurement, InputMeasurement } from '../src/measurement.ts';
import type { IconImage, PointSource } from '../src/types.ts';
import type { IconLayer } from '../src/icon-types.ts';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const gl = canvas.getContext('webgl2', { antialias: false })!;
const gpu = Object.fromEntries(
  [
    'Buffer',
    'Texture',
    'VertexArray',
    'Framebuffer',
    'Renderbuffer',
    'Program',
    'Shader',
  ].map((name) => [name, new Set<unknown>()])
);
for (const [name, handles] of Object.entries(gpu)) {
  const target = gl as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const create = target[`create${name}`].bind(gl),
    destroy = target[`delete${name}`].bind(gl);
  target[`create${name}`] = (...args) => {
    const handle = create(...args);
    if (handle) handles.add(handle);
    return handle;
  };
  target[`delete${name}`] = (handle) => {
    handles.delete(handle);
    return destroy(handle);
  };
}
canvas.addEventListener('webglcontextlost', () => {
  // WebGL implicitly releases every old-context handle.
  for (const handles of Object.values(gpu)) handles.clear();
});
const storage: number[][] = [],
  uploads: number[][] = [];
const allocate = gl.texStorage2D.bind(gl),
  upload = gl.texSubImage2D.bind(gl);
gl.texStorage2D = (...args) => {
  // Only atlas pages have these dimensions; the scene target is 600 by 400.
  if ((args[3] === 64 || args[3] === 128) && args[4] === 64)
    storage.push([args[3], args[4]]);
  allocate(...args);
};
gl.texSubImage2D = ((...args: Parameters<typeof gl.texSubImage2D>) => {
  uploads.push([
    Number(args[2]),
    Number(args[3]),
    Number(args[4]),
    Number(args[5]),
  ]);
  Reflect.apply(upload, gl, args);
}) as typeof gl.texSubImage2D;

const marker = document.querySelector<HTMLDivElement>('#phase')!;
const bits = Array.from({ length: 3 }, (_, bit) => {
  const node = document.createElement('span');
  node.style.cssText = `left:${bit * 8}px;top:8px;height:24px`;
  marker.append(node);
  return node;
});
const presence = document.createElement('span');
presence.style.cssText = 'left:0;top:0;height:8px';
marker.append(presence);
const phase = (index: number | null) => {
  presence.hidden = index === null;
  for (const [bit, node] of bits.entries())
    node.hidden = index === null || !(index & (1 << bit));
};
phase(null);

type Observed = Awaited<ReturnType<typeof createObservedTestView>>;
let observed: Observed | undefined;
let sources: PointSource[] = [],
  images: IconImage[] = [],
  layers: IconLayer[] = [];
let frames: FrameMeasurement[] = [],
  errors: string[] = [];
let inputs: { id: string; measurement: InputMeasurement | null }[] = [];
let nextPhase = 0;
const current = (): Observed => {
  if (!observed) throw new Error('No active atlas scene.');
  return observed;
};
const idle = async (action: () => void) => {
  const { map } = current();
  await new Promise<void>((done) => {
    const off = map.on('idle', () => {
      off();
      done();
    });
    action();
    map.resize();
  });
};
const pixels = (size: number, color: readonly number[]): ImageData => {
  const image = new ImageData(size, size);
  for (let at = 0; at < image.data.length; at += 4) image.data.set(color, at);
  return image;
};
const add = async (slot: number, id: string, data: ImageData) => {
  const owner = current();
  // This ImageData path completes native admission and upload synchronously;
  // the returned Promise does not contain network or bitmap decoding work.
  const measured = owner.measureInput(() =>
    owner.map.data.addIcon({ id, image: data })
  );
  images[slot] = await measured.value;
  inputs.push({ id, measurement: measured.measurement ?? null });
  layers[slot] = owner.map.addLayer({
    id: `layer-${slot}`,
    type: 'icons',
    source: sources[slot],
    style: { image: images[slot], width: 64, height: 64, anchor: [0.5, 0.5] },
  });
};
const snapshot = () => {
  const owner = current();
  const rgba = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(
    0,
    0,
    canvas.width,
    canvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    rgba
  );
  let hash = 2166136261;
  for (const value of rgba) hash = Math.imul(hash ^ value, 16777619);
  const at = (x: number, y: number) =>
    Array.from(
      rgba.slice(
        ((canvas.height - y - 1) * canvas.width + x) * 4,
        ((canvas.height - y - 1) * canvas.width + x) * 4 + 4
      )
    );
  // The video is downscaled by two, then samples a 5x5 region. Compare its
  // median with the matching 10x10 raw region, not a point on a grid line.
  const videoRegions = [
    [180, 184],
    [180, 216],
    [300, 200],
    [420, 200],
  ].map(([x, y]) => {
    const channels: number[][] = [[], [], []];
    for (let dy = -4; dy < 6; dy++)
      for (let dx = -4; dx < 6; dx++) {
        const offset =
          ((canvas.height - y - dy - 1) * canvas.width + x + dx) * 4;
        for (let channel = 0; channel < 3; channel++)
          channels[channel].push(rgba[offset + channel]);
      }
    return channels.map((values) => values.sort((a, b) => a - b)[50]);
  });
  return {
    hash,
    videoRegions,
    samples: {
      top: at(180, 184),
      bottom: at(180, 216),
      middle: at(300, 200),
      right: at(420, 200),
    },
    view: owner.map.getView(),
    rendering: owner.map.getRenderingInfo(),
    glError: gl.getError(),
    errors: [...errors],
    atlas: owner.atlasStatistics(),
    resources: owner.resources(),
    gpu: Object.fromEntries(
      Object.entries(gpu).map(([name, set]) => [name, set.size])
    ),
    geometry: owner.geometryStatistics(),
    packets: owner.packetStatistics(),
    frame: frames.at(-1) ?? null,
  };
};
const api = {
  async start(recording: boolean) {
    if (observed)
      throw new Error(
        'Dispose the previous scene before starting another pass.'
      );
    phase(null);
    frames = [];
    errors = [];
    inputs = [];
    storage.length = uploads.length = 0;
    nextPhase = 0;
    images = [];
    layers = [];
    observed = await createObservedTestView(
      canvas,
      {
        wasm: 'simd',
        antialias: false,
        view: { lng: 0, lat: 20, z: 3_000_000, bearing: 0, pitch: 0 },
        quality: { maxPixelRatio: 1 },
        stars: { enabled: false },
        lighting: { mode: 'none' },
      },
      (frame) => {
        if (frame) frames.push(frame);
      },
      () => {}
    );
    const owner = observed;
    owner.map.on('error', (error) => errors.push(error.message));
    owner.setRecording(recording);
    owner.resetAtlasPeaks();
    sources = [180, 300, 420].map((x, index) => {
      const source = owner.map.data.addSource({
        id: `source-${index}`,
        type: 'points',
      });
      const point = owner.map.unproject({ x, y: 200 });
      if (!point) throw new Error('Expected a visible surface point.');
      source.add([{ id: 1, ...point, z: 0 }]);
      return source;
    });
    await idle(() => {});
    frames = [];
    return {
      start: owner.atlasStatistics(),
      resources: owner.resources(),
      background: snapshot().samples,
    };
  },
  async step(index: number) {
    if (index !== nextPhase++)
      throw new Error('Atlas phases must run in order.');
    phase(null);
    const owner = current(),
      before = owner.atlasStatistics();
    const storageStart = storage.length,
      uploadStart = uploads.length,
      frameStart = frames.length;
    if (index === 0) {
      const asymmetric = pixels(4, [0, 255, 255, 255]);
      for (
        let at = asymmetric.data.length / 2;
        at < asymmetric.data.length;
        at += 4
      )
        asymmetric.data.set([255, 255, 0, 255], at);
      await add(0, 'asymmetric', asymmetric);
      // Input is borrowed only during registration, never during later restoration.
      asymmetric.data.fill(0);
    } else if (index === 1)
      await add(1, 'replaceable', pixels(4, [255, 0, 255, 255]));
    else if (index === 2) await add(2, 'grown', pixels(64, [0, 255, 0, 128]));
    else if (index === 3) {
      layers[1].release();
      images[1].release();
    } else if (index === 4)
      await add(1, 'replaceable', pixels(4, [0, 0, 255, 255]));
    else if (index === 6) {
      const extension = gl.getExtension('WEBGL_lose_context')!;
      await new Promise<void>((done) => {
        canvas.addEventListener('webglcontextlost', () => done(), {
          once: true,
        });
        extension.loseContext();
      });
      await new Promise(requestAnimationFrame);
      await idle(() => extension.restoreContext());
    }
    await idle(() => {});
    const value = snapshot();
    phase(index);
    // A rendered phase is held through multiple 25 fps capture periods. Presence
    // in decoded frames, rather than this duration, decides video completeness.
    const start = await new Promise<number>(requestAnimationFrame);
    while ((await new Promise<number>(requestAnimationFrame)) - start < 160) {}
    return {
      index,
      before,
      ...value,
      storage: storage.slice(storageStart),
      uploads: uploads.slice(uploadStart),
      intervalFrames: frames.slice(frameStart),
    };
  },
  finish: () => ({
    inputs: [...inputs],
    frames: [...frames],
    end: current().atlasStatistics(),
  }),
  dispose() {
    phase(null);
    if (!observed) return;
    const owner = current();
    owner.map.release();
    observed = undefined;
    sources = [];
    images = [];
    layers = [];
    return {
      resources: owner.resources(),
      gpu: Object.fromEntries(
        Object.entries(gpu).map(([name, set]) => [name, set.size])
      ),
    };
  },
  metadata() {
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      utc: new Date().toISOString(),
      userAgent: navigator.userAgent,
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
      box: canvas.getBoundingClientRect().toJSON(),
      wasm: 'simd',
      antialias: false,
      gpu: debug
        ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      scope:
        'Icon atlas image ownership and rendering; no terrain mesh or image packet workload.',
    };
  },
};
Object.assign(globalThis, { iconAtlasRuntime: api });

/** Explicit stable rendered atlas phase, separate from registration input intervals. */
export type IconAtlasRuntimeSample = Awaited<ReturnType<typeof api.step>>;
/** Whole pass ownership after map disposal; peak fields retain historical maxima. */
export type IconAtlasRuntimeReleased = NonNullable<
  ReturnType<typeof api.dispose>
>;
