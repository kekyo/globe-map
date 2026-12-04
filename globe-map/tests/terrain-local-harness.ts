// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createTestGlobe } from './globe-fixture.ts';
import type { CoordinateCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import type { FrameMeasurement } from '../src/measurement.ts';
import type { GlobeMap, PointSource, WasmVariant } from '../src/types.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
let map: GlobeMap | undefined, points: PointSource;
let core: CoordinateCore;
let geometryStart: Readonly<Record<string, number>> = {};
let requestStart: Readonly<Record<string, number>> = {};
let imageStart: Readonly<Record<string, number>> = {};
let packetStart: Readonly<Record<string, number>> = {};
let drawStart: Readonly<Record<string, number>> = {};
let compositionStart: Readonly<Record<string, number>> = {};
let canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
let calls: Record<string, number> = {},
  bufferBytes = 0,
  textureBytes = 0,
  frame: FrameMeasurement | undefined;
let rightNotifications = 0;
const errors: string[] = [];
let imageURL = '';
const grid = (id: string, west: number, value: number): HeightGrid => ({
  sourceId: 'local',
  id,
  revision: String(value),
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 3,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west, east: west + 10, north: 10, south: -10 },
  values: new Float32Array(9).fill(value),
  validity: new Uint8Array(9).fill(1),
});
const collection = (left: number): TerrainGridSet => ({
  sourceId: 'local',
  revision: String(left),
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 400000,
  retainPrevious: false,
  grids: [grid('left', -30, left), grid('right', 20, 100000)].map((grid) => ({
    id: grid.id,
    parentId: null,
    level: 0,
    bounds: grid.bounds,
    grid,
  })),
});
const capture = () => {
  const gl = canvas.getContext('webgl2')!,
    pixels = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(
    0,
    0,
    canvas.width,
    canvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels
  );
  let rightHash = 2166136261,
    wholeHash = 2166136261;
  for (let y = 0; y < canvas.height; y++)
    for (let x = 0; x < canvas.width; x++)
      for (let c = 0; c < 4; c++) {
        const value = pixels[(y * canvas.width + x) * 4 + c];
        wholeHash = Math.imul(wholeHash ^ value, 16777619);
        if (x >= canvas.width / 2)
          rightHash = Math.imul(rightHash ^ value, 16777619);
      }
  return {
    calls: { ...calls },
    geometry: Object.fromEntries(
      Object.entries(core.getGeometryStatistics()).map(([key, value]) => [
        key,
        value - (geometryStart[key] ?? 0),
      ])
    ),
    requests: Object.fromEntries(
      Object.entries(core.getRequestStatistics()).map(([key, value]) => [
        key,
        value - (requestStart[key] ?? 0),
      ])
    ),
    imageTotals: core.getImageStatistics(),
    images: Object.fromEntries(
      Object.entries(core.getImageStatistics()).map(([key, value]) => [
        key,
        value - (imageStart[key] ?? 0),
      ])
    ),
    composition: Object.fromEntries(
      Object.entries(core.getCompositionStatistics()).map(([key, value]) => [
        key,
        value - (compositionStart[key] ?? 0),
      ])
    ),
    draw: Object.fromEntries(
      Object.entries(core.getDrawStatistics()).map(([key, value]) => [
        key,
        value - (drawStart[key] ?? 0),
      ])
    ),
    packetTotals: core.getPacketStatistics(),
    packets: Object.fromEntries(
      Object.entries(core.getPacketStatistics()).map(([key, value]) => [
        key,
        value - (packetStart[key] ?? 0),
      ])
    ),
    bufferBytes,
    textureBytes,
    rightNotifications,
    rightHash,
    wholeHash,
    frame,
    errors: [...errors],
    glError: gl.getError(),
    rendering: map!.getRenderingInfo(),
    view: map!.getView(),
    raw: points.getPointStates(['left', 'right']),
    height: map!.getPointView(points).getPointHeights(['left', 'right']),
  };
};
const settle = async (action: () => void) => {
  calls = {};
  geometryStart = core.getGeometryStatistics();
  requestStart = core.getRequestStatistics();
  imageStart = core.getImageStatistics();
  packetStart = core.getPacketStatistics();
  drawStart = core.getDrawStatistics();
  compositionStart = core.getCompositionStatistics();
  bufferBytes = textureBytes = rightNotifications = 0;
  await new Promise<void>((resolve) => {
    const off = map!.on('idle', () => {
      off();
      resolve();
    });
    action();
    map!.resize();
  });
  const result = capture();
  document.querySelector('pre')!.textContent = JSON.stringify(result, null, 2);
  return result;
};
const mount = async (variant: WasmVariant, antialias: boolean) => {
  map?.release();
  if (imageURL) URL.revokeObjectURL(imageURL);
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
  errors.length = 0;
  const base = createMeter(() => performance.now());
  base.enabled = true;
  const meter = {
    ...base,
    call: <T>(name: string, operation: () => T) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return base.call(name, operation);
    },
    upload: (kind: 'full' | 'partial' | 'texture', bytes: number) => {
      if (kind === 'texture') textureBytes += bytes;
      else bufferBytes += bytes;
      base.upload(kind, bytes);
    },
  };
  const created = await createTestGlobe(
    canvas,
    {
      wasm: variant,
      antialias,
      view: { lng: 0, lat: 0, z: 12000000, pitch: 0, bearing: 0 },
      quality: { maxPixelRatio: 1 },
      stars: { enabled: false },
    },
    {
      meter,
      beforeFrame: () => undefined,
      afterFrame: (value) => {
        frame = value;
      },
    }
  );
  map = created.map;
  core = created.core;
  core.setGeometryObservation(true);
  core.setRequestObservation(true);
  core.setImageObservation(true);
  core.setPacketObservation(true);
  core.setDrawObservation(true);
  core.setCompositionObservation(true);
  map.on('error', (error) => errors.push(error.message));
  const image = new OffscreenCanvas(256, 256),
    ctx = image.getContext('2d')!;
  ctx.fillStyle = '#204060';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#a0c0e0';
  for (let i = 0; i < 256; i += 16) ctx.fillRect(i, 0, 4, 256);
  imageURL = URL.createObjectURL(await image.convertToBlob());
  const source = map.data.addSource({
    id: 'image',
    type: 'raster-xyz',
    tilingScheme: 'equirectangular',
    urlTemplate: `${imageURL}#{z}/{x}/{y}`,
    tileSize: 256,
    minZoom: 0,
    maxZoom: 0,
  });
  map.addLayer({ id: 'image', type: 'raster', source });
  const icon = await map.data.addIcon({
    id: 'point',
    image: new ImageData(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1),
  });
  points = map.data.addSource({ id: 'points', type: 'points' });
  map.addLayer({
    id: 'points',
    type: 'icons',
    source: points,
    style: { image: icon, width: 12, height: 12 },
  });
  points.add([
    {
      id: 'left',
      lng: -25,
      lat: 0,
      z: 0,
      placement: { mode: 'clamp-to-terrain' },
    },
    {
      id: 'right',
      lng: 25,
      lat: 0,
      z: 0,
      placement: { mode: 'clamp-to-terrain' },
    },
  ]);
  map!
    .getPointView(points)
    .observePoint('right', ['height'])
    .subscribe(() => rightNotifications++);
  return await settle(() => setFixtureTerrain(map!, collection(100000)));
};
const api = {
  mount,
  same: () => settle(() => setFixtureTerrain(map!, collection(100000))),
  edit: () => settle(() => setFixtureTerrain(map!, collection(300000))),
  idle: () => settle(() => {}),
  restore: async () => {
    const gl = canvas.getContext('webgl2')!,
      extension = gl.getExtension('WEBGL_lose_context')!;
    await new Promise<void>((resolve) => {
      canvas.addEventListener('webglcontextlost', () => resolve(), {
        once: true,
      });
      extension.loseContext();
    });
    await new Promise(requestAnimationFrame);
    return await settle(() => extension.restoreContext());
  },
  dispose: () => {
    map?.release();
    map = undefined;
    if (imageURL) URL.revokeObjectURL(imageURL);
    return {
      geometry: core.getGeometryMemory(),
      meshes: core.getMeshMemory(),
      requests: core.getRequestMemory(),
      images: core.getImageMemory(),
      packets: core.getPacketMemory(),
      draw: core.getDrawMemory(),
      composition: core.getCompositionMemory(),
    };
  },
};
Object.assign(globalThis, { terrainLocal: api });

/** Measurements returned by the local terrain rendering driver. */
export type TerrainLocalSample = ReturnType<typeof capture>;
