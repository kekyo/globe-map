// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { MvtBuildingReservation } from './mvt-buildings.ts';
import type {
  decodeMvtLayer,
  indexMvtPointFeatures,
  MvtTileData,
} from './mvt-decoding.ts';
import { encodeAttributes, decodeAttributes } from './vector-attributes.ts';
import { shareVectorPart } from './vector-collection.ts';
import type { VectorId, VectorData } from './vector-types.ts';
import type { MvtColumns } from './mvt-pool.ts';

interface TileMetadata {
  readonly features: VectorData['features'];
  readonly paths: VectorData['paths'];
  readonly points: MvtTileData['points'];
  readonly originalIds: readonly (readonly [VectorId, number | bigint])[];
}

const metadataOf = (tile: MvtTileData): TileMetadata => ({
  features: tile.part.data.features,
  paths: tile.part.data.paths,
  points: tile.points,
  originalIds: [...tile.originalIds],
});

/** Owns the decoded tile's geographic columns and feature metadata in the dataset heap.
 * @param core Dataset heap. @param input Newly decoded or derived geometry.
 * @param physical Original physical layer and its decoder, when available.
 * @param reservation Optional reservation shared by the resident input, spatial index and extrusion buffers.
 * @returns A resident layer and the final release of its storage. */
export const storeMvtTileGeometry = (
  core: CoordinateCore,
  input: MvtTileData | MvtColumns,
  physical?: {
    block: Uint8Array;
    decode: typeof decodeMvtLayer;
    indexPoints: typeof indexMvtPointFeatures;
  },
  reservation: MvtBuildingReservation | undefined = undefined
) => {
  const { coordinates, space, clipToTile, edgeFlags } = input.part.data;
  const group = input.part.group;
  const initial = 'points' in input ? metadataOf(input) : undefined;
  if (!physical && !initial) throw new Error('Missing physical MVT layer.');
  const metadata = physical?.block ?? encodeAttributes(initial!);
  const decode = physical?.decode,
    indexPoints = physical?.indexPoints;
  let pointLookup: ReturnType<typeof indexMvtPointFeatures> | undefined;
  const length = coordinates.length,
    pointLength = input.tilePoints.length;
  const edgeLength = edgeFlags?.length ?? 0,
    metaLength = metadata.length;
  const pointOffset = length * 8,
    edgeOffset = pointOffset + pointLength * 8,
    metaOffset = edgeOffset + edgeLength;
  const inputBytes = metaOffset + metaLength;
  reservation?.require(inputBytes);
  let pointer = core.allocate(inputBytes);
  const bytes = (offset: number, count: number) =>
    new Uint8Array(core.memory.buffer, pointer + offset, count);
  core.doubles(pointer, length).set(coordinates);
  core.doubles(pointer + pointOffset, pointLength).set(input.tilePoints);
  if (edgeFlags) bytes(edgeOffset, edgeLength).set(edgeFlags);
  bytes(metaOffset, metaLength).set(metadata);
  // The original wire block or the serialized building block backs evicted
  // metadata. Reuse fresh descriptors for painting and spatial indexing.
  let cached =
      initial && (physical || reservation) ? new WeakRef(initial) : undefined,
    originals: WeakRef<Map<VectorId, number | bigint>> | undefined;
  const active = () => {
    if (!pointer) throw new Error('MVT geometry has been disposed.');
  };
  const attributes = () => {
    active();
    let value = cached?.deref();
    if (!value) {
      const saved = bytes(metaOffset, metaLength);
      value =
        decode && space
          ? metadataOf(
              decode(saved, space, group, {
                coordinates: core.doubles(pointer, length),
                tilePoints: core.doubles(pointer + pointOffset, pointLength),
              })
            )
          : decodeAttributes<TileMetadata>(saved);
      cached = new WeakRef(value);
    }
    return value;
  };
  const data: MvtTileData = {
    featureCount: input.featureCount,
    part: {
      group,
      data: {
        space,
        clipToTile,
        get edgeFlags() {
          active();
          return edgeLength ? bytes(edgeOffset, edgeLength) : undefined;
        },
        get coordinates() {
          active();
          return core.doubles(pointer, length);
        },
        get paths() {
          return attributes().paths;
        },
        get features() {
          return attributes().features;
        },
      },
    },
    ...(indexPoints && space && pointLength
      ? {
          pointFeature: (index: number) => {
            active();
            const warm = cached?.deref();
            if (warm) return warm.features[index];
            const block = bytes(metaOffset, metaLength);
            pointLookup ??= indexPoints(block, space);
            return pointLookup(block, index);
          },
        }
      : {}),
    get tilePoints() {
      active();
      return core.doubles(pointer + pointOffset, pointLength);
    },
    get points() {
      return attributes().points;
    },
    get originalIds() {
      active();
      let ids = originals?.deref();
      if (!ids) {
        ids = new Map(attributes().originalIds);
        originals = new WeakRef(ids);
      }
      return ids;
    },
  };
  shareVectorPart(core, data.part, reservation && { reservation, inputBytes });
  return {
    data,
    dispose: () => {
      if (pointer) core.api.free(pointer);
      pointer = 0;
      cached = originals = undefined;
      pointLookup = undefined;
    },
  };
};
