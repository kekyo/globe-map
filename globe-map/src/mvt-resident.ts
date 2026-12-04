// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';
import type { MvtColumns } from './mvt-pool.ts';
import type { MvtMetadata } from './mvt-metadata.ts';
import type { MvtFeatureDetail } from './mvt-types.ts';
import type { SourceState } from './types.ts';
import type { VectorId } from './vector-types.ts';

/** Index and on-demand geometry for one uncompressed, addressed tile. */
export interface MvtTileReader {
  /** Borrowed original bytes used as the cache identity. */
  readonly wire: Uint8Array;
  /** Address in the source pyramid. */
  readonly address: MvtAddress;
  /** Layer blocks for reopening attributes without retaining the entire response. */
  readonly blocks: ReadonlyMap<string, Uint8Array>;
  /** Actual physical layer names in the response. */
  readonly names: Iterable<string>;
  /** Decodes just the requested layer. */
  readonly decode: (
    name: string,
    prepared?: MvtTileData | MvtColumns
  ) => MvtTileData;
  /** Releases the layers this reader has decoded. */
  readonly dispose: () => void;
}

/** Retains compact wire data alongside resident map imagery. */
export interface MvtResidentTile {
  /** Canonical XYZ identity. */
  readonly key: string;
  /** Feature counts in the layers admitted by the display. */
  readonly counts: ReadonlyMap<string, number>;
  /** Reopens original geometry and attributes for inspection. */
  readonly decode: MvtTileReader['decode'];
}

/** One automatic display's contribution to shared source demand and inspection. */
export interface MvtBasemapDemand {
  readonly visible: () => boolean;
  readonly configure: (metadata: MvtMetadata) => void;
  readonly state: () => SourceState;
  readonly retry: () => void;
  readonly resident: () => readonly MvtResidentTile[];
}

/** Copies one feature out of a decoded tile, preserving tile coordinates and the producer's ID.
 * @param tile Decoded physical layer. @param id Tile-qualified feature ID. @returns Detached public geometry or undefined. */
export const mvtFeature = (
  tile: MvtTileData,
  id: VectorId
): MvtFeatureDetail | undefined => {
  const { features, coordinates, paths, space } = tile.part.data;
  const index = features.findIndex((f) => f.id === id);
  if (index < 0) return;
  const f = features[index],
    originalId = tile.originalIds.get(id);
  const detail: MvtFeatureDetail['paths'][number][] = [];
  for (const [part, p] of paths.entries()) {
    if (p.feature !== index) continue;
    const points: number[][] = [];
    for (let j = p.start * 3; j < (p.start + p.count) * 3; j += 3)
      points.push([coordinates[j], coordinates[j + 1]]);
    detail.push({
      part,
      kind: p.kind,
      ...(p.component && { component: [...p.component] }),
      coordinates: points,
    });
  }
  return {
    id,
    properties: { ...f.properties },
    ...(f.pointIds && { pointIds: [...f.pointIds] }),
    paths: detail,
    space: { ...space! },
    ...(originalId !== undefined && { originalId }),
  };
};
