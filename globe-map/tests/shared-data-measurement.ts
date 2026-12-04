// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  createObservedGlobeData,
  type FrameMeasurement,
} from '../src/benchmark.ts';
import { createHeightGridFactory } from '../src/index.ts';
import type { HeightGridFactory } from '../src/height-grid-factory-types.ts';
import type { GlobeMap, VectorData } from '../src/index.ts';

type Mode = 'separate' | 'shared-samples' | 'shared-data';
type Roads = (Omit<VectorData, 'coordinates'> & {
  coordinates: (number | null)[];
})[];
const makeGrid = (factory: HeightGridFactory) => {
  const size = 32;
  const input = new TextEncoder().encode(
    Array(size).fill(Array(size).fill('12').join(',')).join('\n')
  );
  const decoder = factory.createTxt(size, size, input.length);
  try {
    decoder.write(input);
    while (!decoder.step(input.length, size)) {}
    const samples = decoder.take();
    try {
      return factory.createGrid(samples, {
        width: size,
        height: size,
        halo: 0,
        tilingScheme: 'equirectangular',
        sampleLocation: 'nodes',
        bounds: { west: 135, east: 145, south: 30, north: 40 },
      });
    } finally {
      samples.release();
    }
  } finally {
    decoder.release();
  }
};
const idle = (map: GlobeMap) =>
  new Promise<void>((resolve, reject) => {
    const done = map.on('idle', () => {
      done();
      fail();
      resolve();
    });
    const fail = map.on('error', (error) => {
      done();
      fail();
      reject(error);
    });
  });

/** Measures one set of real WebGL contexts; the test server provides recorded roads and local raster images.
 * @param mode Dataset/heap ownership. @param count Number of canvases. @param overlap Use the same camera footprint. */
export const measureSharedData = async (
  mode: Mode,
  count: number,
  overlap: boolean
) => {
  const raw: Roads = await (
    await fetch('/shared-measurement-roads.json')
  ).json();
  const inputs: WeakRef<Float64Array>[] = [],
    frames: FrameMeasurement[][] = [];
  const external =
    mode === 'shared-samples'
      ? await createHeightGridFactory({ wasm: 'scalar' })
      : undefined;
  const sharedGrid = external && makeGrid(external);
  const owners: Awaited<ReturnType<typeof createObservedGlobeData>>[] = [];
  const views: ReturnType<(typeof owners)[number]['createObservedView']>[] = [];
  const canvases: HTMLCanvasElement[] = [],
    calls: string[] = [];
  let decodes = 0;
  const fetchImage = window.fetch,
    decode = window.createImageBitmap;
  window.fetch = (input, init) => {
    if (String(input).includes('/fixtures/public/tiles/'))
      calls.push(String(input));
    return fetchImage(input, init);
  };
  window.createImageBitmap = new Proxy(decode, {
    apply(target, receiver, args) {
      ++decodes;
      return Reflect.apply(target, receiver, args);
    },
  });
  try {
    const setups = [];
    for (let i = 0; i < (mode === 'shared-data' ? 1 : count); i++) {
      const data = await createObservedGlobeData({
        wasm: 'scalar',
        heightGridFactory: external,
      });
      owners.push(data);
      const grid = sharedGrid ?? makeGrid(data.heightGrids);
      const terrain = data.registerTerrain({
        sourceId: 'survey',
        id: 'height',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        data: grid,
      });
      if (!sharedGrid) grid.release();
      const roads = data.addSource({ id: 'roads', type: 'vector' });
      roads.replaceGeometryParts(
        raw.map((part) => {
          const coordinates = Float64Array.from(
            part.coordinates,
            (v) => v ?? NaN
          );
          inputs.push(new WeakRef(coordinates));
          return { group: '', data: { ...part, coordinates } };
        })
      );
      const images = data.addSource({
        id: 'tiles',
        type: 'raster-xyz',
        tileSize: 256,
        minZoom: 2,
        maxZoom: 2,
        tilingScheme: 'web-mercator',
        urlTemplate: '/tests/fixtures/public/tiles/{z}/{x}/{y}.png',
      });
      setups.push({ terrain, roads, images });
    }
    const loads: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:160px;height:120px';
      document.body.append(canvas);
      canvases.push(canvas);
      const collected: FrameMeasurement[] = [];
      frames.push(collected);
      const view = owners[mode === 'shared-data' ? 0 : i].createObservedView(
        canvas,
        {
          antialias: false,
          stars: { enabled: false },
          view: {
            lng: overlap ? 139.75 : [139.75, 44.25, -45.75, -135.75][i],
            lat: 35.68,
            z: 12000,
            bearing: 0,
          },
        },
        (frame) => {
          if (frame) collected.push(frame);
        },
        () => {}
      );
      views.push(view);
      view.setRecording(true);
      loads.push(idle(view.map));
      const { terrain, roads, images } = setups[mode === 'shared-data' ? 0 : i];
      view.map.setTerrain(terrain);
      view.map.addLayer({
        id: 'imagery',
        type: 'raster',
        source: images,
        tileFadeDurationMs: 0,
      });
      view.map.addLayer({
        id: 'streets',
        type: 'line',
        source: roads,
        paint: { width: 2, color: '#ff3030' },
      });
    }
    // Heap counters include all owners of the same WebAssembly.Memory. Sample each heap once.
    const heaps = mode === 'separate' ? views : [views[0]];
    const vector = heaps.map((view) => view.vectorStatistics());
    await Promise.all(loads);
    const settled = frames.map((list) => list.length);
    for (let step = 1; step <= 6; step++) {
      const drawn = views.map((view) => idle(view.map));
      for (const { map } of views) map.setView({ bearing: step * 0.1 });
      await Promise.all(drawn);
    }
    await new Promise(requestAnimationFrame);
    const gc = (window as Window & { gc: () => void }).gc;
    gc();
    const times = frames
      .flatMap((list, i) => list.slice(settled[i]).map((f) => f.cpuMs))
      .sort((a, b) => a - b);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    return {
      mode,
      count,
      overlap,
      builds: sum(vector.map((v) => v.builds)),
      roadBytes: sum(vector.map((v) => v.bytes)),
      elevationBytes: sum(
        heaps.map((v) => v.resources().elevation.sampleBytes)
      ),
      retainedInputBytes: sum(
        inputs.map((ref) => ref.deref()?.byteLength ?? 0)
      ),
      requests: calls.length,
      distinct: new Set(calls).size,
      decodes,
      gpu: frames.map((list) =>
        sum(list.map((f) => f.textureBytes + f.bufferBytes))
      ),
      frames: times.length,
      medianMs: times[Math.floor(times.length / 2)],
    };
  } finally {
    window.fetch = fetchImage;
    window.createImageBitmap = decode;
    for (const view of views) view.map.release();
    for (const owner of owners) owner.release();
    sharedGrid?.release();
    external?.release();
    for (const canvas of canvases) {
      canvas
        .getContext('webgl2')
        ?.getExtension('WEBGL_lose_context')
        ?.loseContext();
      canvas.remove();
    }
  }
};
