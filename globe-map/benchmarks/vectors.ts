// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createObservedGlobeData } from '../src/benchmark.ts';
import type { FrameMeasurement } from '../src/measurement.ts';
import type { VectorData, VectorPath } from '../src/vector-types.ts';
import type { WasmVariant, RasterSource } from '../src/types.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import { createTerrainSummaryGpuTimer } from '../tests/terrain-summary-gpu-timer.ts';
import { observeVectorGpu } from './vector-gpu-observation.ts';
import { getSceneSampleCount } from '../src/scene-target.ts';

const rectangle = (
  west: number,
  south: number,
  east: number,
  north: number
) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const geometry = (workload: string): VectorData => {
  const coordinates: number[] = [],
    paths: VectorPath[] = [],
    features: { id: number; properties: {} }[] = [];
  const add = (
    feature: number,
    kind: VectorPath['kind'],
    points: number[][]
  ) => {
    paths.push({
      feature,
      kind,
      start: coordinates.length / 3,
      count: points.length,
    });
    for (const [x, y] of points) coordinates.push(x, y, NaN);
  };
  features.push({ id: 0, properties: {} });
  add(0, 'outer', rectangle(-4, -4, 4, 4));
  add(0, 'hole', rectangle(-1, -1, 1, 1));
  if (workload === 'holes')
    for (let x = 0; x < 8; x++)
      for (let y = 0; y < 8; y++) {
        const west = -3.8 + 0.3 * x,
          south = -3.8 + 0.3 * y;
        add(0, 'hole', rectangle(west, south, west + 0.1, south + 0.1));
      }
  if (workload === 'many' || workload === 'outside')
    for (let i = 0; i < 400; i++) {
      const x = (workload === 'outside' ? 150 : -3.8) + (i % 20) * 0.38,
        y = -3.8 + Math.floor(i / 20) * 0.38;
      features.push({ id: i + 1, properties: {} });
      add(i + 1, 'line', [
        [x, y],
        [x + 0.1, y + 0.1],
      ]);
    }
  if (workload === 'long')
    add(
      0,
      'line',
      Array.from({ length: 1500 }, (_, i) => [
        -10 + i / 75,
        3 + Math.sin(i / 120) * 0.3,
      ])
    );
  if (workload === 'projected') {
    const extent = 65536,
      scale = extent / 22.5;
    for (let i = 0; i < coordinates.length; i += 3) {
      coordinates[i] = Math.round(coordinates[i] * scale);
      coordinates[i + 1] = Math.round(
        ((-Math.asinh(Math.tan((coordinates[i + 1] * Math.PI) / 180)) * 180) /
          Math.PI) *
          scale
      );
    }
    return {
      features,
      paths,
      coordinates: new Float64Array(coordinates),
      space: { projection: 'web-mercator', z: 4, x: 8, y: 8, extent },
    };
  }
  return { features, paths, coordinates: new Float64Array(coordinates) };
};
const relief = (revision: number): HeightGrid => ({
  sourceId: 'relief',
  id: 'regional',
  revision: String(revision),
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 5,
  height: 5,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west: -6, north: 6, east: 6, south: -6 },
  values: Float32Array.from(
    { length: 25 },
    (_, i) =>
      5000 + (i % 5 === 2 ? 45000 : 0) + (i === 12 ? revision * 3000 : 0)
  ),
  validity: new Uint8Array(25).fill(1),
});
const nextFrame = async () =>
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const run = async (
  wasm: WasmVariant,
  antialias: boolean,
  workload: string,
  reference: boolean
) => {
  const old = document.querySelector('canvas')!,
    canvas = old.cloneNode(false) as HTMLCanvasElement;
  old.replaceWith(canvas);
  const gl = canvas.getContext('webgl2', { antialias, alpha: false })!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(
    gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  );
  const gpuSnapshot = observeVectorGpu(gl);
  const newTimer = () =>
    createTerrainSummaryGpuTimer(
      gl,
      {
        now: () => performance.now(),
        nextFrame,
        scheduleTimeout: (callback, ms) => {
          const id = setTimeout(callback, ms);
          return () => clearTimeout(id);
        },
      },
      5000
    );
  let timer = newTimer(),
    measuring = false;
  let frame: FrameMeasurement | undefined,
    frames = 0;
  let measuredFrames: FrameMeasurement[] = [];
  const dataset = await createObservedGlobeData({ wasm });
  const observed = dataset.createObservedView(
    canvas,
    {
      antialias,
      // Pixel probes and geometry costs refer to the specified pose on the next frame.
      cameraMotion: false,
      view: { lng: 0, lat: 0, z: 1500000, pitch: 0, bearing: 0 },
      stars: { enabled: false },
    },
    (value) => {
      frame = value;
      frames++;
      if (measuring) {
        timer.end();
        if (value) measuredFrames.push(value);
      }
    },
    () => {
      if (measuring) timer.begin(performance.now());
    }
  );
  const map = observed.map,
    errors: string[] = [];
  observed.setRecording(true);
  map.on('error', (error) => errors.push(error.message));
  const settle = async (action: () => void) =>
    await new Promise<void>((resolve) => {
      const off = map.on('idle', () => {
        off();
        resolve();
      });
      action();
      map.resize();
    });
  const samples: {
    label: string;
    cpuMs: number;
    draws: number;
    heapBytes: number;
    prepareMs: number;
    frames: number;
    textureBytes: number;
    bufferBytes: number;
    gpuMs: number | null;
    gpuStatus: string;
    gpuStorage: { bytes: number; peakBytes: number };
    indexedDraws: number;
    uniformLookups: number;
    programCreations: number;
    submitMs: number;
    triangles: number;
    segments: number;
    shapes: ReturnType<typeof observed.vectorStatistics>;
  }[] = [];
  const measure = async (label: string, action: () => void) => {
    measuredFrames = [];
    const before = gpuSnapshot();
    measuring = true;
    try {
      await settle(action);
    } finally {
      measuring = false;
    }
    const times = await timer.drain(),
      gpu = times.at(-1);
    const after = gpuSnapshot();
    samples.push({
      label,
      cpuMs: frame?.cpuMs ?? 0,
      textureBytes: measuredFrames.reduce((sum, f) => sum + f.textureBytes, 0),
      bufferBytes: measuredFrames.reduce((sum, f) => sum + f.bufferBytes, 0),
      draws: frame?.work.vectorPatchDraws ?? 0,
      heapBytes: frame?.memoryBytes ?? 0,
      prepareMs: measuredFrames.reduce(
        (sum, f) => sum + (f.operations.gm_vector_select?.ms ?? 0),
        0
      ),
      gpuStorage: { bytes: after.bytes, peakBytes: after.peakBytes },
      indexedDraws: after.draws - before.draws,
      uniformLookups: after.uniformLookups - before.uniformLookups,
      programCreations: after.programCreations - before.programCreations,
      submitMs: after.drawMs - before.drawMs,
      triangles: measuredFrames.reduce(
        (sum, f) => sum + (f.work.vectorTriangles ?? 0),
        0
      ),
      segments: measuredFrames.reduce(
        (sum, f) => sum + (f.work.vectorSegments ?? 0),
        0
      ),
      frames: measuredFrames.length,
      gpuMs: gpu?.ms ?? null,
      gpuStatus: gpu?.status ?? 'unavailable',
      shapes: observed.vectorStatistics(),
    });
  };
  const probes = [
    [-2, 0],
    [-0.51, 0.53],
    [6, 0],
    [2, 1],
  ];
  const pixels = async (locations = probes) =>
    await new Promise<number[][]>((resolve) => {
      const off = map.on('render', () => {
        off();
        resolve(
          locations.map(([lng, lat, dx = 0, dy = 0]) => {
            const p = map.project({ lng, lat })!,
              rgba = new Uint8Array(4);
            gl.readPixels(
              Math.round(p.x + dx),
              canvas.height - 1 - Math.round(p.y + dy),
              1,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              rgba
            );
            return [...rgba];
          })
        );
      });
      map.resize();
    });
  const data = geometry(workload),
    base = observed.vectorStatistics(true),
    source = dataset.addSource({ id: 'features', type: 'vector' });
  const { measurement: input } = observed.measureInput(() => {
    if (!reference) source.replaceGeometry(data);
  });
  const fill = map.addLayer({
    type: 'fill',
    source,
    id: 'fill',
    paint: { color: '#ff0000' },
    opacity: 0.7,
    visible: !reference,
  });
  const line = map.addLayer({
    type: 'line',
    source,
    id: 'outline',
    paint: { color: '#ffffff', width: 16000, unit: 'meters' },
    visible: !reference,
  });
  let raster: RasterSource | undefined;
  if (reference) {
    raster = dataset.addSource({
      type: 'raster-xyz',
      id: 'reference',
      tilingScheme: 'equirectangular',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 8,
      urlTemplate: location.origin + '/step21-mask/ff0000/{z}/{x}/{y}.png',
    });
    map.addLayer({ id: 'reference', type: 'raster', source: raster });
  }
  try {
    const selectRelief = (revision: number) => {
      const terrain = map.data.registerTerrain(relief(revision));
      try {
        map.setTerrain(terrain);
      } finally {
        terrain.release();
      }
    };
    await measure('initial', () => selectRelief(1));
    const terrain = await pixels();
    const staticFrames = frames;
    await nextFrame();
    await nextFrame();
    const idleFrames = frames - staticFrames;
    for (let i = 0; i < 3; i++) await measure('redraw', () => {});
    await measure('color', () =>
      raster
        ? raster.setContext({
            urlTemplate:
              location.origin + '/step21-mask/ff0001/{z}/{x}/{y}.png',
            cacheKey: 'color',
          })
        : fill.setPaint({ color: '#ff0001' })
    );
    await measure('camera', () => map.setView({ lng: 1.2 }));
    await measure('terrain', () => selectRelief(2));
    const updated = await pixels();
    await measure('reload', () =>
      raster ? raster.reload() : source.replaceGeometry(data)
    );
    let occluded: number[][] = [],
      restored: number[][] = [];
    const order: number[][] = [];
    const strokes: Record<string, number[]> = {};
    const horizon: number[][] = [];
    let oblique: number[][] = [];
    let farSide: number[] = [];
    if (!reference && workload === 'regional') {
      await measure('constant', () => {
        fill.setPlacement({ mode: 'constant', heightMeters: -50000 });
        line.setState({ visible: false });
      });
      occluded = await pixels();
      await settle(() => {
        fill.setPlacement({ mode: 'terrain' });
        line.setState({ visible: true });
      });
      timer.dispose();
      const ext = gl.getExtension('WEBGL_lose_context')!;
      await new Promise<void>((resolve) => {
        const off = map.on('contextlost', () => {
          off();
          resolve();
        });
        ext.loseContext();
      });
      await nextFrame();
      await new Promise<void>((resolve) => {
        const off = map.on('idle', () => {
          off();
          resolve();
        });
        ext.restoreContext();
      });
      timer = newTimer();
      restored = await pixels();
      if (wasm === 'scalar') {
        const overlay = map.addLayer({
          type: 'fill',
          id: 'overlay',
          source,
          opacity: 0.5,
          paint: { color: '#0000ff' },
        });
        order.push((await pixels())[0]);
        map.moveLayer(overlay.id, fill.id);
        order.push((await pixels())[0]);
        overlay.release();
        map.setView({ lng: 0, lat: 0, pitch: 10, bearing: 15 });
        oblique = await pixels();
        // Read pixels outside a straight endpoint and on the outside corner of a right-angle turn.
        map.setTerrain(null);
        map.setView({ lng: 0, lat: 0, pitch: 0, bearing: 0 });
        source.replaceGeometry({
          features: [{ id: 'corner', properties: {} }],
          paths: [{ kind: 'line', feature: 0, start: 0, count: 3 }],
          coordinates: Float64Array.of(-2, 0, NaN, 0, 0, NaN, 0, 2, NaN),
        });
        const corners = [
          [-2, 0, -9, 0],
          [-2, 0, -10, 10],
          [0, 0, 7, 8],
          [0, 0, 10, 10],
          [-1, 0, 0, 9],
          [-1, 0, 0, 15],
        ];
        for (const [cap, join] of [
          ['round', 'round'],
          ['square', 'miter'],
          ['butt', 'bevel'],
        ] as const) {
          line.setPaint({ unit: 'pixels', width: 24, cap, join });
          strokes[cap] = (await pixels(corners)).map((color) => color[0]);
        }
        const degree = Math.abs(
          map.project({ lng: 0, lat: 0 })!.x -
            map.project({ lng: -1, lat: 0 })!.x
        );
        const meters = (14 * 111319) / degree;
        line.setPaint({ unit: 'meters', width: meters });
        strokes.meters = (await pixels([[-1, 0, 0, 9]])).map(
          (color) => color[0]
        );
        map.setView({ z: 750000 });
        strokes.nearMeters = (await pixels([[-1, 0, 0, 9]])).map(
          (color) => color[0]
        );
        line.setPaint({ unit: 'pixels', width: 24 });
        strokes.nearPixels = (await pixels(corners.slice(4))).map(
          (color) => color[0]
        );
        source.replaceGeometry({
          features: [{ id: 'acute', properties: {} }],
          paths: [{ kind: 'line', feature: 0, start: 0, count: 3 }],
          coordinates: Float64Array.of(-2, 0, NaN, 0, 0, NaN, -2, 0.3, NaN),
        });
        line.setPaint({ join: 'miter' });
        strokes.acute = (
          await pixels([
            [0, 0, 55, 0],
            [-1, 0],
          ])
        ).map((color) => color[0]);
        // Front and rear regions intersect the same sightline near the limb.
        // Moving the region beyond the horizon must reveal the bare globe at that pixel.
        map.setView({ lng: 0, lat: 0, z: 15000000 });
        line.setState({ visible: false });
        for (const [west, east] of [
          [44, 70],
          [78, 110],
        ]) {
          source.replaceGeometry({
            features: [{ id: 'limb', properties: {} }],
            paths: [{ kind: 'outer', feature: 0, start: 0, count: 5 }],
            coordinates: Float64Array.from(
              rectangle(west, -10, east, 10).flatMap(([x, y]) => [x, y, NaN])
            ),
          });
          horizon.push((await pixels([[56, 0]]))[0]);
        }
        await settle(() => map.setView({ lng: 180, lat: 0 }));
        farSide = (await pixels([[180, 0]]))[0];
      }
    }
    await measure('release', () => {
      for (const layer of map.getLayers()) layer.release();
      for (const owner of dataset.getSources()) owner.release();
    });
    return {
      wasm,
      antialias,
      workload,
      reference,
      vertices: data.coordinates.length / 3,
      featureCount: data.features.length,
      rings: data.paths.filter((v) => v.kind !== 'line').length,
      base,
      quality: map.getQuality(),
      renderer,
      userAgent: navigator.userAgent,
      samplesPerPixel: getSceneSampleCount(gl),
      importMs: input!.cpuMs,
      buildMs: input!.operations.gm_vector_build?.ms ?? 0,
      idleFrames,
      terrain,
      updated,
      occluded,
      restored,
      order,
      strokes,
      horizon,
      oblique,
      farSide,
      samples,
      errors,
    };
  } finally {
    timer.dispose();
    map.release();
    dataset.release();
  }
};
Object.assign(window, { vectorDriver: { run } });

/** Output of one public API scenario in the local WebGL driver. */
export type VectorScenario = Awaited<ReturnType<typeof run>>;
