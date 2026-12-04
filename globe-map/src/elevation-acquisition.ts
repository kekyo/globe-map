// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import {
  borrowedOwner,
  withElevationSamples,
  type ElevationSamples,
} from './elevation-decoding.ts';
import {
  adoptElevationTiles,
  withElevationTiles,
  type ElevationTiles,
} from './elevation-tiles.ts';
import type { HeightGrid, TerrainTileRequest } from './terrain-types.ts';

/** Immutable source settings used for native demand and acquisition. */
export interface ElevationAcquisitionSettings {
  /** Projection of every acquired tile. */
  readonly tilingScheme: HeightGrid['tilingScheme'];
  /** Node grids or cell interiors with neighbor halos. */
  readonly sampleLocation: HeightGrid['sampleLocation'];
  /** Interior edge size, from two through 1024. */
  readonly tileSize: number;
  /** Lowest provider zoom, at least zero. */
  readonly minZoom: number;
  /** Highest provider zoom, at most 22 and no smaller than minZoom. */
  readonly maxZoom: number;
  /** Geographic source coverage, including dateline crossings. */
  readonly bounds: HeightGrid['bounds'];
}

/** Zero accepted, one unchanged, or two obsolete and dropped. */
export type ElevationAcquisitionStatus = 0 | 1 | 2;

/** One detached resource command; reading does not acknowledge it. */
export type ElevationAcquisitionCommand =
  | {
      /** Register JS resources before acknowledging this command. */
      readonly operation: 'start';
      /** Nonzero owner-local attempt ID, never reused. */
      readonly id: number;
      /** Detached address and native-computed geographic bounds. */
      readonly tile: TerrainTileRequest;
    }
  | {
      /** Acknowledge before invoking the corresponding JS callback. */
      readonly operation: 'abort' | 'release-error';
      /** Registered JS resource ID. */
      readonly id: number;
    };

/** Detached fixed-size acquisition statistics; no sample or row readback. */
export interface ElevationAcquisitionInfo {
  /** Current wanted records, at most 64. */
  readonly records: number;
  /** Source-specific row budget within 24 MiB of planned tile payloads. */
  readonly budget: number;
  /** Whether selection or the row/payload budget limited demand. */
  readonly limited: boolean;
  /** Pending and loading current records, excluding removed attempts. */
  readonly loading: number;
  /** Current records with at least one usable sample. */
  readonly ready: number;
  /** Current NoData records, possibly retaining earlier usable samples. */
  readonly noData: number;
  /** Failed current records. */
  readonly failed: number;
  /** Reserved or started attempts, including obsolete IO, at most four. */
  readonly unsettled: number;
  /** Started attempts waiting for settle. */
  readonly started: number;
  /** Logical input payload references, potentially shared with other owners. */
  readonly inputReferenceBytes: number;
  /** Last captured Error resource ID, or zero when absent. */
  readonly lastErrorId: number;
  /** Safe-integer candidate generation, advanced only by relevant changes. */
  readonly generation: number;
  /** Whether a demand update, including an empty one, has occurred. */
  readonly selected: boolean;
  /** Resource nodes retained for IO or Error acknowledgements. */
  readonly resourceNodes: number;
  /** Exclusive native metadata bytes, already included in elevation memory. */
  readonly ownerBytes: number;
  /** Pending resource commands. */
  readonly commands: number;
}

/** Internal native acquisition owner. Browser IO and captured Error text stay in JS.
 * @remarks This internal interface accepts trusted call-borrowed request pointers;
 * it is not a public pointer-based input API. Other methods reject during another
 * operation or after disposal. Disposal waits for an active native call to unwind. */
export interface ElevationAcquisition extends Disposable {
  /** @param requestsPointer Live same-heap native RequestSelection, borrowed for this call.
   * @param display Registered display ID. @returns Native update status.
   * @remarks The internal caller guarantees request pointer provenance/lifetime.
   * No JS tile list is exported or transferred. */
  readonly updateRequests: (
    requestsPointer: number,
    display: number
  ) => ElevationAcquisitionStatus;
  /** @returns Status after explicitly replacing demand with an empty selection.
   * @remarks Does not pump or clear acquired resources belonging to unsettled IO. */
  readonly clear: () => ElevationAcquisitionStatus;
  /** @returns Status after reserving pending requests up to the four-slot budget. */
  readonly pump: () => ElevationAcquisitionStatus;
  /** @returns One detached command, or null; acknowledgement remains the caller's responsibility. */
  readonly command: () => ElevationAcquisitionCommand | null;
  /** @param id START ID whose JS resource entry is already registered.
   * @returns Zero permits one loader invocation; one forbids a duplicate; two drops an obsolete start. */
  readonly start: (id: number) => ElevationAcquisitionStatus;
  /** @param operation Non-START action. @param id Registered resource ID.
   * @returns Native acknowledgement status; call before the associated callback. */
  readonly ack: (
    operation: 'abort' | 'release-error',
    id: number
  ) => ElevationAcquisitionStatus;
  /** @param id Started attempt. @param samples Completed normalized same-heap interior.
   * @returns Response status; the caller retains its input lease.
   * @remarks Finishes all input borrow checks before changing live acquisition.
   * A temporary native reference is released on every outcome. */
  readonly success: (
    id: number,
    samples: ElevationSamples
  ) => ElevationAcquisitionStatus;
  /** @param id Started attempt receiving HTTP 404/204.
   * @returns Response status; old acquired samples remain available. */
  readonly missing: (id: number) => ElevationAcquisitionStatus;
  /** @param id Started attempt whose JS resource holds the captured Error text.
   * @param nonempty Whether that captured message is nonempty.
   * @returns Response status; an empty failure still becomes lastError until refresh. */
  readonly failure: (
    id: number,
    nonempty: boolean
  ) => ElevationAcquisitionStatus;
  /** @param id Attempt whose entire IO/decode operation finished.
   * @returns Status after releasing its reservation or started slot. */
  readonly settle: (id: number) => ElevationAcquisitionStatus;
  /** @returns Status after invalidating attempts and candidates while retaining acquired samples.
   * @remarks Clears Error references and queues cancellation; does not pump. */
  readonly retry: () => ElevationAcquisitionStatus;
  /** @param previous Completed same-heap snapshot for reuse, or null.
   * @returns Independently owned pending Tiles and the captured generation.
   * @remarks Does not promote the candidate. All borrow and registration failures
   * release the unpublished snapshot. Inputs and this owner may close afterwards. */
  readonly createTiles: (previous: ElevationTiles | null) => {
    readonly tiles: ElevationTiles;
    readonly generation: number;
  };
  /** @returns Independent fixed statistics, without sample values or row metadata. */
  readonly info: () => ElevationAcquisitionInfo;
  /** Closes native ownership; JS must separately cancel and release its resources.
   * Repeated disposal is harmless. Independent Tiles remain alive. */
  readonly release: () => void;
}

const identifier = (value: number): number => {
  if (!Number.isInteger(value) || value <= 0 || value > 0xffffffff)
    throw new RangeError('Expected a nonzero uint32 acquisition identifier.');
  return value;
};

const accepted = (status: number): ElevationAcquisitionStatus => {
  if (status !== 0 && status !== 1 && status !== 2)
    throw new Error(`Elevation acquisition failed (${status}).`);
  return status;
};

/** Copies and validates source settings without retaining caller getters.
 * @param input Complete source settings. @returns Detached fixed settings.
 * @throws RangeError for unsupported settings or invalid coverage. */
export const snapshotElevationAcquisitionSettings = (
  input: ElevationAcquisitionSettings
): ElevationAcquisitionSettings => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Invalid elevation acquisition settings.');
  const settings = { ...input };
  if (
    Object.keys(settings).some(
      (key) =>
        ![
          'tilingScheme',
          'sampleLocation',
          'tileSize',
          'minZoom',
          'maxZoom',
          'bounds',
        ].includes(key)
    ) ||
    !['web-mercator', 'equirectangular'].includes(settings.tilingScheme) ||
    !['nodes', 'cell-centers'].includes(settings.sampleLocation) ||
    ![settings.tileSize, settings.minZoom, settings.maxZoom].every(
      Number.isInteger
    ) ||
    settings.tileSize < 2 ||
    settings.tileSize > 1024 ||
    settings.minZoom < 0 ||
    settings.maxZoom > 22 ||
    settings.minZoom > settings.maxZoom ||
    !settings.bounds ||
    typeof settings.bounds !== 'object' ||
    Array.isArray(settings.bounds)
  )
    throw new RangeError('Invalid elevation acquisition settings.');
  const bounds = { ...settings.bounds };
  if (
    Object.keys(bounds).some(
      (key) => !['west', 'north', 'east', 'south'].includes(key)
    ) ||
    ![bounds.west, bounds.north, bounds.east, bounds.south].every(
      Number.isFinite
    ) ||
    bounds.west < -180 ||
    bounds.west >= 180 ||
    bounds.east <= bounds.west ||
    bounds.east > bounds.west + 360 ||
    bounds.north > 90 ||
    bounds.south < -90 ||
    bounds.north <= bounds.south
  )
    throw new RangeError('Invalid elevation acquisition coverage.');
  return { ...settings, bounds };
};

/** Creates fixed-source acquisition state without starting requests.
 * @param core Native heap and observation facade. @param settings Immutable source settings.
 * @returns Empty independently disposable acquisition owner.
 * @throws RangeError for invalid settings; Error for native allocation rejection. */
export const createElevationAcquisition = (
  core: CoordinateCore,
  settings: ElevationAcquisitionSettings
): ElevationAcquisition => {
  const source = snapshotElevationAcquisitionSettings(settings);
  let pointer = 0,
    bytes = 0;
  try {
    bytes = core.allocate(56);
    // Wasm32 settings contain five uint32 words, padding, then four doubles.
    core
      .integers(bytes, 6)
      .set([
        source.tilingScheme === 'web-mercator' ? 0 : 1,
        source.sampleLocation === 'nodes' ? 0 : 1,
        source.tileSize,
        source.minZoom,
        source.maxZoom,
        0,
      ]);
    const b = source.bounds;
    core.doubles(bytes + 24, 4).set([b.west, b.north, b.east, b.south]);
    core.meter?.work('acquisitionSettingsInputBytes', 56);
    pointer = core.api.gm_elevation_acquisition_create(bytes);
    if (!pointer)
      throw new Error('Elevation acquisition allocation or validation failed.');
  } catch (error) {
    if (pointer) core.api.gm_elevation_acquisition_destroy(pointer);
    throw error;
  } finally {
    if (bytes) {
      try {
        core.api.free(bytes);
      } catch (error) {
        if (pointer) core.api.gm_elevation_acquisition_destroy(pointer);
        throw error;
      }
    }
  }
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_acquisition_destroy(current)
  );
  const change = (
    operation: (current: number) => number
  ): ElevationAcquisitionStatus =>
    owner.run((current, check) => {
      const status = operation(current);
      check();
      return accepted(status);
    });
  return {
    updateRequests: (requests, display) =>
      change((current) =>
        core.api.gm_elevation_acquisition_update_requests(
          current,
          identifier(requests),
          identifier(display)
        )
      ),
    // The row-based C composition entry is used only for an explicit empty demand.
    clear: () =>
      change((current) =>
        core.api.gm_elevation_acquisition_update_tiles(current, 0, 0, 0)
      ),
    pump: () =>
      change((current) => core.api.gm_elevation_acquisition_pump(current)),
    start: (id) =>
      change((current) =>
        core.api.gm_elevation_acquisition_start(current, identifier(id))
      ),
    ack: (operation, id) =>
      change((current) => {
        if (operation !== 'abort' && operation !== 'release-error')
          throw new RangeError(
            'Expected an abort or Error release acknowledgement.'
          );
        return core.api.gm_elevation_acquisition_ack(
          current,
          operation === 'abort' ? 2 : 3,
          identifier(id)
        );
      }),
    success: (id, samples) =>
      owner.run((current, check) => {
        identifier(id);
        let retained = 0;
        try {
          // Live state must not change until the original input borrow has ended.
          // Keep the independent reference outside the borrow for failure cleanup.
          withElevationSamples(core, samples, (input, inputCheck) => {
            if (core.api.gm_elevation_samples_retain(input)) retained = input;
            inputCheck();
            check();
            if (!retained)
              throw new Error('Elevation acquisition sample retain failed.');
          });
          check();
          const status = core.api.gm_elevation_acquisition_success(
            current,
            id,
            retained
          );
          check();
          return accepted(status);
        } finally {
          if (retained) core.api.gm_elevation_samples_release(retained);
        }
      }),
    missing: (id) =>
      change((current) =>
        core.api.gm_elevation_acquisition_missing(current, identifier(id))
      ),
    failure: (id, nonempty) =>
      change((current) => {
        if (typeof nonempty !== 'boolean')
          throw new RangeError('Expected a captured Error message flag.');
        return core.api.gm_elevation_acquisition_failure(
          current,
          identifier(id),
          Number(nonempty)
        );
      }),
    settle: (id) =>
      change((current) =>
        core.api.gm_elevation_acquisition_settle(current, identifier(id))
      ),
    retry: () =>
      change((current) => core.api.gm_elevation_acquisition_retry(current)),
    command: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_acquisition_command(current);
        check();
        if (!address) return null;
        const words = new Uint32Array(core.memory.buffer, address, 6);
        const operation = words[0],
          id = words[1];
        let command: ElevationAcquisitionCommand;
        if (operation === 1) {
          const b = new Float64Array(core.memory.buffer, address + 24, 4);
          command = {
            operation: 'start',
            id,
            tile: {
              z: words[2],
              x: words[3],
              y: words[4],
              bounds: { west: b[0], north: b[1], east: b[2], south: b[3] },
            },
          };
        } else if (operation === 2 || operation === 3) {
          command = {
            operation: operation === 2 ? 'abort' : 'release-error',
            id,
          };
        } else throw new Error('Invalid elevation acquisition command.');
        core.meter?.work('acquisitionCommandOutputBytes', 56);
        return command;
      }),
    info: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_acquisition_info(current);
        check();
        if (!address)
          throw new Error('Elevation acquisition metadata unavailable.');
        const v = new Float64Array(core.memory.buffer, address, 16);
        const result = {
          records: v[0],
          budget: v[1],
          limited: !!v[2],
          loading: v[3],
          ready: v[4],
          noData: v[5],
          failed: v[6],
          unsettled: v[7],
          started: v[8],
          inputReferenceBytes: v[9],
          lastErrorId: v[10],
          generation: v[11],
          selected: !!v[12],
          resourceNodes: v[13],
          ownerBytes: v[14],
          commands: v[15],
        };
        core.meter?.work('acquisitionInfoOutputBytes', 128);
        return result;
      }),
    createTiles: (previous) => {
      let candidate = 0,
        result: ElevationTiles | null = null;
      try {
        return owner.run((current, check) => {
          let storage = 0,
            generation = 0;
          const create = (old: number, checkPrevious: () => number): void => {
            storage = core.allocate(8);
            check();
            checkPrevious();
            candidate = core.api.gm_elevation_acquisition_create_tiles(
              current,
              old,
              storage
            );
            check();
            checkPrevious();
            if (!candidate)
              throw new Error(
                'Elevation acquisition tile allocation or reference rejected.'
              );
            generation = new Float64Array(core.memory.buffer, storage, 1)[0];
            core.meter?.work('acquisitionGenerationOutputBytes', 8);
          };
          try {
            if (previous === null) create(0, check);
            else withElevationTiles(core, previous, create);
          } finally {
            if (storage) core.api.free(storage);
          }
          check();
          const transferred = candidate;
          candidate = 0;
          result = adoptElevationTiles(core, transferred, check);
          return { tiles: result, generation };
        });
      } catch (error) {
        if (candidate) core.api.gm_elevation_tiles_destroy(candidate);
        if (result) (result as ElevationTiles).dispose();
        throw error;
      }
    },
    ...releaseMethods(owner.dispose),
  };
};
