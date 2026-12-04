// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createObservedTestView } from './globe-fixture.ts';
import { attachPointerControls } from '../src/controls.ts';
import type { FrameMeasurement } from '../src/measurement.ts';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const gl = canvas.getContext('webgl2', { antialias: false })!;
// These sets observe actual WebGL handles, including implicit context-loss release.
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
  for (const handles of Object.values(gpu)) handles.clear();
});
const initial = { lng: 0, lat: 20, z: 3_000_000, bearing: 0, pitch: 0 };
const errors: string[] = [];
window.addEventListener('error', (event) => errors.push(event.message));
let frames: FrameMeasurement[] = [],
  active = false;
const observed = await createObservedTestView(
  canvas,
  {
    wasm: 'scalar',
    antialias: false,
    view: initial,
    quality: { maxPixelRatio: 1 },
    stars: { enabled: false },
    lighting: { mode: 'none' },
  },
  (frame) => {
    if (active && frame) frames.push(frame);
  },
  () => {}
);
const { map } = observed;
map.on('error', (error) => errors.push(error.message));
const point = map.unproject({ x: 360, y: 240 })!;
if (!point) throw new Error('Initial anchor is outside the globe.');
const source = map.data.addSource({ id: 'anchor', type: 'points' });
const icon = await map.data.addIcon({
  id: 'white',
  image: new ImageData(new Uint8ClampedArray([255, 255, 255, 255]), 1, 1),
});
map.addLayer({
  id: 'anchor',
  type: 'icons',
  source,
  style: {
    image: icon,
    width: 24,
    height: 18,
    anchor: [0.5, 0.5],
    color: [0, 1, 1, 1],
  },
});
source.add([{ id: 'anchor', ...point, z: 0 }]);
const inputs: {
  type: string;
  trusted: boolean;
  x: number;
  y: number;
  buttons: number;
  pointerId: number;
  captured: boolean;
  focused: boolean;
  control: boolean;
  shift: boolean;
  before: Record<string, number>;
  after: Record<string, number>;
}[] = [];
let before: Record<string, number> = {},
  pointer = 0;
const signal = new AbortController();
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel']) {
  canvas.addEventListener(
    type,
    (event) => {
      if (type === 'pointerdown') pointer = (event as PointerEvent).pointerId;
      if (active) before = observed.controlsStatistics();
    },
    { capture: true, signal: signal.signal }
  );
}
const controls = attachPointerControls(map, canvas);
let expectedInput:
  { type: string; x: number; y: number; delivered: () => void } | undefined;
for (const type of [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'gotpointercapture',
  'lostpointercapture',
  'wheel',
]) {
  canvas.addEventListener(
    type,
    (event) => {
      if (!active) return;
      const input = event as PointerEvent;
      inputs.push({
        type,
        trusted: event.isTrusted,
        x: input.clientX,
        y: input.clientY,
        buttons: input.buttons,
        pointerId: input.pointerId,
        captured: canvas.hasPointerCapture(pointer),
        focused: document.hasFocus(),
        control: input.ctrlKey,
        shift: input.shiftKey,
        before,
        after: observed.controlsStatistics(),
      });
      if (
        event.isTrusted &&
        expectedInput?.type === type &&
        (type !== 'pointermove' ||
          (input.buttons === 1 &&
            input.pointerId === pointer &&
            canvas.hasPointerCapture(pointer))) &&
        expectedInput.x === input.clientX &&
        expectedInput.y === input.clientY
      ) {
        expectedInput.delivered();
        expectedInput = undefined;
      }
    },
    { signal: signal.signal }
  );
}
const marker = document.querySelector<HTMLDivElement>('#phase')!;
const bits = Array.from({ length: 5 }, (_, bit) => {
  const node = document.createElement('span');
  node.style.cssText = `left:${bit * 8}px;top:8px;height:24px`;
  marker.append(node);
  return node;
});
const presence = document.createElement('span');
presence.style.cssText = 'left:0;top:0;height:8px';
marker.append(presence);
const phase = (value: number | null) => {
  presence.hidden = value === null;
  for (const [bit, node] of bits.entries())
    node.hidden = value === null || !(value & (1 << bit));
};
phase(null);
const idle = async (action: () => void) => {
  await new Promise<void>((done) => {
    const off = map.on('idle', () => {
      off();
      done();
    });
    action();
    map.resize();
  });
};
const snapshot = () => {
  const pixels = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(
    0,
    0,
    canvas.width,
    canvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels
  );
  let hash = 2166136261,
    count = 0,
    x = 0,
    y = 0;
  for (let at = 0; at < pixels.length; ++at)
    hash = Math.imul(hash ^ pixels[at], 16777619);
  for (let py = 0; py < canvas.height; ++py)
    for (let px = 0; px < canvas.width; ++px) {
      const at = (py * canvas.width + px) * 4;
      if (pixels[at] < 40 && pixels[at + 1] > 200 && pixels[at + 2] > 200) {
        ++count;
        x += px;
        y += canvas.height - py - 1;
      }
    }
  return {
    view: map.getView(),
    projected: map.project(point),
    hash,
    cyan: count ? { x: x / count, y: y / count, count } : null,
    rendering: map.getRenderingInfo(),
    glError: gl.getError(),
    errors: [...errors],
    controls: observed.controlsStatistics(),
    geometry: observed.geometryStatistics(),
    resources: observed.resources(),
    gpu: Object.fromEntries(
      Object.entries(gpu).map(([key, set]) => [key, set.size])
    ),
    frame: frames.at(-1) ?? null,
  };
};
const sample = async (index: number) => {
  await idle(() => {});
  const value = snapshot();
  phase(index);
  // Hold a painted phase over three 25 fps capture periods, independently of
  // the display refresh rate. This is video content duration, not idle polling.
  const start = await new Promise<number>(requestAnimationFrame);
  while ((await new Promise<number>(requestAnimationFrame)) - start < 120) {}
  return { index, ...value };
};
let inputDelivered: Promise<Awaited<ReturnType<typeof sample>> | null> =
  Promise.resolve(null);
let start = observed.controlsStatistics();
const api = {
  async start(recording: boolean) {
    phase(null);
    active = false;
    observed.setRecording(recording);
    await idle(() => map.setView(initial));
    frames = [];
    inputs.length = 0;
    start = observed.controlsStatistics();
    active = true;
    return { start, point, box: canvas.getBoundingClientRect().toJSON() };
  },
  before: () => phase(null),
  expectInput(type: string, x: number, y: number, index: number | null) {
    // Capture this input's settled frame in the page. Another native move can
    // reach the canvas before the MCP driver asks for its observation.
    phase(null);
    inputDelivered = (async () => {
      await new Promise<void>((delivered) => {
        expectedInput = { type, x, y, delivered };
      });
      return index === null ? null : await sample(index);
    })();
  },
  inputDelivered: () => inputDelivered,
  async reset() {
    phase(null);
    await idle(() => map.setView(initial));
  },
  sample,
  // MCP's public vision tools expose real pointer capture, but no held-key API.
  // Like the application integration driver, modifier moves are DOM events on
  // that captured pointer. They are deliberately recorded as isTrusted=false.
  modifier(
    mode: 'pitch' | 'rotation',
    type: 'pointerdown' | 'pointermove',
    x: number,
    y: number
  ) {
    if (!canvas.hasPointerCapture(pointer))
      throw new Error('Expected real pointer capture.');
    if (type === 'pointerdown')
      canvas.dispatchEvent(
        new PointerEvent('pointercancel', {
          pointerId: pointer,
          pointerType: 'mouse',
          isPrimary: true,
        })
      );
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerId: pointer,
        pointerType: 'mouse',
        isPrimary: true,
        buttons: 1,
        button: 0,
        clientX: x,
        clientY: y,
        ctrlKey: mode === 'pitch',
        shiftKey: mode === 'rotation',
      })
    );
  },
  async restore() {
    phase(null);
    const extension = gl.getExtension('WEBGL_lose_context')!;
    await new Promise<void>((done) => {
      canvas.addEventListener('webglcontextlost', () => done(), { once: true });
      extension.loseContext();
    });
    await new Promise(requestAnimationFrame);
    await idle(() => extension.restoreContext());
  },
  finish() {
    active = false;
    return {
      start,
      end: observed.controlsStatistics(),
      inputs: [...inputs],
      frames: [...frames],
    };
  },
  dispose() {
    active = false;
    controls.release();
    signal.abort();
    map.release();
    return {
      resources: observed.resources(),
      gpu: Object.fromEntries(
        Object.entries(gpu).map(([key, set]) => [key, set.size])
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
      gpu: debug
        ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      inputBoundary:
        'MCP trusted pan/wheel and real pointer capture; modifier down/moves use DOM PointerEvent, not trusted keyboard input.',
    };
  },
};
Object.assign(globalThis, { controlsRuntime: api });

/** One explicit stable rendered sample from the pointer runtime driver. */
export type ControlsRuntimeSample = Awaited<ReturnType<typeof api.sample>>;
