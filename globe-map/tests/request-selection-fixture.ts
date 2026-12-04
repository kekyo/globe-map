// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createRequestSelection as createOwner } from '../src/request-selection.ts';
import type { CoordinateCore } from '../src/core.ts';
import type { TileId } from '../src/mesh.ts';

/** Reads native demand only for selection/parity tests.
 * @param core Test heap. @returns The real owner with explicit test-only readouts. */
export const createRequestSelection = (core: CoordinateCore) => {
  const owner = createOwner(core);
  const active = (): number => owner.pointer;
  const info = (id: number): Float64Array => {
    const address = core.api.gm_requests_slot_info(active(), id);
    if (!address) throw new Error('Unknown request display.');
    return core.doubles(address, 4);
  };
  return {
    ...owner,
    /** @param id Registered display. @returns Tile metadata for the selection test. */
    selection: (id: number) => {
      const metadata = info(id),
        count = metadata[0],
        gridZoom = metadata[1],
        geometryLimited = !!metadata[2];
      const data = core.integers(
        core.api.gm_requests_tiles(active(), id),
        count * 12
      );
      const tiles: TileId[] = [];
      for (let i = 0; i < count; i++)
        tiles.push({
          z: data[i * 12],
          x: data[i * 12 + 1],
          y: data[i * 12 + 2],
        });
      core.meter?.work('rasterRequestOutputBytes', count * 12 + 24);
      return { tiles, gridZoom, geometryLimited };
    },
    /** @returns Shared tile addresses for parity tests. */
    union: (): readonly TileId[] => {
      const count = core.doubles(core.api.gm_requests_info(active()), 8)[1];
      const data = core.integers(
        core.api.gm_requests_union(active()),
        count * 3
      );
      const tiles: TileId[] = [];
      for (let i = 0; i < count; i++)
        tiles.push({ z: data[i * 3], x: data[i * 3 + 1], y: data[i * 3 + 2] });
      core.meter?.work('rasterRequestOutputBytes', count * 12 + 8);
      return tiles;
    },
  };
};
