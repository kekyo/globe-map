// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createTestGlobe } from './globe-fixture.ts';
import { createMeter } from '../src/measurement.ts';
import type {
  GlobeMap,
  IconLayer,
  IconImage,
  PointSource,
  RasterLayer,
  WasmVariant,
} from '../src/types.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
import type { FrameMeasurement } from '../src/measurement.ts';
import { attachPointerControls } from '../src/controls.ts';
import type { GlobeViewUpdate, ScreenPoint } from '../src/types.ts';
import type { PointPlacementOptions } from '../src/point-placement-types.ts';

let canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
let map: GlobeMap, points: PointSource, icons: IconLayer;
let relativeImage: IconImage, absoluteImage: IconImage;
let ground: RasterLayer,
  mercator: RasterLayer,
  red: RasterLayer,
  green: RasterLayer,
  cloud: RasterLayer;
let frame: FrameMeasurement | undefined;
let simulationTime: number | undefined;
let shellSharingMounted = false;
let controls: ReturnType<typeof attachPointerControls> | undefined;
const urls: string[] = [],
  errors: string[] = [];
const grid = (): HeightGrid => {
  const values = new Float32Array(33 * 33);
  const hill = (x: number, y: number, center: number) =>
    Math.max(
      0,
      Math.min(1, (0.024 - Math.max(Math.abs(x - center), Math.abs(y))) / 0.016)
    );
  for (let y = 0; y < 33; y++)
    for (let x = 0; x < 33; x++) {
      const lng = -0.064 + x * 0.004,
        lat = 0.064 - y * 0.004;
      values[y * 33 + x] =
        6000 * hill(lng, lat, -0.024) - 1500 * hill(lng, lat, 0.024);
    }
  return {
    sourceId: 'synthetic',
    id: 'mountain-valley',
    revision: '1',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 33,
    height: 33,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -0.064, north: 0.064, east: 0.064, south: -0.064 },
    values,
    validity: new Uint8Array(values.length).fill(1),
  };
};
// Fixed nadir camera: project a known 3D test point independently of map.project,
// whose public ground-picking contract is connected in the next stage.
const screenX = (lng: number, z: number) =>
  300 +
  ((6378137 + z) * Math.sin((lng * Math.PI) / 180) * 200) /
    (Math.tan(Math.PI / 8) *
      (6398137 - (6378137 + z) * Math.cos((lng * Math.PI) / 180)));
const capture = () => {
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
  // The full frame is already available for the coverage counts and individual probes.
  const pixel = (x: number, y: number) => {
    const column = Math.round(x),
      row = canvas.height - Math.round(y) - 1;
    if (column < 0 || column >= canvas.width || row < 0 || row >= canvas.height)
      return [0, 0, 0, 0];
    const offset = (row * canvas.width + column) * 4;
    return Array.from(bytes.subarray(offset, offset + 4));
  };
  let redPixels = 0;
  let skyPixels = 0;
  let opaqueImageErrors = 0;
  for (let i = 0; i < bytes.length; i += 4)
    if (
      bytes[i] !== 0 ||
      bytes[i + 1] !== 32 ||
      bytes[i + 2] !== 64 ||
      bytes[i + 3] !== 255
    )
      opaqueImageErrors++;
  for (let i = 0; i < bytes.length; i += 4)
    if (bytes[i] > 245 && bytes[i + 1] < 8 && bytes[i + 2] < 8) redPixels++;
  for (let y = 20; y < canvas.height - 20; y++)
    for (let x = 20; x < canvas.width - 20; x++) {
      const offset = (y * canvas.width + x) * 4;
      if (
        bytes[offset] < 10 &&
        bytes[offset + 1] < 20 &&
        bytes[offset + 2] < 25
      )
        skyPixels++;
    }
  let shadeStripeSpread = 0;
  // This straight section of the western slope has no north/south variation.
  // A fan's center must not introduce alternating dark notches along the edge.
  for (let x = 165; x < 195; x++) {
    let minimum = 255,
      maximum = 0;
    for (let y = 185; y <= 215; y++) {
      const value = bytes[(y * canvas.width + x) * 4 + 2];
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
    }
    shadeStripeSpread = Math.max(shadeStripeSpread, maximum - minimum);
  }
  const marker = points?.getPoint('point');
  return {
    symbolAtAnchor: marker
      ? (map.pickSymbol({ x: screenX(marker.lng, marker.z ?? 0), y: 200 })
          ?.id ?? null)
      : null,
    mountain: pixel(screenX(-0.024, 6000), 200),
    valley: pixel(screenX(0.024, -1500), 200),
    flat: pixel(300, 40),
    center: pixel(300, 200),
    redPixels,
    skyPixels,
    opaqueImageErrors,
    shadeStripeSpread,
    terrain: map.getTerrainState(),
    view: map.getView(),
    rendering: map.getRenderingInfo(),
    centerPick: map.pickSurface({ x: 300, y: 200 }),
    pointHeight: points
      ? map.getPointView(points).getPointHeight('point')
      : undefined,
    rawPoint: points?.getPointState('point'),
    placements: points
      ? map
          .getPointView(points)
          .getPointHeights(['point', 'relative', 'absolute'])
      : undefined,
    glError: gl.getError(),
    frame,
    errors: [...errors],
  };
};
const settle = async (action: () => void) => {
  await new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    action();
    map.resize();
  });
  const result = capture();
  const current = points.getPoint('point');
  document.querySelector<HTMLInputElement>('#point')!.checked = !!current;
  document.querySelector<HTMLInputElement>('#cloud')!.checked =
    cloud.getState().visible;
  document.querySelector<HTMLInputElement>('#terrain')!.checked =
    result.terrain.active;
  const placement = cloud.getState().placement;
  document.querySelector('#cloud-height')!.textContent = String(
    placement.mode === 'constant' ? placement.heightMeters : 0
  );
  if (current) {
    document.querySelector<HTMLSelectElement>('#placement')!.value =
      result.pointHeight?.placement.mode ?? 'absolute';
    document.querySelector<HTMLInputElement>('#height')!.value = String(
      current.z
    );
    document.querySelector<HTMLSelectElement>('#location')!.value =
      current.lng < 0 ? 'mountain' : 'valley';
  }
  document.querySelector('#status')!.textContent = JSON.stringify(
    result,
    null,
    2
  );
  return result;
};
const mount = async (wasm: WasmVariant, antialias: boolean) => {
  shellSharingMounted = false;
  controls?.release();
  map?.release();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
  errors.length = 0;
  simulationTime = undefined;
  const meter = createMeter(() => performance.now());
  meter.enabled = true;
  const observed = await createTestGlobe(
    canvas,
    {
      wasm,
      antialias,
      view: { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 },
      quality: { maxPixelRatio: 1 },
      stars: { enabled: false },
    },
    {
      meter,
      beforeFrame: () => simulationTime,
      afterFrame: (value) => {
        frame = value;
        // Deterministic movement tests submit one evaluated frame at a time;
        // software GPU speed must not decide which terrain samples get tested.
        if (simulationTime !== undefined) return false;
      },
    }
  );
  map = observed.map;
  controls = attachPointerControls(map, canvas);
  map.on('error', (value) => errors.push(value.message));
  const image = async (
    id: string,
    color: string,
    scheme: 'equirectangular' | 'web-mercator'
  ) => {
    const picture = new OffscreenCanvas(256, 256),
      context = picture.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, 256, 256);
    const url = URL.createObjectURL(await picture.convertToBlob());
    urls.push(url);
    return map.data.addSource({
      id,
      type: 'raster-xyz',
      tilingScheme: scheme,
      urlTemplate: `${url}#{z}/{x}/{y}`,
      tileSize: 256,
      minZoom: 0,
      maxZoom: 0,
    });
  };
  // These solid materials expose terrain coverage and height, including the frame a grid arrives.
  ground = map.addLayer({
    id: 'ground',
    type: 'raster',
    tileFadeDurationMs: 0,
    source: await image('ground', '#002040', 'equirectangular'),
  });
  mercator = map.addLayer({
    id: 'mercator',
    type: 'raster',
    tileFadeDurationMs: 0,
    source: await image('mercator', '#004060', 'web-mercator'),
    visible: false,
  });
  red = map.addLayer({
    id: 'red',
    type: 'raster',
    tileFadeDurationMs: 0,
    source: await image('red', 'rgba(255,0,0,0.5)', 'equirectangular'),
    visible: false,
  });
  green = map.addLayer({
    id: 'green',
    type: 'raster',
    tileFadeDurationMs: 0,
    source: await image('green', 'rgba(0,255,0,0.5)', 'equirectangular'),
    visible: false,
  });
  cloud = map.addLayer({
    id: 'cloud',
    type: 'raster',
    tileFadeDurationMs: 0,
    source: await image('cloud', 'rgba(255,255,255,0.5)', 'equirectangular'),
    placement: { mode: 'constant', heightMeters: 5000 },
  });
  const picture = await map.data.addIcon({
    id: 'point',
    image: new ImageData(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1),
  });
  relativeImage = await map.data.addIcon({
    id: 'relative',
    image: new ImageData(new Uint8ClampedArray([0, 255, 0, 255]), 1, 1),
  });
  absoluteImage = await map.data.addIcon({
    id: 'absolute',
    image: new ImageData(new Uint8ClampedArray([255, 255, 0, 255]), 1, 1),
  });
  points = map.data.addSource({ id: 'point', type: 'points' });
  icons = map.addLayer({
    id: 'point',
    type: 'icons',
    source: points,
    style: { image: picture, width: 16, height: 16, anchor: [0.5, 0.5] },
  });
  return await settle(() => {
    setFixtureTerrain(map, grid());
  });
};
const point = async (
  location: 'mountain' | 'valley',
  z: number,
  clouds: boolean,
  beforeCloud: boolean,
  mode: 'billboard' | 'surface' | 'billboard-perspective',
  placement?: PointPlacementOptions
) =>
  await settle(() => {
    cloud.setState({ visible: clouds });
    cloud.setPlacement({ mode: 'constant', heightMeters: 5000 });
    map.moveLayer('point', beforeCloud ? 'cloud' : undefined);
    icons.setStyle({
      mode,
      sizeUnit: mode === 'surface' ? 'meters' : 'pixels',
      width: mode === 'surface' ? 400 : 16,
      height: mode === 'surface' ? 400 : 16,
    });
    points.replace([
      {
        id: 'point',
        lng: location === 'mountain' ? -0.024 : 0.024,
        lat: 0,
        z,
        ...(placement === undefined ? {} : { placement }),
      },
    ]);
  });
const layers = async (reverse: boolean, constantZero: boolean) =>
  await settle(() => {
    points.replace([]);
    cloud.setState({ visible: constantZero });
    cloud.setPlacement({ mode: 'constant', heightMeters: 0 });
    red.setState({ visible: !constantZero });
    green.setState({ visible: !constantZero });
    map.moveLayer(reverse ? 'green' : 'red', reverse ? 'red' : 'green');
  });
const placements = async () =>
  await settle(() => {
    setFixtureTerrain(map, grid());
    map.setView({ lng: 0, lat: -0.06, z: 20000, bearing: 0, pitch: 25 });
    for (const layer of [cloud, red, green, mercator])
      layer.setState({ visible: false });
    ground.setState({ visible: true });
    map.setLighting({
      mode: 'fixed',
      directionToLight: [1, -0.5, 0.6],
      ambient: 0.15,
      softness: 0,
    });
    icons.setStyle({
      mode: 'billboard',
      sizeUnit: 'pixels',
      width: 16,
      height: 16,
    });
    points.replace([
      {
        id: 'point',
        lng: -0.03,
        lat: 0,
        z: 0,
        placement: { mode: 'clamp-to-terrain' },
      },
      {
        id: 'relative',
        lng: -0.024,
        lat: 0,
        z: 1000,
        placement: { mode: 'relative-to-terrain' },
      },
      {
        id: 'absolute',
        lng: -0.018,
        lat: 0,
        z: 6500,
        placement: { mode: 'absolute' },
      },
    ]);
    icons.setFeatureStyles([
      { id: 'relative', image: relativeImage },
      { id: 'absolute', image: absoluteImage },
    ]);
  });
const horizon = async (placement: PointPlacementOptions['mode']) =>
  await settle(() => {
    setFixtureTerrain(map, {
      ...grid(),
      id: 'horizon-peak',
      revision: '1',
      width: 3,
      height: 3,
      bounds: { west: 73, east: 77, north: 2, south: -2 },
      values: new Float32Array([0, 0, 0, 0, 1000000, 0, 0, 0, 0]),
      validity: new Uint8Array(9).fill(1),
    });
    map.setView({ lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 });
    map.setLighting({ mode: 'none' });
    for (const layer of [cloud, red, green, mercator])
      layer.setState({ visible: false });
    ground.setState({ visible: true });
    icons.setStyle({
      mode: 'billboard',
      sizeUnit: 'pixels',
      width: 16,
      height: 16,
    });
    points.replace([
      { id: 'point', lng: 75, lat: 0, z: 0, placement: { mode: placement } },
    ]);
  });
const bare = async (lit: boolean) =>
  await settle(() => {
    points.replace([]);
    for (const layer of [ground, red, green, cloud])
      layer.setState({ visible: false });
    map.setLighting(
      lit
        ? {
            mode: 'fixed',
            directionToLight: [1, 0, 1],
            ambient: 0.1,
            softness: 0,
          }
        : { mode: 'none' }
    );
  });
const replace = async (missing: boolean) =>
  await settle(() => {
    const next = grid();
    if (missing) {
      next.values.fill(NaN);
      next.validity.fill(0);
    }
    setFixtureTerrain(map, { ...next, revision: missing ? 'missing' : '1' });
    ground.setState({ visible: true });
    map.setLighting({ mode: 'none' });
  });
const clear = async () =>
  await settle(() => {
    points.replace([]);
    map.setTerrain(null);
  });
const restore = async () => {
  const extension = canvas
    .getContext('webgl2')!
    .getExtension('WEBGL_lose_context')!;
  await new Promise<void>((resolve) => {
    const off = map.on('contextlost', () => {
      off();
      resolve();
    });
    extension.loseContext();
  });
  await new Promise(requestAnimationFrame);
  return await settle(() => extension.restoreContext());
};
const navigation = async (
  lng: number,
  lat: number,
  phase: 'parent' | 'ready' | 'pending',
  scheme: 'equirectangular' | 'web-mercator'
) =>
  await settle(() => {
    points.replace([]);
    for (const layer of [red, green, cloud]) layer.setState({ visible: false });
    ground.setState({ visible: scheme === 'equirectangular' });
    mercator.setState({ visible: scheme === 'web-mercator' });
    map.setLighting({ mode: 'none' });
    const child = grid(),
      west = ((((lng - 0.064 + 180) % 360) + 360) % 360) - 180;
    const detail: HeightGrid = {
      ...child,
      bounds: {
        west,
        east: west + 0.128,
        north: lat + 0.064,
        south: lat - 0.064,
      },
    };
    const parent: HeightGrid = {
      ...child,
      id: 'world',
      width: 2,
      height: 2,
      bounds: { west: -180, east: 180, north: 90, south: -90 },
      values: new Float32Array(4),
      validity: new Uint8Array(4).fill(1),
    };
    const set: TerrainGridSet = {
      sourceId: 'synthetic',
      revision: phase,
      verticalReference: 'sphere',
      minimumMeters: -1500,
      maximumMeters: 6000,
      retainPrevious: phase === 'pending',
      grids: [
        {
          id: 'world',
          parentId: null,
          level: 0,
          bounds: parent.bounds,
          grid: parent,
        },
        {
          id: detail.id,
          parentId: 'world',
          level: 1,
          bounds: detail.bounds,
          grid: phase === 'ready' ? detail : null,
        },
      ],
    };
    setFixtureTerrain(map, set);
  });
/** Fixed public-operation phases for the opt-in two-shell terrain regression. */
export type TerrainShellSharingPhase =
  | 'two-shell-terrain'
  | 'valley-interleaved'
  | 'valley-last'
  | 'mountain-buried'
  | 'mountain-above'
  | 'idle';

const captureShellSharing = (phase: TerrainShellSharingPhase) => {
  if (!shellSharingMounted)
    throw new Error('Mount the two-shell terrain fixture first.');
  const gl = canvas.getContext('webgl2')!;
  const rect = canvas.getBoundingClientRect();
  const raw = points.getPointState('point') ?? null;
  const position = raw?.current;
  // Existing screenX uses the fixed 600x400 CSS nadir camera, independently of
  // public ground projection. Readback alone scales to the actual backing store.
  const pointProbe = position
    ? { x: screenX(position.lng, position.z), y: 200 }
    : null;
  const read = (x: number, y: number) => {
    const rgba = new Uint8Array(4);
    gl.readPixels(
      Math.floor((x * canvas.width) / rect.width),
      canvas.height - Math.floor((y * canvas.height) / rect.height) - 1,
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba
    );
    return Array.from(rgba);
  };
  // Offset from the icon center while remaining in the existing flat plateaus.
  const probes = {
    mountain: { x: screenX(-0.024, 6000), y: 214 },
    valley: { x: screenX(0.024, -1500), y: 214 },
    point: pointProbe,
  };
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const result = {
    phase,
    probes,
    mountain: read(probes.mountain.x, probes.mountain.y),
    valley: read(probes.valley.x, probes.valley.y),
    pointPixel: pointProbe ? read(pointProbe.x, pointProbe.y) : null,
    raw,
    height: map!.getPointView(points).getPointHeight('point') ?? null,
    terrain: map.getTerrainState(),
    view: map.getView(),
    quality: map.getQuality(),
    rendering: map.getRenderingInfo(),
    layers: map
      .getLayers()
      .filter((layer) => layer.getState().visible)
      .map((layer) => ({ id: layer.id, state: layer.getState() })),
    canvasRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    device: {
      dpr: window.devicePixelRatio,
      hidden: document.hidden,
      userAgent: navigator.userAgent,
      renderer: String(
        gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
      ),
    },
    errors: [...errors],
    glError: gl.getError(),
  };
  // The original driver's readout assumes DPR1. In this opt-in fixture present
  // the same DPR-aware probes returned to the test, not that legacy readout.
  document.querySelector('#status')!.textContent = JSON.stringify(
    {
      phase,
      backend: result.rendering.wasm,
      width: canvas.width,
      height: canvas.height,
      mountain: result.mountain,
      valley: result.valley,
      point: result.pointPixel,
    },
    null,
    2
  );
  return result;
};

/** Detached public and pixel observations from the opt-in terrain fixture.
 * @remarks CSS probe coordinates and drawing-buffer dimensions remain distinct;
 * raw point state is never overwritten with a rendered height. */
export type TerrainShellSharingSample = ReturnType<typeof captureShellSharing>;

/** Mounts the existing mountain/valley inputs with two nonzero constant shells.
 * @param wasm Explicit coordinate backend.
 * @param antialias Requested context antialiasing; actual state is recorded.
 * @param maxPixelRatio Explicit drawing-buffer pixel-ratio ceiling.
 * @returns Initial two-shell observation, copied immediately after idle.
 * @remarks The ordinary mount and single-cloud regression remain unchanged. */
const mountShellSharing = async (
  wasm: WasmVariant,
  antialias: boolean,
  maxPixelRatio: number
) => {
  await mount(wasm, antialias);
  await settle(() => {
    cloud.setState({ visible: false });
    mercator.setState({ visible: false });
    red.setPlacement({ mode: 'constant', heightMeters: 5000 });
    green.setPlacement({ mode: 'constant', heightMeters: 2000 });
    red.setState({ visible: true });
    green.setState({ visible: true });
    map.moveLayer('red', 'green');
    map.moveLayer('point', 'green');
    icons.setStyle({
      mode: 'billboard',
      sizeUnit: 'pixels',
      width: 16,
      height: 16,
      anchor: [0.5, 0.5],
    });
    points.replace([]);
    map.setQuality({ maxPixelRatio });
    map.setLighting({ mode: 'none' });
  });
  shellSharingMounted = true;
  return captureShellSharing('two-shell-terrain');
};

/** Applies one declared public-layer/point operation and captures before yielding.
 * @param phase Next stage of the fixed regression sequence.
 * @returns Detached public state and interior RGBA probes.
 * @remarks No video-hold RAF precedes readback: the canvas drawing buffer is not
 * preserved after compositing. The idle phase does not change a point input. */
const shellSharingPhase = async (phase: TerrainShellSharingPhase) => {
  if (!shellSharingMounted)
    throw new Error('Mount the two-shell terrain fixture first.');
  await settle(() => {
    switch (phase) {
      case 'two-shell-terrain':
      case 'idle':
        break;
      case 'valley-interleaved':
        points.replace([
          {
            id: 'point',
            lng: 0.024,
            lat: 0,
            z: -500,
            placement: { mode: 'absolute' },
          },
        ]);
        map.moveLayer('point', 'green');
        break;
      case 'valley-last':
        map.moveLayer('point');
        break;
      case 'mountain-buried':
        points.replace([
          {
            id: 'point',
            lng: -0.024,
            lat: 0,
            z: 5500,
            placement: { mode: 'absolute' },
          },
        ]);
        map.moveLayer('point', 'green');
        break;
      case 'mountain-above':
        points.replace([
          {
            id: 'point',
            lng: -0.024,
            lat: 0,
            z: 6500,
            placement: { mode: 'absolute' },
          },
        ]);
        break;
      default:
        throw new RangeError('Unknown two-shell terrain phase.');
    }
  });
  return captureShellSharing(phase);
};

/** Presents an already-captured stable phase for the public MCP video recorder.
 * @returns Completes after twelve display opportunities; no readback is performed. */
const holdShellSharing = async () => {
  if (!shellSharingMounted)
    throw new Error('Mount the two-shell terrain fixture first.');
  for (let index = 0; index < 12; index++)
    await new Promise(requestAnimationFrame);
  return {
    errors: [...errors],
    contextLost: map.getRenderingInfo().contextLost,
  };
};

/** Releases the opt-in fixture; repeated map disposal is supported by the public API. */
const disposeShellSharing = () => {
  shellSharingMounted = false;
  controls?.release();
  controls = undefined;
  map?.release();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
};

const ready = mount('scalar', true);
Object.assign(window, {
  terrainHarness: {
    ready,
    mount,
    point,
    placements,
    horizon,
    layers,
    bare,
    replace,
    clear,
    restore,
    capture,
    navigation,
    mountShellSharing,
    shellSharingPhase,
    holdShellSharing,
    disposeShellSharing,
    // Set up each terrain sample at its specified pose before exercising gestures.
    view: async (value: GlobeViewUpdate) =>
      await settle(() =>
        map.setView(
          Object.fromEntries(
            Object.entries(value).map(([key, item]) => [
              key,
              typeof item === 'number'
                ? { value: item, interpolation: null }
                : item,
            ])
          )
        )
      ),
    drag: async (dx: number, dy: number, origin: ScreenPoint) => {
      const anchor = map.pickSurface(origin);
      const result = await settle(() => map.panBy(dx, dy, origin));
      return {
        ...result,
        anchor,
        projected: anchor ? map.project(anchor) : null,
      };
    },
    zoom: async (height: number, anchor: ScreenPoint) => {
      const location = map.pickSurface(anchor);
      const result = await settle(() => map.zoomTo(height, anchor));
      return {
        ...result,
        anchor: location,
        projected: location ? map.project(location) : null,
      };
    },
    flush: async () => await settle(() => {}),
    atTime: async (time: number | null) => {
      simulationTime = time ?? undefined;
      await new Promise<void>((resolve) => {
        const off = map.on('render', () => {
          off();
          resolve();
        });
        map.resize();
      });
      return capture();
    },
    get map() {
      return map;
    },
  },
});
document
  .querySelector<HTMLButtonElement>('#placements')!
  .addEventListener('click', async () => {
    await ready;
    await placements();
  });
document
  .querySelector<HTMLFormElement>('#settings')!
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    await ready;
    const settings = {
      terrain: document.querySelector<HTMLInputElement>('#terrain')!.checked,
      point: document.querySelector<HTMLInputElement>('#point')!.checked,
      location: document.querySelector<HTMLSelectElement>('#location')!
        .value as 'mountain' | 'valley',
      height: Number(
        document.querySelector<HTMLInputElement>('#height')!.value
      ),
      placement: document.querySelector<HTMLSelectElement>('#placement')!
        .value as PointPlacementOptions['mode'],
      cloud: document.querySelector<HTMLInputElement>('#cloud')!.checked,
    };
    if (settings.terrain) await replace(false);
    else await clear();
    await point(
      settings.location,
      settings.height,
      settings.cloud,
      false,
      'billboard',
      { mode: settings.placement }
    );
    if (!settings.point) await settle(() => points.replace([]));
  });
