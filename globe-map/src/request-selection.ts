// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { Camera } from './camera.ts';
import type { GlobeQuality, TileSource } from './types.ts';
import type { HeightGrid, TerrainTileSelection } from './terrain-types.ts';
import { TILING_EQUIRECTANGULAR, TILING_WEB_MERCATOR } from './layout.ts';

/** One registered display's current selection settings. */
export interface RequestDisplay {
  /** Owner-local stable identifier returned by add. */
  readonly id: number;
  /** Whether the display contributes current demand. */
  readonly visible: boolean;
  /** Constant imagery, terrain imagery, DEM, surface cartography, or constant-height cartography. */
  readonly mode: 0 | 1 | 2 | 3 | 4;
  /** Constant sphere-relative height; zero for terrain/DEM. */
  readonly heightMeters: number;
}

/** Owns request histories and shared demand in one Wasm instance.
 * @param core Shared heap. @returns Explicit registration, selection and disposal.
 * @remarks Image planning borrows the native owner directly. DEM readouts are
 * explicit public query results. Neither exports split history. */
export const createRequestSelection = (core: CoordinateCore) => {
  let pointer = core.api.gm_requests_create();
  if (!pointer) throw new Error('Request selection allocation failed.');
  const active = (): number => {
    if (!pointer) throw new Error('Request selection has been disposed.');
    return pointer;
  };
  const accepted = (status: number): void => {
    if (status < 0) throw new Error(`Request selection failed (${status}).`);
  };
  const reserve = (bytes: number): number => {
    const input = core.api.gm_requests_reserve(active(), bytes);
    if (!input) throw new Error('Request selection input allocation failed.');
    return input;
  };
  const info = (id: number): Float64Array => {
    const address = core.api.gm_requests_slot_info(active(), id);
    if (!address) throw new Error('Unknown request display.');
    return core.doubles(address, 4);
  };
  return {
    /** @returns Native owner borrowed only for one composition call. */
    get pointer(): number {
      return active();
    },
    /** @param id Registered display. @returns Whether its selected detail hit a limit. */
    isLimited: (id: number): boolean => !!info(id)[2],
    /** @returns A never-reused identifier for an empty display. */
    add: (): number => {
      const id = core.api.gm_requests_add(active());
      if (!id) throw new Error('Request display allocation failed.');
      return id;
    },
    /** @param id Live display identifier. Remaining requests and histories survive. */
    remove: (id: number): void => {
      accepted(core.api.gm_requests_remove(active(), id));
    },
    /** Refresh shared membership without replacing selected tiles or histories.
     * @param displays Every remaining registered display, in any order.
     * @remarks Registration reserves enough input capacity for this operation. */
    filter: (
      displays: readonly Pick<RequestDisplay, 'id' | 'visible'>[]
    ): void => {
      const input = reserve(Math.max(1, displays.length * 24));
      const rows = core.integers(input, displays.length * 6);
      for (let i = 0; i < displays.length; i++) {
        rows[i * 6] = displays[i].id;
        rows[i * 6 + 1] = Number(displays[i].visible);
      }
      core.meter?.work('requestSelectionInputBytes', displays.length * 8);
      accepted(core.api.gm_requests_filter(active(), displays.length));
    },
    /** Atomically replace all display selections and shared demand.
     * @param camera Camera in the same heap. @param options Source resolution and optional DEM coverage.
     * @param dpr Buffer ratio. @param quality Geometry and image tolerances.
     * @param terrain Borrowed terrain pointer or zero. @param displays Every registered display.
     * @remarks A failed native call preserves every committed selection and history. */
    select: (
      camera: Camera,
      options: Pick<
        TileSource,
        'tilingScheme' | 'tileSize' | 'minZoom' | 'maxZoom'
      > & { readonly bounds?: HeightGrid['bounds'] },
      dpr: number,
      quality: GlobeQuality,
      terrain: number,
      displays: readonly RequestDisplay[],
      subset = false
    ): void => {
      if (camera.core.memory !== core.memory)
        throw new Error('Request camera belongs to a different heap.');
      const bounds = options.bounds;
      const bytes = displays.length * 24 + (bounds ? 32 : 0);
      const input = reserve(Math.max(1, bytes));
      const rows = core.integers(input, displays.length * 6);
      const values = core.doubles(input, displays.length * 3);
      for (let i = 0; i < displays.length; i++) {
        const display = displays[i];
        rows[i * 6] = display.id;
        rows[i * 6 + 1] = Number(display.visible);
        rows[i * 6 + 2] = display.mode;
        rows[i * 6 + 3] = 0;
        values[i * 3 + 2] = display.heightMeters;
      }
      const boundsPointer = bounds ? input + displays.length * 24 : 0;
      if (bounds)
        core
          .doubles(boundsPointer, 4)
          .set([bounds.west, bounds.north, bounds.east, bounds.south]);
      core.meter?.work('requestSelectionInputBytes', bytes);
      const select = subset
        ? core.api.gm_requests_select_view
        : core.api.gm_requests_select;
      accepted(
        select(
          active(),
          camera.pointer,
          options.tilingScheme === 'equirectangular'
            ? TILING_EQUIRECTANGULAR
            : TILING_WEB_MERCATOR,
          options.tileSize,
          options.minZoom,
          options.maxZoom,
          dpr,
          quality.geometryErrorPixels,
          quality.tileResolutionScale,
          terrain,
          boundsPointer,
          displays.length
        )
      );
    },
    /** @param id DEM slot. @returns Immutable public demand, including native-computed geographic bounds. */
    terrain: (id: number): TerrainTileSelection => {
      const metadata = info(id),
        count = metadata[0],
        limited = !!metadata[2];
      const address = core.api.gm_requests_tiles(active(), id);
      const data = core.integers(address, count * 12),
        values = core.doubles(address, count * 6);
      const tiles: TerrainTileSelection['tiles'][number][] = [];
      for (let i = 0; i < count; i++)
        tiles.push(
          Object.freeze({
            z: data[i * 12],
            x: data[i * 12 + 1],
            y: data[i * 12 + 2],
            bounds: Object.freeze({
              west: values[i * 6 + 2],
              north: values[i * 6 + 3],
              east: values[i * 6 + 4],
              south: values[i * 6 + 5],
            }),
          })
        );
      core.meter?.work('terrainRequestOutputBytes', count * 44 + 16);
      return Object.freeze({ tiles: Object.freeze(tiles), limited });
    },
    /** Clear selection and hysteresis while retaining registration IDs. */
    clear: (): void => core.api.gm_requests_clear(active()),
    /** Resets hysteresis for one registered display. */
    resetDisplaySplits: (id: number): void =>
      core.api.gm_requests_reset_slot_splits(active(), id),
    /** Reset only hysteresis; selected requests remain valid. */
    resetSplits: (): void => core.api.gm_requests_reset_splits(active()),
    /** Release all storage, idempotently. */
    dispose: (): void => {
      if (!pointer) return;
      core.api.gm_requests_destroy(pointer);
      pointer = 0;
    },
  };
};
