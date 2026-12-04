// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { TilingScheme } from './types.ts';
import type {
  HeightGridDescriptor,
  HeightGridTiles,
} from './height-grid-factory-types.ts';

/** One decoded height grid, normalized to the scene's vertical reference.
 * @remarks Heights are metres, ordered north to south and west to east. A validity
 * byte of zero is NoData, including when its unused height is NaN. Input arrays
 * are copied on acceptance; callers retain ownership and may reuse them. A grid
 * has at most 1,048,576 interior samples and 1,056,784 including its optional halo. */
export interface HeightGrid {
  /** Identity of the provider or synthetic source. */
  readonly sourceId: string;
  /** Identity of this grid within the source. */
  readonly id: string;
  /** Version of the supplied data, independent of the scene revision. */
  readonly revision: string;
  /** Reference to which these metre values have already been converted. */
  readonly verticalReference: string;
  /** Normalized values must use metres. */
  readonly unit: 'meters';
  /** Projection determining row spacing within the geographic bounds. */
  readonly tilingScheme: TilingScheme;
  /** Samples per row, excluding the halo. */
  readonly width: number;
  /** Rows, excluding the halo. */
  readonly height: number;
  /** Whether bounds pass through outer nodes or surround the outer cells. */
  readonly sampleLocation: 'nodes' | 'cell-centers';
  /** Extra samples without extending coverage; two support centered lighting gradients at cell edges. */
  readonly halo: 0 | 1 | 2;
  /** Geographic bounds in degrees; east may exceed 180 across the dateline. */
  readonly bounds: {
    /** Western longitude in [-180, 180). */
    readonly west: number;
    /** Northern latitude, greater than south. */
    readonly north: number;
    /** Eastern longitude, at most 360 degrees east of west. */
    readonly east: number;
    /** Southern latitude. */
    readonly south: number;
  };
  /** (width + 2*halo) * (height + 2*halo) normalized metre values. */
  readonly values: Float32Array;
  /** Parallel zero/one bytes; zero never means a measured zero height. */
  readonly validity: Uint8Array;
}

/** Normalized terrain backed by an immutable same-heap drawing descriptor.
 * @remarks Acceptance keeps an independent descriptor, so the caller can close
 * its lease afterwards. Geometry and samples come from data without readback. */
export interface SharedHeightGrid {
  /** Identity of the provider or synthetic source. */
  readonly sourceId: string;
  /** Identity of this grid within the source. */
  readonly id: string;
  /** Version of the supplied data, independent of the scene revision. */
  readonly revision: string;
  /** Reference to which these metre values have already been converted. */
  readonly verticalReference: string;
  /** Normalized values must use metres. */
  readonly unit: 'meters';
  /** Live descriptor belonging to the accepting map's WASM heap. */
  readonly data: HeightGridDescriptor;
}

/** Complete terrain replacement, or null for the reference sphere. */
export type TerrainInput =
  HeightGrid | SharedHeightGrid | TerrainGridSet | TerrainTileSet | null;

/** Complete terrain from a prepared same-heap XYZ snapshot, without row readback.
 * @remarks Acceptance shares immutable samples and keeps independent descriptors;
 * the caller retains its tiles and may dispose them after acceptance. XYZ names
 * match canonical decimal `z/x/y` IDs in TerrainGridSet. Missing samples can use
 * one previous accepted grid for the same source and ID, with identical bounds
 * and level. The same 64 MiB logical grid/history limit applies. */
export interface TerrainTileSet {
  /** Source shared by all tiles. */
  readonly sourceId: string;
  /** Collection version, independent of the scene revision. */
  readonly revision: string;
  /** Datum shared by every tile and the scene. */
  readonly verticalReference: string;
  /** Guaranteed source lower bound, including unavailable data. */
  readonly minimumMeters: number;
  /** Guaranteed source upper bound, including unavailable data. */
  readonly maximumMeters: number;
  /** Whether to retain one previous valid grid per surviving tile ID. */
  readonly retainPrevious: boolean;
  /** Live, fully prepared snapshot belonging to the accepting map's WASM heap. */
  readonly tiles: HeightGridTiles;
  /** Valid source coverage used for an empty snapshot's missing `coverage` entry.
   * Nonempty snapshots keep their individual bounds; this does not clip them.
   * Empty tiles keep terrain active, unlike null, which clears terrain. */
  readonly bounds: HeightGrid['bounds'];
}

/** One expected coverage region, including data that has not arrived yet. */
export interface TerrainGridEntry {
  /** Stable logical grid identity within the source. */
  readonly id: string;
  /** Fallback ancestor, or null for a root. */
  readonly parentId: string | null;
  /** Strictly greater than the parent's level; the finest covering entry wins. */
  readonly level: number;
  /** Coverage, identical to the present grid's geographic bounds. */
  readonly bounds: HeightGrid['bounds'];
  /** Decoded or shared data, or null for missing/unavailable data; null never means measured zero. */
  readonly grid: HeightGrid | SharedHeightGrid | null;
}

/** One atomic hierarchy from a single source and vertical reference.
 * @remarks At most 256 entries and a 64 MiB logical grid/history budget are accepted.
 * Each descriptor is charged its full payload even when physical sample storage is shared.
 * Each grid has at most 1,048,576 interior samples and 1,056,784 stored samples
 * including its halo. Unrelated overlapping regions are rejected.
 * Retention keeps one previous grid with valid samples per surviving ID; partial
 * NoData never searches multiple historical revisions. Removed IDs release history. */
export interface TerrainGridSet {
  /** Source shared by all grids. */
  readonly sourceId: string;
  /** Collection version, independent of individual grid revisions. */
  readonly revision: string;
  /** Datum shared by every grid and the scene. */
  readonly verticalReference: string;
  /** Guaranteed source lower bound, including data that has not arrived. */
  readonly minimumMeters: number;
  /** Guaranteed source upper bound, including data that has not arrived. */
  readonly maximumMeters: number;
  /** Whether to retain one previous valid grid per surviving ID. */
  readonly retainPrevious: boolean;
  /** Expected regions, their parent relationships and optional decoded data. */
  readonly grids: readonly TerrainGridEntry[];
}

/** Accepted terrain metadata. Rendering uses a single coherent mesh revision. */
export interface TerrainState {
  /** Scene revision, incremented on replacement or removal. */
  readonly revision: number;
  /** Whether terrain is selected; missing or all-NoData grids keep it selected. */
  readonly active: boolean;
  /** Scene datum; raw heights in another datum are rejected. */
  readonly verticalReference: string;
  /** Selected source or null when terrain is disabled. */
  readonly sourceId: string | null;
  /** Single-grid identity; null for collections or disabled terrain. */
  readonly gridId: string | null;
  /** Provider revision or null when terrain is disabled. */
  readonly dataRevision: string | null;
  /** Smallest valid height; null when no valid sample exists. */
  readonly minimumMeters: number | null;
  /** Largest valid height; null when no valid sample exists. */
  readonly maximumMeters: number | null;
  /** Number of valid samples across current and retained grids, including halos. */
  readonly validSamples: number;
  /** Logical grid/history budget, charging each descriptor and its full payload
   * even when immutable sample storage is shared. Excludes the scene and meshes. */
  readonly allocatedBytes: number;
  /** Number of expected regions, including missing grids. */
  readonly gridCount: number;
  /** Number of retained previous grids. */
  readonly previousGridCount: number;
  /** Conservative minimum, including the zero fallback. */
  readonly minimumBoundMeters: number;
  /** Conservative maximum, including the zero fallback. */
  readonly maximumBoundMeters: number;
  /** Whether this owner has been disposed. */
  readonly disposed: boolean;
}

/** Resolution and address convention for a terrain data source. */
export interface TerrainTileSelectionOptions {
  /** Projection of the source grid. */
  readonly tilingScheme: TilingScheme;
  /** Samples per tile edge, from 1 through 1024. */
  readonly tileSize: number;
  /** Lowest available XYZ zoom, from 0 through maxZoom. */
  readonly minZoom: number;
  /** Highest available XYZ zoom, at most 22. */
  readonly maxZoom: number;
  /** Geographic source coverage, applied before the request budget; omission covers the world.
   * @remarks Longitude is continuous: west is in [-180,180), east is greater
   * than west and at most west+360, so east may exceed 180 across the dateline. */
  readonly bounds?: HeightGrid['bounds'];
}

/** One selected source tile; this object contains no image or mesh resources. */
export interface TerrainTileRequest {
  /** XYZ zoom level. */
  readonly z: number;
  /** Horizontal XYZ address. */
  readonly x: number;
  /** Vertical XYZ address. */
  readonly y: number;
  /** Geographic tile bounds in degrees. */
  readonly bounds: HeightGrid['bounds'];
}

/** Immutable source demand, ordered by projected footprint. */
export interface TerrainTileSelection {
  /** At most 256 available leaves; clients may derive and fetch their parents. */
  readonly tiles: readonly TerrainTileRequest[];
  /** Whether the tile budget prevented the requested source density or minimum zoom. */
  readonly limited: boolean;
}
