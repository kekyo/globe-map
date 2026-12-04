// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { Terrain } from './terrain.ts';
import type { RasterPlacement } from './height.ts';
import type { createVectorStore } from './vector-store.ts';
import { checkExtrusionBytes, sharedVectorPart } from './vector-collection.ts';
import type {
  VectorExtrusion,
  VectorGeometryPart,
  VectorId,
} from './vector-types.ts';

const radians = Math.PI / 180;
/** Height attributes and the optional cartographic palette slot on an internal building part. */
export type ExtrusionMeshStyle = VectorExtrusion & {
  /** Integer palette slot on a prepared footprint. */
  readonly tintProperty?: string;
};
export const globePosition = (lng: number, lat: number, height: number) => {
  const radius = RADIUS + height;
  const horizontal = radius * Math.cos(lat * radians);
  return [
    horizontal * Math.cos(lng * radians),
    horizontal * Math.sin(lng * radians),
    radius * Math.sin(lat * radians),
  ];
};

/** Classifies each source feature once by the selected height attributes.
 * @param store One immutable source part. @param style Height attributes.
 * @returns Extrusion levels in source order and membership for the draped fill display. */
export const extrusionLevels = (
  store: ReturnType<typeof createVectorStore>,
  style: ExtrusionMeshStyle
) => {
  let flat = 0;
  const levels = Array.from(store.featureIds(), (id) => {
    const attrs = store.properties(id)!;
    const top = attrs[style.heightProperty];
    const base =
      style.baseProperty === undefined ? 0 : (attrs[style.baseProperty] ?? 0);
    if (typeof top === 'number' && typeof base === 'number' && top > base)
      return {
        id,
        base,
        top,
        tint: style.tintProperty ? Number(attrs[style.tintProperty]) : 0,
      };
    flat++;
    return undefined;
  });
  return {
    levels,
    flat: !flat
      ? false
      : flat === levels.length
        ? true
        : Uint8Array.from(levels, (level) => Number(!level)),
  };
};

interface FaceRun {
  readonly feature: number;
  readonly first: number;
  end: number;
  readonly vertex: number;
}
interface MeshChunk {
  readonly longitudes: number[];
  readonly latitudes: number[];
  // The upper bits select a shared corner; bit 0 raises it and bit 1 marks a roof.
  readonly vertices: number[];
}
type PrimitiveRange = { readonly first: number; readonly end: number };

// A clipped triangular roof has at most seven corners. Read a bounded packet
// of [count, feature, kind, coordinates...] rows before expanding any triangles.
const visitExtrusionFaces = (
  core: CoordinateCore,
  store: MeshStore,
  range: PrimitiveRange | undefined,
  visit: (rows: Float64Array, offset: number, primitive: number) => void
) => {
  const first = range?.first ?? 0,
    end = range?.end ?? Infinity;
  const capacity = Math.min(128, store.state().vertexCount, end - first);
  if (capacity <= 0) return;
  const pointer = store.pointer(),
    clip = Number(!!store.tileBounds());
  const rowWords = 17;
  const out = core.allocate(
    capacity * rowWords * Float64Array.BYTES_PER_ELEMENT
  );
  try {
    for (let start = first; start < end; start += capacity) {
      const count = core.api.gm_vector_extrusion_faces(
        pointer,
        start,
        Math.min(capacity, end - start),
        clip,
        out
      );
      const rows = core.doubles(out, count * rowWords);
      for (let i = 0; i < count; i++) {
        const offset = i * rowWords;
        if (rows[offset]) visit(rows, offset, start + i);
      }
      if (count < capacity) break;
    }
  } finally {
    core.api.free(out);
  }
};

// Native longitude is unwrapped at the antimeridian. Its change journal accepts
// rectangles whose western edge is canonical and whose east can pass 180 degrees.
const normalizeBounds = (bounds: number[]) => {
  // Longitude sampling wraps about the grid centre. Include rounding error
  // from that calculation so points on a closed grid edge stay in its journal query.
  const margin = 16 * Number.EPSILON * 360;
  const west = bounds[0] - margin,
    east = bounds[2] + margin;
  if (east - west >= 360) {
    bounds[0] = -180;
    bounds[2] = 180;
  } else {
    const shift = 360 * Math.floor((west + 180) / 360);
    bounds[0] = west - shift;
    bounds[2] = east - shift;
  }
};

/** Builds triangle vertices from the same clipped source faces used by the surface renderer.
 * @param core Geometry heap. @param store One resident part. @param levels Source-ordered extrusion levels.
 * @param terrain Scene terrain. @param placement Geographic reference surface.
 * @param range Source primitive interval for an edit. A full build also indexes feature bounds and output ranges.
 * @param roofEdges Retain the original wall-top segments for cartographic outlines.
 * @returns Interleaved split-world vertices, with one source identity per triangle for picking. */
export const buildExtrusionMesh = (
  core: CoordinateCore,
  store: ReturnType<typeof createVectorStore>,
  levels: ReturnType<typeof extrusionLevels>['levels'],
  terrain: Terrain,
  placement: RasterPlacement,
  range: PrimitiveRange | undefined,
  roofEdges = false
) => {
  const chunks: MeshChunk[] = [];
  let chunk: MeshChunk | undefined;
  let maxCorners = 0;
  const byOrdinate = new Map<
    number,
    { latitude: number; corners: Map<number, number> }
  >();
  const corners = new Uint16Array(7);
  const faces: number[] = [];
  const edges: number[] = [];
  const regions = new Map<number, number[]>();
  const runs: FaceRun[] = [];
  const bounds = [Infinity, -Infinity, -Infinity, Infinity];
  let run: FaceRun | undefined;
  let region: number[] | undefined;
  const indexRegions = !range && placement.mode === 'terrain';
  const projected = store.projected();
  visitExtrusionFaces(core, store, range, (rows, offset, index) => {
    const count = rows[offset],
      feature = rows[offset + 1];
    if (!levels[feature]) return;
    const wall = rows[offset + 2] === 1;
    if (!wall && count < 3) return;
    const firstVertex = faces.length * 3;
    if (indexRegions) {
      if (run?.feature !== feature) {
        run = {
          feature,
          first: index,
          end: index + 1,
          vertex: firstVertex,
        };
        runs.push(run);
        region = regions.get(feature);
        if (!region) {
          region = [Infinity, -Infinity, -Infinity, Infinity];
          regions.set(feature, region);
        }
      } else run.end = index + 1;
    }
    // Roofs and adjoining wall triangles repeat the same geographical vertices.
    // Resolve their shared corners before triangulating, keeping the index local.
    const vertexCount = wall ? 6 : (count - 2) * 3;
    if (!chunk || chunk.vertices.length + vertexCount > 8192) {
      chunk = { longitudes: [], latitudes: [], vertices: [] };
      chunks.push(chunk);
      byOrdinate.clear();
    }
    for (let i = 0; i < count; i++) {
      const lng = rows[offset + 3 + 2 * i],
        y = rows[offset + 4 + 2 * i];
      let line = byOrdinate.get(y);
      if (!line) {
        const latitude = projected
          ? Math.atan(Math.sinh(y * radians)) / radians
          : y;
        byOrdinate.set(y, (line = { latitude, corners: new Map() }));
      }
      let anchor = line.corners.get(lng);
      if (anchor === undefined) {
        anchor = chunk.longitudes.length;
        line.corners.set(lng, anchor);
        chunk.longitudes.push(lng);
        chunk.latitudes.push(line.latitude);
      }
      corners[i] = anchor * 4;
      if (region) {
        region[0] = Math.min(region[0], lng);
        region[1] = Math.max(region[1], line.latitude);
        region[2] = Math.max(region[2], lng);
        region[3] = Math.min(region[3], line.latitude);
      }
    }
    maxCorners = Math.max(maxCorners, chunk.longitudes.length);
    if (wall) {
      if (roofEdges && !range) {
        // These two top vertices belong to a clipped original ring segment.
        // Roof triangulation and display-tile cuts never create wall faces.
        edges.push(firstVertex + 2, firstVertex + 5);
      }
      const a = corners[0],
        b = corners[1];
      chunk.vertices.push(a, b, b + 1, a, b + 1, a + 1);
      faces.push(feature, feature);
    } else
      for (let i = 2; i < count; i++) {
        chunk.vertices.push(corners[0] + 3, corners[i - 1] + 3, corners[i] + 3);
        faces.push(feature);
      }
  });
  const coordinates =
    placement.mode === 'terrain' && terrain.state.getSnapshot().active
      ? new Float64Array(maxCorners * 2)
      : undefined;
  const directions = new Float64Array(maxCorners * 3);
  const faceCount = faces.length;
  const words = faceCount * 3 * 8;
  const edgeCount = edges.length;
  const bytes = 4 * (words + faceCount + edgeCount);
  checkExtrusionBytes(store, bytes);
  let storage = faceCount ? core.allocate(bytes) : 0;
  const dispose = () => {
    if (storage) core.api.free(storage);
    storage = 0;
  };
  try {
    core.integers(storage + 4 * words, faceCount).set(faces);
    if (edgeCount)
      core.integers(storage + 4 * (words + faceCount), edgeCount).set(edges);
    let face = 0;
    for (const { longitudes, latitudes, vertices } of chunks) {
      const unique = longitudes.length;
      for (let i = 0; i < unique; i++) {
        const lng = longitudes[i] * radians,
          lat = latitudes[i] * radians;
        const horizontal = Math.cos(lat);
        directions[3 * i] = horizontal * Math.cos(lng);
        directions[3 * i + 1] = horizontal * Math.sin(lng);
        directions[3 * i + 2] = Math.sin(lat);
      }
      let heights: Float64Array | undefined;
      if (coordinates) {
        coordinates.set(longitudes);
        coordinates.set(latitudes, unique);
        const sample = () =>
          terrain.sample(coordinates.subarray(0, unique * 2)).heights;
        heights = core.meter
          ? core.meter.stage('extrusion.sample', sample)
          : sample();
        core.meter?.work('extrusion.samplePositions', unique);
      }
      // Terrain sampling may grow the heap between chunks.
      const data = core.floats(storage, words);
      let j = face * 24;
      for (let i = 0; i < vertices.length; i += 3, face++) {
        const level = levels[faces[face]]!;
        // An even offset carries the flat colour index in the existing shade word.
        const shade = 2 * level.tint + (vertices[i] & 2 ? 1 : 0.72);
        for (let k = i; k < i + 3; k++, j += 8) {
          const ref = vertices[k],
            anchor = ref >>> 2;
          const height = ref & 1 ? level.top : level.base;
          const ground =
            placement.mode === 'constant'
              ? placement.heightMeters
              : (heights?.[anchor] ?? 0);
          const radius = RADIUS + ground + height;
          for (let axis = 0; axis < 3; axis++) {
            const x = radius * directions[anchor * 3 + axis];
            data[j + axis] = x;
            data[j + 3 + axis] = x - data[j + axis];
          }
          data[j + 6] = shade;
          // Store one radial height ratio so drawing and picking can scale both levels.
          data[j + 7] = height / radius;
        }
      }
    }
    for (const box of regions.values()) {
      bounds[0] = Math.min(bounds[0], box[0]);
      bounds[1] = Math.max(bounds[1], box[1]);
      bounds[2] = Math.max(bounds[2], box[2]);
      bounds[3] = Math.min(bounds[3], box[3]);
      normalizeBounds(box);
    }
    if (regions.size) normalizeBounds(bounds);
    return {
      get data() {
        return core.floats(storage, storage ? words : 0);
      },
      get faceIndices() {
        return core.integers(
          storage ? storage + 4 * words : 0,
          storage ? faceCount : 0
        );
      },
      get roofEdges() {
        return core.integers(
          storage ? storage + 4 * (words + faceCount) : 0,
          storage ? edgeCount : 0
        );
      },
      faceCount,
      featureId: (index: number): VectorId => levels[index]!.id,
      bounds,
      regions,
      runs,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
};

type Mesh = ReturnType<typeof buildExtrusionMesh>;
type MeshStore = ReturnType<typeof createVectorStore>;
type DiscardMesh = () => void;
interface PartCache {
  readonly take: (discard: DiscardMesh) => void;
  readonly keep: (discard: DiscardMesh, bytes: number) => void;
}
const partCaches = new WeakMap<VectorGeometryPart, PartCache>();

/** Bounds the combined idle triangle buffers of one source, across its views.
 * @param limit Maximum idle vertex and triangle-index bytes.
 * @returns Registers one immutable building part. Release its registration with the source tile. */
export const createExtrusionMeshCache = (limit: number) => {
  const idle = new Map<DiscardMesh, number>();
  let used = 0;
  return (part: VectorGeometryPart): DiscardMesh => {
    const held = new Set<DiscardMesh>();
    let live = true;
    partCaches.set(part, {
      take: (discard) => {
        if (held.delete(discard)) {
          used -= idle.get(discard)!;
          idle.delete(discard);
        }
      },
      keep: (discard, bytes) => {
        if (!live || !bytes || bytes > limit) {
          discard();
          return;
        }
        held.add(discard);
        idle.set(discard, bytes);
        used += bytes;
        while (used > limit) idle.keys().next().value!();
      },
    });
    return () => {
      if (!live) return;
      live = false;
      partCaches.delete(part);
      for (const discard of held) discard();
    };
  };
};

const referenceSphere = {};
const surfaces = new WeakMap<
  MeshStore | VectorGeometryPart,
  WeakMap<
    object,
    Map<string, { mesh: Mesh; users: number; discard: DiscardMesh }>
  >
>();

/** Retains geometry for matching source, extrusion attributes and placement across views.
 * @param store Immutable source part. @param style Properties defining the base and roof.
 * @param terrain Selected ground. @param placement Ground or fixed height.
 * @param build Builds a mesh on a cache miss.
 * @returns A lease. Partial terrain edits need exclusive access to the mesh. */
export const retainExtrusionMesh = (
  store: MeshStore,
  style: ExtrusionMeshStyle,
  terrain: Terrain,
  placement: RasterPlacement,
  build: () => Mesh
) => {
  const surface =
    (placement.mode === 'terrain' && terrain.geometrySource()) ||
    referenceSphere;
  const state = terrain.state.getSnapshot();
  const key = JSON.stringify([
    store.state().revision,
    style.heightProperty,
    style.baseProperty,
    style.tintProperty,
    placement.mode,
    placement.mode === 'constant'
      ? placement.heightMeters
      : [state.sourceId, state.dataRevision, state.verticalReference],
  ]);
  const part = sharedVectorPart(store);
  const cache = part && partCaches.get(part);
  const owner = cache && part ? part : store;
  let bySurface = surfaces.get(owner);
  if (!bySurface) surfaces.set(owner, (bySurface = new WeakMap()));
  let variants = bySurface.get(surface);
  if (!variants) bySurface.set(surface, (variants = new Map()));
  let entry = variants.get(key);
  if (!entry) {
    const mesh = build();
    const discard = () => {
      cache?.take(discard);
      if (variants.get(key)?.mesh === mesh) variants.delete(key);
      mesh.dispose();
    };
    variants.set(key, (entry = { mesh, users: 0, discard }));
  } else if (!entry.users) cache?.take(entry.discard);
  entry.users++;
  let released = false;
  const forget = () => {
    if (variants.get(key) === entry) variants.delete(key);
  };
  return {
    mesh: entry.mesh,
    makeEditable: () => {
      if (released || entry.users !== 1) return false;
      forget();
      return true;
    },
    dispose: () => {
      if (released) return;
      released = true;
      if (--entry.users === 0) {
        if (cache && variants.get(key) === entry)
          cache.keep(
            entry.discard,
            entry.mesh.data.byteLength +
              entry.mesh.faceIndices.byteLength +
              entry.mesh.roofEdges.byteLength
          );
        else entry.discard();
      }
    },
  };
};

/** Intersects a world-space ray with one interleaved mesh, preserving the closest earlier hit.
 * @param mesh Rendered triangles. @param eye World ray origin. @param ray Normalized direction.
 * @param maximum Distance to the ground or a previously picked face. @param scale Height scale of the last submitted frame.
 * @param featureScales Per-feature multipliers used for the same frame.
 * @returns The closest visible identity and distance. */
export const hitExtrusion = (
  mesh: ReturnType<typeof buildExtrusionMesh>,
  eye: number[],
  ray: number[],
  maximum: number,
  scale: number,
  featureScales: ReadonlyMap<VectorId, number>
) => {
  const { data, faceIndices } = mesh;
  const commonDelta = scale - 1;
  const individual = featureScales.size > 0;
  let result: { id: VectorId; distance: number } | undefined;
  for (let face = 0; face < faceIndices.length; face++) {
    const start = face * 24;
    const delta = individual
      ? scale * (featureScales.get(mesh.featureId(faceIndices[face])) ?? 1) - 1
      : commonDelta;
    const p = (v: number, axis: number) => {
      const i = start + 8 * v;
      const high = data[i + axis];
      return high + data[i + axis + 3] + high * (data[i + 7] * delta);
    };
    const ax = p(0, 0),
      ay = p(0, 1),
      az = p(0, 2);
    const ux = p(1, 0) - ax,
      uy = p(1, 1) - ay,
      uz = p(1, 2) - az;
    const vx = p(2, 0) - ax,
      vy = p(2, 1) - ay,
      vz = p(2, 2) - az;
    const hx = ray[1] * vz - ray[2] * vy,
      hy = ray[2] * vx - ray[0] * vz,
      hz = ray[0] * vy - ray[1] * vx;
    const determinant = ux * hx + uy * hy + uz * hz;
    if (Math.abs(determinant) < 1e-12) continue;
    const sx = eye[0] - ax,
      sy = eye[1] - ay,
      sz = eye[2] - az;
    const u = (sx * hx + sy * hy + sz * hz) / determinant;
    if (u < 0 || u > 1) continue;
    const qx = sy * uz - sz * uy,
      qy = sz * ux - sx * uz,
      qz = sx * uy - sy * ux;
    const v = (ray[0] * qx + ray[1] * qy + ray[2] * qz) / determinant;
    if (v < 0 || v + u > 1) continue;
    const distance = (vx * qx + vy * qy + vz * qz) / determinant;
    if (distance > 0 && distance <= maximum) {
      maximum = distance;
      result = { id: mesh.featureId(faceIndices[face]), distance };
    }
  }
  return result;
};
