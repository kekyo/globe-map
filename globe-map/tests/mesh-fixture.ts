// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from '../src/camera.ts';
import type { CoordinateCore } from '../src/core.ts';
import { TILING_WEB_MERCATOR, TILING_EQUIRECTANGULAR } from '../src/layout.ts';
import type { TilingScheme } from '../src/types.ts';
import { retainTileMesh, tileKey } from '../src/mesh.ts';
import type { TileId, TileMesh } from '../src/mesh.ts';
export { tileKey } from '../src/mesh.ts';
export type { TileId } from '../src/mesh.ts';

// Native ownership stays private; image UV allocations can outlive their source mesh.
const meshOwners = new WeakMap<
  object,
  { core: CoordinateCore; pointer: number; count: number }
>();

/** @param u Global horizontal fraction. @param v Global vertical fraction.
 * @param scheme Projection and root layout.
 * @param core Coordinate heap. @returns Geographic degrees. */
export const tileLocation = (
  u: number,
  v: number,
  scheme: TilingScheme,
  core: CoordinateCore
) => {
  const pointer = core.allocate(16);
  try {
    core.api.gm_tile_location(
      scheme === 'equirectangular'
        ? TILING_EQUIRECTANGULAR
        : TILING_WEB_MERCATOR,
      u,
      v,
      pointer
    );
    const result = core.doubles(pointer, 2);
    return { lng: result[0], lat: result[1] };
  } finally {
    core.api.free(pointer);
  }
};

// Low-level fixtures exercise native mesh inputs independently of scene selection.
/** Borrowed edge connectivity. The containing edge set owns its lifetime. */
export interface MeshEdges {
  /** Owning heap. */
  readonly core: CoordinateCore;
  /** C edge-set pointer. */
  readonly pointer: number;
  /** Tile position in the edge set. */
  readonly index: number;
  /** Exact integer connectivity key, independent of heap addresses. */
  readonly signature: string;
}

/** @param tiles Selected addresses. @param gridZoom Shared dyadic grid or one level per address.
 * @param scheme Projection and root layout. @param core Coordinate heap. @returns Owned edge set; dispose after mesh creation. */
export const buildMeshEdges = (
  tiles: readonly TileId[],
  gridZoom: number | readonly number[],
  scheme: TilingScheme,
  core: CoordinateCore
) => {
  const levels =
    typeof gridZoom === 'number' ? tiles.map(() => gridZoom) : gridZoom;
  if (
    levels.length !== tiles.length ||
    levels.some((value) => !Number.isInteger(value) || value < 0 || value > 27)
  )
    throw new RangeError('Expected one bounded dyadic level per tile.');
  const input = core.allocate(Math.max(16, tiles.length * 16));
  let pointer: number;
  try {
    const addresses = core.integers(input, tiles.length * 3);
    for (let i = 0; i < tiles.length; i++) {
      addresses[i * 3] = tiles[i].z;
      addresses[i * 3 + 1] = tiles[i].x;
      addresses[i * 3 + 2] = tiles[i].y;
    }
    const grids = input + tiles.length * 12;
    core.integers(grids, levels.length).set(levels);
    core.meter?.work('edgeInputBytes', tiles.length * 16);
    pointer = core.api.gm_edges_create_levels(
      scheme === 'equirectangular'
        ? TILING_EQUIRECTANGULAR
        : TILING_WEB_MERCATOR,
      input,
      tiles.length,
      grids
    );
    if (!pointer) throw new Error('Edge allocation failed.');
  } finally {
    core.api.free(input);
  }
  const descriptor = core.integers(pointer, 3);
  const offsets = core.integers(descriptor[1], tiles.length * 4 + 1);
  const cuts = core.integers(descriptor[2], offsets[tiles.length * 4]);
  core.meter?.work('edgeOutputScalars', tiles.length * 4 + 1 + cuts.length);
  const map = new Map<string, MeshEdges>();
  // Only integer topology becomes a cache key. Geographic coordinates and
  // vertex attributes remain in the coordinate heap throughout generation.
  for (let i = 0; i < tiles.length; i++) {
    const start = i * 4;
    const counts = [0, 1, 2, 3].map(
      (side) => offsets[start + side + 1] - offsets[start + side]
    );
    const signature = `${counts.join(',')}:${cuts.subarray(offsets[start], offsets[start + 4]).join(',')}`;
    map.set(tileKey(tiles[i]), { core, pointer, index: i, signature });
  }
  let disposed = false;
  return {
    get: (key: string): MeshEdges | undefined => {
      if (disposed) throw new Error('Edge set has been disposed.');
      return map.get(key);
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      map.clear();
      core.api.gm_edges_destroy(pointer);
    },
  };
};

/** @param tile Integer XYZ address. @param gridZoom Shared dyadic grid.
 * @param edgeCuts Borrowed connectivity or undefined. @param scheme Projection and root layout. @param core Coordinate heap.
 * @param heightMeters Constant height above the drawing sphere, defaulting to zero.
 * @param terrain Borrowed native terrain owner, replacing constant height when nonzero.
 * @returns Owned mesh with fresh views; dispose after its last GPU use. */
export const createTileMesh = (
  tile: TileId,
  gridZoom: number,
  edgeCuts: MeshEdges | undefined,
  scheme: TilingScheme,
  core: CoordinateCore,
  heightMeters = 0,
  terrain = 0
) => {
  if (
    !Number.isFinite(heightMeters) ||
    RADIUS + heightMeters <= 0 ||
    RADIUS + heightMeters > 3.4028234663852886e38 / 2
  )
    throw new RangeError(
      'Raster height must keep the radius positive and representable.'
    );
  if (edgeCuts && edgeCuts.core !== core)
    throw new Error('Edges belong to another coordinate heap.');
  const pointer = core.api.gm_mesh_create(
    scheme === 'equirectangular' ? TILING_EQUIRECTANGULAR : TILING_WEB_MERCATOR,
    tile.z,
    tile.x,
    tile.y,
    gridZoom,
    edgeCuts?.pointer ?? 0,
    edgeCuts?.index ?? 0,
    heightMeters,
    terrain
  );
  if (!pointer) throw new Error('Mesh allocation failed.');
  let mesh: TileMesh | undefined;
  try {
    mesh = retainTileMesh(core, pointer);
    const dispose = mesh.dispose;
    const world = core.doubles(pointer, 3);
    // Only low-level assertions materialize the immutable double world origin.
    const value = Object.assign(mesh, {
      origin: [world[0], world[1], world[2]] as const,
    });
    mesh.dispose = (): void => {
      meshOwners.delete(value);
      dispose();
    };
    meshOwners.set(mesh, {
      core,
      pointer,
      count: core.integers(pointer + 24, 1)[0],
    });
    return value;
  } catch (error) {
    mesh?.dispose();
    throw error;
  } finally {
    core.api.gm_mesh_destroy(pointer);
  }
};

/** Creates image-local geographic UVs without changing the shared geometric surface.
 * @param mesh Live source mesh. @param tile Image address, including a fallback ancestor.
 * @param scheme Image projection and root layout.
 * @returns Owned longitude u[] and latitude v[] float planes with fresh borrowed views after Wasm growth.
 * @remarks Bounds and origin subtraction use the original double geographic vertices.
 * Mercator sampling projects the interpolated latitude in the fragment shader.
 * UVs outside coverage are retained for clipping; the allocation may outlive its mesh. */
export const createTileUV = (
  mesh: TileMesh,
  tile: TileId,
  scheme: TilingScheme
) => {
  const owner = meshOwners.get(mesh);
  if (!owner)
    throw new Error('Mesh has been disposed or belongs to another module.');
  const { core, count } = owner;
  const pointer = core.api.gm_mesh_uv(
    owner.pointer,
    scheme === 'equirectangular' ? TILING_EQUIRECTANGULAR : TILING_WEB_MERCATOR,
    tile.z,
    tile.x,
    tile.y
  );
  if (!pointer) throw new Error('Image coordinate allocation failed.');
  let disposed = false;
  return {
    get vertices() {
      if (disposed) throw new Error('Image coordinates have been disposed.');
      return core.floats(pointer, count * 2);
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      core.api.free(pointer);
    },
  };
};
