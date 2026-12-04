// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import {
  borrowedOwner,
  withElevationSamples,
  type ElevationSamples,
} from './elevation-decoding.ts';
import {
  snapshotGeometry,
  type ElevationGridGeometry,
} from './elevation-processing.ts';
import {
  adoptHeightGridDescriptor,
  type NativeHeightGridDescriptor,
  type NativeHeightGridDescriptorInfo,
} from './height-grid-descriptor.ts';

/** Common interpretation of normalized, halo-free XYZ tile interiors. */
export interface ElevationTileGeometry {
  /** Interior columns, from two through 1024. */
  readonly width: number;
  /** Interior rows, from two through 1024. */
  readonly height: number;
  /** Projection used for bounds and horizontal tile wrapping. */
  readonly tilingScheme: ElevationGridGeometry['tilingScheme'];
  /** Nodes need no halo; cell centres acquire a two-cell neighbor halo. */
  readonly sampleLocation: ElevationGridGeometry['sampleLocation'];
}

/** One ordered tile input; geographic bounds are preserved without recomputation.
 * @typeParam Samples Opaque input lease used by the internal or public factory. */
export interface ElevationTileInput<Samples = ElevationSamples> {
  /** XYZ zoom, zero through 22. */
  readonly z: number;
  /** Horizontal XYZ coordinate in the selected projection. */
  readonly x: number;
  /** Vertical XYZ coordinate; tiles beyond polar rows are unavailable. */
  readonly y: number;
  /** Geographic bounds, retaining signed zero exactly. */
  readonly bounds: ElevationGridGeometry['bounds'];
  /** Completed normalized interior, or null for an unavailable tile. */
  readonly samples: Samples | null;
}

/** Independent fixed-size metadata for a native tile candidate. */
export interface ElevationTilesInfo extends ElevationTileGeometry {
  /** Input and output row count, including unavailable rows. */
  readonly tileCount: number;
  /** Ordered rows completed by step. */
  readonly preparedTiles: number;
  /** Zero pending, one complete, or minus three for latched preparation failure. */
  readonly status: 0 | 1 | -3;
  /** Rows without an input owner. */
  readonly missingInputs: number;
  /** Interiors with at least one valid sample. */
  readonly validInputs: number;
  /** Valid samples in all input interiors. */
  readonly inputValidSamples: number;
  /** Prepared rows with output descriptors. */
  readonly outputGrids: number;
  /** Valid samples in prepared outputs, including halos. */
  readonly outputValidSamples: number;
  /** Reusable descriptors cloned by create, even before step processes them. */
  readonly reusedGrids: number;
  /** Attempted new drawing descriptor validations, including rejected attempts. */
  readonly descriptorValidations: number;
  /** Successfully created halo jobs. */
  readonly haloGrids: number;
  /** Interior cells copied by halo jobs. */
  readonly copiedInterior: number;
  /** Boundary cells copied by halo jobs. */
  readonly copiedBoundary: number;
  /** Planned output charge, including unavailable rows; not physical storage. */
  readonly logicalPayloadBytes: number;
  /** Input reference charge; shared payloads can appear repeatedly. */
  readonly inputReferenceBytes: number;
  /** Exclusive snapshot metadata bytes, excluding child owners and payloads. */
  readonly metadataBytes: number;
}

/** Independent metadata for one ordered tile, without sample-array readback. */
export interface ElevationTileInfo {
  /** Input XYZ zoom. */
  readonly z: number;
  /** Input XYZ horizontal coordinate. */
  readonly x: number;
  /** Input XYZ vertical coordinate. */
  readonly y: number;
  /** Closest selected ancestor row, including unavailable rows, or minus one. */
  readonly parentIndex: number;
  /** Detached geographic bounds. */
  readonly bounds: ElevationGridGeometry['bounds'];
  /** Whether step has completed this row. */
  readonly prepared: boolean;
  /** Whether an input owner was supplied. */
  readonly hasInput: boolean;
  /** Valid cells in the input interior. */
  readonly inputValidCount: number;
  /** Whether a prepared output descriptor exists. */
  readonly hasOutput: boolean;
  /** Valid output cells, including halo, or zero before preparation. */
  readonly outputValidCount: number;
  /** Whether create cloned a compatible previous descriptor. */
  readonly reused: boolean;
  /** Planned halo: zero for nodes, two for cell centres. */
  readonly halo: 0 | 2;
  /** Planned stored columns. */
  readonly stride: number;
  /** Planned stored rows. */
  readonly rows: number;
  /** Planned stored cells, including the halo and unavailable rows. */
  readonly count: number;
  /** Prepared minimum, or zero before preparation/all-missing output. */
  readonly minimum: number;
  /** Prepared maximum, or zero before preparation/all-missing output. */
  readonly maximum: number;
}

/** Independent preparation and lifetime of an ordered native tile snapshot. */
export interface ElevationTiles {
  /** @param maxSamples Positive uint32 halo-copy budget.
   * @returns Whether the entire snapshot is complete.
   * @throws RangeError for an invalid budget; Error for a latched failure.
   * @remarks Only halo writes use the budget. Each call attempts at most one
   * new descriptor's synchronous sample validation. Recreate a failed candidate. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Detached settings, progress and accounting; available after failure. */
  readonly info: () => ElevationTilesInfo;
  /** @returns At most 64 detached metadata rows, including pending/failed progress. */
  readonly entries: () => readonly ElevationTileInfo[];
  /** @param index Zero-based row index.
   * @returns A new independent descriptor, or null for an unavailable input row.
   * @throws RangeError for an invalid index; Error before completion or on rejection.
   * @remarks No sample readback or revalidation. Each successful call owns one
   * clone, surviving snapshot disposal. Failure never changes the snapshot. */
  readonly getGrid: (index: number) => NativeHeightGridDescriptor | null;
  /** Immediately closes this snapshot, deferring native destruction until any
   * active synchronous borrow ends. Idempotent; other operations reject reentry. */
  readonly dispose: () => void;
}

const uint = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** Copies and validates fixed tile metadata before native allocation or borrowing.
 * @typeParam T Opaque sample lease, preserved by identity without inspection.
 * @param input Common tile geometry. @param rows Ordered inputs, at most 64.
 * @returns Plain detached geometry and rows, reading each caller property once.
 * @throws RangeError for invalid geometry, XYZ, bounds, duplicates or logical budget.
 * @remarks Does not validate sample ownership or read arrays. Inputs must already
 * be normalized halo-free interiors; samples have no geographic provenance tag. */
export const snapshotElevationTiles = <T>(
  input: ElevationTileGeometry,
  rows: readonly ElevationTileInput<T>[]
): { geometry: ElevationTileGeometry; entries: ElevationTileInput<T>[] } => {
  if (!input || typeof input !== 'object' || !Array.isArray(rows))
    throw new RangeError('Invalid elevation tile metadata.');
  const { width, height, tilingScheme, sampleLocation } = input;
  const count = rows.length;
  if (
    !uint(width) ||
    width < 2 ||
    width > 1024 ||
    !uint(height) ||
    height < 2 ||
    height > 1024 ||
    (tilingScheme !== 'web-mercator' && tilingScheme !== 'equirectangular') ||
    (sampleLocation !== 'nodes' && sampleLocation !== 'cell-centers') ||
    !uint(count) ||
    count > 64
  )
    throw new RangeError('Invalid elevation tile geometry or row count.');
  const geometry = { width, height, tilingScheme, sampleLocation };
  const halo = sampleLocation === 'cell-centers' ? 2 : 0;
  if (count * (width + 2 * halo) * (height + 2 * halo) * 5 > 24 * 1024 * 1024)
    throw new RangeError('Elevation tiles exceed the logical payload budget.');
  const entries: ElevationTileInput<T>[] = [];
  for (let i = 0; i < count; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object')
      throw new RangeError('Invalid elevation tile row.');
    const { z, x, y, bounds, samples } = row;
    if (
      !uint(z) ||
      z > 22 ||
      !uint(x) ||
      x >= 2 ** z * (tilingScheme === 'equirectangular' ? 2 : 1) ||
      !uint(y) ||
      y >= 2 ** z
    )
      throw new RangeError('Invalid elevation tile coordinates.');
    if (
      entries.some(
        (previous) => previous.z === z && previous.x === x && previous.y === y
      )
    )
      throw new RangeError('Duplicate elevation tile coordinates.');
    const snapshot = snapshotGeometry({ ...geometry, halo: 0, bounds }, false);
    entries.push({ z, x, y, bounds: snapshot.bounds, samples });
  }
  return { geometry, entries };
};

interface TilesHandle {
  readonly memory: WebAssembly.Memory;
  readonly run: ReturnType<typeof borrowedOwner>['run'];
}
const handles = new WeakMap<ElevationTiles, TilesHandle>();

/** Borrows one genuine same-heap tile snapshot for synchronous native composition.
 * @param core Destination facade. @param tiles Exact live input lease.
 * @param operation Consumer of the pointer and its liveness check.
 * @returns Consumer result after the final borrow check succeeds.
 * @remarks Rejects foreign, closed or busy leases. Independently allocated results
 * must have an outer owner to release them if an end-of-borrow check throws. */
export const withElevationTiles = <T>(
  core: CoordinateCore,
  tiles: ElevationTiles,
  operation: (pointer: number, check: () => number) => T
): T => {
  const handle = handles.get(tiles);
  if (!handle) throw new Error('Invalid elevation tiles owner.');
  if (handle.memory !== core.memory)
    throw new Error('Elevation tiles belong to another heap.');
  return handle.run(operation);
};

const readInfo = (
  core: CoordinateCore,
  pointer: number,
  check: () => number
): ElevationTilesInfo => {
  const address = core.api.gm_elevation_tiles_info(pointer);
  check();
  if (!address) throw new Error('Elevation tiles metadata is unavailable.');
  const v = new Float64Array(core.memory.buffer, address, 20);
  return {
    width: v[0],
    height: v[1],
    tilingScheme: v[2] === 0 ? 'web-mercator' : 'equirectangular',
    sampleLocation: v[3] === 0 ? 'nodes' : 'cell-centers',
    tileCount: v[4],
    preparedTiles: v[5],
    status: v[6] as 0 | 1 | -3,
    missingInputs: v[7],
    validInputs: v[8],
    inputValidSamples: v[9],
    outputGrids: v[10],
    outputValidSamples: v[11],
    reusedGrids: v[12],
    descriptorValidations: v[13],
    haloGrids: v[14],
    copiedInterior: v[15],
    copiedBoundary: v[16],
    logicalPayloadBytes: v[17],
    inputReferenceBytes: v[18],
    metadataBytes: v[19],
  };
};

const readEntry = (
  core: CoordinateCore,
  pointer: number,
  index: number,
  check: () => number
): ElevationTileInfo => {
  const address = core.api.gm_elevation_tiles_tile_info(pointer, index);
  check();
  if (!address) throw new Error('Elevation tile metadata is unavailable.');
  const v = new Float64Array(core.memory.buffer, address, 20);
  return {
    z: v[0],
    x: v[1],
    y: v[2],
    parentIndex: v[3],
    bounds: { west: v[4], north: v[5], east: v[6], south: v[7] },
    prepared: !!v[8],
    hasInput: !!v[9],
    inputValidCount: v[10],
    hasOutput: !!v[11],
    outputValidCount: v[12],
    reused: !!v[13],
    halo: v[14] as 0 | 2,
    stride: v[15],
    rows: v[16],
    count: v[17],
    minimum: v[18],
    maximum: v[19],
  };
};

/** Adopts one independently owned native tile snapshot.
 * @param core Snapshot heap and facade. @param pointer Transferred native owner.
 * @param checkCaller Checks the creating operation before publication.
 * @returns A registered independent lease.
 * @remarks Ownership transfers on entry, including registration failure. Callers
 * must also dispose a returned lease if their later outer borrow checks fail. */
export const adoptElevationTiles = (
  core: CoordinateCore,
  pointer: number,
  checkCaller: () => void
): ElevationTiles => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_tiles_destroy(current)
  );
  const result: ElevationTiles = {
    step: (budget) =>
      owner.run((current, check) => {
        if (!uint(budget) || !budget)
          throw new RangeError('Invalid elevation tile sample budget.');
        const status = core.api.gm_elevation_tiles_step(current, budget);
        check();
        if (status === 0 || status === 1) return status === 1;
        if (status === -3)
          throw new Error(
            'Elevation tile preparation failed; recreate the candidate to retry.'
          );
        throw new Error('Invalid elevation tile call state.');
      }),
    info: () => owner.run((current, check) => readInfo(core, current, check)),
    entries: () =>
      owner.run((current, check) => {
        const info = readInfo(core, current, check),
          entries: ElevationTileInfo[] = [];
        for (let index = 0; index < info.tileCount; index++)
          entries.push(readEntry(core, current, index, check));
        return entries;
      }),
    getGrid: (index) =>
      owner.run((current, check) => {
        const info = readInfo(core, current, check);
        if (!uint(index) || index >= info.tileCount)
          throw new RangeError('Invalid elevation tile index.');
        if (info.status !== 1)
          throw new Error('Elevation tiles are not complete.');
        const entry = readEntry(core, current, index, check);
        if (!entry.hasOutput) return null;
        const metadata: NativeHeightGridDescriptorInfo = {
          width: info.width,
          height: info.height,
          tilingScheme: info.tilingScheme,
          sampleLocation: info.sampleLocation,
          halo: entry.halo,
          bounds: entry.bounds,
          stride: entry.stride,
          rows: entry.rows,
          count: entry.count,
          validCount: entry.outputValidCount,
          minimum: entry.minimum,
          maximum: entry.maximum,
          payloadBytes: entry.count * 5,
        };
        const candidate = core.api.gm_elevation_tiles_clone_grid(
          current,
          index
        );
        if (!candidate) {
          check();
          throw new Error(
            'Elevation tile descriptor allocation or reference rejected.'
          );
        }
        // Adoption takes ownership before a liveness/registration check can throw.
        return adoptHeightGridDescriptor(core, candidate, metadata, check);
      }),
    dispose: owner.dispose,
  };
  try {
    checkCaller();
    handles.set(result, { memory: core.memory, run: owner.run });
    checkCaller();
    owner.available();
    return result;
  } catch (error) {
    handles.delete(result);
    owner.dispose();
    throw error;
  }
};

/** Creates an independent native candidate from normalized tile interiors.
 * @param core Consumer's heap and instrumentation facade.
 * @param geometry Common dimensions, projection and sample placement.
 * @param input Ordered XYZ rows; null samples reserve an unavailable output row.
 * @param previous Exact completed snapshot on this heap, or null. Different
 * settings are accepted without reuse. It is borrowed only during construction.
 * @returns A pending snapshot retaining every supplied row independently.
 * @throws RangeError for invalid fixed metadata/dimensions; Error for invalid
 * ownership, reference/allocation rejection or interrupted metadata transfer.
 * @remarks All caller metadata is copied before borrowing. Repeated exact leases
 * share one borrow; distinct leases sharing a payload are borrowed separately.
 * The native owner retains inputs and clones reused descriptors, so no JS sample
 * arrays, input leases or previous owner are retained by this wrapper. */
export const createElevationTiles = (
  core: CoordinateCore,
  geometry: ElevationTileGeometry,
  input: readonly ElevationTileInput[],
  previous: ElevationTiles | null
): ElevationTiles => {
  const snapshot = snapshotElevationTiles(geometry, input),
    { entries } = snapshot;
  const unique: ElevationSamples[] = [],
    indices = entries.map((entry) => {
      if (entry.samples === null) return -1;
      const index = unique.indexOf(entry.samples);
      if (index >= 0) return index;
      unique.push(entry.samples);
      return unique.length - 1;
    });
  const checks: (() => number)[] = [],
    pointers: number[] = [];
  const checkAll = (): void => {
    for (const check of checks) check();
  };
  let candidate = 0;
  const create = (old: number): void => {
    const { width, height, tilingScheme, sampleLocation } = snapshot.geometry;
    for (const pointer of pointers) {
      const address = core.api.gm_elevation_samples_info(pointer);
      checkAll();
      if (!address) throw new Error('Elevation tile samples are not complete.');
      const info = new Float64Array(core.memory.buffer, address, 8);
      if (info[0] !== width || info[1] !== height)
        throw new RangeError(
          'Elevation tile sample dimensions do not match geometry.'
        );
    }
    const count = entries.length,
      storage = count ? core.allocate(count * 48) : 0;
    try {
      checkAll();
      if (count) {
        const transfer = (
          view: Float64Array | Uint32Array,
          values: readonly number[]
        ): void => {
          view.set(values);
          checkAll();
          if (view.buffer !== core.memory.buffer)
            throw new Error(
              'Elevation heap changed during tile metadata transfer.'
            );
        };
        transfer(
          new Float64Array(core.memory.buffer, storage, count * 4),
          entries.flatMap(({ bounds }) => [
            bounds.west,
            bounds.north,
            bounds.east,
            bounds.south,
          ])
        );
        transfer(
          new Uint32Array(core.memory.buffer, storage + count * 32, count * 3),
          entries.flatMap(({ z, x, y }) => [z, x, y])
        );
        transfer(
          new Uint32Array(core.memory.buffer, storage + count * 44, count),
          indices.map((index) => (index < 0 ? 0 : pointers[index]))
        );
      }
      // Keep candidate ownership outside every borrowed scope and scratch cleanup.
      candidate = core.api.gm_elevation_tiles_create(
        old,
        width,
        height,
        tilingScheme === 'web-mercator' ? 0 : 1,
        sampleLocation === 'nodes' ? 0 : 1,
        storage + count * 32,
        storage,
        storage + count * 44,
        count
      );
      checkAll();
      if (!candidate)
        throw new Error(
          'Elevation tiles allocation, validation or reference rejected.'
        );
    } finally {
      if (storage) core.api.free(storage);
    }
    checkAll();
  };
  const borrow = (index: number, old: number): void => {
    if (index === unique.length) {
      create(old);
      return;
    }
    withElevationSamples(core, unique[index], (pointer, check) => {
      pointers[index] = pointer;
      checks.push(check);
      borrow(index + 1, old);
    });
  };
  try {
    if (previous === null) borrow(0, 0);
    else {
      const handle = handles.get(previous);
      if (!handle) throw new Error('Invalid previous elevation tiles owner.');
      if (handle.memory !== core.memory)
        throw new Error('Previous elevation tiles belong to another heap.');
      handle.run((pointer, check) => {
        checks.push(check);
        if (readInfo(core, pointer, check).status !== 1)
          throw new Error('Previous elevation tiles are not complete.');
        borrow(0, pointer);
      });
    }
    checkAll();
    const owned = candidate;
    candidate = 0;
    return adoptElevationTiles(core, owned, checkAll);
  } catch (error) {
    if (candidate) core.api.gm_elevation_tiles_destroy(candidate);
    throw error;
  }
};
