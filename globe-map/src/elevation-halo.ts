// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import {
  adoptSamples,
  borrowedOwner,
  withElevationSamples,
  type ElevationSamples,
} from './elevation-decoding.ts';

/** Independent fixed-size progress for a two-cell halo candidate. */
export interface ElevationHaloInfo {
  /** Interior columns, excluding the halo. */
  readonly width: number;
  /** Interior rows, excluding the halo. */
  readonly height: number;
  /** Stored columns, including two cells on each side. */
  readonly stride: number;
  /** Stored rows, including two cells on each side. */
  readonly rows: number;
  /** Total stored cells. */
  readonly count: number;
  /** Interior cells copied so far, including missing cells. */
  readonly copiedInterior: number;
  /** Border cells copied so far, including missing cells. */
  readonly copiedBoundary: number;
  /** Zero pending, one complete. */
  readonly status: 0 | 1;
  /** Whether the completed reference has been transferred. */
  readonly taken: boolean;
}

/** Incremental halo construction retaining a fixed set of directional inputs. */
export interface ElevationHalo {
  /** @param maxSamples Positive uint32 output-cell budget.
   * @returns Whether all interior and boundary cells have been copied.
   * @throws RangeError for an invalid budget; Error after take or disposal. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns A small independent progress snapshot, also available after take. */
  readonly info: () => ElevationHaloInfo;
  /** @returns A completed sample lease with stored width/height including the halo.
   * @remarks Transfers once without JS array readback. Registration failure
   * releases the transferred reference and leaves this job taken. */
  readonly take: () => ElevationSamples;
  /** Cancels or closes this job; taken samples remain independent.
   * @remarks Idempotent. Native release waits for an active synchronous borrow;
   * other operations immediately reject a closed or busy job. */
  readonly dispose: () => void;
}

const haloOwner = (core: CoordinateCore, pointer: number): ElevationHalo => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_halo_destroy(current)
  );
  let taken = false;
  return {
    step: (maxSamples) =>
      owner.run((current, check) => {
        if (taken)
          throw new Error('Elevation halo samples have already been taken.');
        if (
          !Number.isInteger(maxSamples) ||
          maxSamples <= 0 ||
          maxSamples > 0xffffffff
        )
          throw new RangeError('Invalid elevation halo sample budget.');
        const status = core.api.gm_elevation_halo_step(current, maxSamples);
        check();
        if (status === 0 || status === 1) return status === 1;
        throw new Error('Invalid elevation halo call state.');
      }),
    info: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_halo_info(current);
        check();
        if (!address)
          throw new Error('Elevation halo metadata is unavailable.');
        const values = new Float64Array(core.memory.buffer, address, 9);
        return {
          width: values[0],
          height: values[1],
          stride: values[2],
          rows: values[3],
          count: values[4],
          copiedInterior: values[5],
          copiedBoundary: values[6],
          status: values[7] as 0 | 1,
          taken: !!values[8],
        };
      }),
    take: () =>
      owner.run((current, check) => {
        if (taken)
          throw new Error('Elevation halo samples have already been taken.');
        const result = core.api.gm_elevation_halo_take(current);
        if (!result) {
          check();
          throw new Error('Elevation halo samples are not complete.');
        }
        taken = true;
        return adoptSamples(core, result, check);
      }),
    dispose: owner.dispose,
  };
};

/** Starts bounded two-cell halo construction without reading sample arrays.
 * @param core Consumer's heap and instrumentation facade.
 * @param input Nine directional interiors from north-west to south-east, with
 * a required centre and null for unavailable neighbors. Each non-null entry
 * must be an exact completed lease on this heap with matching dimensions.
 * @returns Owned job retaining each occupied direction independently.
 * @throws RangeError for invalid slot shape or dimensions; Error for invalid
 * ownership, reference exhaustion, allocation or interrupted pointer transfer.
 * @remarks Inputs are already-normalized, halo-free cell-centre interiors.
 * Samples carries no geographic tags; the caller must bypass nodes and local
 * grids with an existing halo, and select same-zoom neighbors with polar/wrap
 * rules. Axes must each have at least two cells, interior count at most
 * 1,048,576, and stored halo count at most 1,056,784. Matching lease objects
 * share one borrow scope, while C retains each of their occupied directions. */
export const createElevationHalo = (
  core: CoordinateCore,
  input: readonly (ElevationSamples | null)[]
): ElevationHalo => {
  if (!Array.isArray(input) || input.length !== 9)
    throw new RangeError('Elevation halo requires nine directional slots.');
  // Read each caller-controlled element exactly once, before borrowing owners.
  const slots: (ElevationSamples | null)[] = [];
  for (let i = 0; i < 9; i++) slots.push(input[i]);
  if (slots[4] == null)
    throw new RangeError('Elevation halo requires a central sample owner.');
  const owners: ElevationSamples[] = [];
  const indices = slots.map((sample) => {
    if (sample === null) return -1;
    const existing = owners.indexOf(sample);
    if (existing >= 0) return existing;
    owners.push(sample);
    return owners.length - 1;
  });
  const pointers: number[] = [];
  const checks: (() => number)[] = [];
  const checkAll = (): void => {
    for (const check of checks) check();
  };
  let pointer = 0;
  const borrow = (index: number): void => {
    if (index < owners.length) {
      withElevationSamples(core, owners[index], (current, check) => {
        pointers[index] = current;
        checks.push(check);
        borrow(index + 1);
        check();
      });
      return;
    }
    let width = 0,
      height = 0;
    for (const current of pointers) {
      const address = core.api.gm_elevation_samples_info(current);
      checkAll();
      if (!address) throw new Error('Elevation halo samples are not complete.');
      const values = new Float64Array(core.memory.buffer, address, 8);
      if (!width) {
        width = values[0];
        height = values[1];
      }
      if (values[0] !== width || values[1] !== height)
        throw new RangeError('Elevation halo input dimensions differ.');
    }
    if (
      width < 2 ||
      height < 2 ||
      width * height > 1048576 ||
      (width + 4) * (height + 4) > 1056784
    )
      throw new RangeError(
        'Elevation halo dimensions exceed the supported range.'
      );
    const storage = core.allocate(36);
    try {
      checkAll();
      const table = new Uint32Array(core.memory.buffer, storage, 9);
      table.set(indices.map((i) => (i < 0 ? 0 : pointers[i])));
      checkAll();
      if (table.buffer !== core.memory.buffer)
        throw new Error('Elevation heap changed during halo pointer transfer.');
      // Store ownership before any liveness check can throw. Outer cleanup must
      // still destroy this candidate when an input closes during native adoption.
      pointer = core.api.gm_elevation_halo_create(storage);
      checkAll();
      if (!pointer)
        throw new Error('Elevation halo reference or allocation rejected.');
    } finally {
      core.api.free(storage);
    }
  };
  try {
    borrow(0);
    return haloOwner(core, pointer);
  } catch (error) {
    if (pointer) core.api.gm_elevation_halo_destroy(pointer);
    throw error;
  }
};
