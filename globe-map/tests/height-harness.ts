// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { decodeLegacyElevationTxt } from './elevation-txt-legacy-fixture.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { evaluatePointHeight } from '../src/height.ts';
import type { PointHeight } from '../src/height.ts';
import type { FrameMeasurement, InputMeasurement } from '../src/measurement.ts';
import type {
  GlobeMap,
  IconLayer,
  IconSizeUnit,
  PointSource,
  WasmVariant,
  RasterLayer,
} from '../src/types.ts';
import type { HeightGrid } from '../src/terrain-types.ts';
import { createTerrainGPUProbe } from './terrain-gpu-probe.ts';
import { decodeLegacyElevationPng } from './elevation-png-legacy-fixture.ts';
import { decodeLegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const output = document.querySelector<HTMLElement>('#status')!;
const frames: FrameMeasurement[] = [];
let map: GlobeMap;
let points: PointSource;
let icons: IconLayer;
let tileUrl: string | undefined;
let original: PointHeight;
let resourceSnapshot: () => {
  wasmCapacityBytes: number;
  created: number;
  freed: number;
};
let gpuProbe: ReturnType<typeof createTerrainGPUProbe> | undefined;
let observed: Awaited<ReturnType<typeof createObservedTestView>>;
let submissions = 0,
  submissionStart = 0,
  submissionMs = 0;
let lastFrame: FrameMeasurement | undefined;

/** Times a separate stationary submission pass; never contributes to CPU baseline samples. */
const measureGPU = async () => {
  const gl = canvas.getContext('webgl2')!;
  const extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!extension)
    return { supported: false, disjoint: false, milliseconds: [] as number[] };
  const queries: WebGLQuery[] = [];
  let active: WebGLQuery | undefined;
  const originals = {
    drawElements: gl.drawElements,
    drawElementsInstanced: gl.drawElementsInstanced,
    drawArrays: gl.drawArrays,
    drawArraysInstanced: gl.drawArraysInstanced,
  };
  const begin = () => {
    if (active) return;
    active = gl.createQuery();
    queries.push(active);
    gl.beginQuery(extension.TIME_ELAPSED_EXT, active);
  };
  gl.drawElements = (...args) => {
    begin();
    originals.drawElements.apply(gl, args);
  };
  gl.drawElementsInstanced = (...args) => {
    begin();
    originals.drawElementsInstanced.apply(gl, args);
  };
  gl.drawArrays = (...args) => {
    begin();
    originals.drawArrays.apply(gl, args);
  };
  gl.drawArraysInstanced = (...args) => {
    begin();
    originals.drawArraysInstanced.apply(gl, args);
  };
  gl.getParameter(extension.GPU_DISJOINT_EXT);
  try {
    for (let i = 0; i < 28; i++)
      await new Promise<void>((resolve) => {
        const off = map.on('render', () => {
          off();
          if (active) gl.endQuery(extension.TIME_ELAPSED_EXT);
          active = undefined;
          resolve();
        });
        map.resize();
      });
    // Submit the final query even though the stationary map has no further redraws.
    gl.flush();
    while (!gl.getQueryParameter(queries.at(-1)!, gl.QUERY_RESULT_AVAILABLE)) {
      if (gl.getParameter(extension.GPU_DISJOINT_EXT))
        return {
          supported: true,
          disjoint: true,
          milliseconds: [] as number[],
        };
      await new Promise(requestAnimationFrame);
    }
    const disjoint = !!gl.getParameter(extension.GPU_DISJOINT_EXT);
    return {
      supported: true,
      disjoint,
      milliseconds: disjoint
        ? []
        : queries
            .slice(4)
            .map(
              (query) =>
                Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6
            ),
    };
  } finally {
    if (active) gl.endQuery(extension.TIME_ELAPSED_EXT);
    for (const query of queries) gl.deleteQuery(query);
    Object.assign(gl, originals);
  }
};

/** Measures decoding/array insertion separately from mesh construction and network latency.
 * TXT/PNG and local JSON use independently preserved legacy decoders. */
const measureElevationInputs = async () => {
  const width = 256,
    height = 256;
  const values = Array.from({ length: width * height }, (_, index) =>
    index % 997 === 0 ? null : (index % width) + Math.floor(index / width) - 256
  );
  const bounds = { west: -0.064, east: 0.064, north: 0.064, south: -0.064 };
  const reports = [];
  for (const encoding of [
    'gsi-txt',
    'gsi-png',
    'terrain-rgb',
    'terrarium',
    'local-json',
  ] as const) {
    let bytes: Uint8Array;
    if (encoding === 'gsi-txt')
      bytes = new TextEncoder().encode(
        Array.from({ length: height }, (_, row) =>
          values
            .slice(row * width, (row + 1) * width)
            .map((value) => (value === null ? 'e' : value))
            .join(',')
        ).join('\n')
      );
    else if (encoding === 'local-json')
      bytes = new TextEncoder().encode(
        JSON.stringify({
          format: 'chronical-elevation-grid',
          version: 1,
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          width,
          height,
          sampleLocation: 'cell-centers',
          halo: 0,
          bounds,
          values,
        })
      );
    else {
      const pixels = new Uint8ClampedArray(values.length * 4);
      for (let index = 0; index < values.length; index++) {
        const value = values[index];
        const code =
          encoding === 'gsi-png'
            ? ((value ?? 0) * 100) & 0xffffff
            : encoding === 'terrain-rgb'
              ? ((value ?? 0) + 10000) * 10
              : ((value ?? 0) + 32768) * 256;
        pixels.set(
          [
            code >>> 16,
            (code >>> 8) & 255,
            code & 255,
            value === null ? 0 : 255,
          ],
          index * 4
        );
      }
      const picture = new OffscreenCanvas(width, height);
      picture
        .getContext('2d')!
        .putImageData(new ImageData(pixels, width, height), 0, 0);
      bytes = new Uint8Array(
        await (await picture.convertToBlob({ type: 'image/png' })).arrayBuffer()
      );
    }
    const milliseconds = [];
    let decoded: Awaited<ReturnType<typeof decodeLegacyElevationPng>>;
    for (let iteration = 0; iteration < 28; iteration++) {
      const start = performance.now();
      decoded =
        encoding === 'local-json'
          ? await decodeLegacyElevationGrid(bytes, undefined)
          : encoding === 'gsi-txt'
            ? await decodeLegacyElevationTxt(bytes, width, height, undefined)
            : await decodeLegacyElevationPng(
                bytes,
                encoding,
                width,
                height,
                undefined
              );
      if (iteration >= 4) milliseconds.push(performance.now() - start);
    }
    for (let index = 0; index < values.length; index++) {
      if (
        decoded!.validity[index] !== Number(values[index] !== null) ||
        (values[index] !== null && decoded!.values[index] !== values[index])
      )
        throw new Error('Decoded height changed during benchmark.');
    }
    const start = performance.now();
    setFixtureTerrain(map, {
      ...decoded!,
      sourceId: 'decode-benchmark',
      id: encoding,
      revision: '1',
      unit: 'meters',
      verticalReference: 'sphere',
      bounds,
      tilingScheme: 'equirectangular',
      sampleLocation: 'cell-centers',
      halo: 0,
    });
    const nativeInsertMs = performance.now() - start,
      terrainState = map.getTerrainState();
    reports.push({
      encoding,
      implementation: 'legacy-js',
      width,
      height,
      encodedBytes: bytes.byteLength,
      decodedBytes: decoded!.values.byteLength + decoded!.validity.byteLength,
      milliseconds,
      nativeInsertMs,
      nativeGridBytes: terrainState.allocatedBytes,
      validSamples: terrainState.validSamples,
    });
    map.setTerrain(null);
  }
  return reports;
};

const capture = () => {
  const gl = canvas.getContext('webgl2')!;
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
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity,
    count = 0;
  for (let y = 0; y < canvas.height; y++)
    for (let x = 0; x < canvas.width; x++) {
      const at = (y * canvas.width + x) * 4;
      if (pixels[at] > 240 && pixels[at + 1] < 10 && pixels[at + 2] < 10) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, canvas.height - y - 1);
        bottom = Math.max(bottom, canvas.height - y - 1);
        count++;
      }
    }
  return count
    ? {
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        width: right - left + 1,
        height: bottom - top + 1,
        count,
      }
    : null;
};

const render = async (action: () => void) =>
  await new Promise<ReturnType<typeof capture>>((resolve) => {
    const off = map.on('render', () => {
      off();
      resolve(capture());
    });
    action();
    map.resize();
  });

const mount = async (wasm: WasmVariant, observeGPU = false): Promise<void> => {
  map?.release();
  if (tileUrl) URL.revokeObjectURL(tileUrl);
  frames.length = 0;
  gpuProbe?.restore();
  gpuProbe = observeGPU
    ? createTerrainGPUProbe(canvas.getContext('webgl2', { antialias: false })!)
    : undefined;
  observed = await createObservedTestView(
    canvas,
    {
      wasm,
      // The height measurements compare one prescribed pose per submitted frame.
      cameraMotion: false,
      view: { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
      antialias: false,
      quality: { maxPixelRatio: 1 },
    },
    (sample) => {
      submissionMs = performance.now() - submissionStart;
      submissions++;
      lastFrame = sample;
      if (sample) frames.push(sample);
    },
    () => {
      submissionStart = performance.now();
    }
  );
  map = observed.map;
  observed.setRecording(true);
  resourceSnapshot = observed.resources;
  const image = new OffscreenCanvas(256, 256),
    context = image.getContext('2d')!;
  context.fillStyle = '#284b5a';
  context.fillRect(0, 0, 256, 256);
  tileUrl = URL.createObjectURL(await image.convertToBlob());
  const source = map.data.addSource({
    id: 'ground',
    type: 'raster-xyz',
    tilingScheme: 'web-mercator',
    urlTemplate: `${tileUrl}#{z}/{x}/{y}`,
    tileSize: 256,
    minZoom: 1,
    maxZoom: 1,
  });
  map.addLayer({ id: 'ground', type: 'raster', source });
  const picture = await map.data.addIcon({
    id: 'height',
    image: new ImageData(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1),
  });
  points = map.data.addSource({ id: 'height', type: 'points' });
  icons = map.addLayer({
    id: 'height',
    type: 'icons',
    source: points,
    style: { image: picture, width: 24, height: 24, anchor: [0.5, 0.5] },
  });
  await new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    map.resize();
  });
};

const configure = async (settings: {
  value: number | null;
  reference: string;
  pitch: number;
  offset: boolean;
  sizeUnit: IconSizeUnit;
}) => {
  original = Object.freeze({
    value: settings.value,
    unit: 'meters',
    reference: settings.reference,
    placement: 'absolute',
  });
  const evaluated = evaluatePointHeight(original, 'sphere');
  const bounds = await render(() => {
    map.setView({
      lng: 0,
      lat: 0,
      z: 10000,
      pitch: settings.pitch,
      bearing: 0,
    });
    const size = settings.sizeUnit === 'pixels' ? 24 : 800;
    icons.setStyle({
      mode: 'billboard',
      sizeUnit: settings.sizeUnit,
      width: size,
      height: size,
    });
    points.replace(
      evaluated.status === 'resolved'
        ? [
            {
              id: 'height',
              lng: settings.offset ? 0.01 : 0,
              lat: settings.offset ? 0.01 : 0,
              z: evaluated.heightMeters,
            },
          ]
        : []
    );
  });
  const result = {
    original,
    evaluated,
    rendered: points.getPoint('height') ?? null,
    bounds,
    frame: frames.at(-1),
  };
  document.querySelector<HTMLInputElement>('#height')!.value = String(
    settings.value ?? 0
  );
  document.querySelector<HTMLInputElement>('#missing')!.checked =
    settings.value === null;
  document.querySelector<HTMLSelectElement>('#reference')!.value =
    settings.reference;
  document.querySelector<HTMLSelectElement>('#pitch')!.value = String(
    settings.pitch
  );
  document.querySelector<HTMLInputElement>('#offset')!.checked =
    settings.offset;
  document.querySelector<HTMLSelectElement>('#unit')!.value = settings.sizeUnit;
  output.textContent = JSON.stringify(result, null, 2);
  return result;
};

const baseline = async (count: number) => {
  map.setTerrain(null);
  map.getLayer('benchmark-cloud')?.setState({ visible: false });
  map.setView({ lng: 0, lat: 0, z: 10000, pitch: 0, bearing: 0 });
  icons.setStyle({
    mode: 'billboard',
    sizeUnit: 'pixels',
    width: 2,
    height: 2,
  });
  points.replace(
    Array.from({ length: count }, (_, id) => ({
      id,
      lng: ((id % 317) - 158) / 16000,
      lat: (Math.floor(id / 317) - 158) / 16000,
      z: 0,
    }))
  );
  await render(() => {});
  const samples: FrameMeasurement[] = [];
  for (let i = 0; i < 28; i++) {
    await new Promise<void>((resolve) => {
      const off = map.on('render', () => {
        off();
        if (i >= 4) samples.push(frames.at(-1)!);
        resolve();
      });
      map.setView({ bearing: (i + 1) * 0.2 });
    });
  }
  const still = await render(() => {});
  return { count, samples, stationary: frames.at(-1)!, visibleBounds: still };
};

interface TerrainWorkload {
  readonly count: number;
  readonly terrain: 'none' | 'flat' | 'rough';
  readonly cloud: null | 0 | 5000;
}

const prepareTerrain = async (options: TerrainWorkload) => {
  gpuProbe?.reset();
  const { count, terrain } = options;
  let cloud = map.getLayer('benchmark-cloud') as RasterLayer | undefined;
  if (!cloud)
    cloud = map.addLayer({
      id: 'benchmark-cloud',
      type: 'raster',
      source: map.getLayer('ground')!.source as RasterLayer['source'],
      opacity: 0.2,
      placement: { mode: 'constant', heightMeters: 0 },
    });
  cloud.setState({ visible: options.cloud !== null });
  cloud.setPlacement({ mode: 'constant', heightMeters: options.cloud ?? 0 });
  map.setView({ lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 });
  icons.setStyle({
    mode: 'billboard',
    sizeUnit: 'pixels',
    width: 2,
    height: 2,
  });
  const values = Float32Array.from({ length: 33 * 33 }, (_, at) =>
    terrain === 'rough'
      ? 300 *
        Math.sin(((at % 33) * Math.PI) / 16) *
        Math.cos((Math.floor(at / 33) * Math.PI) / 16)
      : 0
  );
  const grid: HeightGrid = {
    sourceId: 'benchmark',
    id: 'surface',
    revision: terrain,
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 33,
    height: 33,
    halo: 0,
    sampleLocation: 'nodes',
    bounds: { west: -0.064, east: 0.064, north: 0.064, south: -0.064 },
    values,
    validity: new Uint8Array(values.length).fill(1),
  };
  const begin = performance.now();
  const terrainInput = observed.measureInput(() =>
    setFixtureTerrain(map, terrain === 'none' ? null : grid)
  ).measurement;
  const terrainApplyMs = performance.now() - begin;
  const input = Array.from({ length: count }, (_, id) => ({
    id,
    lng: ((id % 317) - 158) / 16000,
    lat: (Math.floor(id / 317) - 158) / 16000,
    z: terrain === 'none' ? 0 : 100,
    ...(terrain === 'none'
      ? {}
      : { placement: { mode: 'relative-to-terrain' as const } }),
  }));
  const pointInput = observed.measureInput(() =>
    points.replace(input)
  ).measurement;
  await render(() => {});
  const initialFrame = frames.at(-1)!;
  return {
    input,
    terrainApplyMs,
    terrainInput,
    pointInput,
    initialFrame,
    normalizedInputBytes:
      terrain === 'none' ? 0 : values.byteLength + grid.validity.byteLength,
  };
};

/** Records the final terrain workload with the same camera, viewport and sampling as the initial baseline. */
const measureTerrain = async (
  options: TerrainWorkload & {
    motion: 'still' | 'camera' | 'vertical' | 'horizontal';
  }
) => {
  const { input, terrainApplyMs, initialFrame, normalizedInputBytes } =
    await prepareTerrain(options);
  const { motion } = options;
  const samples: { frame: FrameMeasurement; inputMs: number }[] = [];
  for (let i = 0; i < 28; i++) {
    let inputMs = 0;
    await new Promise<void>((resolve) => {
      const off = map.on('render', () => {
        off();
        resolve();
      });
      const start = performance.now();
      if (motion === 'camera') map.setView({ bearing: (i + 1) * 0.2 });
      else if (motion === 'vertical')
        points.updateMany(
          input.map((point) => ({ id: point.id, z: 100 + i * 10 }))
        );
      else if (motion === 'horizontal')
        points.updateMany(
          input.map((point) => ({ id: point.id, lng: point.lng + i * 0.0001 }))
        );
      inputMs = performance.now() - start;
      map.resize();
    });
    if (i >= 4) samples.push({ frame: frames.at(-1)!, inputMs });
  }
  await render(() => {});
  const result = {
    ...options,
    terrainApplyMs,
    normalizedInputBytes,
    initialFrame,
    samples,
    stationary: frames.at(-1)!,
    rendering: map.getRenderingInfo(),
    terrainState: map.getTerrainState(),
    resources: resourceSnapshot(),
    gpu: gpuProbe?.snapshot(),
    example: map!.getPointView(points).getPointHeight(0),
  };
  for (const key of ['count', 'terrain', 'motion', 'cloud'] as const)
    document.querySelector<HTMLSelectElement>(`#performance-${key}`)!.value =
      String(options[key] ?? '');
  output.textContent = JSON.stringify(
    {
      ...options,
      frame: result.stationary,
      rendering: result.rendering,
      terrainState: result.terrainState,
    },
    null,
    2
  );
  return result;
};

/** Separates idle, forced submission and actual updates using the ordinary map scheduler. */
const measurePipeline = async (
  options: TerrainWorkload & {
    motion: 'idle' | 'redraw' | 'camera' | 'vertical' | 'horizontal';
    updatedCount: number;
    recording: boolean;
    legacyResize: boolean;
    warmup: number;
    samples: number;
    input?: 'records' | 'columns';
  }
) => {
  if (
    !Number.isInteger(options.updatedCount) ||
    options.updatedCount < 0 ||
    options.updatedCount > options.count
  )
    throw new RangeError('Invalid changed point count.');
  observed.setRecording(options.recording);
  const prepared = await prepareTerrain(options);
  const registration =
    options.input === 'columns'
      ? observed.measureInput(() =>
          points.createCoordinateBatch(
            Array.from({ length: options.count }, (_, id) => id)
          )
        )
      : undefined;
  const coordinateBatch = registration?.value;
  const coordinateIndices =
    options.updatedCount === options.count
      ? undefined
      : Uint32Array.from({ length: options.updatedCount }, (_, index) => index);
  const coordinateValues = new Float64Array(
    options.input === 'columns' ? options.updatedCount : 0
  );
  await new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    map.resize();
  });
  const samples: {
    inputMs: number;
    input: InputMeasurement | undefined;
    submissionMs: number;
    frame: FrameMeasurement | undefined;
    submissions: number;
  }[] = [];
  for (let i = 0; i < options.warmup + options.samples; i++) {
    const before = submissions;
    let input: InputMeasurement | undefined;
    let inputMs = 0;
    const action = () => {
      const start = performance.now();
      input = observed.measureInput(() => {
        if (options.motion === 'camera')
          map.setView({ bearing: (i + 1) * 0.2 });
        else if (
          options.motion === 'vertical' ||
          options.motion === 'horizontal'
        ) {
          if (coordinateBatch) {
            observed.inputStage('inputPreparation', () => {
              observed.inputWork('inputCoordinateValues', options.updatedCount);
              if (options.motion === 'vertical')
                coordinateValues.fill(100 + (i + 1) * 10);
              else
                for (let id = 0; id < options.updatedCount; id++)
                  coordinateValues[id] =
                    prepared.input[id].lng + (i + 1) * 0.0001;
            });
            const accepted = coordinateBatch.update({
              ...(coordinateIndices ? { indices: coordinateIndices } : {}),
              ...(options.motion === 'vertical'
                ? { z: coordinateValues }
                : { lng: coordinateValues }),
            });
            if (!accepted)
              throw new Error('Coordinate workload binding became stale.');
            return;
          }
          const updates = observed.inputStage('inputPreparation', () => {
            observed.inputWork('inputPointObjects', options.updatedCount);
            return Array.from({ length: options.updatedCount }, (_, id) =>
              options.motion === 'vertical'
                ? { id, z: 100 + (i + 1) * 10 }
                : { id, lng: prepared.input[id].lng + (i + 1) * 0.0001 }
            );
          });
          points.updateMany(updates);
        }
      }).measurement;
      inputMs = performance.now() - start;
      if (options.legacyResize || options.motion === 'redraw') map.resize();
    };
    const idle =
      options.motion === 'idle' ||
      ((options.motion === 'horizontal' || options.motion === 'vertical') &&
        options.updatedCount === 0);
    if (idle && !options.legacyResize) {
      // Observe a host animation opportunity without requesting any map work.
      if (options.motion !== 'idle') action();
      await new Promise(requestAnimationFrame);
    } else
      await new Promise<void>((resolve) => {
        const off = map.on('render', () => {
          off();
          resolve();
        });
        action();
      });
    if (i >= options.warmup)
      samples.push({
        inputMs,
        input,
        submissionMs: submissions === before ? 0 : submissionMs,
        frame: submissions === before ? undefined : lastFrame,
        submissions: submissions - before,
      });
  }
  const gl = canvas.getContext('webgl2')!;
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
  let hash = 2166136261;
  for (const value of pixels) hash = Math.imul(hash ^ value, 16777619) >>> 0;
  const result = {
    options,
    samples,
    initial: {
      terrain: prepared.terrainInput,
      points: prepared.pointInput,
      coordinateRegistration: registration?.measurement,
      frame: options.recording ? prepared.initialFrame : undefined,
    },
    hash,
    rendering: map.getRenderingInfo(),
    terrainState: map.getTerrainState(),
    resources: resourceSnapshot(),
    example: map!.getPointView(points).getPointHeight(0),
    view: map.getView(),
  };
  observed.setRecording(true);
  coordinateBatch?.release();
  return result;
};
const restoreTerrain = async () => {
  const gl = canvas.getContext('webgl2')!;
  const extension = gl.getExtension('WEBGL_lose_context')!;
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
    let hash = 2166136261;
    for (const value of pixels) hash = Math.imul(hash ^ value, 16777619) >>> 0;
    return {
      hash,
      gpu: gpuProbe!.snapshot(),
      resources: resourceSnapshot(),
      terrain: map.getTerrainState(),
      point: map!.getPointView(points).getPointHeight(0),
    };
  };
  await render(() => {});
  const before = snapshot();
  await new Promise<void>((resolve) => {
    const off = map.on('contextlost', () => {
      off();
      resolve();
    });
    extension.loseContext();
  });
  const lost = gpuProbe!.snapshot();
  await new Promise(requestAnimationFrame);
  await new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    extension.restoreContext();
  });
  return { before, lost, after: snapshot() };
};
const releaseTerrain = async () => {
  await render(() => {
    map.setTerrain(null);
    points.replace([]);
    map.getLayer('benchmark-cloud')?.release();
  });
  const terrain = map.getTerrainState(),
    before = resourceSnapshot(),
    gpuBefore = gpuProbe?.snapshot();
  map.release();
  return {
    terrain,
    before,
    after: resourceSnapshot(),
    gpuBefore,
    gpuAfter: gpuProbe?.snapshot(),
  };
};

const initialize = async () => {
  await mount('scalar');
  await configure({
    value: 5000,
    reference: 'sphere',
    pitch: 0,
    offset: true,
    sizeUnit: 'pixels',
  });
};
const ready = initialize();
document
  .querySelector<HTMLFormElement>('#performance-form')!
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const button = form.querySelector('button')!;
    button.disabled = true;
    const value = (id: string) =>
      document.querySelector<HTMLSelectElement>(`#performance-${id}`)!.value;
    try {
      await ready;
      const result = await measureTerrain({
        count: Number(value('count')),
        terrain: value('terrain') as 'none' | 'flat' | 'rough',
        motion: value('motion') as
          'still' | 'camera' | 'vertical' | 'horizontal',
        cloud:
          value('cloud') === '' ? null : (Number(value('cloud')) as 0 | 5000),
      });
      output.textContent = JSON.stringify(result, null, 2);
    } catch (error) {
      output.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  });
document
  .querySelector<HTMLFormElement>('#height-form')!
  .addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await ready;
      await configure({
        value: document.querySelector<HTMLInputElement>('#missing')!.checked
          ? null
          : Number(document.querySelector<HTMLInputElement>('#height')!.value),
        reference:
          document.querySelector<HTMLSelectElement>('#reference')!.value,
        pitch: Number(
          document.querySelector<HTMLSelectElement>('#pitch')!.value
        ),
        offset: document.querySelector<HTMLInputElement>('#offset')!.checked,
        sizeUnit: document.querySelector<HTMLSelectElement>('#unit')!
          .value as IconSizeUnit,
      });
    } catch (error) {
      output.textContent =
        error instanceof Error ? error.message : String(error);
    }
  });
Object.assign(window, {
  heightHarness: {
    ready,
    mount,
    configure,
    baseline,
    measureTerrain,
    measurePipeline,
    measureGPU,
    measureElevationInputs,
    restoreTerrain,
    releaseTerrain,
    frames,
    get map() {
      return map;
    },
  },
});
