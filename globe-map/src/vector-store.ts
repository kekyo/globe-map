// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { geometryLimit, type CoordinateCore } from './core.ts';
import { maximumVectorFeatures } from './vector-features.ts';
import type {
  VectorData,
  VectorFeature,
  VectorFeatureDetail,
  VectorGeometryState,
  VectorId,
  VectorPath,
  VectorTileSpace,
} from './vector-types.ts';

import { encodeAttributes, decodeAttributes } from './vector-attributes.ts';

const kinds = ['line', 'outer', 'hole'] as const;
interface FeatureIndex {
  // Byte offset in the private metadata buffer, or a resident feature index.
  readonly offset: number;
  readonly bytes: number;
  readonly paths: number[];
}
/** Private heap resources and lookup index of an unpublished or resident revision. */
export interface Revision {
  readonly pointer: number;
  readonly attributes: number;
  /** Source of immutable descriptors for an already resident building block. */
  readonly resident: VectorData | undefined;
  readonly pathOffsets: number;
  readonly features: Map<VectorId, FeatureIndex>;
  readonly state: VectorGeometryState;
  readonly space: VectorTileSpace | undefined;
  readonly bounds:
    | {
        readonly west: number;
        readonly east: number;
        readonly north: number;
        readonly south: number;
      }
    | undefined;
}

const latitudeAtTileEdge = (row: number, scale: number): number =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / scale))) * 180) / Math.PI;

/** Owns one replaceable geographic dataset. Ordinary revisions never borrow input arrays.
 * @param core Destination heap. @returns Preparation, detail lookup, packet selection and cleanup. */
export const createVectorStore = (core: CoordinateCore) => {
  const empty = Object.freeze({
    revision: 0,
    featureCount: 0,
    pathCount: 0,
    vertexCount: 0,
  });
  let current: Revision | undefined;
  let disposed = false;
  const active = () => {
    if (disposed) throw new Error('Vector source has been disposed.');
  };
  const release = (revision: Revision | undefined) => {
    if (revision) {
      core.api.gm_vector_destroy(revision.pointer);
    }
  };
  const prepare = (data: VectorData, reuseAttributes = false): Revision => {
    active();
    if (
      !(data.coordinates instanceof Float64Array) ||
      data.coordinates.length % 3 ||
      !Array.isArray(data.paths) ||
      !Array.isArray(data.features) ||
      data.features.length > maximumVectorFeatures
    )
      throw new RangeError('Invalid vector columns or feature count.');
    const vertices = data.coordinates.length / 3;
    const pointer = core.api.gm_vector_create(vertices, data.paths.length);
    if (!pointer)
      throw new RangeError(
        'Vector input exceeds the vertex or memory budget.',
        { cause: geometryLimit }
      );
    let attributes = 0;
    try {
      const space = data.space && Object.freeze({ ...data.space });
      if (
        space &&
        (space.projection !== 'web-mercator' ||
          ![space.z, space.x, space.y, space.extent].every(
            (value) =>
              Number.isInteger(value) && value >= 0 && value <= 0x7fffffff
          ) ||
          !core.api.gm_vector_project(
            pointer,
            space.z,
            space.x,
            space.y,
            space.extent
          ))
      )
        throw new RangeError('Invalid projected tile address or extent.');
      if (data.edgeFlags) {
        if (
          !(data.edgeFlags instanceof Uint8Array) ||
          data.edgeFlags.length !== vertices ||
          data.edgeFlags.some((value) => value > 7)
        )
          throw new RangeError('Invalid vector edge flags.');
        if (vertices) {
          const flags = core.api.gm_vector_edge_flags(pointer);
          if (!flags)
            throw new RangeError(
              'Vector edge flags exceed the memory budget.',
              { cause: geometryLimit }
            );
          new Uint8Array(core.memory.buffer, flags, vertices).set(
            data.edgeFlags
          );
        }
      }
      if (data.clipToTile && !space)
        throw new RangeError(
          'Tile clipping requires projected XYZ coordinates.'
        );
      const scale = space ? 2 ** space.z : 1;
      const bounds =
        space && data.clipToTile
          ? {
              west: (space.x * 360) / scale - 180,
              east: ((space.x + 1) * 360) / scale - 180,
              north: latitudeAtTileEdge(space.y, scale),
              south: latitudeAtTileEdge(space.y + 1, scale),
            }
          : undefined;
      const features = new Map<VectorId, FeatureIndex>();
      const members = new Map<number, Record<number, readonly number[]>>();
      for (const [index, path] of data.paths.entries())
        if (path.component) {
          if (
            !Array.isArray(path.component) ||
            path.component.some(
              (v: number) => !Number.isSafeInteger(v) || v < 0
            )
          )
            throw new RangeError('Invalid component address.');
          const table = members.get(path.feature) ?? {};
          table[index] = path.component;
          members.set(path.feature, table);
        }
      // Component addresses are folded into private metadata below. A resident
      // block without these addresses can look up the original descriptor by row.
      const resident = reuseAttributes && !members.size ? data : undefined;
      const encoded: Uint8Array[] = [];
      let size = 0;
      for (const { id, properties, pointIds } of data.features) {
        if (
          !(
            typeof id === 'string' ||
            typeof id === 'bigint' ||
            (typeof id === 'number' && Number.isFinite(id))
          ) ||
          features.has(id) ||
          !properties ||
          typeof properties !== 'object' ||
          Array.isArray(properties)
        )
          throw new RangeError('Invalid or duplicate vector feature.');
        if (
          pointIds &&
          (!Array.isArray(pointIds) ||
            pointIds.some(
              (id) => typeof id !== 'string' && !Number.isFinite(id)
            ))
        )
          throw new RangeError('Invalid vector point membership.');
        if (resident) {
          features.set(id, { offset: features.size, bytes: 0, paths: [] });
          continue;
        }
        const components = members.get(features.size);
        const bytes = encodeAttributes({
          id,
          properties,
          ...(pointIds && { pointIds }),
          ...(components && { components }),
        });
        features.set(id, { offset: size, bytes: bytes.length, paths: [] });
        size += bytes.length;
        if (size > 32 * 1024 * 1024)
          throw new RangeError('Vector attributes exceed the memory budget.', {
            cause: geometryLimit,
          });
        encoded.push(bytes);
      }
      attributes = size ? core.api.gm_vector_metadata(pointer, size) : 0;
      if (size && !attributes)
        throw new RangeError('Vector metadata allocation failed.', {
          cause: geometryLimit,
        });
      const metadata = new Uint8Array(core.memory.buffer, attributes, size);
      let offset = 0;
      for (const bytes of encoded) {
        metadata.set(bytes, offset);
        offset += bytes.length;
      }
      core
        .doubles(core.api.gm_vector_coordinates(pointer), vertices * 3)
        .set(data.coordinates);
      const hasOffsets = data.paths.some(
        (path) => path.distanceOffsetMeters !== undefined
      );
      const pathOffsets = hasOffsets
        ? core.api.gm_vector_path_offsets(pointer)
        : 0;
      if (hasOffsets && !pathOffsets)
        throw new RangeError('Vector path offsets exceed the memory budget.', {
          cause: geometryLimit,
        });
      const offsets = pathOffsets
        ? core.doubles(pathOffsets, data.paths.length)
        : undefined;
      const rows = core.integers(
        core.api.gm_vector_paths(pointer),
        data.paths.length * 4
      );
      for (const [index, path] of data.paths.entries()) {
        const kind = kinds.indexOf(path.kind);
        if (offsets) {
          const distance =
            path.distanceOffsetMeters === undefined
              ? 0
              : path.distanceOffsetMeters;
          if (!Number.isFinite(distance) || distance < 0)
            throw new RangeError('Invalid vector path distance offset.');
          offsets[index] = distance;
        }
        if (
          kind < 0 ||
          ![path.start, path.count, path.feature].every(
            (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
          ) ||
          path.feature >= data.features.length
        )
          throw new RangeError('Invalid vector path descriptor.');
        rows.set([path.feature, kind, path.start, path.count], index * 4);
        features.get(data.features[path.feature].id)!.paths.push(index);
      }
      const result = core.api.gm_vector_build(pointer, features.size);
      if (result === -2)
        throw new RangeError(
          'Polygons enclosing a pole or spanning 180 degrees are unsupported.'
        );
      if (result === 0)
        throw new RangeError('Invalid coordinates or path topology.');
      if (result < 0)
        throw new RangeError('Vector geometry exceeds the processing budget.', {
          cause: geometryLimit,
        });
      return {
        pointer,
        attributes,
        resident,
        pathOffsets,
        features,
        space,
        bounds,
        state: Object.freeze({
          revision: (current?.state.revision ?? 0) + 1,
          featureCount: features.size,
          pathCount: data.paths.length,
          vertexCount: vertices,
        }),
      };
    } catch (error) {
      core.api.gm_vector_destroy(pointer);
      throw error;
    }
  };
  const readMetadata = (
    id: VectorId
  ):
    | (VectorFeature & { components?: Record<number, readonly number[]> })
    | undefined => {
    active();
    const entry = current?.features.get(id);
    if (!entry || !current) return undefined;
    if (current.resident) return current.resident.features[entry.offset];
    return decodeAttributes(
      new Uint8Array(
        core.memory.buffer,
        current.attributes + entry.offset,
        entry.bytes
      )
    );
  };
  return {
    prepare,
    release,
    commit: (next: Revision) => {
      active();
      const old = current;
      current = next;
      release(old);
    },
    state: () => {
      active();
      return current?.state ?? empty;
    },
    pointer: () => current?.pointer ?? 0,
    hasFeature: (id: VectorId) => current?.features.has(id) ?? false,
    featureIds: () => current!.features.keys(),
    projected: () => !!current?.space,
    tileBounds: () => current?.bounds,
    ids: (offset: number, limit: number): readonly VectorId[] => {
      active();
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        limit > 1000
      )
        throw new RangeError('Invalid vector feature page.');
      const page: VectorId[] = [];
      let i = 0;
      if (current && limit)
        for (const id of current.features.keys()) {
          if (i++ >= offset) page.push(id);
          if (page.length === limit) break;
        }
      return page;
    },
    properties: (id: VectorId) => readMetadata(id)?.properties,
    feature: (id: VectorId): VectorFeatureDetail | undefined => {
      active();
      const entry = current?.features.get(id);
      if (!entry || !current) return undefined;
      const { components, ...metadata } = readMetadata(id)!;
      const pointer = current.pointer;
      const offsets = current.pathOffsets;
      const paths = entry.paths.map((index) => {
        const distanceOffsetMeters = offsets
          ? core.doubles(offsets + 8 * index, 1)[0]
          : 0;
        const [, role, start, count] = core.integers(
          core.api.gm_vector_paths(pointer) + 16 * index,
          4
        );
        const values = core.doubles(
          core.api.gm_vector_coordinates(pointer) + 24 * start,
          count * 3
        );
        const coordinates = [];
        for (let i = 0; i < values.length; i += 3)
          coordinates.push(
            Number.isNaN(values[i + 2])
              ? [values[i], values[i + 1]]
              : [values[i], values[i + 1], values[i + 2]]
          );
        return {
          kind: kinds[role] as VectorPath['kind'],
          part: index,
          ...(distanceOffsetMeters && { distanceOffsetMeters }),
          ...(components?.[index] && { component: components[index] }),
          coordinates,
        };
      });
      return {
        ...metadata,
        paths,
        ...(current.space && { space: current.space }),
      };
    },
    dispose: () => {
      disposed = true;
      release(current);
      current = undefined;
    },
  };
};
