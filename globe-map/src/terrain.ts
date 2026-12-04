// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type {
  HeightGrid,
  TerrainState,
  TerrainGridSet,
  TerrainTileSet,
  TerrainInput,
} from './terrain-types.ts';
import { createState } from './state.ts';
import { maximumSamples, maximumStoredSamples } from './height-grid-rows.ts';
import {
  heightGridDescriptorInfo,
  withFactoryHeightGridDescriptors,
  withFactoryHeightGridTiles,
} from './height-grid-factory.ts';
import type {
  HeightGridDescriptor,
  HeightGridTiles,
} from './height-grid-factory-types.ts';
import type { NativeHeightGridDescriptorInfo } from './height-grid-descriptor.ts';

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();
type TerrainIdentity = readonly [number, number, number, number];
const terrainIdentity = (id: string): TerrainIdentity => {
  if (id === 'coverage') return [2, 0, 0, 0];
  const parts = /^(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)$/.exec(id);
  if (parts) {
    const z = Number(parts[1]),
      x = Number(parts[2]),
      y = Number(parts[3]);
    if (z <= 22 && x < 2 ** (z + 1) && y < 2 ** z) return [1, z, x, y];
  }
  return [0, 0, 0, 0];
};
const transfers = new WeakMap<
  object,
  () => {
    pointer: number;
    identifiers: Map<string, number>;
    nextIdentifier: number;
  }
>();

/** Validates the scene datum before any native allocation.
 * @param reference Explicit resolved datum. @returns The same identifier. */
export const validateVerticalReference = (reference: string): string => {
  if (!text(reference) || reference === 'unknown')
    throw new RangeError('The scene needs a resolved vertical reference.');
  return reference;
};

const validateGrid = (grid: HeightGrid, reference: string): number => {
  if (
    !grid ||
    typeof grid !== 'object' ||
    Array.isArray(grid) ||
    Object.keys(grid).some(
      (key) =>
        ![
          'sourceId',
          'id',
          'revision',
          'verticalReference',
          'unit',
          'tilingScheme',
          'width',
          'height',
          'sampleLocation',
          'halo',
          'bounds',
          'values',
          'validity',
        ].includes(key)
    ) ||
    !text(grid.sourceId) ||
    !text(grid.id) ||
    !text(grid.revision) ||
    grid.verticalReference !== reference ||
    grid.unit !== 'meters' ||
    !['web-mercator', 'equirectangular'].includes(grid.tilingScheme) ||
    !['nodes', 'cell-centers'].includes(grid.sampleLocation) ||
    ![0, 1, 2].includes(grid.halo)
  )
    throw new RangeError(
      'Height grid metadata must match the scene reference and use metres.'
    );
  const minimum = grid.sampleLocation === 'nodes' ? 2 : 1;
  if (
    ![grid.width, grid.height].every(
      (value) =>
        Number.isInteger(value) && value >= minimum && value <= maximumSamples
    )
  )
    throw new RangeError('Invalid height grid dimensions.');
  const count = (grid.width + 2 * grid.halo) * (grid.height + 2 * grid.halo);
  if (
    grid.width * grid.height > maximumSamples ||
    count > maximumStoredSamples ||
    !(grid.values instanceof Float32Array) ||
    !(grid.validity instanceof Uint8Array) ||
    grid.values.length !== count ||
    grid.validity.length !== count
  )
    throw new RangeError(
      'A height grid needs at most 1,048,576 interior and 1,056,784 stored samples.'
    );
  const bounds = grid.bounds,
    limit = grid.tilingScheme === 'web-mercator' ? 85.0511287798066 : 90;
  if (
    !bounds ||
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
    bounds.south >= bounds.north ||
    bounds.north > limit ||
    bounds.south < -limit
  )
    throw new RangeError('Invalid geographic height grid bounds.');
  return count;
};

type GridShape = Omit<
  NativeHeightGridDescriptorInfo,
  'validCount' | 'minimum' | 'maximum'
>;
type GridAdmission = Pick<
  NativeHeightGridDescriptorInfo,
  'validCount' | 'minimum' | 'maximum'
>;

interface GridSnapshot {
  readonly sourceId: string;
  readonly id: string;
  readonly revision: string;
  readonly info: GridShape;
  // Raw admission ranges remain absent until native construction validates them.
  // They preserve Math.min/max zero ties, independently of native extrema.
  admission: GridAdmission | null;
  readonly shared: HeightGridDescriptor | null;
  legacy: HeightGrid | null;
}
interface PreparedEntry {
  readonly id: string;
  readonly identity: TerrainIdentity;
  readonly parentId: string | null;
  readonly level: number;
  readonly bounds: HeightGrid['bounds'];
  readonly grid: GridSnapshot | null;
  pointer: number;
}
interface TerrainMetadata {
  readonly sourceId: string;
  readonly revision: string;
  readonly gridId: string | null;
  readonly minimumMeters: number;
  readonly maximumMeters: number;
  readonly retainPrevious: boolean;
}
interface TerrainArraySnapshot extends TerrainMetadata {
  readonly entries: PreparedEntry[];
}
interface TerrainTilesSnapshot extends TerrainMetadata {
  tiles: HeightGridTiles | null;
  readonly bounds: HeightGrid['bounds'];
}
type TerrainSnapshot = TerrainArraySnapshot | TerrainTilesSnapshot;
type PendingTerrainSnapshot =
  | TerrainTilesSnapshot
  | (Omit<TerrainArraySnapshot, 'minimumMeters' | 'maximumMeters'> & {
      readonly minimumMeters: number | null;
      readonly maximumMeters: number | null;
    });
interface PreparedHandle {
  readonly memory: WebAssembly.Memory;
  readonly reference: string;
  readonly origin?: PreparedTerrainInput;
  snapshot: TerrainSnapshot | null;
  status: 'pending' | 'busy' | 'closed';
  cancelled: boolean;
  nativePrepared: number;
  readonly release: () => void;
}

/** One unpublished terrain replacement with detached arrays and owned clones.
 * @remarks One-shot and same-heap. Successful adoption transfers its clones;
 * disposal releases only candidates which have not been transferred. */
export interface PreparedTerrainInput {
  /** Conservative upper bound including zero for a single grid; null when cleared. */
  readonly maximumMeters: number | null;
  /** Releases untransferred candidates; repeated calls are harmless. */
  readonly dispose: () => void;
}
const preparedInputs = new WeakMap<PreparedTerrainInput, PreparedHandle>();

// Each scene consumes its own descriptors. The dataset retains the immutable
// payloads and summaries independently of selections and previous-tile history.
const clonePreparedTerrain = (
  core: CoordinateCore,
  original: PreparedTerrainInput,
  reference: string
): PreparedTerrainInput => {
  const owner = preparedInputs.get(original)!;
  const check = () => {
    if (
      owner.memory !== core.memory ||
      owner.reference !== reference ||
      owner.status !== 'pending'
    )
      throw new Error('Invalid registered terrain or vertical reference.');
  };
  check();
  const snapshot = owner.snapshot;
  const entries =
    snapshot && 'entries' in snapshot
      ? snapshot.entries.map((entry) => ({ ...entry, pointer: 0 }))
      : undefined;
  const handle: PreparedHandle = {
    memory: core.memory,
    reference,
    origin: original,
    status: 'pending',
    cancelled: false,
    nativePrepared: 0,
    snapshot: entries
      ? { ...(snapshot as TerrainArraySnapshot), entries }
      : snapshot,
    release: () => {
      for (const entry of entries ?? []) {
        const p = entry.pointer;
        entry.pointer = 0;
        if (p) core.api.gm_height_grid_destroy(p);
      }
      const p = handle.nativePrepared;
      handle.nativePrepared = 0;
      if (p) core.api.gm_terrain_prepared_destroy(p);
    },
  };
  const copy: PreparedTerrainInput = {
    maximumMeters: original.maximumMeters,
    dispose: () => {
      handle.cancelled = true;
      if (handle.status === 'busy') return;
      handle.status = 'closed';
      handle.release();
    },
  };
  try {
    if (entries && snapshot && 'entries' in snapshot) {
      for (const [index, entry] of snapshot.entries.entries()) {
        if (!entry.pointer) continue;
        check();
        entries[index].pointer = core.api.gm_height_grid_clone_registered(
          entry.pointer
        );
        if (!entries[index].pointer)
          throw new Error('Registered grid allocation failed.');
      }
    } else if (owner.nativePrepared) {
      handle.nativePrepared = core.api.gm_terrain_prepared_clone(
        owner.nativePrepared
      );
      if (!handle.nativePrepared)
        throw new Error('Registered tile snapshot allocation failed.');
    }
    check();
    preparedInputs.set(copy, handle);
    return copy;
  } catch (error) {
    copy.dispose();
    throw error;
  }
};

const isPrepared = (
  input: TerrainInput | PreparedTerrainInput
): input is PreparedTerrainInput =>
  input !== null && preparedInputs.has(input as PreparedTerrainInput);

const snapshotBounds = (input: HeightGrid['bounds']): HeightGrid['bounds'] => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Invalid terrain entry bounds.');
  const b = { ...input };
  if (
    Object.keys(b).some(
      (key) => !['west', 'north', 'east', 'south'].includes(key)
    ) ||
    ![b.west, b.north, b.east, b.south].every(Number.isFinite) ||
    b.west < -180 ||
    b.west >= 180 ||
    b.east <= b.west ||
    b.east > b.west + 360 ||
    b.north <= b.south ||
    b.north > 90 ||
    b.south < -90
  )
    throw new RangeError('Invalid terrain entry bounds.');
  return b;
};

const snapshotGrid = (
  core: CoordinateCore,
  input: Exclude<TerrainInput, TerrainGridSet | TerrainTileSet | null>,
  reference: string
): GridSnapshot => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Expected a height grid.');
  // Read caller getters once. No borrowed native pointer survives this snapshot.
  const grid = { ...input };
  if ('data' in grid) {
    if (
      Object.keys(grid).some(
        (key) =>
          ![
            'sourceId',
            'id',
            'revision',
            'verticalReference',
            'unit',
            'data',
          ].includes(key)
      ) ||
      !text(grid.sourceId) ||
      !text(grid.id) ||
      !text(grid.revision) ||
      grid.verticalReference !== reference ||
      grid.unit !== 'meters'
    )
      throw new RangeError(
        'Height grid metadata must match the scene reference and use metres.'
      );
    const info = heightGridDescriptorInfo(core, grid.data);
    return {
      sourceId: grid.sourceId,
      id: grid.id,
      revision: grid.revision,
      info,
      admission: info,
      shared: grid.data,
      legacy: null,
    };
  }
  grid.bounds = snapshotBounds(grid.bounds);
  const count = validateGrid(grid, reference);
  return {
    sourceId: grid.sourceId,
    id: grid.id,
    revision: grid.revision,
    shared: null,
    legacy: grid,
    admission: null,
    info: {
      width: grid.width,
      height: grid.height,
      tilingScheme: grid.tilingScheme,
      sampleLocation: grid.sampleLocation,
      halo: grid.halo,
      bounds: grid.bounds,
      stride: grid.width + 2 * grid.halo,
      rows: grid.height + 2 * grid.halo,
      count,
      payloadBytes: count * 5,
    },
  };
};

const snapshotTerrainInput = (
  core: CoordinateCore,
  input: TerrainInput,
  reference: string
): PendingTerrainSnapshot | null => {
  validateVerticalReference(reference);
  if (input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Expected a height grid or grid collection.');
  let snapshot: PendingTerrainSnapshot;
  if ('tiles' in input) {
    const set = { ...input };
    if (
      Object.keys(set).some(
        (key) =>
          ![
            'sourceId',
            'revision',
            'verticalReference',
            'minimumMeters',
            'maximumMeters',
            'retainPrevious',
            'tiles',
            'bounds',
          ].includes(key)
      ) ||
      !text(set.sourceId) ||
      !text(set.revision) ||
      set.verticalReference !== reference ||
      typeof set.retainPrevious !== 'boolean' ||
      !Number.isFinite(set.minimumMeters) ||
      !Number.isFinite(set.maximumMeters) ||
      set.minimumMeters > set.maximumMeters ||
      set.minimumMeters <= -6378137 ||
      set.maximumMeters > 1.7014117331926443e38
    )
      throw new RangeError('Invalid terrain tile metadata or bounds.');
    snapshot = {
      sourceId: set.sourceId,
      revision: set.revision,
      gridId: null,
      minimumMeters: set.minimumMeters,
      maximumMeters: set.maximumMeters,
      retainPrevious: set.retainPrevious,
      tiles: set.tiles,
      bounds: snapshotBounds(set.bounds),
    };
  } else if ('grids' in input) {
    const set = { ...input };
    if (
      Object.keys(set).some(
        (key) =>
          ![
            'sourceId',
            'revision',
            'verticalReference',
            'minimumMeters',
            'maximumMeters',
            'retainPrevious',
            'grids',
          ].includes(key)
      ) ||
      !text(set.sourceId) ||
      !text(set.revision) ||
      set.verticalReference !== reference ||
      typeof set.retainPrevious !== 'boolean' ||
      !Number.isFinite(set.minimumMeters) ||
      !Number.isFinite(set.maximumMeters) ||
      set.minimumMeters > set.maximumMeters ||
      set.minimumMeters <= -6378137 ||
      set.maximumMeters > 1.7014117331926443e38 ||
      !Array.isArray(set.grids) ||
      set.grids.length > 256
    )
      throw new RangeError('Invalid terrain collection metadata or bounds.');
    const ids = new Set<string>();
    let bytes = set.grids.length * 512;
    const entries = set.grids.map((inputEntry): PreparedEntry => {
      if (
        !inputEntry ||
        typeof inputEntry !== 'object' ||
        Array.isArray(inputEntry)
      )
        throw new RangeError('Invalid terrain entry identity or level.');
      const entry = { ...inputEntry };
      if (
        Object.keys(entry).some(
          (key) => !['id', 'parentId', 'level', 'bounds', 'grid'].includes(key)
        ) ||
        !text(entry.id) ||
        (entry.parentId !== null && !text(entry.parentId)) ||
        !Number.isInteger(entry.level) ||
        entry.level < 0 ||
        entry.level > 27 ||
        ids.has(entry.id)
      )
        throw new RangeError('Invalid terrain entry identity or level.');
      ids.add(entry.id);
      const bounds = snapshotBounds(entry.bounds),
        grid =
          entry.grid === null
            ? null
            : snapshotGrid(core, entry.grid, reference);
      if (grid) {
        if (
          grid.sourceId !== set.sourceId ||
          grid.id !== entry.id ||
          (['west', 'north', 'east', 'south'] as const).some(
            (key) => grid.info.bounds[key] !== bounds[key]
          )
        )
          throw new RangeError(
            'Grid identity and coverage must match its collection entry.'
          );
        if (
          grid.admission?.validCount &&
          (grid.admission.minimum < set.minimumMeters ||
            grid.admission.maximum > set.maximumMeters)
        )
          throw new RangeError(
            'Height samples exceed the guaranteed source bounds.'
          );
        bytes += grid.info.payloadBytes;
      }
      if (bytes > 64 * 1024 * 1024)
        throw new RangeError(
          'Terrain grids exceed the 64 MiB ownership limit.'
        );
      return {
        id: entry.id,
        identity: terrainIdentity(entry.id),
        parentId: entry.parentId,
        level: entry.level,
        bounds,
        grid,
        pointer: 0,
      };
    });
    for (const entry of entries)
      if (entry.parentId !== null && !ids.has(entry.parentId))
        throw new RangeError(
          'Terrain parent must be present in the same collection.'
        );
    snapshot = {
      sourceId: set.sourceId,
      revision: set.revision,
      gridId: null,
      minimumMeters: set.minimumMeters,
      maximumMeters: set.maximumMeters,
      retainPrevious: set.retainPrevious,
      entries,
    };
  } else {
    const grid = snapshotGrid(core, input, reference);
    snapshot = {
      sourceId: grid.sourceId,
      revision: grid.revision,
      gridId: grid.id,
      minimumMeters: grid.admission
        ? Math.min(0, grid.admission.minimum)
        : null,
      maximumMeters: grid.admission
        ? Math.max(0, grid.admission.maximum)
        : null,
      retainPrevious: false,
      entries: [
        {
          id: grid.id,
          identity: terrainIdentity(grid.id),
          parentId: null,
          level: 0,
          bounds: grid.info.bounds,
          grid,
          pointer: 0,
        },
      ],
    };
  }
  // Inputs may themselves borrow this heap. Copy every grid before the first
  // native allocation, which can detach all of the caller's views at once.
  for (const entry of 'entries' in snapshot ? snapshot.entries : [])
    if (entry.grid?.legacy) {
      const grid = entry.grid.legacy;
      core.meter?.work('gridCopiedBytes', entry.grid.info.payloadBytes);
      entry.grid.legacy = {
        ...grid,
        values: grid.values.slice(),
        validity: grid.validity.slice(),
      };
    }
  return snapshot;
};

/** Detaches all input families before preparing owned raw descriptors and shared clones.
 * @param core Destination facade. @param input Complete terrain replacement.
 * @param reference Required datum. @param beforeNative Snapshots related input
 * families after terrain copies, before the first native allocation.
 * @returns One-shot terrain candidates and the callback's related snapshot.
 * @remarks Shared getters may close leases during snapshotting; the later borrow
 * rejects them without using stale pointers. All borrow end checks finish before
 * returning, so adoption and public notifications occur outside input borrows. */
export const prepareTerrainInput = <T>(
  core: CoordinateCore,
  input: TerrainInput | PreparedTerrainInput,
  reference: string,
  beforeNative: () => T
): { terrain: PreparedTerrainInput; related: T } => {
  if (isPrepared(input)) {
    const related = beforeNative();
    return { terrain: clonePreparedTerrain(core, input, reference), related };
  }
  const snapshot = snapshotTerrainInput(core, input, reference);
  const handle: PreparedHandle = {
    memory: core.memory,
    reference,
    snapshot: null,
    status: 'pending',
    cancelled: false,
    nativePrepared: 0,
    release: () => {
      if (!snapshot) return;
      if ('tiles' in snapshot) {
        snapshot.tiles = null;
        const pointer = handle.nativePrepared;
        handle.nativePrepared = 0;
        if (pointer) core.api.gm_terrain_prepared_destroy(pointer);
        return;
      }
      for (const entry of snapshot.entries) {
        const pointer = entry.pointer;
        entry.pointer = 0;
        if (entry.grid) entry.grid.legacy = null;
        if (pointer) core.api.gm_height_grid_destroy(pointer);
      }
    },
  };
  const terrain: PreparedTerrainInput = {
    get maximumMeters() {
      // The pending shape never publishes a placeholder range.
      return handle.snapshot?.maximumMeters ?? null;
    },
    dispose: () => {
      // Repeated cancellation must not release pointers still borrowed by the
      // adoption call. Its finally owns cleanup until that call has unwound.
      handle.cancelled = true;
      if (handle.status === 'busy') return;
      handle.status = 'closed';
      handle.release();
    },
  };
  try {
    const related = beforeNative();
    if (snapshot && 'tiles' in snapshot) {
      withFactoryHeightGridTiles(core, snapshot.tiles!, (pointer, check) => {
        const bytes = core.allocate(32);
        try {
          check();
          const b = snapshot.bounds;
          core.doubles(bytes, 4).set([b.west, b.north, b.east, b.south]);
          check();
          core.meter?.work('terrainPreparedInputBytes', 32);
          handle.nativePrepared = core.api.gm_terrain_prepared_create(
            pointer,
            bytes
          );
          check();
          if (!handle.nativePrepared)
            throw new Error(
              'Terrain tiles must be complete; candidate allocation or validation failed.'
            );
        } finally {
          core.api.free(bytes);
        }
      });
      // The independent candidate no longer needs to retain even the JS lease.
      snapshot.tiles = null;
    } else {
      const shared =
        snapshot?.entries.filter((entry) => entry.grid?.shared) ?? [];
      withFactoryHeightGridDescriptors(
        core,
        shared.map((entry) => entry.grid!.shared!),
        (pointers, check) => {
          for (let i = 0; i < shared.length; i++) {
            shared[i].pointer = core.api.gm_height_grid_clone_shared(
              pointers[i]
            );
            check();
            if (!shared[i].pointer)
              throw new Error(
                'Height grid clone allocation or reference rejected.'
              );
          }
          let rawBytes = 0;
          for (const entry of snapshot?.entries ?? []) {
            const grid = entry.grid?.legacy;
            if (!grid) continue;
            const current = entry.grid!;
            const count = current.info.count,
              inputBytes = 32 + count * 5,
              metadataOffset = Math.ceil(inputBytes / 8) * 8,
              statusOffset = metadataOffset + 48,
              bytes = core.allocate(statusOffset + 4);
            try {
              check();
              core.meter?.work('gridWasmInputBytes', inputBytes);
              core
                .doubles(bytes, 4)
                .set([
                  grid.bounds.west,
                  grid.bounds.north,
                  grid.bounds.east,
                  grid.bounds.south,
                ]);
              check();
              core.floats(bytes + 32, count).set(grid.values);
              check();
              new Uint8Array(
                core.memory.buffer,
                bytes + 32 + count * 4,
                count
              ).set(grid.validity);
              check();
              // Status and metadata are output scratch, not input transfer work.
              // A refused test facade which does not write status stays generic.
              core.integers(bytes + statusOffset, 1)[0] = 2;
              entry.pointer = core.api.gm_height_grid_create(
                grid.width,
                grid.height,
                grid.tilingScheme === 'web-mercator' ? 0 : 1,
                grid.sampleLocation === 'nodes' ? 0 : 1,
                grid.halo,
                bytes,
                bytes + 32,
                bytes + 32 + count * 4,
                count,
                bytes + statusOffset
              );
              check();
              if (!entry.pointer) {
                // Reacquire after the constructor and instrumentation: either
                // may grow the heap. Each invocation owns its status address.
                if (core.integers(bytes + statusOffset, 1)[0] === 1)
                  throw new RangeError(
                    'Valid height samples need a finite positive drawing radius.'
                  );
                throw new Error('Height grid allocation or validation failed.');
              }
              if (
                !core.api.gm_height_grid_info(
                  entry.pointer,
                  bytes + metadataOffset
                )
              )
                throw new Error('Height grid metadata is unavailable.');
              check();
              const data = core.doubles(bytes + metadataOffset, 6);
              // Native extrema occupy slots 1/2 and are not rewritten. Only
              // the separate admission extrema reproduce the old JS zero ties.
              current.admission = {
                validCount: data[0],
                minimum: data[3],
                maximum: data[4],
              };
              const allocatedBytes = data[5];
              if (allocatedBytes > 64 * 1024 * 1024 - rawBytes)
                throw new RangeError(
                  'Terrain grids exceed the 64 MiB ownership limit.'
                );
              rawBytes += allocatedBytes;
              current.legacy = null;
            } finally {
              core.api.free(bytes);
            }
            check();
          }
          // Raw bytes include each descriptor and its complete summary. The
          // unchanged native adoption also charges shared descriptors, entry
          // storage and any retained old revision under the same 64 MiB limit.
        }
      );
    }
    if (snapshot && 'entries' in snapshot) {
      for (const entry of snapshot.entries) {
        const range = entry.grid?.admission;
        if (entry.grid && !range)
          throw new Error('Height grid admission is incomplete.');
        if (
          range?.validCount &&
          snapshot.minimumMeters !== null &&
          snapshot.maximumMeters !== null &&
          (range.minimum < snapshot.minimumMeters ||
            range.maximum > snapshot.maximumMeters)
        )
          throw new RangeError(
            'Height samples exceed the guaranteed source bounds.'
          );
      }
      const range =
        snapshot.gridId === null ? null : snapshot.entries[0].grid!.admission!;
      handle.snapshot = {
        ...snapshot,
        minimumMeters: snapshot.minimumMeters ?? Math.min(0, range!.minimum),
        maximumMeters: snapshot.maximumMeters ?? Math.max(0, range!.maximum),
      };
    } else handle.snapshot = snapshot;
    // Registration can throw after insertion. The outer owner remains responsible
    // for every clone, including failures from the final input-borrow checks.
    preparedInputs.set(terrain, handle);
    if (handle.status !== 'pending')
      throw new Error('Terrain input has been disposed.');
    return { terrain, related };
  } catch (error) {
    preparedInputs.delete(terrain);
    terrain.dispose();
    throw error;
  }
};

/** Owns normalized native terrain independently of graphics context lifetime.
 * @param core Shared heap. @param reference Scene datum.
 * @returns Atomic grid replacement, state observation and batch sampling.
 * @remarks Grid collections resolve current, one previous revision and parent
 * samples before falling back to the reference surface with a distinct status. */
export const createTerrain = (core: CoordinateCore, reference: string) => {
  validateVerticalReference(reference);
  let pointer = core.api.gm_terrain_create();
  if (!pointer) throw new Error('Terrain allocation failed.');
  let identifiers = new Map<string, number>();
  let nextIdentifier = 1;
  let journal = { pointer, generation: 0, revision: 0 };
  let geometrySource: object | undefined;
  const info = () =>
    new Float64Array(core.memory.buffer, core.api.gm_terrain_info(pointer), 10);
  const state = createState<TerrainState>(
    Object.freeze({
      revision: 0,
      active: false,
      verticalReference: reference,
      sourceId: null,
      gridId: null,
      dataRevision: null,
      minimumMeters: null,
      maximumMeters: null,
      validSamples: 0,
      allocatedBytes: info()[5],
      gridCount: 0,
      previousGridCount: 0,
      minimumBoundMeters: 0,
      maximumBoundMeters: 0,
      disposed: false,
    })
  );
  const active = () => {
    if (!pointer) throw new Error('Terrain has been disposed.');
  };
  const capture = (
    grid: TerrainSnapshot | null,
    origin: PreparedTerrainInput | undefined
  ) => {
    const data = info();
    journal = { pointer, generation: journal.generation, revision: data[0] };
    // A single immutable shared descriptor defines the same sampled surface in every view.
    geometrySource =
      grid && 'entries' in grid && grid.gridId !== null
        ? (grid.entries[0].grid?.shared ?? origin ?? journal)
        : grid
          ? (!grid.retainPrevious && origin) || journal
          : undefined;
    state.stage(
      Object.freeze({
        revision: state.observer.getSnapshot().revision + 1,
        active: !!data[1],
        verticalReference: reference,
        sourceId: grid?.sourceId ?? null,
        gridId: grid?.gridId ?? null,
        dataRevision: grid?.revision ?? null,
        minimumMeters: data[4] ? data[2] : null,
        maximumMeters: data[4] ? data[3] : null,
        validSamples: data[4],
        allocatedBytes: data[5],
        gridCount: data[6],
        previousGridCount: data[7],
        minimumBoundMeters: data[8],
        maximumBoundMeters: data[9],
        disposed: false,
      })
    );
  };
  const owner = {
    state: state.observer,
    /** Publishes staged acceptance after the map has invalidated its frame. */
    notify: state.notify,
    /** Native geometry journal cursor. A scene replacement starts a new generation. */
    geometryJournal: () => journal as Readonly<typeof journal>,
    /** Identity for sharing derived meshes sampled on exactly the same ground. */
    geometrySource: (): object | undefined => geometrySource,
    /** Borrowed terrain handle, or zero when no terrain is selected. */
    native: (): number => {
      active();
      return state.observer.getSnapshot().active ? pointer : 0;
    },
    /** Prepares a full scene replacement independently of the live owner.
     * @param nextReference New scene datum. @param input Independently prepared replacement.
     * @returns One-shot commit/release or disposal; commit performs no native allocation. */
    prepareScene: (nextReference: string, input: PreparedTerrainInput) => {
      active();
      const candidate = createTerrain(core, nextReference);
      try {
        candidate.setPrepared(input);
        active();
      } catch (error) {
        candidate.dispose();
        throw error;
      }
      const metadata = candidate.state.getSnapshot();
      const geometry = candidate.geometrySource();
      let pending = true;
      return {
        commit: (): (() => void) => {
          if (!pending) throw new Error('Terrain candidate already consumed.');
          active();
          const next = transfers.get(candidate)!();
          const previous = pointer;
          pointer = next.pointer;
          geometrySource = geometry;
          journal = {
            pointer,
            generation: journal.generation + 1,
            revision: info()[0],
          };
          identifiers = next.identifiers;
          nextIdentifier = next.nextIdentifier;
          reference = nextReference;
          // Public revisions survive native owner replacement; its journal does not.
          const bindingRevision = state.observer.getSnapshot().revision + 1;
          state.stage(
            Object.freeze({
              ...metadata,
              revision: bindingRevision,
            })
          );
          pending = false;
          return () => core.api.gm_terrain_destroy(previous);
        },
        dispose: (): void => {
          if (pending) {
            pending = false;
            candidate.dispose();
          }
        },
      };
    },
    /** Prepares and adopts a complete replacement without borrowing across publication. */
    set: (input: TerrainInput | PreparedTerrainInput): void => {
      active();
      const { terrain } = prepareTerrainInput(
        core,
        input,
        reference,
        () => undefined
      );
      try {
        owner.setPrepared(terrain);
      } finally {
        terrain.dispose();
      }
    },
    /** Adopts a one-shot prepared input; adoption failure releases its untransferred candidates.
     * @param input Completed preparation on this heap and datum.
     * @remarks The public input leases need not survive this independent adoption.
     * Rejection before adoption leaves the input caller-owned; always dispose it in finally. */
    setPrepared: (input: PreparedTerrainInput): void => {
      active();
      const prepared = preparedInputs.get(input);
      if (
        !prepared ||
        prepared.memory !== core.memory ||
        prepared.reference !== reference ||
        prepared.status !== 'pending'
      )
        throw new Error('Invalid, foreign or consumed prepared terrain input.');
      prepared.status = 'busy';
      const check = () => {
        active();
        if (prepared.status !== 'busy' || prepared.cancelled)
          throw new Error('Terrain input has been disposed.');
      };
      let records = 0;
      try {
        const set = prepared.snapshot;
        if (!set) {
          if (!state.observer.getSnapshot().active) return;
          core.api.gm_terrain_clear(pointer);
          identifiers.clear();
          nextIdentifier = 1;
          capture(null, undefined);
          return;
        }
        const nextIds = new Map<string, number>();
        let proposedIdentifier = nextIdentifier;
        const sameSource =
          state.observer.getSnapshot().sourceId === set.sourceId;
        if ('tiles' in set) {
          records = core.allocate(8);
          check();
          if (
            !core.api.gm_terrain_prepared_apply(
              pointer,
              prepared.nativePrepared,
              Number(sameSource),
              Number(set.retainPrevious),
              nextIdentifier,
              set.minimumMeters,
              set.maximumMeters,
              records
            )
          )
            throw new Error(
              'Terrain hierarchy, retained bounds or allocation budget is invalid.'
            );
          // The native candidate is consumed. Publish identities before scratch
          // release or metadata observation can fail; no input borrow remains.
          identifiers = nextIds;
          nextIdentifier = new Float64Array(core.memory.buffer, records, 1)[0];
          core.meter?.work('terrainPreparedResultBytes', 8);
          capture(set, prepared.origin);
          return;
        }
        for (const entry of set.entries) {
          const id = sameSource
            ? entry.identity[0]
              ? core.api.gm_terrain_entry_key(pointer, ...entry.identity) ||
                undefined
              : identifiers.get(entry.id)
            : undefined;
          check();
          if (!id && proposedIdentifier > 0xffffffff)
            throw new RangeError('Terrain identity space exhausted.');
          nextIds.set(entry.id, id ?? proposedIdentifier++);
        }
        records = core.allocate(Math.max(8, set.entries.length * 64));
        check();
        core.meter?.work('gridCollectionInputBytes', set.entries.length * 64);
        const boundsPointer = records + set.entries.length * 16;
        const identitiesPointer = records + set.entries.length * 48;
        for (let i = 0; i < set.entries.length; i++) {
          const entry = set.entries[i];
          check();
          core
            .integers(records + i * 16, 4)
            .set([
              nextIds.get(entry.id)!,
              entry.parentId === null ? 0 : nextIds.get(entry.parentId)!,
              entry.level,
              entry.pointer,
            ]);
          check();
          core
            .doubles(boundsPointer + i * 32, 4)
            .set([
              entry.bounds.west,
              entry.bounds.north,
              entry.bounds.east,
              entry.bounds.south,
            ]);
          check();
          core.integers(identitiesPointer + i * 16, 4).set(entry.identity);
        }
        check();
        if (
          !core.api.gm_terrain_replace_identified_set(
            pointer,
            records,
            boundsPointer,
            identitiesPointer,
            set.entries.length,
            Number(set.retainPrevious && sameSource),
            set.minimumMeters,
            set.maximumMeters
          )
        )
          throw new Error(
            'Terrain hierarchy, retained bounds or allocation budget is invalid.'
          );
        // Native success owns all candidates. Mark the transfer before any later
        // operation can throw, including scratch release and state publication.
        for (const entry of set.entries) entry.pointer = 0;
        identifiers = nextIds;
        nextIdentifier = proposedIdentifier;
        capture(set, prepared.origin);
      } finally {
        prepared.status = 'closed';
        try {
          prepared.release();
        } finally {
          if (records) core.api.free(records);
        }
      }
    },
    /** Samples longitude and latitude planes; statuses are base=0, valid=1, NoData=2, outside=3, previous=4, parent=5, parent-previous=6. */
    sample: (
      coordinates: Float64Array
    ): { heights: Float64Array; statuses: Uint8Array } => {
      active();
      if (
        !(coordinates instanceof Float64Array) ||
        coordinates.length % 2 ||
        coordinates.length > maximumSamples * 2 ||
        !coordinates.every(Number.isFinite)
      )
        throw new RangeError(
          'Expected bounded finite longitude/latitude planes.'
        );
      const count = coordinates.length / 2;
      if (!count)
        return { heights: new Float64Array(), statuses: new Uint8Array() };
      const copied = coordinates.slice();
      const input = core.allocate(count * 25),
        heights = input + count * 16,
        statuses = heights + count * 8;
      try {
        new Float64Array(core.memory.buffer, input, count * 2).set(copied);
        if (
          !core.api.gm_terrain_sample_many(
            pointer,
            input,
            count,
            heights,
            statuses
          )
        )
          throw new Error('Terrain sampling failed.');
        return {
          heights: new Float64Array(core.memory.buffer, heights, count).slice(),
          statuses: new Uint8Array(core.memory.buffer, statuses, count).slice(),
        };
      } finally {
        core.api.free(input);
      }
    },
    /** Releases native data before notifying observers of disposal. */
    dispose: (): void => {
      if (!pointer) return;
      core.api.gm_terrain_destroy(pointer);
      pointer = 0;
      identifiers.clear();
      state.set(
        Object.freeze({
          ...state.observer.getSnapshot(),
          active: false,
          sourceId: null,
          gridId: null,
          dataRevision: null,
          minimumMeters: null,
          maximumMeters: null,
          validSamples: 0,
          gridCount: 0,
          previousGridCount: 0,
          minimumBoundMeters: 0,
          maximumBoundMeters: 0,
          allocatedBytes: 0,
          disposed: true,
        })
      );
      state.dispose();
    },
  };
  transfers.set(owner, () => {
    const result = { pointer, identifiers, nextIdentifier };
    pointer = 0;
    return result;
  });
  return owner;
};

/** Shared native terrain owner. */
export type Terrain = ReturnType<typeof createTerrain>;
