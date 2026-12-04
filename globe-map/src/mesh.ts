// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import { RASTER_PLANES } from './layout';

/** Integer XYZ tile address. */
export interface TileId {
  /** Zoom level. */
  readonly z: number;
  /** Horizontal address. */
  readonly x: number;
  /** Vertical address. */
  readonly y: number;
}
/** @param tile Integer XYZ address. @returns Stable cache key. */
export const tileKey = (tile: TileId): string =>
  `${tile.z}/${tile.x}/${tile.y}`;

const ownTileMesh = (core: CoordinateCore, pointer: number) => {
  const header = core.integers(pointer + 24, 4);
  const count = header[0],
    indexCount = header[1],
    vertexPointer = header[2],
    indexPointer = header[3];
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Mesh has been disposed.');
  };
  const mesh = {
    get vertices() {
      active();
      return core.floats(vertexPointer, count * RASTER_PLANES);
    },
    get indices() {
      active();
      return core.integers(indexPointer, indexCount);
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      core.api.gm_mesh_destroy(pointer);
    },
  };
  return mesh;
};

/** Retains a completed native mesh for the lifetime of a JavaScript resource wrapper.
 * @param core Owning heap. @param pointer Borrowed live mesh pointer.
 * @returns Independently disposable reference with fresh vertex/index views.
 * @remarks The geometry owner can replace its cache while this reference is alive.
 * The borrowed views do not permit mutation while a surface or geometry owner
 * shares the mesh. Origins, counts, vertex positions and connectivity must stay
 * immutable for those owners; create a separate mesh for changed geometry. */
export const retainTileMesh = (core: CoordinateCore, pointer: number) => {
  if (!core.api.gm_mesh_retain(pointer))
    throw new Error('Unable to retain native geometry mesh.');
  try {
    return ownTileMesh(core, pointer);
  } catch (error) {
    core.api.gm_mesh_destroy(pointer);
    throw error;
  }
};

/** Owned raster mesh with SoA attributes borrowed from Wasm memory. */
export type TileMesh = ReturnType<typeof retainTileMesh>;
