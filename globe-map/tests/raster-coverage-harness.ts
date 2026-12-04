// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData } from '../src/index.ts';
import type { GlobeMap, RasterLayer, WasmVariant } from '../src/types.ts';

let canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
let map: GlobeMap, overlay: RasterLayer;
let samples: unknown;
const urls: string[] = [],
  errors: string[] = [];
const pixel = (lng: number, lat: number) => {
  const point = map.project({ lng, lat });
  if (!point) throw new Error('Coverage sample is outside the visible globe.');
  const x = Math.floor(point.x),
    y = Math.floor(point.y);
  const gl = canvas.getContext('webgl2')!,
    data = new Uint8Array(4);
  gl.readPixels(
    x,
    canvas.height - y - 1,
    1,
    1,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data
  );
  return { lng, lat, x, y, rgba: Array.from(data) };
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
const mount = async (
  wasm: WasmVariant,
  detailed: boolean,
  antialias: boolean
) => {
  map?.release();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
  errors.length = 0;
  const lat = detailed ? 84.999987 : 84.8,
    z = detailed ? 1 : 12000000;
  const globeData = await createGlobeData({ wasm });
  map = await globeData.createGlobeMap(canvas, {
    antialias,
    limits: { minAltitude: 0.1, maxAltitude: 50000000 },
    view: { lng: 0.123456, lat, z, bearing: 0, pitch: 0 },
    quality: { maxPixelRatio: 1, geometryErrorPixels: detailed ? 0.5 : 4 },
    stars: { enabled: false },
  });
  map.on('error', (error) => errors.push(error.message));
  const bitmap = async (gradient: boolean) => {
    const image = new OffscreenCanvas(256, 256),
      context = image.getContext('2d')!;
    if (gradient) {
      for (let row = 0; row < 256; row++) {
        context.fillStyle = `rgb(${row},128,0)`;
        context.fillRect(0, row, 256, 1);
      }
    } else {
      context.fillStyle = '#0000ff';
      context.fillRect(0, 0, 256, 256);
    }
    const url = URL.createObjectURL(await image.convertToBlob());
    urls.push(url);
    return url;
  };
  const groundUrl = await bitmap(false),
    imageUrl = await bitmap(true);
  const ground = map.data.addSource({
    id: 'ground',
    type: 'raster-xyz',
    tilingScheme: 'equirectangular',
    urlTemplate: `${groundUrl}#{z}/{x}/{y}`,
    tileSize: 256,
    minZoom: 0,
    maxZoom: 0,
  });
  const imagery = map.data.addSource({
    id: 'mercator',
    type: 'raster-xyz',
    tilingScheme: 'web-mercator',
    urlTemplate: `${imageUrl}#{z}/{x}/{y}`,
    tileSize: 256,
    minZoom: detailed ? 22 : 0,
    maxZoom: detailed ? 22 : 0,
  });
  map.addLayer({ id: 'ground', type: 'raster', source: ground });
  overlay = map.addLayer({ id: 'mercator', type: 'raster', source: imagery });
  await settle(() => {});
  const combined = map.getRenderingInfo();
  const gl = canvas.getContext('webgl2')!;
  const values = detailed
    ? [pixel(0.123456, lat)]
    : [-2, 0.123456, 2].flatMap((lng) => [pixel(lng, 84.8), pixel(lng, 85.3)]);
  const holes: { x: number; y: number; rgba: number[] }[] = [];
  if (!detailed) {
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
    for (let y = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++) {
        if (Math.hypot(x + 0.5 - 300, y + 0.5 - 300) > 260) continue;
        const offset = ((canvas.height - y - 1) * canvas.width + x) * 4;
        // MSAA may mix green imagery and the blue polar cap, but every interior
        // sample must belong to one of them rather than the background grid.
        if (
          Math.abs(pixels[offset + 1] / 128 + pixels[offset + 2] / 255 - 1) >
            0.015 &&
          holes.length < 20
        )
          holes.push({
            x,
            y,
            rgba: Array.from(pixels.slice(offset, offset + 4)),
          });
      }
  }
  await settle(() => overlay.setState({ visible: false }));
  const groundOnly = map.getRenderingInfo();
  await settle(() => overlay.setState({ visible: true }));
  const v =
    ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 22;
  samples = {
    wasm,
    detailed,
    antialias,
    values,
    holes,
    combined,
    groundOnly,
    contextAntialias: gl.getContextAttributes()!.antialias,
    glError: gl.getError(),
    expectedRed: (v - Math.floor(v)) * 256 - 0.5,
    errors: [...errors],
  };
  document.querySelector('#status')!.textContent = JSON.stringify(
    samples,
    null,
    2
  );
  return samples;
};
Object.assign(window, {
  rasterCoverageHarness: { mount, samples: () => samples },
});
