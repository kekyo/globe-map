// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createTestGlobe } from './globe-fixture.ts';
import { createMeter } from '../src/measurement.ts';
import type { FrameMeasurement, InputMeasurement } from '../src/measurement.ts';
import type {
  GlobeMap,
  WasmVariant,
  PointSource,
  PointObserver,
  PointSnapshot,
} from '../src/types.ts';
import type { TerrainGridSet } from '../src/terrain-types.ts';
import {
  copyResidentGeometry,
  type TerrainProbeCore,
} from './terrain-resident-geometry.ts';

/** Synthetic terrain cases shared by the normal-rendering host matrix. */
export type SummaryDisplayScenario =
  | 'flat'
  | 'remote-spike'
  | 'remote-missing'
  | 'local-tent'
  | 'local-ridge'
  | 'local-missing'
  | 'parent'
  | 'previous';
/** Opt-in ordinary-app correctness evidence; never used by timing campaigns. */
export interface SummaryQualityOptions {
  /** Predeclared geometry error in CSS pixels at DPR1; not an expected truth. */
  readonly geometryErrorPixels: 0.075 | 0.25 | 0.5;
}
let qualityOptions: SummaryQualityOptions | undefined;
let qualityOwner: number | undefined;
let restoreQualityBinding: (() => void) | undefined;
const qualityBindings = new Map<number, { surface: number; terrain: number }>();
let canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
let map: GlobeMap | undefined;
let core: TerrainProbeCore;
let frame: FrameMeasurement | undefined;
let frameCount = 0;
let clock = 0;
let revision = 0;
let imageURL = '';
let observation = false;
let queryEnabled = false;
let queryPoints: PointSource | undefined;
let queryObservers: { id: number; observer: PointObserver }[] = [];
let queryUnsubscribe: (() => void)[] = [];
let queryNotices: {
  id: number;
  snapshot: PointSnapshot | null;
  serialized: string;
  frozen: boolean;
  getterMatch: boolean;
}[] = [];
let meter: ReturnType<typeof createMeter>;
let frames: FrameMeasurement[] = [];
let inputMeasurement: InputMeasurement | undefined;
let inputMs = 0;
let settledMs = 0;
let inputMetadata: Awaited<ReturnType<typeof describeTerrain>>[] = [];
const errors: string[] = [];
let renderedPixels: ReturnType<typeof capturePixels> | undefined;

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
const prepareTerrain = async (scenario: SummaryDisplayScenario) => {
  const input = terrain(scenario);
  const inputs = [input];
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
  inputMetadata = await Promise.all(inputs.map(describeTerrain));
  return () => {
    for (const item of inputs) setFixtureTerrain(map!, item);
  };
};

const resources = () => ({
  geometry: core.getGeometryMemory(),
  meshes: core.getMeshMemory(),
  grids: core.getHeightGridMemory(),
  elevation: core.getElevationMemory(),
  requests: core.getRequestMemory(),
  images: core.getImageMemory(),
  packets: core.getPacketMemory(),
  draw: core.getDrawMemory(),
  composition: core.getCompositionMemory(),
  // The safety baseline predates summary instrumentation. Absence is explicit
  // and is never interpreted as a measured zero-byte allocation.
  summary:
    typeof core.getTerrainSummaryMemory === 'function'
      ? core.getTerrainSummaryMemory()
      : null,
});
const capturePixels = () => {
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
  for (const value of pixels) hash = Math.imul(hash ^ value, 16777619);
  const probes = [
    [250, 200],
    [500, 400],
    [750, 600],
  ].map(([x, y]) => {
    const index = ((canvas.height - 1 - y) * canvas.width + x) * 4;
    return { x, y, rgba: [...pixels.subarray(index, index + 4)] };
  });
  const orange = new Set<number>();
  for (let y = 0; y < canvas.height; y++)
    for (let x = 0; x < canvas.width; x++) {
      const i = ((canvas.height - 1 - y) * canvas.width + x) * 4;
      if (pixels[i] > 230 && pixels[i + 1] < 110 && pixels[i + 2] < 20)
        orange.add(y * canvas.width + x);
    }
  const landmarks: {
    x: number;
    y: number;
    width: number;
    height: number;
    area: number;
  }[] = [];
  while (orange.size) {
    const first = orange.values().next().value!;
    const queue = [first];
    orange.delete(first);
    let left = canvas.width,
      right = 0,
      top = canvas.height,
      bottom = 0;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i],
        x = p % canvas.width,
        y = Math.floor(p / canvas.width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (const q of [p - 1, p + 1, p - canvas.width, p + canvas.width])
        if (orange.delete(q)) queue.push(q);
    }
    landmarks.push({
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      width: right - left + 1,
      height: bottom - top + 1,
      area: queue.length,
    });
  }
  landmarks.sort((a, b) => a.x - b.x);
  return { hash: hash >>> 0, probes, landmarks };
};
// Optional app integration observations. Existing W3 calls leave this disabled.
// Explicit picks happen after settled rendering, outside frame CPU windows.
const captureQuery = () => {
  if (!map || !queryPoints) throw new Error('No query integration source.');
  const source = map.getPointView(queryPoints);
  const surfaceWork = core.getSurfaceStatistics();
  const ids = [2, 'absent', 0, 1, 2] as const;
  const single = ids.map((id) => source.getPointHeight(id) ?? null);
  const batch = source.getPointHeights(ids).map((height) => height ?? null);
  const absentSingle = source.getPointHeight('absent') === undefined;
  const absentBatch = source.getPointHeights(['absent'])[0] === undefined;
  const raw = source.getPointStates([0, 1, 2]).map((state) => state ?? null);
  const afterGetters = core.getSurfaceStatistics();
  const picks = [
    { name: 'center', point: { x: 500, y: 400 } },
    { name: 'off-center', point: { x: 625, y: 320 } },
    { name: 'outside', point: { x: -1, y: 400 } },
  ].map((entry) => ({ ...entry, hit: map!.pickSurface(entry.point) }));
  const surfaceAfterPicks = core.getSurfaceStatistics();
  const difference = (
    after: Readonly<Record<string, number>>,
    before: Readonly<Record<string, number>>
  ) =>
    Object.fromEntries(
      Object.entries(after).map(([name, value]) => [name, value - before[name]])
    );
  return {
    ids,
    single,
    batch,
    absentSingle,
    absentBatch,
    raw,
    observers: queryObservers.map(({ id, observer }) => ({
      id,
      snapshot: observer.getSnapshot() ?? null,
    })),
    notices: queryNotices.map((notice) => ({
      id: notice.id,
      snapshot: notice.snapshot,
      frozen: notice.frozen,
      getterMatch: notice.getterMatch,
      unchanged: JSON.stringify(notice.snapshot) === notice.serialized,
    })),
    picks,
    effectiveView: map.getView(),
    surfaceWork,
    surfaceAfterPicks,
    getterSurfaceDelta: difference(afterGetters, surfaceWork),
    pickSurfaceDelta: difference(surfaceAfterPicks, afterGetters),
  };
};
const snapshot = () => {
  if (!map || !renderedPixels) throw new Error('No rendered display.');
  const gl = canvas.getContext('webgl2')!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    observation,
    query: queryEnabled ? captureQuery() : undefined,
    variant: core.variant,
    frameCount,
    clock,
    ...renderedPixels,
    loadedResources: performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) =>
        /\/(?:globe\.ts|core-(?:scalar|simd)\.wasm)(?:\?|$)/.test(name)
      ),
    inputs: inputMetadata,
    terrain: map.getTerrainState(),
    action: {
      inputMs,
      settledMs,
      measurement: inputMeasurement ?? null,
      frames: [...frames],
    },
    rendering: map.getRenderingInfo(),
    quality: map.getQuality(),
    view: map.getView(),
    geometryWork: core.getGeometryStatistics(),
    summaryWork:
      typeof core.getTerrainSummaryStatistics === 'function'
        ? core.getTerrainSummaryStatistics()
        : null,
    resources: resources(),
    frame: frame ?? null,
    errors: [...errors],
    glError: gl.getError(),
    gpu: {
      renderer: debug
        ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER)),
      timerQuery: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
    },
  };
};
// Captures the actual ordinary-app binding and copies initialized resident bytes
// synchronously. No heap view or native pointer is retained across the POST awaits.
const qualityEvidence = async (
  stage: 'initial' | 'horizontal' | 'vertical' | 'idle'
) => {
  if (!map || !qualityOptions || !queryEnabled)
    throw new Error('Quality app observations are not enabled.');
  if (!['initial', 'horizontal', 'vertical', 'idle'].includes(stage))
    throw new Error('Unexpected quality stage.');
  const beforeFrames = frameCount;
  if (qualityOwner === undefined) {
    const owners = new Set<number>(),
      info = core.api.gm_geometry_info;
    core.api.gm_geometry_info = (owner) => {
      owners.add(owner);
      return info(owner);
    };
    try {
      map.getRenderingInfo();
    } finally {
      core.api.gm_geometry_info = info;
    }
    if (owners.size !== 1 || core.getGeometryMemory().owners !== 1)
      throw new Error('Expected one settled resident geometry owner.');
    qualityOwner = [...owners][0];
  }
  if (qualityBindings.size !== 1)
    throw new Error('Expected one active camera binding after idle.');
  const [camera, binding] = [...qualityBindings][0];
  if (
    !binding.surface ||
    !binding.terrain ||
    binding.surface !== core.api.gm_geometry_surface(qualityOwner)
  )
    throw new Error(
      'Actual app camera is not bound to the resident geometry surface.'
    );
  const cameraData = Array.from(core.doubles(camera, 35));
  const effective = {
    lng: cameraData[0],
    lat: cameraData[1],
    z: cameraData[2],
    bearing: cameraData[3],
    pitch: cameraData[4],
    width: cameraData[5],
    height: cameraData[6],
    fov: cameraData[32],
    near: cameraData[33],
    far: cameraData[34],
    radius: 6378137,
  };
  // Composition uses the guaranteed1000m terrain maximum, not the native bridge's
  // explicit500m sphere height. The fixed relative landmarks stay below1000m.
  const expected = {
    lng: 0.125,
    lat: 0.875,
    z: 20000,
    bearing: 0,
    pitch: 0,
    width: 1000,
    height: 800,
    fov: 45,
    near: 0.1,
    far: 20000 + 2 * 6378137 + 2000,
    radius: 6378137,
  };
  for (const key of Object.keys(expected) as (keyof typeof expected)[])
    if (effective[key] !== expected[key])
      throw new Error('Unexpected settled app camera: ' + key);
  const surfaceInfo = Array.from(
    core.doubles(core.api.gm_surface_info(binding.surface), 5)
  );
  const captured = snapshot();
  const beforeCopy = core.getSurfaceStatistics();
  const copy = copyResidentGeometry(core, qualityOwner);
  const afterCopy = core.getSurfaceStatistics();
  const parts = copy.patches.flatMap((patch) => [
    {
      patch: patch.index,
      kind: 'descriptor' as const,
      bytes: patch.descriptor,
    },
    { patch: patch.index, kind: 'vertices' as const, bytes: patch.vertices },
    { patch: patch.index, kind: 'indices' as const, bytes: patch.indices },
  ]);
  let offset = 0;
  const ranges = parts.map((part) => {
    const range = {
      patch: part.patch,
      kind: part.kind,
      offset,
      bytes: part.bytes.byteLength,
    };
    offset += range.bytes;
    return range;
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
    const sha256 = [
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    ]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    const response = await fetch(
      '/__terrain_quality_geometry/' + stage + '/' + index,
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: bytes,
      }
    );
    if (!response.ok)
      throw new Error('Quality geometry collector returned ' + response.status);
    chunks.push({
      index,
      offset: index * 1048576,
      bytes: bytes.byteLength,
      sha256,
      file: 'geometry-' + stage + '-' + index + '.bin',
    });
  };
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
        used = 0;
      }
    }
  }
  if (used) await flush(pending.subarray(0, used));
  if (frameCount !== beforeFrames)
    throw new Error('Map frame changed while saving settled quality evidence.');
  return {
    stage,
    snapshot: captured,
    binding: {
      activeCameras: 1,
      uniqueResidentOwner: true,
      surfaceMatchesResident: true,
    },
    effective,
    expected,
    surfaceInfo,
    framesDuringSave: frameCount - beforeFrames,
    copySurfaceDelta: Object.fromEntries(
      Object.entries(afterCopy).map(([key, value]) => [
        key,
        value - beforeCopy[key],
      ])
    ),
    geometry: {
      format: 'resident-geometry-wasm32-v1',
      metadata: copy.metadata,
      byteLength: copy.byteLength,
      patches: copy.patches.map((patch) => ({
        index: patch.index,
        identity: patch.identity,
        tuple: [...patch.tuple],
        vertexCount: patch.vertexCount,
        indexCount: patch.indexCount,
      })),
      ranges,
      chunks,
    },
  };
};
const settle = async (action: () => void) => {
  if (!map) throw new Error('No mounted display.');
  frames = [];
  inputMeasurement = undefined;
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const off = map!.on('idle', () => {
      off();
      resolve();
    });
    const before = performance.now();
    try {
      inputMeasurement = meter.measureInput(action).measurement;
    } catch (error) {
      off();
      throw error;
    }
    inputMs = performance.now() - before;
  });
  settledMs = performance.now() - start;
  return snapshot();
};
const dispose = () => {
  const qualityWasEnabled = qualityOptions !== undefined;
  for (const off of queryUnsubscribe.splice(0)) off();
  try {
    map?.release();
  } finally {
    restoreQualityBinding?.();
    restoreQualityBinding = undefined;
    qualityBindings.clear();
    qualityOwner = undefined;
    qualityOptions = undefined;
  }
  queryPoints = undefined;
  map = undefined;
  if (imageURL) URL.revokeObjectURL(imageURL);
  imageURL = '';
  return {
    ...resources(),
    ...(qualityWasEnabled ? { qualityBindingRestored: true } : {}),
  };
};
const mount = async (
  wasm: WasmVariant,
  observe: boolean,
  scenario: SummaryDisplayScenario,
  queryChecks = false,
  qualityChecks: SummaryQualityOptions | undefined = undefined
) => {
  if (
    qualityChecks &&
    (!queryChecks ||
      scenario !== 'local-tent' ||
      ![0.075, 0.25, 0.5].includes(qualityChecks.geometryErrorPixels))
  )
    throw new Error(
      'Quality app mode requires the fixed local-tent/query fixture.'
    );
  if (map) dispose();
  qualityOptions = qualityChecks;
  qualityOwner = undefined;
  qualityBindings.clear();
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
  errors.length = 0;
  clock = 0;
  frameCount = 0;
  frame = undefined;
  revision = 0;
  renderedPixels = undefined;
  observation = observe;
  queryEnabled = queryChecks;
  queryObservers = [];
  queryNotices = [];
  meter = createMeter(() => performance.now());
  meter.enabled = observe;
  const created = await createTestGlobe(
    canvas,
    {
      wasm,
      antialias: false,
      // The diagnostic holds its scene clock still while each snapshot settles.
      cameraMotion: false,
      stars: { enabled: false },
      lighting: {
        mode: 'fixed',
        directionToLight: [-1, 1, 1],
        ambient: 0.3,
        softness: 0,
      },
      view: { lng: 0.125, lat: 0.875, z: 20000, bearing: 0, pitch: 0 },
      quality: {
        geometryErrorPixels: qualityChecks?.geometryErrorPixels ?? 0.075,
        maxPixelRatio: 1,
        tileResolutionScale: 1,
      },
    },
    {
      meter,
      beforeFrame: () => clock,
      afterFrame: (value) => {
        frame = value;
        frameCount++;
        if (value) frames.push(value);
        // The default framebuffer may be discarded after presentation. Capture the
        // submitted image here, outside frame CPU timing, and retain it through idle.
        renderedPixels = capturePixels();
      },
    }
  );
  map = created.map;
  core = created.core;
  if (qualityOptions) {
    const bind = core.api.gm_camera_bind_surface;
    core.api.gm_camera_bind_surface = (camera, surface, terrain, clearance) => {
      const code = bind(camera, surface, terrain, clearance);
      if (code === 1) {
        if (surface) qualityBindings.set(camera, { surface, terrain });
        else qualityBindings.delete(camera);
      }
      return code;
    };
    restoreQualityBinding = () => {
      core.api.gm_camera_bind_surface = bind;
    };
  }
  core.setGeometryObservation(observe);
  core.setHeightObservation(observe);
  if (queryEnabled) core.setSurfaceObservation(observe);
  if (typeof core.setTerrainSummaryObservation === 'function')
    core.setTerrainSummaryObservation(observe);
  map.on('error', (error) => errors.push(error.message));
  const image = new OffscreenCanvas(256, 256),
    context = image.getContext('2d')!;
  // A solid texture stays continuous when neighboring image tiles use different
  // zooms; the terrain's normals and fixed landmarks provide visible features.
  context.fillStyle = '#80b080';
  context.fillRect(0, 0, 256, 256);
  imageURL = URL.createObjectURL(await image.convertToBlob());
  const icon = await map.data.addIcon({
    id: 'landmark',
    image: new ImageData(new Uint8ClampedArray([255, 64, 0, 255]), 1, 1),
  });
  const input = await prepareTerrain(scenario);
  return await settle(() => {
    const source = map!.data.addSource({
      id: 'imagery',
      type: 'raster-xyz',
      tilingScheme: 'equirectangular',
      urlTemplate: `${imageURL}#{z}/{x}/{y}`,
      tileSize: 256,
      minZoom: 0,
      maxZoom: 14,
    });
    map!.addLayer({
      id: 'imagery',
      type: 'raster',
      source,
      tileFadeDurationMs: 0,
    });
    const points = map!.data.addSource({ id: 'landmarks', type: 'points' });
    if (queryEnabled) queryPoints = points;
    map!.addLayer({
      id: 'landmarks',
      type: 'icons',
      source: points,
      style: { image: icon, width: 14, height: 14 },
    });
    points.add(
      [
        [-0.02, 0.01],
        [0, 0],
        [0.02, -0.01],
      ].map(([x, y], id) => ({
        // Lift the centered billboard above sloping ground so its lower half is
        // not legitimately occluded by the terrain during video inspection.
        id,
        lng: 0.125 + x,
        lat: 0.875 + y,
        z: 100,
        placement: { mode: 'relative-to-terrain' as const },
      }))
    );
    if (queryEnabled)
      for (const id of [0, 1, 2]) {
        const observer = map!.getPointView(points).observePoint(id, ['height']);
        queryObservers.push({ id, observer });
        queryUnsubscribe.push(
          observer.subscribe(() => {
            const snapshot = observer.getSnapshot() ?? null;
            const height = snapshot?.height;
            queryNotices.push({
              id,
              snapshot,
              serialized: JSON.stringify(snapshot),
              frozen:
                !!snapshot &&
                Object.isFrozen(snapshot) &&
                !!height &&
                Object.isFrozen(height) &&
                Object.isFrozen(height.placement) &&
                (height.position === null || Object.isFrozen(height.position)),
              getterMatch:
                JSON.stringify(height ?? null) ===
                JSON.stringify(
                  map!.getPointView(points).getPointHeight(id) ?? null
                ),
            });
          })
        );
      }
    input();
  });
};
const api = {
  mount,
  qualityEvidence,
  snapshot,
  dispose,
  replace: async (scenario: SummaryDisplayScenario) => {
    const input = await prepareTerrain(scenario);
    return await settle(() => {
      clock += 1000;
      input();
    });
  },
  move: async (step: number) =>
    await settle(() => {
      clock += 100;
      map!.setView({ lng: 0.125 + step * 0.002 });
    }),
  // This diagnostic uses immediate public updates and the existing fixed clock.
  // Ground projection observes lng/lat only; it is not the elevated icon anchor.
  pointMotion: async (
    stage: 'initial' | 'horizontal' | 'vertical' | 'idle'
  ) => {
    if (!map || !queryPoints) throw new Error('No point motion source.');
    let settled: ReturnType<typeof snapshot>;
    let idleFrames: number | null = null;
    if (stage === 'horizontal' || stage === 'vertical') {
      const changes = [-0.02, 0, 0.02].map((x, id) =>
        stage === 'horizontal'
          ? { id, lng: 0.125 + x + 0.0001 }
          : { id, z: 110 }
      );
      settled = await settle(() => {
        clock += 100;
        queryPoints!.updateMany(changes, clock);
      });
    } else if (stage === 'idle') {
      const before = frameCount;
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      idleFrames = frameCount - before;
      settled = snapshot();
    } else if (stage === 'initial') settled = snapshot();
    else throw new Error('Unknown point motion stage.');
    // Queries are outside rendering/CPU timing and separately accounted for.
    const beforeProjection = core.getSurfaceStatistics();
    const groundProjections = [0, 1, 2].map((id) => {
      const state = settled.query?.raw[id];
      if (!state) throw new Error('Missing point motion state.');
      return { id, point: map!.project(state.current) };
    });
    const afterProjection = core.getSurfaceStatistics();
    return {
      ...settled,
      pointMotion: {
        stage,
        idleFrames,
        groundProjections,
        projectionSurfaceDelta: Object.fromEntries(
          Object.entries(afterProjection).map(([name, value]) => [
            name,
            value - beforeProjection[name],
          ])
        ),
        surfaceAfterProjection: afterProjection,
      },
    };
  },
  mark: async (phase: number) => {
    let marker = document.getElementById('summary-phase');
    if (!marker) {
      marker = document.createElement('div');
      marker.id = 'summary-phase';
      document.body.append(marker);
    }
    marker.style.cssText =
      'position:fixed;left:0;bottom:0;width:112px;height:32px;display:flex;z-index:10;pointer-events:none;background:black';
    marker.replaceChildren();
    for (const bit of [
      1,
      0,
      phase & 1,
      (phase >> 1) & 1,
      (phase >> 2) & 1,
      0,
      1,
    ]) {
      const cell = document.createElement('div');
      cell.style.cssText = `width:16px;height:32px;background:${bit ? 'white' : 'black'}`;
      marker.append(cell);
    }
    marker.style.visibility = phase ? 'visible' : 'hidden';
    if (phase) {
      // Hold an already settled image across several recording periods. Actual
      // decoded phase frames, rather than elapsed time, are the video assertion.
      const start = await new Promise<number>((resolve) =>
        requestAnimationFrame(resolve)
      );
      while (
        (await new Promise<number>((resolve) =>
          requestAnimationFrame(resolve)
        )) -
          start <
        320
      ) {
        /* Await presentation. */
      }
    }
  },
  idle: async () => {
    const before = frameCount;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    return { frames: frameCount - before, snapshot: snapshot() };
  },
};
Object.assign(globalThis, { terrainSummaryDisplay: api });
/** Observable output of one settled normal map frame. */
export type SummaryDisplaySnapshot = ReturnType<typeof snapshot>;
