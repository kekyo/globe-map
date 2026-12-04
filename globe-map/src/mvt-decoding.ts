// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { BinaryReader } from '@bufbuild/protobuf/wire';
import type {
  VectorFeature,
  VectorGeometryPart,
  VectorId,
  VectorPath,
  VectorTileSpace,
} from './vector-types.ts';
import type { PointSnapshotInput } from './types.ts';

/** Address of a Web Mercator tile. */
export type MvtAddress = Pick<VectorTileSpace, 'z' | 'x' | 'y'>;

/** One tile's geometry, companion icon points and original optional wire IDs. */
export interface MvtTileData {
  /** Number of source features, available without reopening their attributes. */
  readonly featureCount: number;
  /** Stable membership used across renders. */
  readonly part: VectorGeometryPart;
  /** Only point members owned by this tile's half-open interior. */
  readonly points: readonly PointSnapshotInput[];
  /** Packed feature index, tile x and tile y for every point, including the producer's tile buffer. */
  readonly tilePoints: Float64Array;
  /** Reads one point's identity and paint attributes without opening the other features.
   * @param index Compact feature index from tilePoints. @returns Paint inputs for that feature. */
  readonly pointFeature?: (
    index: number
  ) => Pick<VectorFeature, 'id' | 'properties'>;
  /** Original IDs keyed by tile-local render identity, including repeated wire IDs. */
  readonly originalIds: ReadonlyMap<VectorId, number | bigint>;
}

// MVT 2.1 vector_tile.proto. Yield the complete protobuf tag so a field with
// another wire type cannot consume bytes belonging to its neighbour.
const tags = function* (reader: BinaryReader) {
  while (reader.pos < reader.len) {
    const [number, wire] = reader.tag();
    const start = reader.pos;
    yield number * 8 + wire;
    if (start === reader.pos) reader.skip(wire, number);
  }
};
const integer = (value: bigint | string): number | bigint => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : BigInt(value);
};
const attribute = (bytes: Uint8Array) => {
  const reader = new BinaryReader(bytes);
  for (const tag of tags(reader)) {
    switch (tag) {
      case 10:
        return reader.string();
      case 21:
        return reader.float();
      case 25:
        return reader.double();
      case 32:
        return integer(reader.int64());
      case 40:
        return integer(reader.uint64());
      case 48:
        return integer(reader.sint64());
      case 56:
        return reader.bool();
    }
  }
  throw new RangeError('Missing MVT attribute value.');
};
// Keep byte ranges in the layer reader instead of creating a new byte view
// and reader for every feature, attribute list and geometry command stream.
const readRange = (reader: BinaryReader, ranges: number[]) => {
  const length = reader.uint32();
  const end = reader.pos + length;
  if (end > reader.len) throw new RangeError('Truncated MVT feature.');
  ranges.push(reader.pos, end);
  reader.pos = end;
};
// Both packed and unpacked repeated uint32 fields are valid protobuf. A command
// and its parameters can cross packed field boundaries. A negative start
// denotes one unpacked word. Consume one stream fully before reusing the reader.
const wordStream = (reader: BinaryReader, parts: readonly number[]) => {
  let index = 0,
    end = 0;
  return (): number => {
    while (reader.pos >= end) {
      if (index === parts.length) return -1;
      const start = parts[index++];
      if (start < 0) return parts[index++];
      reader.pos = start;
      end = parts[index++];
    }
    const value = reader.uint32();
    // A single varint must fit entirely inside its own packed field.
    if (reader.pos > end) throw new RangeError('Truncated MVT feature.');
    return value;
  };
};
const nextWord = (stream: () => number): number => {
  const value = stream();
  if (value < 0) throw new RangeError('Truncated MVT feature.');
  return value;
};
const readProperties = (
  fields: () => number,
  keys: readonly string[],
  valueCount: number,
  valueAt: (index: number) => ReturnType<typeof attribute>
): Record<string, unknown> => {
  const properties: Record<string, unknown> = Object.create(null);
  for (let key = fields(); key >= 0; key = fields()) {
    const value = nextWord(fields);
    if (key >= keys.length || value >= valueCount)
      throw new RangeError('Invalid MVT attribute index.');
    properties[keys[key]] = valueAt(value);
  }
  return properties;
};

/** Indexes feature records and value offsets in an already validated physical layer.
 * @param block Previously decoded layer in the dataset heap. @param tile Physical tile address.
 * @returns A reader for one feature's paint properties. Supply the current block after Wasm heap growth.
 * @remarks Only offsets and key names survive the call. Geometry and point membership stay in their resident columns. */
export const indexMvtPointFeatures = (block: Uint8Array, tile: MvtAddress) => {
  const keys: string[] = [],
    recordOffsets: number[] = [],
    valueOffsets: number[] = [];
  const reader = new BinaryReader(block);
  let ordinal = 0;
  for (const tag of tags(reader)) {
    if (tag === 18) {
      const record = reader.bytes(),
        header = new BinaryReader(record);
      let type = 0;
      for (const field of tags(header))
        if (field === 24) type = header.uint32();
      // The full decoder skips unknown geometry types but keeps wire ordinals in IDs.
      if (type >= 1 && type <= 3) {
        const start = record.byteOffset - block.byteOffset;
        recordOffsets.push(start, start + record.length, ordinal);
      }
      ordinal++;
    } else if (tag === 26) keys.push(reader.string());
    else if (tag === 34) {
      const value = reader.bytes(),
        start = value.byteOffset - block.byteOffset;
      valueOffsets.push(start, start + value.length);
    }
  }
  const records = Uint32Array.from(recordOffsets),
    values = Uint32Array.from(valueOffsets);
  const prefix = [tile.z, tile.x, tile.y].join('/') + '/';
  return (saved: Uint8Array, index: number) => {
    const offset = index * 3;
    const feature = new BinaryReader(
      saved.subarray(records[offset], records[offset + 1])
    );
    const parts: number[] = [];
    for (const field of tags(feature)) {
      if (field === 18) readRange(feature, parts);
      else if (field === 16) parts.push(-1, feature.uint32());
    }
    const properties = readProperties(
      wordStream(feature, parts),
      keys,
      values.length / 2,
      (i) => attribute(saved.subarray(values[i * 2], values[i * 2 + 1]))
    );
    return { id: prefix + records[offset + 2], properties };
  };
};
const delta = (word: number) => (word >>> 1) ^ -(word & 1);

// Every emitted vertex costs at least two wire bytes, including the closing
// vertex supplied by a polygon's commands. Bound growth even for truncated input.
const createVertexColumn = (wireBytes: number) => {
  const max = Math.min(250_000, Math.floor(wireBytes / 2)) * 3;
  let values = new Float64Array(0);
  return {
    reserve: (vertices: number) => {
      const needed = vertices * 3;
      if (needed > max) throw new RangeError('Truncated MVT feature.');
      if (needed > values.length) {
        const capacity = Math.min(max, Math.max(needed, 96, values.length * 2));
        const next = new Float64Array(capacity);
        next.set(values);
        values = next;
      }
      return values;
    },
    finish: (vertices: number) =>
      vertices * 3 === values.length ? values : values.slice(0, vertices * 3),
  };
};

const writeVertex = (
  values: Float64Array,
  offset: number,
  x: number,
  y: number
) => {
  values[offset] = x;
  values[offset + 1] = y;
  values[offset + 2] = NaN;
};

const appendGeometry = (
  stream: () => number,
  polygon: boolean,
  feature: number,
  paths: VectorPath[],
  column: ReturnType<typeof createVertexColumn> | undefined,
  start: number
) => {
  let x = 0,
    y = 0,
    component = -1;
  for (let move = stream(); move >= 0; move = stream()) {
    if (move !== 9) throw new RangeError('Expected a single MVT MoveTo.');
    x += delta(nextWord(stream));
    y += delta(nextWord(stream));
    const x0 = x,
      y0 = y;
    const line = nextWord(stream),
      count = line >>> 3;
    const positions = count + (polygon ? 2 : 1);
    if (
      (line & 7) !== 2 ||
      count < (polygon ? 2 : 1) ||
      start + positions > 250_000
    )
      throw new RangeError('Invalid MVT LineTo count.');
    const coordinates = column?.reserve(start + positions);
    let offset = start * 3;
    if (coordinates) writeVertex(coordinates, offset, x, y);
    let area = 0;
    for (let i = 0; i < count; i++) {
      const dx = delta(nextWord(stream)),
        dy = delta(nextWord(stream));
      area += (x - x0) * dy - (y - y0) * dx;
      x += dx;
      y += dy;
      offset += 3;
      if (coordinates) writeVertex(coordinates, offset, x, y);
    }
    let kind: VectorPath['kind'] = 'line';
    if (polygon) {
      if (nextWord(stream) !== 15 || !area)
        throw new RangeError('Invalid MVT polygon ring.');
      if (coordinates) writeVertex(coordinates, offset + 3, x0, y0);
      // Tile y increases downward, so a clockwise exterior has positive area.
      kind = area > 0 ? 'outer' : 'hole';
    }
    if (kind !== 'hole') component++;
    if (component < 0)
      throw new RangeError('MVT interior ring precedes its exterior.');
    paths.push({
      feature,
      kind,
      component: [component],
      start,
      count: positions,
    });
    start += positions;
  }
  if (component < 0) throw new RangeError('Missing MVT geometry.');
  return start;
};

/** Indexes named physical layers without decoding unused layers.
 * @param bytes Uncompressed MVT response. @returns Views borrowing the response bytes. */
export const indexMvtTile = (
  bytes: Uint8Array
): ReadonlyMap<string, Uint8Array> => {
  const tile = new BinaryReader(bytes);
  const layers = new Map<string, Uint8Array>();
  for (const tag of tags(tile)) {
    if (tag !== 26) continue;
    const block = tile.bytes(),
      header = new BinaryReader(block);
    for (const field of tags(header)) {
      if (field !== 10) continue;
      const name = header.string();
      if (layers.has(name)) throw new RangeError('Duplicate MVT layer.');
      layers.set(name, block);
      break;
    }
  }
  return layers;
};

/** Decodes one physical layer and retains feature order and projected coordinates.
 * @param block Indexed layer, or undefined when the tile lacks it. @param tile XYZ address.
 * @param name Physical layer name.
 * @param resident Borrowed vertex and point columns previously decoded from this exact immutable block.
 * @returns Geometry and point membership ready for atomic publication. */
export const decodeMvtLayer = (
  block: Uint8Array | undefined,
  tile: MvtAddress,
  name: string,
  resident?: { coordinates: Float64Array; tilePoints: Float64Array }
): MvtTileData => {
  const keys: string[] = [],
    values: ReturnType<typeof attribute>[] = [],
    records: number[] = [];
  const reader = new BinaryReader(block ?? new Uint8Array(0));
  let extent = 4096;
  if (block) {
    let version = 1;
    for (const tag of tags(reader)) {
      if (tag === 18) readRange(reader, records);
      else if (tag === 26) keys.push(reader.string());
      else if (tag === 34) values.push(attribute(reader.bytes()));
      else if (tag === 40) extent = reader.uint32();
      else if (tag === 120) version = reader.uint32();
    }
    if (version !== 2 || !extent || extent > 0x7fffffff)
      throw new RangeError(
        'Expected a version 2 MVT layer with a positive extent.'
      );
  }
  const space: VectorTileSpace = {
    projection: 'web-mercator',
    ...tile,
    extent,
  };
  const features: VectorFeature[] = [],
    paths: VectorPath[] = [];
  const coordinates = resident
    ? undefined
    : createVertexColumn(block?.length ?? 0);
  const tilePoints: number[] = [];
  const points: PointSnapshotInput[] = [],
    originalIds = new Map<VectorId, number | bigint>();
  const prefix = [tile.z, tile.x, tile.y].join('/') + '/';
  const scale = 2 ** tile.z;
  const nonfinite = (value: unknown) =>
    typeof value === 'number' && !Number.isFinite(value);
  const checkNumbers = values.some(nonfinite);
  const valueAt = (index: number) => values[index];
  let pointMembers = 0,
    vertexCount = 0,
    pointOffset = 0;
  const tagParts: number[] = [],
    geometry: number[] = [];
  for (let offset = 0; offset < records.length; offset += 2) {
    reader.pos = records[offset];
    const end = records[offset + 1];
    let originalId: number | bigint | undefined,
      type = 0;
    tagParts.length = geometry.length = 0;
    while (reader.pos < end) {
      const [field, wire] = reader.tag();
      const tag = field * 8 + wire;
      if (tag === 8) originalId = integer(reader.uint64());
      else if (tag === 24) type = reader.uint32();
      else if (tag === 18) readRange(reader, tagParts);
      else if (tag === 34) readRange(reader, geometry);
      else if (tag === 16) tagParts.push(-1, reader.uint32());
      else if (tag === 32) geometry.push(-1, reader.uint32());
      else reader.skip(wire, field);
    }
    if (reader.pos !== end) throw new RangeError('Truncated MVT feature.');
    if (type < 1 || type > 3) continue;
    const id = prefix + offset / 2;
    if (originalId !== undefined) originalIds.set(id, originalId);
    const properties = readProperties(
      wordStream(reader, tagParts),
      keys,
      values.length,
      valueAt
    );
    if (checkNumbers && Object.values(properties).some(nonfinite))
      throw new RangeError('Invalid vector attribute.');
    if (type === 1) {
      const pointIds: string[] = [];
      let member = 0;
      const placePoint = (x: number, y: number, memberIndex: number) => {
        // Buffered members belong to their neighbour, including the east and south edges.
        if (x < 0 || x >= extent || y < 0 || y >= extent) return;
        const pointId = id + '/' + memberIndex;
        pointIds.push(pointId);
        points.push({
          id: pointId,
          lng: ((tile.x + x / extent) / scale) * 360 - 180,
          lat:
            (Math.atan(
              Math.sinh(Math.PI * (1 - (2 * (tile.y + y / extent)) / scale))
            ) *
              180) /
            Math.PI,
          z: 0,
          placement: { mode: 'clamp-to-terrain' },
        });
      };
      if (resident) {
        const members = resident.tilePoints;
        while (
          pointOffset < members.length &&
          members[pointOffset] === features.length
        ) {
          placePoint(
            members[pointOffset + 1],
            members[pointOffset + 2],
            member++
          );
          pointOffset += 3;
        }
      } else {
        const stream = wordStream(reader, geometry);
        let x = 0,
          y = 0;
        for (let command = stream(); command >= 0; command = stream()) {
          const count = command >>> 3;
          pointMembers += count;
          if ((command & 7) !== 1 || !count || pointMembers > 250_000)
            throw new RangeError('Invalid MVT point command.');
          for (let i = 0; i < count; i++) {
            x += delta(nextWord(stream));
            y += delta(nextWord(stream));
            tilePoints.push(features.length, x, y);
            placePoint(x, y, member++);
          }
        }
      }
      if (!member) throw new RangeError('Missing MVT point.');
      features.push({ id, properties, pointIds });
    } else {
      vertexCount = appendGeometry(
        wordStream(reader, geometry),
        type === 3,
        features.length,
        paths,
        coordinates,
        vertexCount
      );
      features.push({ id, properties });
    }
  }
  return {
    part: {
      group: name,
      data: {
        features,
        paths,
        coordinates: resident?.coordinates ?? coordinates!.finish(vertexCount),
        space,
        clipToTile: true,
      },
    },
    points,
    featureCount: features.length,
    originalIds,
    tilePoints: resident?.tilePoints ?? Float64Array.from(tilePoints),
  };
};
