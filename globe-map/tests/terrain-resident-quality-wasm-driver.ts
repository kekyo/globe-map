// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createHash } from 'node:crypto';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';
import type {
  HeightGrid,
  TerrainGridSet,
  TerrainGridEntry,
} from '../src/terrain-types.ts';
import { createPointStore } from '../src/points.ts';
import type { PointState } from '../src/types.ts';
import type { PointHeightState } from '../src/point-placement-types.ts';
import { createCamera } from './camera-fixture.ts';
import { copyResidentGeometry } from './terrain-resident-geometry.ts';
import type { ResidentGeometryBytes } from './terrain-resident-geometry.ts';
import { decodeResidentGeometry } from './terrain-resident-quality-reference.ts';
import { createMeshQualityOracle } from './terrain-mesh-quality-oracle.ts';
import {
  createIndependentCameraRay,
  intersectReferenceTriangle,
  intersectReferenceSphere,
} from './terrain-quality-picking-oracle.ts';
import type {
  ExplicitPickingView,
  ReferenceTriangleHit,
  ReferenceVector,
} from './terrain-quality-picking-oracle.ts';

/** A predeclared terrain fixture; results never select a different fixture. */
export type ResidentQualityFixture =
  | 'constant'
  | 'local-tent'
  | 'local-ridge'
  | 'local-missing'
  | 'parent'
  | 'previous';
type RecordedFixtureSet = Omit<TerrainGridSet, 'grids'> & {
  readonly grids: readonly (Omit<TerrainGridEntry, 'grid'> & {
    readonly grid: Omit<HeightGrid, 'values' | 'validity'> | null;
  })[];
};

const radius = 6378137;
const requested: ExplicitPickingView = {
  lng: 0.125,
  lat: 0.875,
  z: 20000,
  bearing: 0,
  pitch: 0,
  width: 1000,
  height: 800,
  fov: 45,
  radius,
  near: 0.1,
  far: 2 * radius + 20000 + 2 * 500,
};
const probes: readonly (readonly [number, number])[] = [
  [500, 400],
  [370, 344],
  [630, 456],
  [-1, 400],
  [1001, 400],
];
const inSupport = (lng: number, lat: number) =>
  lng >= -1 && lng <= 1 && lat >= -1 && lat <= 1;
const referenceHeight = (lng: number, lat: number) =>
  inSupport(lng, lat) ? 500 : 0;
const interiorSupport = (lng: number, lat: number) =>
  lng > -1 && lng < 1 && lat > -1 && lat < 1;
// Independent geographic tent: the integer source knots are exact binary fractions.
// Its factors are linear between those knots, matching the intended input surface.
const tentHeight = (lng: number, lat: number) =>
  lng >= 0 && lng <= 1 && lat >= 0 && lat <= 1
    ? 24 *
      Math.max(0, 1 - Math.abs(lng * 512 - 64) / 16) *
      Math.max(0, 1 - Math.abs((1 - lat) * 512 - 64) / 16)
    : 0;
// Preserve the ordinary W3 TerrainGridSet guarantees and entry metadata.
// Only the repeat-local revision is fixed; each case owns a fresh native terrain.
const fixedTentSet = {
  sourceId: 'summary-display',
  revision: '1',
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 1000,
  retainPrevious: false,
  grids: [
    {
      id: 'grid',
      parentId: null,
      level: 0,
      bounds: { west: 0, north: 1, east: 1, south: 0 },
      grid: {
        sourceId: 'summary-display',
        id: 'grid',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        width: 513,
        height: 513,
        sampleLocation: 'nodes',
        halo: 0,
        bounds: { west: 0, north: 1, east: 1, south: 0 },
      },
    },
  ],
} as const;
// Independent four-node interpolation of the declared513x513/no-halo input.
// A zero-weight missing knot does not affect a valid sample. A positive-weight
// missing knot selects the established zero fallback; no valid-weight renormalization.
// In particular, ridge cells crossing the max-function diagonal are bilinear,
// not the continuous max formula between input nodes.
const bilinearHeight = (
  values: Float32Array,
  validity: Uint8Array,
  lng: number,
  lat: number
): number => {
  if (lng < 0 || lng > 1 || lat < 0 || lat > 1) return 0;
  const x = lng * 512,
    y = (1 - lat) * 512;
  const left = Math.min(511, Math.max(0, Math.floor(x)));
  const top = Math.min(511, Math.max(0, Math.floor(y)));
  let value = 0;
  for (let dy = 0; dy < 2; dy++)
    for (let dx = 0; dx < 2; dx++) {
      const weight =
        (dx ? x - left : 1 - (x - left)) * (dy ? y - top : 1 - (y - top));
      if (weight === 0) continue;
      const index = (top + dy) * 513 + left + dx;
      if (!validity[index]) return 0;
      value += weight * values[index];
    }
  return value;
};
const publicWorldPoint = (
  lng: number,
  lat: number,
  z: number
): ReferenceVector => {
  const a = (lng * Math.PI) / 180,
    b = (lat * Math.PI) / 180;
  return [
    (radius + z) * Math.cos(b) * Math.cos(a),
    (radius + z) * Math.cos(b) * Math.sin(a),
    (radius + z) * Math.sin(b),
  ];
};
const hash = (bytes: Uint8Array<ArrayBuffer>) =>
  createHash('sha256').update(bytes).digest('hex');
const distance = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const geographic = (world: ReferenceVector) => {
  const length = Math.hypot(...world);
  return {
    lng: (Math.atan2(world[1], world[0]) * 180) / Math.PI,
    lat:
      (Math.asin(Math.max(-1, Math.min(1, world[2] / length))) * 180) / Math.PI,
  };
};
// These keys encode canonical UV from the accepted decoder, not coordinates
// reverse-engineered from quantized world positions at a discontinuous boundary.
const keyLocation = (key: string) => {
  const parts = key.split(':');
  return parts[0] === 'pole'
    ? { lng: 0, lat: 90 - Number(parts[1]) * 180 }
    : { lng: Number(parts[0]) * 180 - 180, lat: 90 - Number(parts[1]) * 180 };
};

const evaluateReference = (
  source: ResidentGeometryBytes,
  core: Awaited<ReturnType<typeof createCore>>,
  surface: number,
  camera: ReturnType<typeof createCamera>,
  scratch: number,
  fixture: ResidentQualityFixture,
  values: Float32Array,
  validity: Uint8Array
) => {
  const height =
    fixture === 'constant'
      ? referenceHeight
      : fixture === 'local-tent'
        ? tentHeight
        : (lng: number, lat: number) =>
            bilinearHeight(values, validity, lng, lat);
  const support =
    fixture !== 'constant'
      ? (lng: number, lat: number) =>
          lng >= 0 && lng <= 1 && lat >= 0 && lat <= 1
      : inSupport;
  const geometry = decodeResidentGeometry(source);
  const oracle = createMeshQualityOracle(
    {
      lng: requested.lng,
      lat: requested.lat,
      z: requested.z,
      width: requested.width,
      height: requested.height,
      fov: requested.fov,
      dpr: 1,
    },
    height
  );
  const shared = new Map<
    string,
    {
      drawing: ReferenceVector;
      pair: readonly number[];
      normal: ReferenceVector;
      ground: ReferenceVector;
    }
  >();
  let sharedVertices = 0,
    maximumSharedPosition = 0,
    maximumSharedHighLow = 0,
    maximumSharedNormal = 0,
    maximumSharedGroundDistance = 0,
    maximumVertexHeight = 0;
  for (const patch of geometry.patches) {
    for (const [index, key] of patch.keys.entries()) {
      const drawing = patch.drawingWorld[index],
        pair = patch.drawingHighLow[index],
        normal = patch.normals[index],
        ground = patch.groundWorld[index];
      const location = keyLocation(key);
      maximumVertexHeight = Math.max(
        maximumVertexHeight,
        Math.abs(
          Math.hypot(...drawing) - radius - height(location.lng, location.lat)
        )
      );
      const old = shared.get(key);
      if (old) {
        sharedVertices++;
        for (let axis = 0; axis < 3; axis++) {
          maximumSharedPosition = Math.max(
            maximumSharedPosition,
            Math.abs(drawing[axis] - old.drawing[axis])
          );
          maximumSharedNormal = Math.max(
            maximumSharedNormal,
            Math.abs(normal[axis] - old.normal[axis])
          );
        }
        for (let axis = 0; axis < 6; axis++)
          maximumSharedHighLow = Math.max(
            maximumSharedHighLow,
            Math.abs(pair[axis] - old.pair[axis])
          );
        maximumSharedGroundDistance = Math.max(
          maximumSharedGroundDistance,
          distance(ground, old.ground)
        );
      } else shared.set(key, { drawing, pair, normal, ground });
    }
    for (let at = 0; at < patch.indices.length; at += 3) {
      const [a, b, c] = patch.indices.slice(at, at + 3);
      oracle.add(
        [patch.drawingWorld[a], patch.drawingWorld[b], patch.drawingWorld[c]],
        [patch.keys[a], patch.keys[b], patch.keys[c]]
      );
    }
  }
  oracle.dense(4);
  const lattice = oracle.uniformDirections(128);
  if (!lattice.every(([lng, lat]) => support(lng, lat)))
    throw new Error(
      'The fixed independent lattice leaves the declared terrain support.'
    );
  for (const [lng, lat] of lattice) oracle.probe(lng, lat);
  // Same source-knot and half-cell probing convention as the existing quality driver.
  if (fixture === 'constant') {
    for (let y = 0; y <= 2; y++)
      for (let x = 0; x <= 2; x++) oracle.probe(-1 + x, 1 - y);
  } else if (fixture === 'local-tent') {
    // Fixed before execution: every knot and half-cell across the nonzero tent.
    // The independent screen lattice also covers the surrounding zero terrain.
    for (let y = 48; y <= 80; y += 0.5)
      for (let x = 48; x <= 80; x += 0.5) oracle.probe(x / 512, 1 - y / 512);
  } else if (fixture === 'local-ridge') {
    for (let y = 32; y <= 96; y += 0.5)
      for (let x = 32; x <= 96; x += 0.5) oracle.probe(x / 512, 1 - y / 512);
  } else if (fixture === 'local-missing') {
    for (let y = 63; y <= 65; y += 0.5)
      for (let x = 95; x <= 97; x += 0.5) oracle.probe(x / 512, 1 - y / 512);
  } else {
    // The uniform lattice covers the constant fallback; keep fixed source landmarks.
    for (const y of [0, 64, 256, 512])
      for (const x of [0, 64, 256, 512]) oracle.probe(x / 512, 1 - y / 512);
  }
  const rays = probes.map(([x, y]) => {
    const ray = createIndependentCameraRay(requested, x, y);
    const publicPick = camera.pickSurface({ x, y });
    const publicWorld = publicPick
      ? publicWorldPoint(publicPick.lng, publicPick.lat, publicPick.z)
      : null;
    const candidates: {
      identity: number;
      triangle: number;
      hit: ReferenceTriangleHit;
    }[] = [];
    const classifications = { hit: 0, miss: 0, parallel: 0, degenerate: 0 };
    if (!ray)
      return {
        pixel: [x, y],
        ray,
        publicPick,
        publicWorld,
        candidates,
        classifications,
        testedTriangles: 0,
        nativeHit: null,
        sphere: null,
        nearestDistance: null,
        nextDistinctDistance: null,
        gap: null,
        exactNearest: [],
        errors: null,
        publicErrors: null,
      };
    // Only the constant500m fixture uses this sphere; other fixtures do not borrow it.
    const sphere =
      fixture === 'constant'
        ? intersectReferenceSphere(ray, radius + 500)
        : null;
    if (fixture === 'constant') {
      if (!sphere)
        throw new Error(
          'The fixed in-viewport ray missed its analytic sphere.'
        );
      const location = geographic(sphere.point);
      if (!interiorSupport(location.lng, location.lat))
        throw new Error('Analytic sphere hit leaves constant-grid support.');
    }
    core.doubles(scratch, 6).set([...ray.origin, ...ray.direction]);
    const nativePointer = core.api.gm_surface_raycast(
      surface,
      scratch,
      scratch + 24,
      ray.minimumDistance,
      ray.maximumDistance
    );
    const nativeHit = nativePointer
      ? Array.from(core.doubles(nativePointer, 7))
      : null;
    let testedTriangles = 0;
    for (const patch of geometry.patches)
      for (let at = 0; at < patch.indices.length; at += 3) {
        const [a, b, c] = patch.indices.slice(at, at + 3);
        const hit = intersectReferenceTriangle(ray, [
          patch.groundWorld[a],
          patch.groundWorld[b],
          patch.groundWorld[c],
        ]);
        classifications[hit.kind]++;
        testedTriangles++;
        if (hit.kind === 'hit')
          candidates.push({ identity: patch.identity, triangle: at / 3, hit });
      }
    let nearest: (typeof candidates)[number] | null = null;
    for (const candidate of candidates)
      if (!nearest || candidate.hit.distance < nearest.hit.distance)
        nearest = candidate;
    let nextDistinctDistance: number | null = null;
    if (nearest)
      for (const candidate of candidates)
        if (
          candidate.hit.distance > nearest.hit.distance &&
          (nextDistinctDistance === null ||
            candidate.hit.distance < nextDistinctDistance)
        )
          nextDistinctDistance = candidate.hit.distance;
    return {
      pixel: [x, y],
      ray,
      publicPick,
      publicWorld,
      candidates,
      classifications,
      testedTriangles,
      nativeHit,
      sphere,
      nearestDistance: nearest?.hit.distance ?? null,
      nextDistinctDistance,
      gap:
        nearest && nextDistinctDistance !== null
          ? nextDistinctDistance - nearest.hit.distance
          : null,
      exactNearest: nearest
        ? candidates
            .filter((c) => c.hit.distance === nearest.hit.distance)
            .map((c) => ({ identity: c.identity, triangle: c.triangle }))
        : [],
      errors:
        nativeHit && nearest
          ? {
              nativeToReferenceWorldMeters: distance(
                nativeHit,
                nearest.hit.point
              ),
              nativeMinusReferenceDistanceMeters:
                nativeHit[3] - nearest.hit.distance,
              ...(sphere
                ? {
                    nativeToSphereWorldMeters: distance(
                      nativeHit,
                      sphere.point
                    ),
                    referenceToSphereWorldMeters: distance(
                      nearest.hit.point,
                      sphere.point
                    ),
                    nativeRadialMinus500Meters: nativeHit[4] - 500,
                  }
                : fixture === 'local-tent'
                  ? {
                      nativeRadialMinusTentMeters:
                        nativeHit[4] - tentHeight(nativeHit[5], nativeHit[6]),
                    }
                  : {
                      nativeRadialMinusReferenceMeters:
                        nativeHit[4] - height(nativeHit[5], nativeHit[6]),
                    }),
            }
          : null,
      publicErrors:
        publicWorld && publicPick && nearest
          ? {
              worldToReferenceMeters: distance(publicWorld, nearest.hit.point),
              ...(sphere
                ? {
                    worldToSphereMeters: distance(publicWorld, sphere.point),
                    heightMinus500Meters: publicPick.z - 500,
                  }
                : fixture === 'local-tent'
                  ? {
                      heightMinusTentMeters:
                        publicPick.z -
                        tentHeight(publicPick.lng, publicPick.lat),
                      tentHeightMeters: tentHeight(
                        publicPick.lng,
                        publicPick.lat
                      ),
                    }
                  : {
                      heightMinusReferenceMeters:
                        publicPick.z - height(publicPick.lng, publicPick.lat),
                      referenceHeightMeters: height(
                        publicPick.lng,
                        publicPick.lat
                      ),
                    }),
            }
          : null,
    };
  });
  return {
    sharedVertices,
    maximumSharedPosition,
    maximumSharedHighLow,
    maximumSharedNormal,
    maximumSharedGroundDistance,
    maximumVertexHeight,
    drawing: oracle.statistics,
    topology: oracle.topology(),
    latticeDirections: lattice.length,
    rays,
    publicWorldNote:
      'Independent spherical reconstruction of public lng/lat/z includes conversion rounding.',
    pickingNumericalGuarantee: 'NOT_CLAIMED_DIFFERENCES_RECORDED' as const,
  };
};

/** One fresh native case with owned records and an optional independent-reference observation. */
export interface ResidentQualityCase {
  /** Requested backend and quality; each invocation owns fresh native state. */
  readonly variant: 'scalar' | 'simd';
  /** Requested geometry tolerance in pixels; not a ground truth. */
  readonly quality: number;
  /** Explicit reference camera inputs. */
  readonly requested: ExplicitPickingView;
  /** Read-back pose/viewport/FOV/clips used only as a precondition check. */
  readonly effective: ExplicitPickingView;
  /** Input identities before/after native operations. */
  readonly input: {
    before: readonly string[];
    after: readonly string[];
    /** Fixed set metadata without sample arrays, when the set fixture is selected. */
    readonly terrainSet?: typeof fixedTentSet;
    /** All submitted set revisions, with input arrays represented by the separate hashes. */
    readonly terrainHistory?: readonly RecordedFixtureSet[];
  };
  /** Fixed source-sampling controls, separate from rendered ground interpolation. */
  readonly terrainProbes?: readonly {
    readonly position: readonly [number, number];
    readonly referenceHeight: number;
    readonly nativeHeight: number;
    readonly status: number;
  }[];
  /** Resident admission metadata, including limited. */
  readonly metadata: ResidentGeometryBytes['metadata'];
  /** Selected tuples, identities and original counts in committed order. */
  readonly patches: readonly {
    identity: number;
    tuple: readonly number[];
    vertices: number;
    indices: number;
  }[];
  /** Borrowed surface metadata copied before further native calls. */
  readonly surfaceInfo: readonly number[];
  /** Complete input snapshots and derived height outputs, never substituted for one another. */
  readonly points: {
    rawBefore: readonly PointState[];
    rawAfter: readonly PointState[];
    heights: readonly PointHeightState[];
    unchangedResolution: number;
    heightErrors: {
      absoluteMinus100Meters: number | null;
    } & (
      | {
          clampMinus500Meters: number | null;
          relativeMinus600Meters: number | null;
        }
      | {
          clampMinus24Meters: number | null;
          relativeMinus124Meters: number | null;
        }
      | {
          referenceHeightMeters: number;
          clampMinusReferenceMeters: number | null;
          relativeMinusReferencePlus100Meters: number | null;
        }
    );
  };
  /** Null is the executable base's missing observation; GREEN supplies independent evidence. */
  readonly reference: ReturnType<typeof evaluateReference> | null;
  /** Final geometry owner/charge counters; not allocator/RSS/heap-peak evidence. */
  readonly releasedGeometry: readonly number[];
}

/** Collects one production-selection case without rendering or timing acceptance.
 * @param variant Fixed WASM backend.
 * @param quality One of the three predeclared geometry error tolerances.
 * @param fixture Fixed terrain input; omitted selects the original constant case.
 * @returns Owned numerical evidence, including unresolved picking differences.
 * @remarks Native surface metadata never constructs the expected camera ray.
 * All returned data is copied before native owners are disposed. This connects
 * low-level geometry/points; public app notifications, image quality, arbitrary
 * DEM reference error and general native/reference tolerance remain out of scope.
 */
export const collectResidentQualityCase = async (
  variant: 'scalar' | 'simd',
  quality: number,
  fixture: ResidentQualityFixture = 'constant'
): Promise<ResidentQualityCase> => {
  if (![0.075, 0.25, 0.5].includes(quality))
    throw new RangeError('Unexpected quality case.');
  const core = await createCore(variant),
    api = core.api,
    terrain = createTerrain(core, 'sphere');
  const camera = createCamera(
    core,
    {
      lng: requested.lng,
      lat: requested.lat,
      z: requested.z,
      bearing: 0,
      pitch: 0,
    },
    requested.width,
    requested.height,
    requested.fov
  );
  const points = createPointStore(core),
    size = fixture === 'constant' ? 2 : 513,
    values = new Float32Array(size * size),
    validity = new Uint8Array(values.length).fill(1);
  if (fixture === 'constant') values.fill(500);
  else if (fixture === 'parent' || fixture === 'previous') values.fill(37);
  else if (fixture === 'local-missing') {
    values.fill(100);
    validity[64 * size + 96] = 0;
  } else
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        values[y * size + x] =
          fixture === 'local-ridge'
            ? 1000 *
              Math.max(0, 1 - Math.max(Math.abs(x - 64), Math.abs(y - 64)) / 32)
            : 24 *
              Math.max(0, 1 - Math.abs(x - 64) / 16) *
              Math.max(0, 1 - Math.abs(y - 64) / 16);
  const inputHash = () => [hash(new Uint8Array(values.buffer)), hash(validity)];
  const before = inputHash();
  let owner = 0,
    scratch = 0;
  let observation: Omit<ResidentQualityCase, 'releasedGeometry'>;
  let terrainHistory: RecordedFixtureSet[] | undefined;
  try {
    if (fixture === 'local-tent') {
      terrain.set({
        ...fixedTentSet,
        grids: fixedTentSet.grids.map((entry) => ({
          ...entry,
          grid: { ...entry.grid, values, validity },
        })),
      });
    } else if (fixture !== 'constant') {
      const initial: TerrainGridSet = {
        ...fixedTentSet,
        minimumMeters: fixture === 'local-ridge' ? -200 : 0,
        maximumMeters: fixture === 'local-ridge' ? 3000 : 1000,
        grids: fixedTentSet.grids.map((entry) => ({
          ...entry,
          grid: { ...entry.grid, values, validity },
        })),
      };
      const history: TerrainGridSet[] = [initial];
      if (fixture === 'parent')
        history.push({
          ...initial,
          revision: '2',
          grids: [
            ...initial.grids,
            {
              id: 'child',
              parentId: 'grid',
              level: 1,
              bounds: initial.grids[0].bounds,
              grid: null,
            },
          ],
        });
      if (fixture === 'previous')
        history.push({
          ...initial,
          revision: '2',
          retainPrevious: true,
          grids: [{ ...initial.grids[0], grid: null }],
        });
      for (const input of history) terrain.set(input);
      terrainHistory = history.map((input) => ({
        ...input,
        grids: input.grids.map((entry) => {
          if (!entry.grid) return { ...entry, grid: null };
          if (!('values' in entry.grid))
            throw new Error('Fixture grid must own numeric input arrays.');
          const { values: payload, validity: mask, ...metadata } = entry.grid;
          // Arrays are verified by before/after SHA; never serialize their full contents.
          if (payload !== values || mask !== validity)
            throw new Error('Unexpected fixture array ownership.');
          return { ...entry, grid: metadata };
        }),
      }));
    } else {
      terrain.set({
        sourceId: 'resident-quality',
        id: 'constant',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        width: 2,
        height: 2,
        sampleLocation: 'nodes',
        halo: 0,
        bounds: { west: -1, north: 1, east: 1, south: -1 },
        values,
        validity,
      });
    }
    const sourceLocations: readonly (readonly [number, number])[] =
      fixture === 'local-missing'
        ? [
            [64, 64],
            [96, 64],
            [95, 64],
            [96, 63],
            [95.5, 64],
            [96.5, 64],
            [96, 64.5],
          ]
        : fixture === 'local-ridge'
          ? [
              [64, 64],
              [64.5, 64.5],
            ]
          : [[64, 64]];
    const terrainProbes = terrainHistory
      ? sourceLocations.map(([x, y]) => {
          const position: readonly [number, number] = [x / 512, 1 - y / 512];
          const sample = terrain.sample(new Float64Array(position));
          return {
            position,
            referenceHeight: bilinearHeight(values, validity, ...position),
            nativeHeight: sample.heights[0],
            status: sample.statuses[0],
          };
        })
      : undefined;
    camera.setClip(requested.near, requested.far);
    owner = api.gm_geometry_create(0, 1);
    if (
      !owner ||
      api.gm_geometry_select(
        owner,
        camera.pointer,
        1,
        quality,
        1,
        terrain.native()
      ) < 0 ||
      api.gm_geometry_prepare(owner, terrain.native()) < 0
    )
      throw new Error('Native geometry preparation failed.');
    const surface = api.gm_geometry_surface(owner);
    if (
      !surface ||
      api.gm_camera_bind_surface(
        camera.pointer,
        surface,
        terrain.native(),
        100
      ) !== 1
    )
      throw new Error('Native camera surface binding failed.');
    camera.setClip(requested.near, requested.far);
    const effective: ExplicitPickingView = {
      ...camera.view,
      width: camera.width,
      height: camera.height,
      fov: core.doubles(camera.pointer + 32 * 8, 1)[0],
      radius,
      near: camera.near,
      far: camera.far,
    };
    for (const key of Object.keys(requested) as (keyof ExplicitPickingView)[])
      if (effective[key] !== requested[key])
        throw new Error(
          'Effective camera differs from explicit reference inputs: ' + key
        );
    const source = copyResidentGeometry(core, owner);
    const surfaceInfo = Array.from(
      core.doubles(api.gm_surface_info(surface), 5)
    );
    points.add([
      {
        id: 'clamp',
        lng: requested.lng,
        lat: requested.lat,
        z: 100,
        placement: { mode: 'clamp-to-terrain' },
      },
      {
        id: 'relative',
        lng: requested.lng,
        lat: requested.lat,
        z: 100,
        placement: { mode: 'relative-to-terrain' },
      },
      {
        id: 'absolute',
        lng: requested.lng,
        lat: requested.lat,
        z: 100,
        placement: { mode: 'absolute' },
      },
    ]);
    const ids = ['clamp', 'relative', 'absolute'];
    const raw = () =>
      points.getStates(ids).map((p) => {
        if (!p) throw new Error('Missing raw fixture point.');
        return p;
      });
    const rawBefore = raw();
    points.resolveHeights(surface, terrain.native());
    const heights = points.getHeights(ids).map((p) => {
      if (!p) throw new Error('Missing derived fixture height.');
      return p;
    });
    const unchangedResolution = points.resolveHeights(
        surface,
        terrain.native()
      ),
      rawAfter = raw();
    scratch = core.allocate(48);
    const reference: ReturnType<typeof evaluateReference> | null =
      evaluateReference(
        source,
        core,
        surface,
        camera,
        scratch,
        fixture,
        values,
        validity
      );
    observation = {
      variant,
      quality,
      requested: { ...requested },
      effective,
      input: {
        before,
        after: inputHash(),
        ...(fixture === 'local-tent' ? { terrainSet: fixedTentSet } : {}),
        ...(terrainHistory ? { terrainHistory } : {}),
      },
      ...(terrainProbes ? { terrainProbes } : {}),
      metadata: source.metadata,
      patches: source.patches.map((p) => ({
        identity: p.identity,
        tuple: [...p.tuple],
        vertices: p.vertexCount,
        indices: p.indexCount,
      })),
      surfaceInfo,
      points: {
        rawBefore,
        rawAfter,
        heights,
        unchangedResolution,
        heightErrors: {
          ...(fixture === 'constant'
            ? {
                clampMinus500Meters: heights[0].position
                  ? heights[0].position.z - 500
                  : null,
                relativeMinus600Meters: heights[1].position
                  ? heights[1].position.z - 600
                  : null,
              }
            : fixture === 'local-tent'
              ? {
                  clampMinus24Meters: heights[0].position
                    ? heights[0].position.z - 24
                    : null,
                  relativeMinus124Meters: heights[1].position
                    ? heights[1].position.z - 124
                    : null,
                }
              : {
                  referenceHeightMeters: bilinearHeight(
                    values,
                    validity,
                    requested.lng,
                    requested.lat
                  ),
                  clampMinusReferenceMeters: heights[0].position
                    ? heights[0].position.z -
                      bilinearHeight(
                        values,
                        validity,
                        requested.lng,
                        requested.lat
                      )
                    : null,
                  relativeMinusReferencePlus100Meters: heights[1].position
                    ? heights[1].position.z -
                      (bilinearHeight(
                        values,
                        validity,
                        requested.lng,
                        requested.lat
                      ) +
                        100)
                    : null,
                }),
          absoluteMinus100Meters: heights[2].position
            ? heights[2].position.z - 100
            : null,
        },
      },
      reference,
    };
  } finally {
    api.gm_camera_bind_surface(camera.pointer, 0, 0, 100);
    if (scratch) api.free(scratch);
    points.dispose();
    if (owner) api.gm_geometry_destroy(owner);
    terrain.dispose();
    camera.dispose();
  }
  return {
    ...observation,
    releasedGeometry: Array.from(core.doubles(api.gm_geometry_memory(), 4)),
  };
};
