// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { mvtBuildingHit } from './mvt-buildings.ts';
import type { MvtPaintedFeature } from './mvt-cartography.ts';
import type { MvtResidentTile } from './mvt-resident.ts';
import type { VectorGeometryPart } from './vector-types.ts';

/** Records only exterior rings that survived styling, filtering and display tile clipping.
 * @param painted Tile features in draw order.
 * @returns Source path indices grouped by building layer. */
export const paintedMvtFootprints = (painted: readonly MvtPaintedFeature[]) => {
  const indices = new Map<string, number[]>();
  for (const item of painted) {
    if (item.kind !== 'fill' || !('footprintId' in item.source)) continue;
    const name = item.source.sourceLayer;
    let list = indices.get(name);
    if (!list) indices.set(name, (list = []));
    list.push(item.pathIndex);
  }
  const result = new Map<string, Uint32Array>();
  for (const [name, list] of indices) result.set(name, Uint32Array.from(list));
  return result;
};

/** Copies one painted exterior and its holes into a draped fill, even across overzoomed children.
 * @param tiles Currently displayed imagery with source path indices.
 * @param id Tile-local footprint identity, including its layer, feature and exterior start.
 * @returns A detached part or undefined while the footprint is absent. */
export const selectedMvtFootprint = (
  tiles: readonly (MvtResidentTile & {
    footprints: ReadonlyMap<string, Uint32Array>;
  })[],
  id: string
): VectorGeometryPart | undefined => {
  const start = Number(id.slice(id.lastIndexOf('/') + 1));
  for (const tile of tiles) {
    for (const [group, indices] of tile.footprints) {
      // Avoid reopening attributes of unrelated source tiles. Only the full
      // identity check below can authorize a ring, including multipart features.
      if (!id.startsWith(`${group}/${tile.key}/`)) continue;
      const { data } = tile.decode(group).part;
      const paths = data.paths;
      const index = indices.find((i) => paths[i].start === start);
      if (index === undefined) continue;
      const outer = paths[index];
      const feature = data.features[outer.feature];
      if (mvtBuildingHit(group, feature.id, outer).footprintId !== id) continue;
      let end = index + 1;
      while (paths[end]?.kind === 'hole') end++;
      const last = paths[end - 1];
      return {
        group,
        data: {
          features: [{ id, properties: {} }],
          paths: paths.slice(index, end).map((path) => ({
            kind: path.kind,
            feature: 0,
            start: path.start - start,
            count: path.count,
          })),
          coordinates: data.coordinates.slice(
            start * 3,
            (last.start + last.count) * 3
          ),
          space: data.space,
          clipToTile: true,
        },
      };
    }
  }
};
