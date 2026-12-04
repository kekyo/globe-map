// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createTestGlobe } from './globe-fixture.ts';
import {
  copyResidentGeometry,
  type TerrainProbeCore,
} from './terrain-resident-geometry.ts';
import { createMeter } from '../src/measurement.ts';
import { createTerrainGPUProbe } from './terrain-gpu-probe.ts';
import { createTerrainSummaryGpuTimer } from './terrain-summary-gpu-timer.ts';
import type { FrameMeasurement, InputMeasurement } from '../src/measurement.ts';
import type { GlobeMap, PointSource } from '../src/types.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
import type { SummaryDisplayScenario } from './terrain-summary-display-harness.ts';

/** One isolated terrain performance case; setup is excluded from action times. */
export interface SummaryPerformanceOptions {
  /** Unique evidence key, consumed by the local test collector. */
  readonly key: string;
  /** Explicit compiled arithmetic backend. */
  readonly variant: 'scalar' | 'simd';
  /** Frame/native work observation; memory passes require true. */
  readonly observation: boolean;
  /** CPU, elapsed-query and logical-memory instrumentation run separately. */
  readonly pass: 'cpu' | 'gpu' | 'memory';
  /** Explicit fixture; height workload is separate from the accepted W3 scenes. */
  readonly scenario: SummaryDisplayScenario | 'height-rough-33';
  /** Exact legacy height workload count; only valid with height-rough-33. */
  readonly queryPointCount?: 10000 | 100000;
  /** Separate parent/child fixture; evidence is required except in sequence timing. */
  readonly queryLocalEdit?: boolean;
  /** Sample identity for opt-in serial page sampling; every execute still creates a fresh map. */
  readonly querySample?: {
    /** Fresh page per pair side, or repeated execution on its retained page. */
    readonly schedule: 'fresh-page' | 'same-page';
    /** Independent campaign identity, fixed before measurement. */
    readonly campaignIndex: number;
    /** Warmup remains saved but is excluded only by the declared analysis rule. */
    readonly phase: 'warmup' | 'measurement';
    /** Zero-based index within this phase. */
    readonly sampleIndex: number;
    /** Zero-based index over warmup followed by measurement. */
    readonly ordinal: number;
    /** Actual preparation/execution order for this pair. */
    readonly order: 'before-first' | 'after-first';
  };
  /** Full-content preflight or bounded-observation sequence; omitted by legacy runs. */
  readonly querySequence?: 'preflight' | 'timing';
  /** Opt-in content preflight, outside action timing; never a formal timing pass. */
  readonly queryGeometry?: boolean;
  /** Optional explicit whole-W4 contract from the pinned pair manifest; sequence modes only. */
  readonly queryCounterContract?: {
    /** Distinguishes the combined optimization comparison from the25/26 increment. */
    readonly comparison: 'whole-W4-16-to-26';
    /** Actual exported facade width for this side, without reading unavailable values. */
    readonly count: 16 | 26;
    /** Ordered available names from the pinned pair observation mapping. */
    readonly names: readonly string[];
  };
  /** Opt-in fixed-product comparison; omitted by the existing W3 campaign. */
  readonly querySide?: 'before' | 'after';
}
interface Attempt {
  readonly at: number;
  readonly cpuMs: number;
  submitted: boolean;
  measurement: FrameMeasurement | null;
}
let revision = 0;

const terrain = (scenario: SummaryDisplayScenario): TerrainGridSet => {
  const size = 513;
  const values = new Float32Array(size * size);
  const validity = new Uint8Array(values.length).fill(1);
  if (scenario === 'parent' || scenario === 'previous') values.fill(37);
  if (scenario === 'remote-spike') values[values.length - 1] = 1000;
  if (scenario === 'remote-missing') validity[validity.length - 1] = 0;
  if (scenario === 'local-missing') {
    values.fill(100);
    validity[64 * size + 96] = 0;
  }
  if (scenario === 'local-tent')
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        values[y * size + x] =
          24 *
          Math.max(0, 1 - Math.abs(x - 64) / 16) *
          Math.max(0, 1 - Math.abs(y - 64) / 16);
  if (scenario === 'local-ridge')
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        values[y * size + x] =
          1000 *
          Math.max(0, 1 - Math.max(Math.abs(x - 64), Math.abs(y - 64)) / 32);
  const bounds = { west: 0, north: 1, east: 1, south: 0 };
  const id = String(++revision);
  return {
    sourceId: 'summary-display',
    revision: id,
    verticalReference: 'sphere',
    minimumMeters: scenario === 'local-ridge' ? -200 : 0,
    maximumMeters:
      scenario === 'remote-missing' || scenario === 'local-ridge' ? 3000 : 1000,
    retainPrevious: false,
    grids: [
      {
        id: 'grid',
        parentId: null,
        level: 0,
        bounds,
        grid: {
          sourceId: 'summary-display',
          id: 'grid',
          revision: id,
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          width: size,
          height: size,
          sampleLocation: 'nodes',
          halo: 0,
          bounds,
          values,
          validity,
        },
      },
    ],
  };
};

// Hash the exact incoming arrays before timing setTerrain; fixture generation
// and evidence serialization are not part of terrain construction measurements.
const describeTerrain = async (input: TerrainGridSet) => {
  const hash = async (values: Uint8Array) =>
    [
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', new Uint8Array(values))
      ),
    ]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
  return {
    ...input,
    grids: await Promise.all(
      input.grids.map(async (item) => {
        if (item.grid && !('values' in item.grid))
          throw new Error('The display fixture requires copied input arrays.');
        return {
          ...item,
          grid: item.grid
            ? {
                ...item.grid,
                values: undefined,
                validity: undefined,
                heightsSha256: await hash(
                  new Uint8Array(
                    item.grid.values.buffer,
                    item.grid.values.byteOffset,
                    item.grid.values.byteLength
                  )
                ),
                maskSha256: await hash(item.grid.validity),
              }
            : null,
        };
      })
    ),
  };
};

const prepare = async (scenario: SummaryDisplayScenario) => {
  const start = performance.now();
  const input = terrain(scenario),
    inputs = [input];
  if (scenario === 'parent')
    inputs.push({
      ...input,
      revision: String(++revision),
      grids: [
        ...input.grids,
        {
          id: 'child',
          parentId: 'grid',
          level: 1,
          bounds: input.grids[0].bounds,
          grid: null,
        },
      ],
    });
  if (scenario === 'previous')
    inputs.push({
      ...input,
      revision: String(++revision),
      retainPrevious: true,
      grids: [{ ...input.grids[0], grid: null }],
    });
  const generationMs = performance.now() - start;
  const metadata = await Promise.all(inputs.map(describeTerrain));
  return { inputs, generationMs, metadata };
};

// Keep the legacy height workload's coordinates, grid arithmetic and image setup.
// It is a separate fixture, not a denser version of the three W3 landmarks.
const prepareHeight = async () => {
  const start = performance.now();
  const grid: HeightGrid = {
    sourceId: 'benchmark',
    id: 'surface',
    revision: 'rough',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 33,
    height: 33,
    halo: 0,
    sampleLocation: 'nodes',
    bounds: { west: -0.064, east: 0.064, north: 0.064, south: -0.064 },
    values: Float32Array.from(
      { length: 33 * 33 },
      (_, at) =>
        300 *
        Math.sin(((at % 33) * Math.PI) / 16) *
        Math.cos((Math.floor(at / 33) * Math.PI) / 16)
    ),
    validity: new Uint8Array(33 * 33).fill(1),
  };
  const generationMs = performance.now() - start;
  // Describe the exact grid through the existing metadata schema. These are its
  // normalized envelope values; setTerrain below receives the HeightGrid itself.
  const metadata = await describeTerrain({
    sourceId: grid.sourceId,
    revision: grid.revision,
    verticalReference: 'sphere',
    minimumMeters: -300,
    maximumMeters: 300,
    retainPrevious: false,
    grids: [
      { id: grid.id, parentId: null, level: 0, bounds: grid.bounds, grid },
    ],
  });
  return { inputs: [grid], generationMs, metadata: [metadata] };
};
const textIdentity = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return {
    bytes: bytes.byteLength,
    sha256: [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join(''),
  };
};

// Separate from the historical single-grid scene: the parent payload and grid
// revision stay fixed, while the journal identifies the small child entry.
const prepareLocalChildEdit = async () => {
  const start = performance.now();
  const parent = terrain('local-tent'),
    entry = parent.grids[0],
    grid = entry.grid;
  if (!grid || !('values' in grid))
    throw new Error('Expected copied parent grid.');
  const bounds = {
    west: 60 / 512,
    north: 1 - 60 / 512,
    east: 68 / 512,
    south: 1 - 68 / 512,
  };
  const values = Float32Array.from(
    { length: 81 },
    (_, at) => grid.values[(60 + Math.floor(at / 9)) * 513 + 60 + (at % 9)]
  );
  const child: HeightGrid = {
    ...grid,
    id: 'local-child',
    revision: 'child-0',
    width: 9,
    height: 9,
    bounds,
    values,
    validity: new Uint8Array(81).fill(1),
  };
  const childEntry = {
    id: child.id,
    parentId: entry.id,
    level: 1,
    bounds,
    grid: child,
  };
  const initial: TerrainGridSet = {
    ...parent,
    revision: 'local-child-0',
    grids: [entry, childEntry],
  };
  const initialGenerationMs = performance.now() - start;
  const changedStart = performance.now(),
    changedValues = new Float32Array(values);
  const changes = [];
  for (let y = 3; y <= 5; y++)
    for (let x = 3; x <= 5; x++) {
      const index = y * 9 + x;
      changedValues[index] += 10;
      changes.push({
        index,
        parentX: 60 + x,
        parentY: 60 + y,
        before: values[index],
        after: changedValues[index],
      });
    }
  const replacement: TerrainGridSet = {
    ...initial,
    revision: 'local-child-1',
    grids: [
      entry,
      {
        ...childEntry,
        grid: { ...child, revision: 'child-1', values: changedValues },
      },
    ],
  };
  const replacementGenerationMs = performance.now() - changedStart;
  return {
    initial: {
      inputs: [initial],
      generationMs: initialGenerationMs,
      metadata: [await describeTerrain(initial)],
    },
    replacement: {
      inputs: [replacement],
      generationMs: replacementGenerationMs,
      metadata: [await describeTerrain(replacement)],
    },
    fixture: {
      name: 'local-child-edit',
      parentSamples: 513 * 513,
      childSamples: 81,
      bounds,
      changes,
      actionClock: 1000,
    },
  };
};

let sampledPageExecutions = 0;
const runCase = async (options: SummaryPerformanceOptions) => {
  const sampledExecution = options.querySample
    ? {
        pageExecutionIndex: sampledPageExecutions++,
        pageUrl: location.href,
        beganAtMs: performance.now(),
      }
    : undefined;
  // Clears timeline entries, not HTTP/WASM caches. A late previous result POST
  // is also excluded below by its startTime. This precedes fixture/map setup.
  if (sampledExecution) performance.clearResourceTimings();
  if (options.pass === 'memory' && !options.observation)
    throw new Error('Memory peaks require explicit observation.');
  if (options.queryGeometry && !options.querySide)
    throw new Error('Geometry evidence requires the explicit25/26 query mode.');
  const sequence = options.querySequence;
  if (
    sequence !== undefined &&
    sequence !== 'preflight' &&
    sequence !== 'timing'
  )
    throw new Error('Unknown query sequence mode.');
  if (
    sequence &&
    (!options.querySide ||
      (options.scenario === 'local-tent'
        ? !options.queryLocalEdit
        : options.scenario !== 'height-rough-33') ||
      (sequence === 'preflight'
        ? !options.queryGeometry
        : Boolean(options.queryGeometry)))
  )
    throw new Error(
      'Sequence mode requires the explicit child/large fixture and matching evidence policy.'
    );
  const timingSequence = sequence === 'timing';
  let sequenceActive = false;
  const localEdit = options.queryLocalEdit === true;
  if (
    localEdit &&
    (!options.querySide ||
      (!options.queryGeometry && sequence !== 'timing') ||
      options.scenario !== 'local-tent')
  )
    throw new Error(
      'Local child edits require the three-point pair and geometry evidence or sequence timing.'
    );
  const large = options.scenario === 'height-rough-33';
  if (
    large &&
    (!options.querySide ||
      ![10000, 100000].includes(options.queryPointCount ?? 0))
  )
    throw new Error(
      'The height fixture requires an explicit pair side and supported count.'
    );
  revision = 0;
  const localInputs = localEdit ? await prepareLocalChildEdit() : undefined;
  const initial =
      localInputs?.initial ??
      (large
        ? await prepareHeight()
        : await prepare(options.scenario as SummaryDisplayScenario)),
    replacement =
      localInputs?.replacement ??
      (large
        ? initial
        : await prepare(options.scenario as SummaryDisplayScenario));
  const previous = document.querySelector<HTMLCanvasElement>('canvas')!;
  const canvas = previous.cloneNode(false) as HTMLCanvasElement;
  previous.replaceWith(canvas);
  if (large) {
    canvas.style.width =
      document.body.style.width =
      document.documentElement.style.width =
        '800px';
    canvas.style.height =
      document.body.style.height =
      document.documentElement.style.height =
        '600px';
  }
  // Match createTestGlobe's actual context attributes before installing memory instrumentation.
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false })!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const device = {
    userAgent: navigator.userAgent,
    renderer: debug
      ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER)),
    timerQuery: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
    hidden: document.hidden,
    dpr: window.devicePixelRatio,
  };
  let forbiddenReadbacks = 0,
    forbiddenFinishes = 0;
  gl.readPixels = () => {
    forbiddenReadbacks++;
    throw new Error('Pixel readback is forbidden in performance runs.');
  };
  gl.finish = () => {
    forbiddenFinishes++;
    throw new Error(
      'Blocking GPU completion is forbidden in performance runs.'
    );
  };
  const probe =
    options.pass === 'memory' ? createTerrainGPUProbe(gl) : undefined;
  const originalRAF = window.requestAnimationFrame;
  const nextFrame = () =>
    new Promise<void>((resolve) => originalRAF.call(window, () => resolve()));
  const timer =
    options.pass === 'gpu'
      ? createTerrainSummaryGpuTimer(
          gl,
          {
            now: () => performance.now(),
            nextFrame,
            scheduleTimeout: (callback, ms) => {
              const id = setTimeout(callback, ms);
              return () => clearTimeout(id);
            },
          },
          10000
        )
      : undefined;
  let map: GlobeMap | undefined, core: TerrainProbeCore;
  let queryPoints: PointSource | undefined;
  let counterContract:
    | {
        comparison: 'whole-W4-16-to-26';
        count: 16 | 26;
        names: readonly string[];
        observedCount: number;
        observedNames: string[];
      }
    | undefined;
  // These fixed inputs and update arrays are prepared outside every timed action.
  const pointInputs = large
    ? Array.from({ length: options.queryPointCount! }, (_, id) => ({
        id,
        lng: ((id % 317) - 158) / 16000,
        lat: (Math.floor(id / 317) - 158) / 16000,
        z: 100,
        placement: { mode: 'relative-to-terrain' as const },
      }))
    : options.querySide
      ? [
          [-0.02, 0.01],
          [0, 0],
          [0.02, -0.01],
        ].map(([x, y], id) => ({
          id,
          lng: 0.125 + x,
          lat: 0.875 + y,
          z: 100,
          placement: { mode: 'relative-to-terrain' as const },
        }))
      : undefined;
  const horizontal = pointInputs?.map(({ id, lng }) => ({
    id,
    lng: lng + 0.0001,
  }));
  const vertical = pointInputs?.map(({ id }) => ({ id, z: 110 }));
  const inputChunks: {
    index: number;
    startId: number;
    rows: number;
    bytes: number;
    sha256: string;
  }[] = [];
  if (large)
    for (let startId = 0; startId < pointInputs!.length; startId += 1000) {
      const rows = pointInputs!
        .slice(startId, startId + 1000)
        .map((input, offset) =>
          JSON.stringify({
            id: input.id,
            input,
            horizontal: horizontal![startId + offset],
            vertical: vertical![startId + offset],
          })
        );
      const body = rows.join('\n') + '\n';
      inputChunks.push({
        index: startId / 1000,
        startId,
        rows: rows.length,
        ...(await textIdentity(body)),
      });
    }
  let activeAttempt: (Attempt & { belongsToMap: boolean }) | undefined;
  let frames: Attempt[] = [];
  let clock = 0;
  let imageURL = '';
  const errors: string[] = [];
  const meter = createMeter(() => performance.now());
  meter.enabled = options.observation;
  // Measure complete map RAF callbacks, including callbacks that exit before
  // afterFrame. Timer-drain and idle-probe callbacks use originalRAF directly.
  window.requestAnimationFrame = (callback) =>
    originalRAF.call(window, (timestamp) => {
      const attempt = {
        at: timestamp,
        cpuMs: 0,
        submitted: false,
        measurement: null as FrameMeasurement | null,
        belongsToMap: false,
      };
      activeAttempt = attempt;
      const start = performance.now();
      try {
        callback(timestamp);
      } finally {
        attempt.cpuMs = performance.now() - start;
        if (attempt.belongsToMap)
          frames.push({
            at: attempt.at,
            cpuMs: attempt.cpuMs,
            submitted: attempt.submitted,
            measurement: attempt.measurement,
          });
        activeAttempt = undefined;
      }
    });
  const memory = () => ({
    wasmBytes: core.memory.buffer.byteLength,
    allocation: core.getAllocationStatistics(),
    native: {
      geometry: core.getGeometryMemory(),
      meshes: core.getMeshMemory(),
      grids: core.getHeightGridMemory(),
      elevation: core.getElevationMemory(),
      requests: core.getRequestMemory(),
      images: core.getImageMemory(),
      packets: core.getPacketMemory(),
      draw: core.getDrawMemory(),
      composition: core.getCompositionMemory(),
      attributes: core.getAttributeMemory(),
      atlas: core.getAtlasMemory(),
      controls: core.getControlsMemory(),
    },
    summary:
      typeof core.getTerrainSummaryMemory === 'function'
        ? core.getTerrainSummaryMemory()
        : null,
    gpu: probe?.snapshot() ?? null,
  });
  const work = () => ({
    ...(options.querySide ? { surface: core.getSurfaceStatistics() } : {}),
    geometry: core.getGeometryStatistics(),
    height: core.getHeightStatistics(),
    summary:
      typeof core.getTerrainSummaryStatistics === 'function'
        ? core.getTerrainSummaryStatistics()
        : null,
  });
  // Public completed-value getters are outside action/RAF/GPU timing. No picks,
  // pixel reads, point subscriptions or JSON serialization run in an action.
  const captureQuery = async (name: string) => {
    if (!queryPoints) throw new Error('Missing fixed query source.');
    const before = core.getSurfaceStatistics();
    const chunks: {
      index: number;
      startId: number;
      rows: number;
      bytes: number;
      sha256: string;
      file: string;
    }[] = [];
    if (large) {
      const frameCount = frames.length;
      // All getters, hashing, JSON construction and sequential POSTs follow the
      // completed action's CPU/GPU/work/memory snapshots. Never retry a POST.
      if (name !== 'startup')
        for (
          let startId = 0;
          startId < options.queryPointCount!;
          startId += 1000
        ) {
          const ids = Array.from(
            { length: Math.min(1000, options.queryPointCount! - startId) },
            (_, offset) => startId + offset
          );
          const raw = queryPoints.getPointStates(ids),
            heights = map!.getPointView(queryPoints).getPointHeights(ids);
          const rows = ids.map((id, index) => {
            if (!raw[index] || !heights[index])
              throw new Error('Missing height fixture ID ' + id);
            return JSON.stringify({
              id,
              raw: raw[index],
              height: heights[index],
            });
          });
          const body = rows.join('\n') + '\n',
            index = startId / 1000;
          const file = options.key + '-' + name + '-' + index + '.points.jsonl';
          const identity = await textIdentity(body);
          const response = await fetch(
            '/__terrain_performance_points/' +
              options.key +
              '/' +
              name +
              '/' +
              index,
            {
              method: 'POST',
              headers: { 'content-type': 'application/x-ndjson' },
              body,
            }
          );
          if (!response.ok)
            throw new Error('Point collector returned ' + response.status);
          chunks.push({ index, startId, rows: rows.length, ...identity, file });
        }
      if (frames.length !== frameCount)
        throw new Error('Map frames occurred while saving point evidence.');
      const after = core.getSurfaceStatistics();
      return {
        pointCount: queryPoints.getPointCount(),
        raw: [],
        heights: [],
        chunks,
        getterSurfaceDelta: Object.fromEntries(
          Object.entries(after).map(([key, value]) => [
            key,
            value - before[key],
          ])
        ),
      };
    }
    const ids = [0, 1, 2];
    const raw = queryPoints.getPointStates(ids).map((point, index) => {
      if (!point) throw new Error(`Missing fixed query point ${ids[index]}.`);
      return point;
    });
    const heights = map!
      .getPointView(queryPoints)
      .getPointHeights(ids)
      .map((height, index) => {
        if (!height)
          throw new Error(`Missing fixed query height ${ids[index]}.`);
        return height;
      });
    const after = core.getSurfaceStatistics();
    return {
      pointCount: queryPoints.getPointCount(),
      raw,
      heights,
      getterSurfaceDelta: Object.fromEntries(
        Object.entries(after).map(([name, value]) => [
          name,
          value - before[name],
        ])
      ),
    };
  };
  // A bounded final check runs only after the complete column and GPU drain.
  // It does not replace preflight's all-ID/phase/geometry verification.
  const captureSequenceFinal = () => {
    if (!queryPoints) throw new Error('Missing sequence point source.');
    const beganAtMs = performance.now();
    const pointCount = queryPoints.getPointCount();
    const sampledIds = large
      ? [0, Math.floor(pointCount / 2), pointCount - 1]
      : [0, 1, 2];
    const before = core.getSurfaceStatistics();
    const raw = queryPoints.getPointStates(sampledIds).map((point, index) => {
      if (!point)
        throw new Error('Missing final sequence point ' + sampledIds[index]);
      return point;
    });
    const heights = map!
      .getPointView(queryPoints)
      .getPointHeights(sampledIds)
      .map((height, index) => {
        if (!height)
          throw new Error('Missing final sequence height ' + sampledIds[index]);
        return height;
      });
    const after = core.getSurfaceStatistics();
    return {
      beganAtMs,
      endedAtMs: performance.now(),
      pointCount,
      sampledIds,
      raw,
      heights,
      getterSurfaceDelta: Object.fromEntries(
        Object.entries(after).map(([key, value]) => [key, value - before[key]])
      ),
      coverage:
        'three fixed IDs only; full ordered replay is a separate preflight',
    };
  };
  let geometryOwner: number | undefined;
  const state = () => {
    let rendering;
    if (geometryOwner === undefined) {
      // Discover this fixture's sole persistent geometry during startup, outside
      // measured terrain actions. Do not wrap native calls in timed intervals.
      const owners = new Set<number>();
      const info = core.api.gm_geometry_info;
      core.api.gm_geometry_info = (owner) => {
        owners.add(owner);
        return info(owner);
      };
      try {
        rendering = map!.getRenderingInfo();
      } finally {
        core.api.gm_geometry_info = info;
      }
      if (owners.size !== 1 || core.getGeometryMemory().owners !== 1)
        throw new Error(
          'Expected one persistent geometry owner in this fixture.'
        );
      geometryOwner = [...owners][0];
    } else rendering = map!.getRenderingInfo();
    // Native metadata is a borrowed double[8]; read it only while this map is
    // alive. Its geometry owner survives terrain/camera updates and is released
    // on map disposal. See native/geometry.h and src/raster-geometry.ts.
    const info = core.doubles(core.api.gm_geometry_info(geometryOwner), 8);
    return {
      rendering,
      geometryMetadata: {
        patches: info[0],
        vertices: info[1],
        indices: info[2],
        triangles: info[2] / 3,
        selected: info[3],
        splits: info[4],
        limited: Boolean(info[5]),
      },
      quality: map!.getQuality(),
      view: map!.getView(),
      terrain: map!.getTerrainState(),
    };
  };
  const saveResidentGeometry = async (name: string) => {
    if (geometryOwner === undefined)
      throw new Error('Geometry owner was not discovered.');
    const frameCount = frames.length,
      before = core.getSurfaceStatistics();
    const copied = copyResidentGeometry(core, geometryOwner);
    const parts = copied.patches.flatMap((patch) => [
      { patch: patch.index, kind: 'descriptor', bytes: patch.descriptor },
      { patch: patch.index, kind: 'vertices', bytes: patch.vertices },
      { patch: patch.index, kind: 'indices', bytes: patch.indices },
    ]);
    let offset = 0;
    const ranges = parts.map((part) => {
      const value = {
        patch: part.patch,
        kind: part.kind,
        offset,
        bytes: part.bytes.byteLength,
      };
      offset += value.bytes;
      return value;
    });
    const chunks: {
      index: number;
      offset: number;
      bytes: number;
      sha256: string;
      file: string;
    }[] = [];
    const flush = async (bytes: Uint8Array<ArrayBuffer>) => {
      const index = chunks.length;
      const file = options.key + '-' + name + '-geometry-' + index + '.bin';
      const sha256 = [
        ...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      ]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
      const response = await fetch(
        '/__terrain_performance_geometry/' +
          options.key +
          '/' +
          name +
          '/' +
          index,
        {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: bytes,
        }
      );
      if (!response.ok)
        throw new Error('Geometry collector returned ' + response.status);
      chunks.push({
        index,
        offset: index * 1048576,
        bytes: bytes.byteLength,
        sha256,
        file,
      });
    };
    // Retain no WASM view across await: parts contains only synchronous JS copies.
    const pending = new Uint8Array(1048576);
    let used = 0;
    for (const part of parts) {
      let at = 0;
      while (at < part.bytes.byteLength) {
        const length = Math.min(
          pending.byteLength - used,
          part.bytes.byteLength - at
        );
        pending.set(part.bytes.subarray(at, at + length), used);
        at += length;
        used += length;
        if (used === pending.byteLength) {
          await flush(pending);
          // The response acknowledges saved bytes; reuse only after this await.
          used = 0;
        }
      }
    }
    if (used) await flush(pending.subarray(0, used));
    if (frames.length !== frameCount)
      throw new Error('Map frames occurred while saving geometry evidence.');
    const after = core.getSurfaceStatistics();
    return {
      format: 'resident-geometry-wasm32-v1',
      metadata: copied.metadata,
      byteLength: copied.byteLength,
      chunkBytes: 1048576,
      patches: copied.patches.map((patch) => ({
        index: patch.index,
        identity: patch.identity,
        tuple: patch.tuple,
        vertexCount: patch.vertexCount,
        indexCount: patch.indexCount,
      })),
      ranges,
      chunks,
      surfaceWorkDelta: Object.fromEntries(
        Object.entries(after).map(([key, value]) => [key, value - before[key]])
      ),
    };
  };

  const waitForIdle = async (operation: () => void) =>
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        off();
        reject(
          new Error(
            'Map did not reach idle within the 30 second diagnostic deadline.'
          )
        );
      }, 30000);
      const off = map!.on('idle', () => {
        clearTimeout(timeout);
        off();
        resolve();
      });
      try {
        operation();
      } catch (error) {
        clearTimeout(timeout);
        off();
        reject(error);
      }
    });
  const action = async (
    name: string,
    operation: () => void,
    draws: boolean
  ) => {
    if (options.pass === 'memory' && !(timingSequence && sequenceActive)) {
      core.resetAllocationPeaks();
      if (typeof core.resetTerrainSummaryPeaks === 'function')
        core.resetTerrainSummaryPeaks();
      probe!.reset();
    }
    frames = [];
    const beforeWork = work(),
      beforeMemory = memory();
    const start = performance.now();
    let inputMs = 0,
      input: InputMeasurement | null = null;
    const apply = () => {
      const began = performance.now();
      input = meter.measureInput(operation).measurement ?? null;
      inputMs = performance.now() - began;
    };
    if (draws) await waitForIdle(apply);
    else {
      apply();
      for (let i = 0; i < 3; i++) await nextFrame();
    }
    const settledMs = performance.now() - start;
    const gpu =
      timer && !(timingSequence && sequenceActive) ? await timer.drain() : [];
    return {
      name,
      ...(sequence ? { clockMs: clock } : {}),
      inputMs,
      input,
      settledMs,
      frames: [...frames],
      gpu,
      beforeWork,
      afterWork: work(),
      beforeMemory,
      afterMemory: memory(),
      ...state(),
      hidden: document.hidden,
      ...(options.querySide && !timingSequence
        ? { queryApp: await captureQuery(name) }
        : {}),
      ...(options.queryGeometry && name !== 'startup'
        ? { residentGeometry: await saveResidentGeometry(name) }
        : {}),
    };
  };
  let failure: unknown;
  try {
    const start = performance.now();
    const created = await createTestGlobe(
      canvas,
      {
        wasm: options.variant,
        antialias: false,
        // Each measured action must settle at its single prescribed scene time.
        cameraMotion: false,
        stars: large
          ? {
              enabled: true,
              brightness: 1,
              seed: 1,
              count: 1000,
              maxDiameter: 3.5,
            }
          : { enabled: false },
        lighting: large
          ? { mode: 'none' }
          : {
              mode: 'fixed',
              directionToLight: [-1, 1, 1],
              ambient: 0.3,
              softness: 0,
            },
        view: large
          ? { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 }
          : { lng: 0.125, lat: 0.875, z: 20000, bearing: 0, pitch: 0 },
        quality: large
          ? {
              renderScale: 1,
              maxPixelRatio: 1,
              textureFiltering: 'trilinear',
              anisotropy: 16,
              geometryErrorPixels: 0.075,
              tileResolutionScale: 1,
            }
          : {
              geometryErrorPixels: 0.075,
              maxPixelRatio: 1,
              tileResolutionScale: 1,
            },
      },
      {
        meter,
        beforeFrame: () => {
          if (!activeAttempt)
            throw new Error('Map frame escaped callback observation.');
          activeAttempt.belongsToMap = true;
          // Sequence at is an exact RAF association tag, not GPU-start wall time.
          // GL query duration still measures the same begin/end calls.
          timer?.begin(sequence ? activeAttempt.at : performance.now());
          return clock;
        },
        afterFrame: (measurement) => {
          timer?.end();
          if (!activeAttempt)
            throw new Error('Submitted frame escaped callback observation.');
          activeAttempt.submitted = true;
          activeAttempt.measurement = measurement ?? null;
        },
      }
    );
    map = created.map;
    core = created.core;
    if (options.queryCounterContract) {
      const contract = options.queryCounterContract;
      if (
        !options.querySide ||
        !['preflight', 'timing'].includes(options.querySequence ?? '') ||
        contract.comparison !== 'whole-W4-16-to-26' ||
        contract.count !== (options.querySide === 'before' ? 16 : 26)
      )
        throw new Error(
          'Whole-W4 counter contract requires the matching sequence side.'
        );
      // This uses the version-matched facade's own bounded getter, never a
      // wider native array view. Contract checks precede all measured actions.
      const observedNames = Object.keys(core.getSurfaceStatistics());
      if (
        contract.names.length !== contract.count ||
        observedNames.length !== contract.count ||
        observedNames.some((name, index) => name !== contract.names[index])
      )
        throw new Error(
          'Pair counter contract does not match the loaded facade.'
        );
      counterContract = {
        ...contract,
        observedCount: observedNames.length,
        observedNames,
      };
    }
    if (options.querySide) core.setSurfaceObservation(options.observation);
    core.setGeometryObservation(options.observation);
    core.setHeightObservation(options.observation);
    core.setLiveObservation(options.observation);
    if (typeof core.setTerrainSummaryObservation === 'function')
      core.setTerrainSummaryObservation(options.observation);
    map.on('error', (error) => errors.push(error.message));
    const createMapMs = performance.now() - start;
    const image = new OffscreenCanvas(256, 256),
      context = image.getContext('2d')!;
    context.fillStyle = large ? '#284b5a' : '#80b080';
    context.fillRect(0, 0, 256, 256);
    imageURL = URL.createObjectURL(await image.convertToBlob());
    const icon = await map.data.addIcon({
      id: large ? 'height' : 'landmark',
      image: new ImageData(
        new Uint8ClampedArray(large ? [255, 0, 0, 255] : [255, 64, 0, 255]),
        1,
        1
      ),
    });
    // Setup can submit frames while image/icon promises resolve. Finish that
    // preparation interval before resetting either CPU frames or GPU queries.
    await waitForIdle(() => map!.resize());
    const setup = {
      frames: [...frames],
      gpu: timer ? await timer.drain() : [],
    };
    const startup = await action(
      'startup',
      () => {
        const source = map!.data.addSource({
          id: large ? 'ground' : 'imagery',
          type: 'raster-xyz',
          tilingScheme: large ? 'web-mercator' : 'equirectangular',
          urlTemplate: `${imageURL}#{z}/{x}/{y}`,
          tileSize: 256,
          minZoom: large ? 1 : 0,
          maxZoom: large ? 1 : 14,
        });
        map!.addLayer({
          id: large ? 'ground' : 'imagery',
          type: 'raster',
          source,
          tileFadeDurationMs: 0,
        });
        if (large) {
          const cloud = map!.addLayer({
            id: 'benchmark-cloud',
            type: 'raster',
            source,
            tileFadeDurationMs: 0,
            opacity: 0.2,
            placement: { mode: 'constant', heightMeters: 0 },
          });
          // Visibility updates also advance the shared command clock.
          cloud.setState({ visible: false }, clock);
          cloud.setPlacement({ mode: 'constant', heightMeters: 0 });
        }
        const points = map!.data.addSource({
          id: large ? 'height' : 'landmarks',
          type: 'points',
        });
        if (options.querySide) queryPoints = points;
        map!.addLayer({
          id: large ? 'height' : 'landmarks',
          type: 'icons',
          source: points,
          style: large
            ? {
                image: icon,
                mode: 'billboard',
                sizeUnit: 'pixels',
                width: 2,
                height: 2,
                anchor: [0.5, 0.5],
              }
            : { image: icon, width: 14, height: 14 },
        });
        if (!large)
          points.add(
            [
              [-0.02, 0.01],
              [0, 0],
              [0.02, -0.01],
            ].map(([x, y], id) => ({
              id,
              lng: 0.125 + x,
              lat: 0.875 + y,
              z: 100,
              placement: { mode: 'relative-to-terrain' as const },
            }))
          );
      },
      true
    );
    // Setup/startup have already drained their queries. No full point getters,
    // geometry copies, POSTs or GPU drains interrupt a timing column.
    if (timingSequence && options.pass === 'memory') {
      core.resetAllocationPeaks();
      if (typeof core.resetTerrainSummaryPeaks === 'function')
        core.resetTerrainSummaryPeaks();
      probe!.reset();
    }
    sequenceActive = Boolean(sequence);
    const sequenceBeganAtMs = sequence ? performance.now() : null;
    const actions = [];
    actions.push(
      await action(
        options.querySide ? 'first-build' : 'initial',
        () => {
          clock += 1000;
          for (const input of initial.inputs) setFixtureTerrain(map!, input);
          // Match the height workload: terrain registration and complete records
          // replacement precede one ordinary scheduled frame.
          if (large) queryPoints!.replace(pointInputs!);
        },
        true
      )
    );
    if (localEdit) {
      actions.push(
        await action(
          'local-edit',
          () => {
            // Keep the render clock at1000ms; unchanged raw positions retain
            // their latest coordinate evaluation from startup at0ms.
            for (const input of replacement.inputs)
              setFixtureTerrain(map!, input);
          },
          true
        )
      );
    }
    if (options.querySide && (!localEdit || sequence)) {
      actions.push(
        await action(
          'all-horizontal',
          () => {
            clock += 100;
            queryPoints!.updateMany(horizontal!, clock);
          },
          true
        )
      );
      actions.push(
        await action(
          'z-only',
          () => {
            clock += 100;
            queryPoints!.updateMany(vertical!, clock);
          },
          true
        )
      );
    } else if (!options.querySide) {
      actions.push(
        await action(
          'unchanged-input',
          // Replaying raw arrays prepares new candidates and publishes state even
          // with an unchanged data revision. Include its ensuing render work.
          () => setFixtureTerrain(map!, initial.inputs.at(-1)!),
          true
        )
      );
      actions.push(await action('resident-render', () => map!.resize(), true));
      actions.push(
        await action(
          'move-away',
          () => {
            clock += 100;
            // Commands and evaluation share the deterministic timeline; page
            // startup speed must not make command time precede evaluation time.
            map!.setView({ lng: 0.127 }, clock);
          },
          true
        )
      );
      actions.push(
        await action(
          'move-back',
          () => {
            clock += 100;
            map!.setView({ lng: 0.125 }, clock);
          },
          true
        )
      );
      actions.push(
        await action(
          'replacement',
          () => {
            clock += 1000;
            for (const input of replacement.inputs)
              setFixtureTerrain(map!, input);
          },
          true
        )
      );
    }
    actions.push(await action('idle', () => {}, false));
    // The wall column includes idle waits and cheap boundary work/state reads.
    // Close it before GPU completion, final public getters, JSON and saving.
    const sequenceEndedAtMs = sequence ? performance.now() : null;
    sequenceActive = false;
    let sequenceResult;
    if (sequence) {
      const allFrames = actions.flatMap((item) => item.frames);
      const ordinals = new Map<number, number>();
      const associationErrors: string[] = [];
      for (const [index, frame] of allFrames.entries()) {
        if (
          ordinals.has(frame.at) ||
          (index > 0 && frame.at <= allFrames[index - 1].at)
        )
          associationErrors.push(
            'Nonunique or unordered frame tag at ordinal ' + index
          );
        else ordinals.set(frame.at, index);
      }
      let cursor = 0;
      const frameRanges = actions.map((item) => {
        const startInclusive = cursor;
        cursor += item.frames.length;
        return {
          action: item.name,
          startInclusive,
          endExclusive: cursor,
          firstAt: item.frames[0]?.at ?? null,
          nextAt: allFrames[cursor]?.at ?? null,
        };
      });
      const drainBeganAtMs = performance.now();
      const rawSamples =
        timingSequence && timer
          ? await timer.drain()
          : actions.flatMap((item) => item.gpu);
      if (timingSequence && timer) {
        const samples = rawSamples;
        const assigned = new Set<number>();
        for (const sample of samples) {
          const ordinal = ordinals.get(sample.at);
          if (ordinal === undefined || assigned.has(ordinal)) {
            associationErrors.push(
              'Unmatched or duplicate query tag ' + sample.at
            );
            continue;
          }
          const owners = frameRanges.flatMap((range, index) =>
            ordinal >= range.startInclusive && ordinal < range.endExclusive
              ? [index]
              : []
          );
          if (owners.length !== 1) {
            associationErrors.push(
              'Query has no unique action owner: ' + sample.at
            );
            continue;
          }
          const owner = owners[0],
            range = frameRanges[owner];
          if (
            range.firstAt === null ||
            sample.at < range.firstAt ||
            (range.nextAt !== null && sample.at >= range.nextAt)
          ) {
            associationErrors.push(
              'Query lies outside its half-open action range: ' + sample.at
            );
            continue;
          }
          actions[owner].gpu = [...actions[owner].gpu, sample];
          assigned.add(ordinal);
        }
        if (assigned.size !== allFrames.length)
          associationErrors.push('GPU evidence omits map frames.');
      }
      const drainEndedAtMs = performance.now();
      const samples = actions.flatMap((item) => item.gpu);
      // Cancellation is preserved as unavailable elapsed time, not zero-cost
      // work: a callback can exit before afterFrame after partial preparation.
      const completeGpu =
        options.pass === 'gpu' &&
        associationErrors.length === 0 &&
        samples.length === rawSamples.length &&
        samples.length === allFrames.length &&
        allFrames.every((frame) => frame.submitted) &&
        samples.every(
          (sample) =>
            sample.status === 'ready' &&
            sample.error === null &&
            sample.ms !== null &&
            Number.isFinite(sample.ms) &&
            sample.ms >= 0
        );
      const inputMs = actions.reduce((sum, item) => sum + item.inputMs, 0);
      const mapRafCpuMs = allFrames.reduce(
        (sum, frame) => sum + frame.cpuMs,
        0
      );
      sequenceResult = {
        format: 'ordinary-app-action-sequence-v1',
        mode: sequence,
        actionNames: actions.map((item) => item.name),
        wall: {
          beganAtMs: sequenceBeganAtMs!,
          endedAtMs: sequenceEndedAtMs!,
          elapsedMs: sequenceEndedAtMs! - sequenceBeganAtMs!,
          includes: timingSequence
            ? 'input, map RAF, idle waits and cheap boundary observations'
            : 'preflight action column including full getters, evidence POSTs and action drains',
        },
        // These are sums of disjoint windows in this one sample, never sums of
        // medians/p95 or a combined CPU+GPU elapsed measurement.
        cpu: {
          inputMs,
          mapRafCpuMs,
          inputAndMapRafCpuMs: inputMs + mapRafCpuMs,
        },
        gpu: {
          complete: completeGpu,
          elapsedMs: completeGpu
            ? samples.reduce((sum, sample) => sum + sample.ms!, 0)
            : null,
          // Keep every received sample, including unmatched tags and invalid
          // statuses. The test rejects these after the result has been saved.
          samples: samples.length,
          rawSamples,
          associationErrors,
          drainBeganAtMs,
          drainEndedAtMs,
          drainPolicy: timingSequence
            ? 'after-whole-column'
            : 'after-each-action',
        },
        frameRanges,
        memory: {
          peakScope:
            options.pass !== 'memory'
              ? 'not-reset-in-this-pass'
              : timingSequence
                ? 'whole-column'
                : 'each-action',
          before: actions[0].beforeMemory,
          after: actions.at(-1)!.afterMemory,
        },
        final: captureSequenceFinal(),
        acceptanceClaimed: false,
      };
    }
    const finalState = state();
    const beforeDisposal = memory();
    const disposalStart = performance.now();
    const disposalInput =
      meter.measureInput(() => map!.release()).measurement ?? null;
    const disposalMs = performance.now() - disposalStart;
    map = undefined;
    timer?.dispose();
    const finalGpu = timer ? await timer.drain() : [];
    const afterDisposal = memory();
    const sampleEntries = sampledExecution
      ? performance
          .getEntriesByType('resource')
          .filter(
            (entry) =>
              entry.startTime >= sampledExecution.beganAtMs &&
              /\/(?:globe\.ts|core-(?:scalar|simd)\.wasm)(?:\?|$)/.test(
                entry.name
              )
          )
          .map((entry) => ({ name: entry.name, startTime: entry.startTime }))
      : undefined;
    const sampleExecution = sampledExecution
      ? {
          pageExecutionIndex: sampledExecution.pageExecutionIndex,
          pageUrl: sampledExecution.pageUrl,
          resourceWindow: {
            beganAtMs: sampledExecution.beganAtMs,
            endedAtMs: performance.now(),
            entries: sampleEntries!,
          },
        }
      : undefined;
    return {
      options,
      variant: core.variant,
      device,
      ...(sampleExecution ? { sampleExecution } : {}),
      loadedResources: sampleEntries
        ? sampleEntries.map((entry) => entry.name)
        : performance
            .getEntriesByType('resource')
            .map((entry) => entry.name)
            .filter((name) =>
              /\/(?:globe\.ts|core-(?:scalar|simd)\.wasm)(?:\?|$)/.test(name)
            ),
      preparation: {
        createMapMs,
        initialGenerationMs: initial.generationMs,
        replacementGenerationMs: replacement.generationMs,
        setup,
        startup,
      },
      inputs: { initial: initial.metadata, replacement: replacement.metadata },
      ...(large
        ? {
            largeFixture: {
              name: 'height-rough-33',
              pointCount: options.queryPointCount!,
              terrainInputKind: 'HeightGrid',
              metadataKind: 'normalized-grid-description',
              inputChunks,
              pointInput: 'records-replace-then-updateMany',
              chunkSize: 1000,
              viewport: { width: 800, height: 600 },
              icon: {
                rgba: [255, 0, 0, 255],
                width: 1,
                height: 1,
                displayedPixels: [2, 2],
                anchor: [0.5, 0.5],
              },
              imagery: {
                rgba: [40, 75, 90, 255],
                width: 256,
                height: 256,
                tilingScheme: 'web-mercator',
                minZoom: 1,
                maxZoom: 1,
              },
              cloud: null,
              lighting: { mode: 'none' },
              stars: {
                enabled: true,
                brightness: 1,
                seed: 1,
                count: 1000,
                maxDiameter: 3.5,
              },
            },
          }
        : {}),
      ...(options.querySide
        ? {
            queryApp: {
              side: options.querySide,
              ...(counterContract ? { counterContract } : {}),
              ...(localInputs ? { localEdit: localInputs.fixture } : {}),
              ...(large ? {} : { pointInputs, horizontal, vertical }),
            },
          }
        : {}),
      actions,
      ...(sequenceResult ? { sequence: sequenceResult } : {}),
      finalState,
      disposal: {
        input: disposalInput,
        cpuMs: disposalMs,
        before: beforeDisposal,
        after: afterDisposal,
        gpu: finalGpu,
      },
      errors,
      glError: gl.getError(),
      forbiddenReadbacks,
      forbiddenFinishes,
    };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const cleanup of [
      () => map?.release(),
      () => timer?.dispose(),
      () => probe?.restore(),
      () => {
        window.requestAnimationFrame = originalRAF;
      },
      () => {
        if (imageURL) URL.revokeObjectURL(imageURL);
      },
    ]) {
      try {
        cleanup();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length)
      throw new AggregateError(
        failure === undefined ? cleanupErrors : [failure, ...cleanupErrors],
        'Performance fixture cleanup failed.'
      );
  }
};

const execute = async (options: SummaryPerformanceOptions) => {
  const result = await runCase(options);
  const response = await fetch(
    `/__terrain_performance_result/${encodeURIComponent(options.key)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(result),
    }
  );
  if (!response.ok)
    throw new Error(`Performance collector returned ${response.status}.`);
  return { key: options.key, scenario: options.scenario, pass: options.pass };
};
Object.assign(globalThis, { terrainSummaryPerformance: { execute } });
// Notify the collector once the fixture imports and driver are ready, outside every sample.
if (location.search.startsWith('?step19-page=')) {
  const response = await fetch(
    `/__terrain_performance_ready/${encodeURIComponent(location.href)}`,
    { method: 'POST' }
  );
  if (!response.ok)
    throw new Error(`Page readiness collector returned ${response.status}.`);
}
/** Full raw samples emitted after each measured case, never through the timed callbacks. */
export type SummaryPerformanceResult = Awaited<ReturnType<typeof runCase>>;
