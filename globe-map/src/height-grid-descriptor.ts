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

/** Fixed geometry and sample metadata for a validated drawing descriptor. */
export interface NativeHeightGridDescriptorInfo extends ElevationGridGeometry {
  /** Stored columns, including the halo. */
  readonly stride: number;
  /** Stored rows, including the halo. */
  readonly rows: number;
  /** Total stored cells. */
  readonly count: number;
  /** Cells with a valid height. */
  readonly validCount: number;
  /** Minimum valid sample, or zero for an all-missing payload. */
  readonly minimum: number;
  /** Maximum valid sample, or zero for an all-missing payload. */
  readonly maximum: number;
  /** Shared Float32 and validity bytes; not exclusive descriptor storage. */
  readonly payloadBytes: number;
}

/** One untransferred native drawing descriptor sharing immutable samples. */
export interface NativeHeightGridDescriptor {
  /** @returns Independent geometry and metadata, without reading sample arrays. */
  readonly info: () => NativeHeightGridDescriptorInfo;
  /** @returns An independently disposable descriptor on the same heap.
   * @remarks Copies only validated metadata and shares the payload without
   * another sample scan. Each descriptor owns one sample reference. */
  readonly retain: () => NativeHeightGridDescriptor;
  /** Closes this descriptor immediately; repeated calls are harmless.
   * @remarks Native destruction waits for any active synchronous borrow.
   * Other operations reject a closed or currently borrowed descriptor. */
  readonly dispose: () => void;
}

interface DescriptorHandle {
  readonly memory: WebAssembly.Memory;
  readonly run: ReturnType<typeof borrowedOwner>['run'];
  readonly info: NativeHeightGridDescriptorInfo;
}
const handles = new WeakMap<NativeHeightGridDescriptor, DescriptorHandle>();

const copyInfo = (
  info: NativeHeightGridDescriptorInfo
): NativeHeightGridDescriptorInfo => ({
  ...info,
  bounds: { ...info.bounds },
});

const handleFor = (
  core: CoordinateCore,
  descriptor: NativeHeightGridDescriptor
): DescriptorHandle => {
  const handle = handles.get(descriptor);
  if (!handle) throw new Error('Invalid height grid descriptor.');
  if (handle.memory !== core.memory)
    throw new Error('Height grid descriptor belongs to another heap.');
  return handle;
};

/** Adopts an independent, validated native descriptor without scanning samples.
 * @param core Descriptor's heap and instrumentation facade.
 * @param pointer Owned, untransferred descriptor returned by an internal C call.
 * @param info Detached fixed metadata matching the descriptor; never mutate it.
 * @param checkCaller Checks the borrowing owner before publishing the new lease.
 * @returns An independently disposable descriptor, with no extra native retain.
 * @remarks This function owns pointer on entry, including registration failure
 * or reentrant caller disposal. The caller must not destroy that pointer again. */
export const adoptHeightGridDescriptor = (
  core: CoordinateCore,
  pointer: number,
  info: NativeHeightGridDescriptorInfo,
  checkCaller: () => number
): NativeHeightGridDescriptor => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_height_grid_destroy(current)
  );
  const descriptor: NativeHeightGridDescriptor = {
    info: () => owner.run(() => copyInfo(info)),
    retain: () =>
      owner.run((current, check) => {
        const cloned = core.api.gm_height_grid_clone_shared(current);
        if (!cloned) {
          check();
          throw new Error(
            'Height grid clone allocation or reference rejected.'
          );
        }
        // Adoption owns the clone before checking reentrant closure; its failure
        // path destroys exactly this new descriptor, never the original owner.
        return adoptHeightGridDescriptor(core, cloned, info, check);
      }),
    dispose: owner.dispose,
  };
  try {
    checkCaller();
    handles.set(descriptor, { memory: core.memory, run: owner.run, info });
    checkCaller();
    owner.available();
    return descriptor;
  } catch (error) {
    handles.delete(descriptor);
    owner.dispose();
    throw error;
  }
};

/** Creates a validated drawing descriptor without copying immutable samples.
 * @param core Consumer's facade on the samples' heap.
 * @param samples Exact live completed sample lease.
 * @param geometry Interior dimensions, projection, placement, halo and bounds.
 * @returns Independent descriptor retaining the samples once.
 * @throws RangeError for invalid geometry or stored dimensions; Error for an
 * invalid owner, interrupted bounds transfer or native construction rejection.
 * @remarks Native construction synchronously validates drawing radius, projected
 * axes and derivatives. Its NULL does not distinguish validation, reference
 * exhaustion and allocation failure. Only 32 bounds bytes cross the input
 * boundary; fixed metadata preserves sample extrema, including signed zero. */
export const createHeightGridDescriptor = (
  core: CoordinateCore,
  samples: ElevationSamples,
  geometry: ElevationGridGeometry
): NativeHeightGridDescriptor => {
  const snapshot = snapshotGeometry(geometry, false);
  let candidate = 0;
  try {
    return withElevationSamples(core, samples, (pointer, check) => {
      const address = core.api.gm_elevation_samples_info(pointer);
      check();
      if (!address) throw new Error('Height grid samples are not complete.');
      const data = new Float64Array(core.memory.buffer, address, 8);
      const stride = snapshot.width + 2 * snapshot.halo,
        rows = snapshot.height + 2 * snapshot.halo;
      if (data[0] !== stride || data[1] !== rows)
        throw new RangeError(
          'Height grid sample dimensions do not match geometry.'
        );
      const info: NativeHeightGridDescriptorInfo = {
        ...snapshot,
        stride,
        rows,
        count: data[2],
        validCount: data[3],
        minimum: data[4],
        maximum: data[5],
        payloadBytes: data[6],
      };
      const bounds = core.allocate(32);
      try {
        check();
        const view = new Float64Array(core.memory.buffer, bounds, 4);
        const { west, north, east, south } = snapshot.bounds;
        view.set([west, north, east, south]);
        check();
        if (view.buffer !== core.memory.buffer)
          throw new Error(
            'Elevation heap changed during height grid bounds transfer.'
          );
        candidate = core.api.gm_height_grid_from_samples(
          pointer,
          snapshot.width,
          snapshot.height,
          snapshot.tilingScheme === 'web-mercator' ? 0 : 1,
          snapshot.sampleLocation === 'nodes' ? 0 : 1,
          snapshot.halo,
          bounds
        );
        check();
        if (!candidate)
          throw new Error(
            'Height grid allocation, validation or reference rejected.'
          );
      } finally {
        core.api.free(bounds);
      }
      // The scratch finalizer can also reenter. Keep ownership here until its
      // release and the last input check finish, then transfer it to adoption.
      check();
      const owned = candidate;
      candidate = 0;
      return adoptHeightGridDescriptor(core, owned, info, check);
    });
  } catch (error) {
    if (candidate) core.api.gm_height_grid_destroy(candidate);
    throw error;
  }
};

/** Reads fixed descriptor metadata through its private ownership registration.
 * @param core Consumer's heap/facade. @param descriptor Exact live descriptor lease.
 * @returns Independent metadata, without relying on an overridable public method.
 * @throws Error for a forged, foreign, busy or disposed lease. */
export const getHeightGridDescriptorInfo = (
  core: CoordinateCore,
  descriptor: NativeHeightGridDescriptor
): NativeHeightGridDescriptorInfo => {
  const handle = handleFor(core, descriptor);
  return handle.run(() => copyInfo(handle.info));
};

/** Borrows every distinct descriptor through one synchronous candidate preparation.
 * @param core Consumer's facade on the same heap.
 * @param descriptors Input leases; repeated leases share one borrow, not one clone.
 * @param operation Receives a borrowed pointer for each input position and a
 * liveness check. The consumer must record owned clones before invoking check.
 * @returns The operation result after every borrow's final liveness check.
 * @remarks No native allocation or retain occurs here. Disposing an input makes
 * the operation fail while deferring its native release until the borrow ends.
 * Keep candidate cleanup outside this call: a final check can reject its result.
 * Never transfer a borrowed pointer itself or publish a live-scene mutation here. */
export const withHeightGridDescriptors = <T>(
  core: CoordinateCore,
  descriptors: readonly NativeHeightGridDescriptor[],
  operation: (pointers: readonly number[], check: () => void) => T
): T => {
  const unique = [...new Set(descriptors)],
    inputs = unique.map((descriptor) => handleFor(core, descriptor)),
    indices = descriptors.map((descriptor) => unique.indexOf(descriptor)),
    pointers = new Array<number>(unique.length),
    checks = new Array<() => number>(unique.length);
  const check = (): void => {
    for (const current of checks) current();
  };
  const enter = (index: number): T => {
    if (index === inputs.length)
      return operation(
        indices.map((position) => pointers[position]),
        check
      );
    return inputs[index].run((pointer, current) => {
      pointers[index] = pointer;
      checks[index] = current;
      return enter(index + 1);
    });
  };
  return enter(0);
};
