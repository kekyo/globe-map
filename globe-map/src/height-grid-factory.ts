// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import { heightGridSamplesFromRows } from './height-grid-rows.ts';
import { createElevationPng } from './elevation-png-decoding.ts';
import { createElevationJson } from './elevation-json-decoding.ts';
import { createElevationDigest } from './elevation-digest.ts';
import {
  createElevationAcquisition,
  snapshotElevationAcquisitionSettings,
  type ElevationAcquisition,
  type ElevationAcquisitionSettings,
} from './elevation-acquisition.ts';
import { createCore, createCoreFacade, type CoordinateCore } from './core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
  type ElevationSamples,
} from './elevation-decoding.ts';
import { createElevationHalo } from './elevation-halo.ts';
import {
  createElevationTiles,
  snapshotElevationTiles,
  withElevationTiles,
  type ElevationTiles,
} from './elevation-tiles.ts';
import {
  createHeightGridDescriptor,
  getHeightGridDescriptorInfo,
  withHeightGridDescriptors,
  type NativeHeightGridDescriptor,
} from './height-grid-descriptor.ts';
import {
  createElevationModel,
  createElevationModelFromSamples,
  createElevationModelComparison,
  createElevationNormalize,
  createElevationGridNormalize,
  getElevationNormalizationBounds,
  type ElevationModel,
  type ElevationNormalize,
} from './elevation-processing.ts';
import type { Meter } from './measurement.ts';
import type { WasmVariant } from './types.ts';
import type {
  HeightGridFactory,
  HeightGridFactoryOptions,
  HeightGridSamples,
  HeightGridTxt,
  HeightGridPng,
  HeightGridJson,
  HeightGridDigest,
  HeightGridModel,
  HeightGridModelBuilder,
  HeightGridModelComparison,
  HeightGridNormalize,
  HeightGridHalo,
  HeightGridDescriptor,
  HeightGridDescriptorInfo,
  HeightGridTiles,
  HeightGridAcquisition,
} from './height-grid-factory-types.ts';

import { createTimelineCalculationOwner } from './time-playback.ts';
import type { TimelineCalculation } from './time-playback-types.ts';
import { createTimelineMarksCalculationOwner } from './time-marks.ts';
import type { TimelineMarksCalculation } from './time-marks-types.ts';

interface HeightHeap {
  readonly core: CoordinateCore;
  closed: boolean;
}
interface FactoryHandle {
  readonly heap: HeightHeap;
  readonly core: CoordinateCore;
  readonly active: () => void;
  readonly owned: Map<object, () => void>;
}
const factories = new WeakMap<HeightGridFactory, FactoryHandle>();
const samples = new WeakMap<HeightGridSamples, ElevationSamples>();
const models = new WeakMap<HeightGridModel, ElevationModel>();
const descriptors = new WeakMap<
  HeightGridDescriptor,
  NativeHeightGridDescriptor
>();
const tileSets = new WeakMap<HeightGridTiles, ElevationTiles>();
interface AcquisitionHandle {
  readonly memory: WebAssembly.Memory;
  readonly run: <T>(
    operation: (
      native: ElevationAcquisition,
      settings: ElevationAcquisitionSettings,
      check: () => void
    ) => T
  ) => T;
}
const acquisitions = new WeakMap<HeightGridAcquisition, AcquisitionHandle>();

const sampleInput = (value: HeightGridSamples): ElevationSamples => {
  const native = samples.get(value);
  if (!native) throw new Error('Invalid height grid samples.');
  return native;
};
const modelInput = (value: HeightGridModel): ElevationModel => {
  const native = models.get(value);
  if (!native) throw new Error('Invalid height grid model.');
  return native;
};
const descriptorInput = (
  value: HeightGridDescriptor
): NativeHeightGridDescriptor => {
  const native = descriptors.get(value);
  if (!native) throw new Error('Invalid height grid descriptor.');
  return native;
};
const tileSetInput = (value: HeightGridTiles): ElevationTiles => {
  const native = tileSets.get(value);
  if (!native) throw new Error('Invalid height grid tile snapshot.');
  return native;
};

const createScope = (
  heap: HeightHeap,
  core: CoordinateCore,
  root: boolean
): HeightGridFactory => {
  let disposed = false;
  const owned = new Map<object, () => void>();
  const active = (): void => {
    if (disposed) throw new Error('Height grid factory has been disposed.');
  };
  const writable = (): void => {
    active();
    if (heap.closed) throw new Error('Height grid heap has been closed.');
  };
  const keep = (native: ElevationSamples): HeightGridSamples => {
    let released = false;
    const result: HeightGridSamples = {
      info: native.info,
      read: native.read,
      retain: () => {
        active();
        return keep(native.retain());
      },
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(result);
        native.dispose();
      }),
    };
    try {
      active();
      samples.set(result, native);
      if (released) throw new Error('Height grid samples have been disposed.');
      owned.set(result, result.release);
      active();
      if (released) throw new Error('Height grid samples have been disposed.');
      return result;
    } catch (error) {
      samples.delete(result);
      // Registration may insert after the lease's reentrant disposal already ran.
      owned.delete(result);
      result.release();
      throw error;
    }
  };
  const keepModel = (native: ElevationModel): HeightGridModel => {
    let released = false;
    const result: HeightGridModel = {
      info: native.info,
      read: native.read,
      retain: () => {
        active();
        return keepModel(native.retain());
      },
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(result);
        native.dispose();
      }),
    };
    try {
      active();
      models.set(result, native);
      if (released) throw new Error('Height grid model has been disposed.');
      owned.set(result, result.release);
      active();
      if (released) throw new Error('Height grid model has been disposed.');
      return result;
    } catch (error) {
      models.delete(result);
      // Registration can insert after reentrant disposal removed the lease.
      owned.delete(result);
      result.release();
      throw error;
    }
  };
  const keepDescriptor = (
    native: NativeHeightGridDescriptor
  ): HeightGridDescriptor => {
    let released = false;
    const result: HeightGridDescriptor = {
      info: native.info,
      retain: () => {
        active();
        return keepDescriptor(native.retain());
      },
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(result);
        native.dispose();
      }),
    };
    try {
      active();
      descriptors.set(result, native);
      if (released)
        throw new Error('Height grid descriptor has been disposed.');
      owned.set(result, result.release);
      active();
      if (released)
        throw new Error('Height grid descriptor has been disposed.');
      return result;
    } catch (error) {
      descriptors.delete(result);
      // A reentrant dispose can run before the registry finishes inserting.
      owned.delete(result);
      result.release();
      throw error;
    }
  };
  // A new job requires the root admission gate as well as the scope. Taking
  // or retaining a completed result only requires its own scope to be active.
  const registerJob = <T extends { readonly release: () => void }>(
    job: T
  ): T => {
    try {
      owned.set(job, job.release);
      writable();
      return job;
    } catch (error) {
      job.release();
      throw error;
    }
  };
  const keepNormalize = (native: ElevationNormalize): HeightGridNormalize => {
    let released = false;
    const job: HeightGridNormalize = {
      step: native.step,
      info: native.info,
      take: () => keep(native.take()),
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(job);
        native.dispose();
      }),
    };
    return registerJob(job);
  };
  const keepTiles = (
    native: ElevationTiles,
    newJob: boolean
  ): HeightGridTiles => {
    let released = false;
    const job: HeightGridTiles = {
      step: native.step,
      info: native.info,
      entries: native.entries,
      getGrid: (index) => {
        active();
        const descriptor = native.getGrid(index);
        return descriptor === null ? null : keepDescriptor(descriptor);
      },
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(job);
        native.dispose();
      }),
    };
    try {
      tileSets.set(job, native);
      if (released)
        throw new Error('Height grid tile snapshot has been disposed.');
      if (newJob) registerJob(job);
      else {
        owned.set(job, job.release);
        active();
      }
      if (released)
        throw new Error('Height grid tile snapshot has been disposed.');
      return job;
    } catch (error) {
      tileSets.delete(job);
      // Registration may insert after a reentrant dispose already ran its cleanup.
      owned.delete(job);
      job.release();
      throw error;
    }
  };
  const keepAcquisition = (
    native: ElevationAcquisition,
    settings: ElevationAcquisitionSettings
  ): HeightGridAcquisition => {
    let released = false,
      busy = false;
    const check = (): void => {
      active();
      if (released)
        throw new Error('Height grid acquisition has been disposed.');
    };
    const run = <T>(operation: () => T): T => {
      check();
      if (busy) throw new Error('Height grid acquisition is busy.');
      busy = true;
      try {
        const result = operation();
        check();
        return result;
      } finally {
        busy = false;
      }
    };
    const job: HeightGridAcquisition = {
      clear: () => run(native.clear),
      pump: () => run(native.pump),
      command: () => run(native.command),
      start: (id) => run(() => native.start(id)),
      ack: (operation, id) => run(() => native.ack(operation, id)),
      success: (id, value) => run(() => native.success(id, sampleInput(value))),
      missing: (id) => run(() => native.missing(id)),
      failure: (id, nonempty) => run(() => native.failure(id, nonempty)),
      settle: (id) => run(() => native.settle(id)),
      retry: () => run(native.retry),
      createTiles: (previous) => {
        const output: { tiles: HeightGridTiles | null } = { tiles: null };
        try {
          return run(() => {
            const candidate = native.createTiles(
              previous === null ? null : tileSetInput(previous)
            );
            output.tiles = keepTiles(candidate.tiles, false);
            return { tiles: output.tiles, generation: candidate.generation };
          });
        } catch (error) {
          // Registration can close the acquisition after publishing an independent lease.
          output.tiles?.release();
          throw error;
        }
      },
      info: () => run(native.info),
      ...releaseMethods(() => {
        if (released) return;
        released = true;
        owned.delete(job);
        native.release();
      }),
    };
    try {
      check();
      acquisitions.set(job, {
        memory: core.memory,
        run: (operation) => run(() => operation(native, settings, check)),
      });
      check();
      registerJob(job);
      check();
      return job;
    } catch (error) {
      acquisitions.delete(job);
      // Registration may insert after a reentrant disposal removed the lease.
      owned.delete(job);
      job.release();
      throw error;
    }
  };
  const factory: HeightGridFactory = {
    variant: core.variant,
    createDigest: (raw, metadataLength) => {
      writable();
      const native = createElevationDigest(
        core,
        sampleInput(raw),
        metadataLength
      );
      let released = false;
      const job: HeightGridDigest = {
        write: native.write,
        step: native.step,
        info: native.info,
        read: native.read,
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.release();
        }),
      };
      try {
        registerJob(job);
        if (released)
          throw new Error('Height grid digest job has been disposed.');
        return job;
      } catch (error) {
        // Registration can finish inserting after reentrant disposal removed it.
        owned.delete(job);
        job.release();
        throw error;
      }
    },
    createJson: (length) => {
      writable();
      const native = createElevationJson(core, length);
      let released = false;
      const job: HeightGridJson = {
        write: native.write,
        step: native.step,
        info: native.info,
        readReference: native.readReference,
        take: () => keep(native.take()),
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.release();
        }),
      };
      try {
        registerJob(job);
        if (released)
          throw new Error('Height grid JSON job has been disposed.');
        return job;
      } catch (error) {
        // Registration can finish inserting after reentrant disposal removed it.
        owned.delete(job);
        job.release();
        throw error;
      }
    },
    createPng: (width, height, length, encoding) => {
      writable();
      const native = createElevationPng(core, width, height, length, encoding);
      let released = false;
      const job: HeightGridPng = {
        write: native.write,
        parse: native.parse,
        readCompressed: native.readCompressed,
        beginChunk: native.beginChunk,
        filter: native.filter,
        finish: native.finish,
        info: native.info,
        take: () => keep(native.take()),
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.release();
        }),
      };
      try {
        registerJob(job);
        if (released) throw new Error('Height grid PNG job has been disposed.');
        return job;
      } catch (error) {
        // Registration can finish inserting after reentrant disposal removed it.
        owned.delete(job);
        job.release();
        throw error;
      }
    },
    createTxt: (width, height, length) => {
      writable();
      const native = createElevationTxt(core, width, height, length);
      let released = false;
      const job: HeightGridTxt = {
        write: native.write,
        step: native.step,
        info: native.info,
        take: () => keep(native.take()),
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.dispose();
        }),
      };
      return registerJob(job);
    },
    createModel: (geometry) => {
      writable();
      const native = createElevationModel(core, geometry);
      let released = false;
      const job: HeightGridModelBuilder = {
        writeRows: (rows) => {
          const { width, height, halo } = native.info();
          const grid = heightGridSamplesFromRows(rows, halo);
          if (grid.width !== width || grid.height !== height)
            throw new RangeError(
              'Height grid rows must match the model dimensions.'
            );
          native.write(grid.values, grid.validity);
        },
        write: native.write,
        step: native.step,
        info: native.info,
        take: () => keepModel(native.take()),
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.dispose();
        }),
      };
      return registerJob(job);
    },
    createModelFromSamples: (samples, geometry) => {
      writable();
      const native = createElevationModelFromSamples(
        core,
        sampleInput(samples),
        geometry
      );
      let result: HeightGridModel | undefined;
      try {
        writable();
        result = keepModel(native);
        writable();
        return result;
      } catch (error) {
        if (result) result.release();
        else native.dispose();
        throw error;
      }
    },
    compareModels: (a, b) => {
      writable();
      const native = createElevationModelComparison(
        core,
        modelInput(a),
        modelInput(b)
      );
      let released = false;
      const job: HeightGridModelComparison = {
        step: native.step,
        info: native.info,
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.release();
        }),
      };
      return registerJob(job);
    },
    normalizationBounds: (minimum, maximum, model) => {
      active();
      const result = getElevationNormalizationBounds(
        core,
        minimum,
        maximum,
        model === null ? null : modelInput(model)
      );
      active();
      return result;
    },
    createNormalize: (raw, minimum, maximum) => {
      writable();
      return keepNormalize(
        createElevationNormalize(core, sampleInput(raw), minimum, maximum)
      );
    },
    createGridNormalize: (raw, geometry, minimum, maximum, model) => {
      writable();
      return keepNormalize(
        createElevationGridNormalize(
          core,
          sampleInput(raw),
          geometry,
          minimum,
          maximum,
          modelInput(model)
        )
      );
    },
    createHalo: (slots) => {
      writable();
      if (!Array.isArray(slots) || slots.length !== 9)
        throw new RangeError('A height halo requires nine directional slots.');
      // Read each caller-owned property once before native adoption. Accessors
      // may close a scope or change later slots; never reread an earlier slot.
      const snapshot: (HeightGridSamples | null)[] = new Array(9);
      for (let index = 0; index < 9; index++) snapshot[index] = slots[index];
      if (snapshot[4] === null || snapshot[4] === undefined)
        throw new RangeError('A height halo requires centre samples.');
      const input = snapshot.map((value) =>
        value === null ? null : sampleInput(value)
      );
      writable();
      const native = createElevationHalo(core, input);
      let released = false;
      const job: HeightGridHalo = {
        step: native.step,
        info: native.info,
        take: () => keep(native.take()),
        ...releaseMethods(() => {
          if (released) return;
          released = true;
          owned.delete(job);
          native.dispose();
        }),
      };
      return registerJob(job);
    },
    createGrid: (samples, geometry) => {
      writable();
      const native = createHeightGridDescriptor(
        core,
        sampleInput(samples),
        geometry
      );
      let result: HeightGridDescriptor | undefined;
      try {
        writable();
        result = keepDescriptor(native);
        writable();
        return result;
      } catch (error) {
        if (result) result.release();
        else native.dispose();
        throw error;
      }
    },
    createTiles: (geometry, entries, previous) => {
      writable();
      // Snapshot every caller getter before translating opaque public leases.
      const snapshot = snapshotElevationTiles(geometry, entries);
      const inputs = snapshot.entries.map((entry) => ({
        ...entry,
        samples: entry.samples === null ? null : sampleInput(entry.samples),
      }));
      const old = previous === null ? null : tileSetInput(previous);
      writable();
      return keepTiles(
        createElevationTiles(core, snapshot.geometry, inputs, old),
        true
      );
    },
    createAcquisition: (settings) => {
      writable();
      const snapshot = snapshotElevationAcquisitionSettings(settings);
      writable();
      return keepAcquisition(
        createElevationAcquisition(core, snapshot),
        snapshot
      );
    },
    ...releaseMethods(() => {
      if (disposed) return;
      disposed = true;
      if (root) heap.closed = true;
      // Release in place: allocating a snapshot after closing would make an
      // allocation failure leave owners alive with no retryable public scope.
      let failed = false,
        failure: unknown;
      owned.forEach((release) => {
        try {
          release();
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      });
      if (failed) throw failure;
    }),
  };
  factories.set(factory, { heap, core, active, owned });
  return factory;
};

/** Creates an independent height-data factory before or without a map.
 * @param options Backend selection; auto when omitted.
 * @returns A factory to pass as GlobeOptions.heightGridFactory when creating a map.
 * @remarks Keep this factory alive for later jobs and maps. Attached maps have
 * independent leases, so disposing a map does not invalidate external samples. */
export const createHeightGridFactory = async (
  options: HeightGridFactoryOptions = {}
): Promise<HeightGridFactory> => {
  const core = await createCore(options.wasm ?? 'auto');
  return createScope({ core, closed: false }, core, true);
};

/** Acquires an independently disposable map scope over the factory's exact heap.
 * @param factory Original active factory. @param requested Optional backend constraint.
 * @param meter Map-local instrumentation, independent of the source factory.
 * @returns Map scope, core facade and its cleanup operation.
 * @throws RangeError for a forged factory or explicit backend mismatch.
 * @remarks Does not allocate GL resources or reset native observation. */
export const attachHeightGridFactory = (
  factory: HeightGridFactory,
  requested: WasmVariant | undefined,
  meter: Meter | undefined
) => {
  const handle = factories.get(factory);
  if (!handle) throw new RangeError('Unknown height grid factory.');
  handle.active();
  if (handle.heap.closed) throw new Error('Height grid heap has been closed.');
  if (
    requested !== undefined &&
    requested !== 'auto' &&
    requested !== handle.heap.core.variant
  )
    throw new RangeError('Height grid factory uses a different Wasm backend.');
  const core = createCoreFacade(handle.heap.core, meter);
  const attached = createScope(handle.heap, core, false);
  try {
    // Registration can reenter the source factory. Do not publish a new map
    // scope if its source closed while this scope was being constructed.
    handle.active();
    if (handle.heap.closed)
      throw new Error('Height grid heap has been closed.');
    return { core, factory: attached, dispose: attached.release };
  } catch (error) {
    attached.release();
    throw error;
  }
};

/** Create an independently disposable scope sharing an existing factory's heap.
 * @param parent Exact active factory on an open heap.
 * @returns A synchronous scope with independent jobs and leases; no new instance.
 * @throws RangeError for a forged factory; Error for a closed factory or heap.
 * @remarks Disposing this scope does not close its parent or siblings. Closing
 * the root rejects new jobs/scopes, while existing jobs in other scopes can finish.
 * The caller owns and must dispose this scope independently of its parent. */
export const createHeightGridScope = (
  parent: HeightGridFactory
): HeightGridFactory =>
  attachHeightGridFactory(parent, undefined, undefined).factory;

/** Register playback scratch in an exact factory with independent instrumentation.
 * @param factory Creating scope on an open heap. @param meter Local observer or undefined.
 * @returns Registered owner, whose scratch follows the creating scope's lifetime.
 * @remarks Internal boundary shared by the main and benchmark public entries. */
export const createOwnedTimelineCalculation = (
  factory: HeightGridFactory,
  meter: Meter | undefined
) => {
  const handle = factories.get(factory);
  if (!handle) throw new RangeError('Unknown height grid factory.');
  const writable = (): void => {
    handle.active();
    if (handle.heap.closed)
      throw new Error('Height grid heap has been closed.');
  };
  writable();
  const owner = createTimelineCalculationOwner(
    handle.core,
    meter,
    handle.active,
    () => {
      handle.owned.delete(owner.calculation);
    }
  );
  try {
    writable();
    handle.owned.set(owner.calculation, owner.calculation.release);
    writable();
    owner.active();
    return owner;
  } catch (error) {
    // Registration can finish inserting after reentrant factory disposal.
    handle.owned.delete(owner.calculation);
    try {
      owner.calculation.release();
    } catch {
      /* Preserve registration failure. */
    }
    throw error;
  }
};

/** Create synchronous playback arithmetic on an existing factory's Wasm heap.
 * @param factory Exact active factory on an open heap, before or without a map.
 * @returns A calculation owned by this factory, with one reusable 16-byte output.
 * @throws RangeError for a forged factory; Error for closure or allocation failure.
 * @remarks Disposing the calculation or its creating factory closes it. Other
 * scopes are independent; existing calculations in them survive root closure.
 * Results are detached and immutable. No clock or frame scheduler is created. */
export const createTimelineCalculation = (
  factory: HeightGridFactory
): TimelineCalculation =>
  createOwnedTimelineCalculation(factory, undefined).calculation;

/** Register mark scratch and preparation banks in an exact shared factory.
 * @param factory Creating scope on an open heap. @param meter Independent observer or undefined.
 * @returns Registered owner with storage tied to this scope.
 * @remarks Shared internal boundary for ordinary and benchmark entries. */
export const createOwnedTimelineMarksCalculation = (
  factory: HeightGridFactory,
  meter: Meter | undefined
) => {
  const handle = factories.get(factory);
  if (!handle) throw new RangeError('Unknown height grid factory.');
  const writable = (): void => {
    handle.active();
    if (handle.heap.closed)
      throw new Error('Height grid heap has been closed.');
  };
  writable();
  const owner = createTimelineMarksCalculationOwner(
    handle.core,
    meter,
    handle.active,
    () => {
      handle.owned.delete(owner.calculation);
    }
  );
  try {
    writable();
    handle.owned.set(owner.calculation, owner.calculation.release);
    writable();
    owner.active();
    return owner;
  } catch (error) {
    handle.owned.delete(owner.calculation);
    try {
      owner.calculation.release();
    } catch {
      /* Preserve registration failure after releasing unpublished banks. */
    }
    throw error;
  }
};

/** Create reusable timeline marks on the existing factory's shared Wasm heap.
 * @param factory Exact active factory on an open heap; no map is required.
 * @returns Calculation owned by this scope, with reusable plan and preparation storage.
 * @throws RangeError for a forged factory; Error for closure or allocation failure.
 * @remarks Closing the calculation or its creating scope releases its storage.
 * Existing calculations in other scopes survive root closure. Calendar generation
 * and labels remain host responsibilities; no extra instance or scheduler is created. */
export const createTimelineMarksCalculation = (
  factory: HeightGridFactory
): TimelineMarksCalculation =>
  createOwnedTimelineMarksCalculation(factory, undefined).calculation;

/** Borrows completed factory samples for immediate native admission on the same heap.
 * @param core Destination core. @param value Exact live public sample lease.
 * @returns Borrowed pointer; retain natively before storing it.
 * @throws Error for fake, disposed, busy or foreign-heap samples. */
export const heightSamplesPointer = (
  core: CoordinateCore,
  value: HeightGridSamples
): number => {
  return elevationSamplesPointer(core, sampleInput(value));
};

/** Reads validated descriptor metadata for an internal same-heap consumer.
 * @param core Destination heap/facade. @param value Exact live public descriptor.
 * @returns An independent geometry/metadata snapshot, without sample readback.
 * @throws Error for a fake, foreign, busy or disposed owner. */
export const heightGridDescriptorInfo = (
  core: CoordinateCore,
  value: HeightGridDescriptor
): HeightGridDescriptorInfo =>
  getHeightGridDescriptorInfo(core, descriptorInput(value));

/** Borrows public descriptors for unpublished same-heap terrain candidates.
 * @param core Destination facade. @param values Exact live public leases.
 * @param operation Synchronous consumer of borrowed pointers and liveness check.
 * @returns Consumer result after all inputs remain live through the borrow.
 * @remarks Repeated leases share a borrow. Each accepted terrain entry still
 * needs its own native clone. Candidate cleanup must also cover final checks. */
export const withFactoryHeightGridDescriptors = <T>(
  core: CoordinateCore,
  values: readonly HeightGridDescriptor[],
  operation: (pointers: readonly number[], check: () => void) => T
): T => withHeightGridDescriptors(core, values.map(descriptorInput), operation);

/** Borrows a public tile snapshot for unpublished same-heap terrain preparation.
 * @param core Destination facade. @param value Exact live public lease.
 * @param operation Synchronous pointer consumer with a liveness check.
 * @returns Consumer result after all borrow checks complete.
 * @remarks Candidate cleanup must cover exceptions from final borrow checks. */
export const withFactoryHeightGridTiles = <T>(
  core: CoordinateCore,
  value: HeightGridTiles,
  operation: (pointer: number, check: () => number) => T
): T => withElevationTiles(core, tileSetInput(value), operation);

/** Uses an exact public acquisition lease for synchronous same-heap map selection.
 * @param core Consumer facade. @param value Genuine live acquisition lease.
 * @param operation Internal consumer of native ownership, fixed settings and liveness check.
 * @returns Consumer result while the acquisition remains live.
 * @remarks Holds the public busy guard across selection and admission. The consumer
 * must keep request storage alive through updateRequests and check before admission.
 * Selection is measured by the map; acquisition calls retain their creating scope's meter. */
export const withFactoryHeightGridAcquisition = <T>(
  core: CoordinateCore,
  value: HeightGridAcquisition,
  operation: (
    native: ElevationAcquisition,
    settings: ElevationAcquisitionSettings,
    check: () => void
  ) => T
): T => {
  const handle = acquisitions.get(value);
  if (!handle) throw new Error('Invalid height grid acquisition.');
  if (handle.memory !== core.memory)
    throw new Error('Height grid acquisition belongs to a different heap.');
  return handle.run(operation);
};
