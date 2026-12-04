// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createObservedTestView } from './globe-fixture.ts';
import type {
  GlobeMap,
  RasterLayer,
  PointSource,
  RasterSource,
  WasmVariant,
} from '../src/types.ts';
import type { FrameMeasurement } from '../src/measurement.ts';
import { createTerrainGPUProbe } from './terrain-gpu-probe.ts';

let canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
let map: GlobeMap, cloud: RasterLayer, second: RasterLayer, points: PointSource;
let frame: FrameMeasurement | undefined;
let observations:
  Awaited<ReturnType<typeof createObservedTestView>> | undefined;
const urls: string[] = [];
const errors: string[] = [];
let gpuProbe: ReturnType<typeof createTerrainGPUProbe> | undefined;
const pixel = (x: number, y: number) => {
  const gl = canvas.getContext('webgl2')!;
  const data = new Uint8Array(4);
  gl.readPixels(
    x,
    canvas.height - y - 1,
    1,
    1,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data
  );
  return Array.from(data);
};
const settle = async (action: () => void) =>
  await new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    action();
    map.resize();
  });
const configure = async (
  height: number,
  altitude: number,
  pitch: number,
  shared: boolean
) => {
  await settle(() => {
    cloud.setPlacement({ mode: 'constant', heightMeters: height });
    second.setState({ visible: shared });
    map.setView({ z: altitude, pitch });
  });
  for (const [id, value] of [
    ['height', height],
    ['camera', altitude],
    ['pitch', pitch],
  ] as const)
    document.querySelector<HTMLInputElement>(`#${id}`)!.value = String(value);
  const result = {
    height,
    view: map.getView(),
    center: pixel(canvas.width / 2, canvas.height / 2),
    top: pixel(canvas.width / 2, 10),
    point: points.getPoint('fixed'),
    frame,
    errors: [...errors],
  };
  document.querySelector('#status')!.textContent = JSON.stringify(
    result,
    null,
    2
  );
  return result;
};
const mountInternal = async (
  wasm: WasmVariant,
  antialias: boolean,
  maxPixelRatio: number,
  inspect: boolean
) => {
  map?.release();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  observations = undefined;
  gpuProbe?.restore();
  gpuProbe = undefined;
  const nextCanvas = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(nextCanvas);
  canvas = nextCanvas;
  errors.length = 0;
  if (inspect)
    gpuProbe = createTerrainGPUProbe(
      canvas.getContext('webgl2', { alpha: false, antialias })!
    );
  const observed = await createObservedTestView(
    canvas,
    {
      wasm,
      antialias,
      // Each sweep frame measures the surface at one prescribed eye height.
      cameraMotion: false,
      view: { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
      quality: { maxPixelRatio },
      stars: { enabled: false },
    },
    (value) => {
      frame = value;
    },
    () => {}
  );
  map = observed.map;
  observations = observed;
  observed.setRecording(true);
  map.on('error', (error) => errors.push(error.message));
  const source = async (id: string, color: string) => {
    const image = new OffscreenCanvas(256, 256),
      context = image.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, 256, 256);
    const url = URL.createObjectURL(await image.convertToBlob());
    urls.push(url);
    return map.data.addSource({
      id,
      type: 'raster-xyz',
      tilingScheme: 'equirectangular',
      urlTemplate: `${url}#{z}/{x}/{y}`,
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
  };
  const ground = await source('ground', '#002040');
  map.addLayer({ id: 'ground', type: 'raster', source: ground });
  const image = await source('cloud', 'rgba(255,255,255,0.5)');
  second = map.addLayer({
    id: 'second',
    type: 'raster',
    source: image,
    visible: false,
    placement: { mode: 'constant', heightMeters: 0 },
  });
  cloud = map.addLayer({
    id: 'cloud',
    type: 'raster',
    source: image,
    placement: { mode: 'constant' },
  });
  points = map.data.addSource({ id: 'points', type: 'points' });
  points.add([{ id: 'fixed', lng: 0, lat: 0, z: 0 }]);
  return await configure(5000, 10000, 0, false);
};
const mount = async (wasm: WasmVariant, antialias: boolean) =>
  await mountInternal(wasm, antialias, 1, false);
const ready = mount('scalar', true);
const sweep = async (pitch: number) => {
  const heights = [
    6000, 5500, 5200, 5100, 5050, 5020, 5010, 5001, 5000.5, 5000.2, 5000.1,
    5000, 4999.9, 4999.8, 4999.5, 4999, 4990, 4980, 4950, 4900, 4800, 4500,
    4000,
  ];
  const samples = [];
  for (const altitude of [...heights, ...heights.slice(0, -1).reverse()]) {
    const result = await configure(5000, altitude, pitch, false);
    const gl = canvas.getContext('webgl2')!,
      bytes = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(
      0,
      0,
      canvas.width,
      canvas.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      bytes
    );
    let maximumRed = 0;
    for (let i = 0; i < bytes.length; i += 4)
      maximumRed = Math.max(maximumRed, bytes[i]);
    samples.push({
      ...result,
      maximumRed,
      glError: gl.getError(),
      ground: map.unproject({ x: 300, y: 200 }),
    });
  }
  return samples;
};
const restore = async () => {
  const gl = canvas.getContext('webgl2')!,
    extension = gl.getExtension('WEBGL_lose_context')!;
  await new Promise<void>((resolve) => {
    const off = map.on('contextlost', () => {
      off();
      resolve();
    });
    extension.loseContext();
  });
  await new Promise(requestAnimationFrame);
  await settle(() => extension.restoreContext());
  return {
    center: pixel(300, 200),
    placement: cloud.getState().placement,
    errors: [...errors],
  };
};

// Opt-in real-display regression for successive private-shell borrowers. The
// original mount/configure and single-shell crossing sweep stay independent.
let sharingState:
  | {
      red: RasterLayer;
      blue: RasterLayer | undefined;
      blueHeightMeters: 2000 | 5000;
      clear: RasterLayer | undefined;
      gap: RasterLayer | undefined;
      redSource: RasterSource;
      blueSource: RasterSource;
      clearSource: RasterSource;
      gapSource: RasterSource;
    }
  | undefined;

/** Starts a configured fixture; no timing or physical allocation claim is made.
 * @param wasm Native implementation.
 * @param antialias Context antialiasing.
 * @param maxPixelRatio Rendering limit.
 * @param inspect Installs the logical resource probe before renderer creation.
 * @returns Completes after the single red shell settles; phase methods return observations. */
const mountSharingInternal = async (
  wasm: WasmVariant,
  antialias: boolean,
  maxPixelRatio: number,
  inspect: boolean
) => {
  sharingState = undefined;
  await mountInternal(wasm, antialias, maxPixelRatio, inspect);
  await settle(() => {
    cloud.setState({ visible: false });
    second.setState({ visible: false });
    map.setView({ lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 });
  });
  const imageSource = async (id: string, color: string, filledRows: number) => {
    const image = new OffscreenCanvas(256, 256),
      context = image.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, 256, filledRows);
    const url = URL.createObjectURL(await image.convertToBlob());
    urls.push(url);
    return map.data.addSource({
      id,
      type: 'raster-xyz',
      tilingScheme: 'equirectangular',
      urlTemplate: url + '#{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
  };
  const redSource = await imageSource('sharing-red-image', '#ff0000', 256);
  const blueSource = await imageSource('sharing-blue-image', '#0000ff', 256);
  const clearSource = await imageSource('sharing-clear-image', '#0000ff', 0);
  const gapSource = await imageSource('sharing-gap-image', '#0000ff', 128);
  await settle(() => {
    const red = map.addLayer({
      id: 'sharing-red',
      type: 'raster',
      source: redSource,
      opacity: 0.5,
      placement: { mode: 'constant', heightMeters: 5000 },
    });
    sharingState = {
      red,
      blue: undefined,
      blueHeightMeters: 2000,
      clear: undefined,
      gap: undefined,
      redSource,
      blueSource,
      clearSource,
      gapSource,
    };
  });
};
/** Starts the original fixed scalar/no-AA display fixture.
 * @returns Completes after the single red shell settles. */
const mountSharing = async () => {
  await mountSharingInternal('scalar', false, 1, false);
  const view = map.getView();
  document.querySelector<HTMLInputElement>('#camera')!.value = String(view.z);
  document.querySelector<HTMLInputElement>('#pitch')!.value = String(
    view.pitch
  );
  document.querySelector('#status')!.textContent = JSON.stringify(
    { view },
    null,
    2
  );
};

/** Mounts the opt-in lifecycle fixture with explicit backend, AA and DPR limit.
 * @param wasm Native implementation to exercise.
 * @param antialias Requested context antialiasing.
 * @param maxPixelRatio Rendering limit; actual devicePixelRatio is left intact.
 * @param equalHeight Whether the later blue member also uses the red shell's 5000 m height.
 * @returns Completes after the first private shell is visible. */
const mountLifecycle = async (
  wasm: WasmVariant,
  antialias: boolean,
  maxPixelRatio: number,
  equalHeight: boolean
) => {
  canvas.style.width = '600px';
  canvas.style.height = '400px';
  await mountSharingInternal(wasm, antialias, maxPixelRatio, true);
  if (!sharingState)
    throw new Error('The private-shell fixture was not initialized.');
  sharingState.blueHeightMeters = equalHeight ? 5000 : 2000;
  document.querySelector<HTMLInputElement>('#camera')!.value = '12000000';
  return { ready: true };
};

/** Runs one declared lifecycle operation and captures pixels before presentation.
 * @param phase Ordered lifecycle phase.
 * @returns Detached display, public state and logical GL resource observations. */
const lifecyclePhase = async (phase: string) => {
  const state = sharingState,
    probe = gpuProbe,
    observed = observations;
  if (!state || !probe || !observed)
    throw new Error('Mount the lifecycle fixture first.');
  probe.reset();
  let loss:
    | { resources: ReturnType<typeof probe.snapshot>; contextLost: boolean }
    | undefined;
  if (phase === 'restore') {
    const gl = canvas.getContext('webgl2')!,
      extension = gl.getExtension('WEBGL_lose_context');
    if (!extension)
      throw new Error('WEBGL_lose_context is required for the lifecycle test.');
    await new Promise<void>((resolve) => {
      const off = map.on('contextlost', () => {
        off();
        resolve();
      });
      extension.loseContext();
    });
    loss = {
      resources: probe.snapshot(),
      contextLost: map.getRenderingInfo().contextLost,
    };
    await new Promise(requestAnimationFrame);
    await settle(() => extension.restoreContext());
  } else
    await settle(() => {
      switch (phase) {
        case 'single':
        case 'idle':
          break;
        case 'both':
          state.blue = map.addLayer({
            id: 'sharing-blue',
            type: 'raster',
            source: state.blueSource,
            opacity: 0.5,
            placement: {
              mode: 'constant',
              heightMeters: state.blueHeightMeters,
            },
          });
          break;
        case 'resize-small':
          canvas.style.width = '480px';
          canvas.style.height = '320px';
          break;
        case 'resize-large':
          canvas.style.width = '600px';
          canvas.style.height = '400px';
          break;
        case 'ratio-one':
          map.setQuality({ maxPixelRatio: 1 });
          break;
        case 'ratio-two':
          map.setQuality({ maxPixelRatio: 2 });
          break;
        case 'hide-blue':
          state.blue!.setState({ visible: false });
          break;
        case 'hide-all':
          state.red.setState({ visible: false });
          break;
        case 'show-both':
          state.red.setState({ visible: true });
          state.blue!.setState({ visible: true });
          break;
        case 'remove-blue':
          map.removeLayer('sharing-blue');
          state.blue = undefined;
          break;
        case 'remove-all':
          map.removeLayer('sharing-red');
          break;
        case 'readd':
          state.red = map.addLayer({
            id: 'sharing-red',
            type: 'raster',
            source: state.redSource,
            opacity: 0.5,
            placement: { mode: 'constant', heightMeters: 5000 },
          });
          state.blue = map.addLayer({
            id: 'sharing-blue',
            type: 'raster',
            source: state.blueSource,
            opacity: 0.5,
            placement: {
              mode: 'constant',
              heightMeters: state.blueHeightMeters,
            },
          });
          break;
        default:
          throw new RangeError('Unknown lifecycle phase.');
      }
    });
  const gl = canvas.getContext('webgl2')!,
    rect = canvas.getBoundingClientRect();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  // Current native ownership is separate from the unique logical GL storage
  // in the probe. Reference charges overlap meshes; neither quantity is a peak.
  const native = observed.resources();
  // This disk stays well inside the visible sphere at the fixed global view.
  // Uniform fixture images must cover every interior sample, including MSAA
  // samples that a handful of center/edge probes would otherwise miss.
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
  const colors = new Map<string, { rgba: number[]; count: number }>();
  const radius = Math.min(canvas.width, canvas.height) * 0.375;
  for (let y = 0; y < canvas.height; y++)
    for (let x = 0; x < canvas.width; x++) {
      if (
        (x - canvas.width / 2) ** 2 + (y - canvas.height / 2) ** 2 >
        radius ** 2
      )
        continue;
      const at = (y * canvas.width + x) * 4,
        rgba = Array.from(pixels.subarray(at, at + 4));
      const key = rgba.join(','),
        entry = colors.get(key);
      if (entry) entry.count++;
      else colors.set(key, { rgba, count: 1 });
    }
  const result = {
    phase,
    north: pixel(Math.floor(canvas.width / 2), Math.floor(canvas.height * 0.3)),
    south: pixel(Math.floor(canvas.width / 2), Math.floor(canvas.height * 0.7)),
    view: map.getView(),
    quality: map.getQuality(),
    info: map.getRenderingInfo(),
    width: canvas.width,
    height: canvas.height,
    dpr: devicePixelRatio,
    canvasRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    glError: gl.getError(),
    errors: [...errors],
    resources: probe.snapshot(),
    loss,
    interiorColors: [...colors.values()],
    fixture: {
      equalHeight: state.blueHeightMeters === 5000,
      redHeightMeters: 5000,
      blueHeightMeters: state.blueHeightMeters,
    },
    shells: map
      .getLayers()
      .filter(
        (layer) => layer.id === 'sharing-red' || layer.id === 'sharing-blue'
      )
      .map((layer) => {
        if (layer.type !== 'raster')
          throw new Error('A shell fixture layer is not raster imagery.');
        return { id: layer.id, state: layer.getState() };
      }),
    native: {
      geometry: native.geometry,
      meshes: native.meshes,
      packets: native.packets,
      wasmCapacityBytes: native.wasmCapacityBytes,
    },
    active: map
      .getLayers()
      .filter((layer) => layer.getState().visible)
      .map((layer) => layer.id),
    attributes: gl.getContextAttributes(),
    hidden: document.hidden,
    renderer: debug
      ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER)),
    vendor: debug
      ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL))
      : String(gl.getParameter(gl.VENDOR)),
    userAgent: navigator.userAgent,
    frame,
  };
  document.querySelector('#status')!.textContent = JSON.stringify(
    {
      phase,
      backend: result.info.wasm,
      width: result.width,
      height: result.height,
      antialias: result.attributes?.antialias,
      active: result.active,
    },
    null,
    2
  );
  for (let index = 0; index < 12; index++)
    await new Promise(requestAnimationFrame);
  result.errors = [...errors];
  return result;
};

/** Detached lifecycle observations returned to the public MCP regression. */
export type RasterLifecycleSample = Awaited<ReturnType<typeof lifecyclePhase>>;

const dispose = () => {
  map?.release();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  observations = undefined;
  const resources = gpuProbe?.snapshot();
  gpuProbe?.restore();
  gpuProbe = undefined;
  return resources;
};

/** Applies a named stable phase and captures a bounded public/pixel observation.
 * @param phase Fixed scenario step, in the test's declared order.
 * @returns Raw probes, public layer order/state, unchanged point and actual view.
 * @remarks The high camera keeps the half-texture probes well outside its
 * bilinear boundary band. Snapshot immediately after idle, before yielding for
 * the twelve RAFs that present the stable phase for video only. */
const sharingPhase = async (phase: string) => {
  const state = sharingState;
  if (!state) throw new Error('Mount the private-shell sharing fixture first.');
  await settle(() => {
    switch (phase) {
      case 'single-red':
      case 'idle':
        break;
      case 'late-equal':
        state.blue = map.addLayer({
          id: 'sharing-blue',
          type: 'raster',
          source: state.blueSource,
          opacity: 0.5,
          placement: { mode: 'constant', heightMeters: 5000 },
        });
        break;
      case 'reverse':
        map.moveLayer('sharing-blue', 'sharing-red');
        break;
      case 'farther':
        if (!state.blue) throw new Error('The blue member has not joined.');
        map.moveLayer('sharing-blue');
        state.blue.setPlacement({ mode: 'constant', heightMeters: 2000 });
        break;
      case 'transparent':
        if (!state.blue) throw new Error('The blue member has not joined.');
        state.blue.setState({ visible: false });
        state.clear = map.addLayer({
          id: 'sharing-clear',
          type: 'raster',
          source: state.clearSource,
          opacity: 0.5,
          placement: { mode: 'constant', heightMeters: 2000 },
        });
        break;
      case 'gap':
        if (!state.clear)
          throw new Error('The transparent member is unavailable.');
        state.clear.setState({ visible: false });
        state.gap = map.addLayer({
          id: 'sharing-gap',
          type: 'raster',
          source: state.gapSource,
          opacity: 0.5,
          placement: { mode: 'constant', heightMeters: 2000 },
        });
        break;
      case 'rejoin':
        if (!state.blue || !state.gap)
          throw new Error('The prior members are unavailable.');
        state.gap.setState({ visible: false });
        state.blue.setPlacement({ mode: 'constant', heightMeters: 5000 });
        state.blue.setState({ visible: true });
        map.moveLayer('sharing-blue');
        break;
      default:
        throw new RangeError('Unknown private-shell display phase.');
    }
  });
  // The default drawing buffer is not preserved after page compositing.
  // Match configure: copy probes before a video-only RAF can yield that buffer.
  const rect = canvas.getBoundingClientRect(),
    gl = canvas.getContext('webgl2')!;
  const result = {
    phase,
    view: map.getView(),
    info: map.getRenderingInfo(),
    north: pixel(300, 120),
    south: pixel(300, 280),
    northGround: map.unproject({ x: 300, y: 120 }),
    southGround: map.unproject({ x: 300, y: 280 }),
    point: points.getPoint('fixed'),
    glError: gl.getError(),
    errors: [...errors],
    canvasRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    active: map
      .getLayers()
      .filter(
        (layer) => layer.getState().visible && layer.getState().opacity > 0
      )
      .map((layer) => ({ id: layer.id, state: layer.getState() })),
    frame,
  };
  document.querySelector('#status')!.textContent = JSON.stringify(
    { phase, view: result.view, active: result.active },
    null,
    2
  );
  for (let index = 0; index < 12; index++)
    await new Promise(requestAnimationFrame);
  // Keep asynchronous errors during the video hold visible as in the old draft.
  result.errors = [...errors];
  return result;
};

Object.assign(window, {
  rasterHeightHarness: {
    mount,
    configure,
    sweep,
    restore,
    pixel,
    ready,
    mountSharing,
    sharingPhase,
    mountLifecycle,
    lifecyclePhase,
    dispose,
  },
});
document
  .querySelector<HTMLFormElement>('#settings')!
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    await ready;
    await configure(
      Number(document.querySelector<HTMLInputElement>('#height')!.value),
      Number(document.querySelector<HTMLInputElement>('#camera')!.value),
      Number(document.querySelector<HTMLInputElement>('#pitch')!.value),
      false
    );
  });
