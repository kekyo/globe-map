// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createObservedTestView } from './globe-fixture.ts';
import type { HeightGridDescriptor, HeightGridSamples } from 'globe-map';
import type { GlobeMap, WasmVariant } from '../src/types.ts';
let canvas = document.querySelector<HTMLCanvasElement>('#globe')!,
  map: GlobeMap;
let observed: Awaited<ReturnType<typeof createObservedTestView>>;
let reads = 0;
const watched = new WeakSet<HeightGridSamples>();
const watchSamples = (samples: HeightGridSamples): HeightGridSamples => {
  if (watched.has(samples)) return samples;
  watched.add(samples);
  const retain = samples.retain;
  Object.assign(samples, {
    read: () => {
      reads++;
      throw new Error('Local rendering must not read sample arrays.');
    },
    retain: () => watchSamples(retain()),
  });
  return samples;
};
const native = () => {
  const resources = observed.resources();
  return {
    elevation: resources.elevation,
    model: resources.elevationModel,
    statistics: observed.elevationStatistics(),
    reads,
  };
};
const errors: string[] = [];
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
  let hash = 2166136261;
  for (const value of pixels) hash = Math.imul(hash ^ value, 16777619) >>> 0;
  return {
    hash,
    native: native(),
    terrain: map.getTerrainState(),
    point:
      map.data.getSource('absolute-point')?.type === 'points'
        ? (
            map.data.getSource(
              'absolute-point'
            ) as import('globe-map').PointSource
          ).getPoint('unchanged')
        : undefined,
    cloud: map.getLayer('constant-cloud')?.getState(),
    pick: map.pickSurface({ x: 300, y: 200 }),
    edgePicks: [
      { x: 10, y: 10 },
      { x: 590, y: 10 },
      { x: 10, y: 390 },
      { x: 590, y: 390 },
    ].map((point) => map.pickSurface(point)),
    glError: gl.getError(),
    errors: [...errors],
  };
};
const settle = async (action: () => void) => {
  let off = () => {};
  try {
    await new Promise<void>((resolve) => {
      off = map.on('idle', () => resolve());
      action();
      map.resize();
    });
  } finally {
    off();
  }
  const state = capture();
  document.querySelector('#status')!.textContent = JSON.stringify(
    state,
    null,
    2
  );
  return state;
};
const load = async (encoding: 'gsi-png' | 'gsi-txt') => {
  const path =
    encoding === 'gsi-png'
      ? './fixtures/elevation/gsi-fuji.png'
      : new URLSearchParams(location.search).get('txt');
  if (!path) throw new Error('Supply the independent TXT fixture URL.');
  const response = await fetch(path);
  if (!response.ok)
    throw new Error(`Elevation fixture failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const z = 14,
    x = 14505,
    y = 6469,
    latitude = (v: number) =>
      (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;
  const bounds = {
    west: (x / 2 ** z) * 360 - 180,
    north: latitude(y / 2 ** z),
    east: ((x + 1) / 2 ** z) * 360 - 180,
    south: latitude((y + 1) / 2 ** z),
  };
  const geometry = {
    width: 256,
    height: 256,
    tilingScheme: 'web-mercator' as const,
    sampleLocation: 'cell-centers' as const,
    halo: 0 as const,
    bounds,
  };
  const factory = map.data.heightGrids;
  let raw: HeightGridSamples | undefined,
    normalized: HeightGridSamples | undefined,
    descriptor: HeightGridDescriptor | undefined;
  try {
    if (encoding === 'gsi-png') {
      const decoder = factory.createPng(256, 256, bytes.length, encoding);
      try {
        decoder.write(bytes);
        while (!decoder.parse(65536)) {}
        const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
          pull(controller) {
            const chunk = decoder.readCompressed();
            if (chunk === null) controller.close();
            else controller.enqueue(chunk);
          },
        });
        const reader = compressed
          .pipeThrough(new DecompressionStream('deflate'))
          .getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            decoder.beginChunk(value.length);
            for (let offset = 0; offset < value.length;)
              offset += decoder.filter(value.subarray(offset), 65536, 16384);
          }
        } finally {
          reader.releaseLock();
        }
        decoder.finish();
        raw = watchSamples(decoder.take());
      } finally {
        decoder.release();
      }
    } else {
      const decoder = factory.createTxt(256, 256, bytes.length);
      try {
        decoder.write(bytes);
        while (!decoder.step(65536, 16384)) {}
        raw = watchSamples(decoder.take());
      } finally {
        decoder.release();
      }
    }
    const normalizer = factory.createNormalize(raw, -12000, 10000);
    try {
      while (!normalizer.step(16384)) {}
      normalized = watchSamples(normalizer.take());
    } finally {
      normalizer.release();
    }
    descriptor = factory.createGrid(normalized, geometry);
    return await settle(() => {
      setFixtureTerrain(map, {
        sourceId: 'fixture-' + encoding,
        id: 'local',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: descriptor!,
      });
      // The map must hold its own descriptor before the next frame.
      descriptor!.release();
      normalized!.release();
      raw!.release();
    });
  } finally {
    descriptor?.release();
    normalized?.release();
    raw?.release();
  }
};
const mount = async (variant: WasmVariant) => {
  map?.release();
  const replacement = canvas.cloneNode() as HTMLCanvasElement;
  canvas.replaceWith(replacement);
  canvas = replacement;
  errors.length = 0;
  observed = await createObservedTestView(
    canvas,
    {
      wasm: variant,
      antialias: false,
      fieldOfView: 30,
      view: { lng: 138.7274, lat: 35.3606, z: 5000, bearing: 0, pitch: 0 },
      lighting: {
        mode: 'sunlight',
        utcTimeMs: Date.UTC(2026, 5, 21, 1),
        ambient: 0.3,
        softness: 0.15,
      },
    },
    () => {},
    () => {}
  );
  map = observed.map;
  observed.setRecording(true);
  reads = 0;
  map.on('error', (error) => errors.push(error.message));
  const points = map.data.addSource({ id: 'absolute-point', type: 'points' });
  points.replace([{ id: 'unchanged', lng: 138.7274, lat: 35.3606, z: 4000 }]);
  const imagery = map.data.addSource({
    id: 'constant-image',
    type: 'raster-xyz',
    urlTemplate: 'https://unused.invalid/{z}/{x}/{y}.png',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 0,
    tilingScheme: 'web-mercator',
  });
  map.addLayer({
    id: 'constant-cloud',
    type: 'raster',
    source: imagery,
    visible: false,
    placement: { mode: 'constant', heightMeters: 5000 },
  });
  return await settle(() => {});
};
const harness = {
  mount,
  load,
  clear: async () =>
    await settle(() => {
      map.setTerrain(null);
    }),
  unmount: () => {
    map.setTerrain(null);
    map.release();
    return native();
  },
  ready: Promise.resolve(),
};
harness.ready = (async () => {
  await mount('scalar');
})();
Object.assign(window, { elevationHarness: harness });
