// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import {
  adoptSamples,
  borrowedOwner,
  withElevationSamples,
  type ElevationSamples,
} from './elevation-decoding.ts';

/** Geographic interpretation of a north-to-south row-major sample array. */
export interface ElevationGridGeometry {
  /** Interior columns, excluding halo. */
  readonly width: number;
  /** Interior rows, excluding halo. */
  readonly height: number;
  /** Projection used to space rows. */
  readonly tilingScheme: 'web-mercator' | 'equirectangular';
  /** Whether the interior samples lie on endpoints or cell centres. */
  readonly sampleLocation: 'nodes' | 'cell-centers';
  /** Stored cells outside each interior edge; raw normalization allows zero/one. */
  readonly halo: 0 | 1 | 2;
  /** Continuous longitude interval and geographic latitude limits, in degrees. */
  readonly bounds: {
    /** Western longitude, at least -180 and below 180. */
    readonly west: number;
    /** Northern latitude. */
    readonly north: number;
    /** Eastern longitude, above west and at most west + 360. */
    readonly east: number;
    /** Southern latitude, below north. */
    readonly south: number;
  };
}

/** Independent fixed-size metadata for a correction owner or its builder. */
export interface ElevationModelInfo extends ElevationGridGeometry {
  /** Stored columns, including halo. */
  readonly stride: number;
  /** Stored rows, including halo. */
  readonly rows: number;
  /** Stored sample count. */
  readonly count: number;
  /** Cells validated so far, including missing cells; inherited for shared samples. */
  readonly validatedSamples: number;
  /** Valid cells found in the validated prefix. */
  readonly validCount: number;
  /** Smallest valid offset, or zero when none exists. */
  readonly minimum: number;
  /** Largest valid offset, or zero when none exists. */
  readonly maximum: number;
  /** Native progress: zero pending, one complete, negative on validation failure. */
  readonly status: number;
  /** Current native references, including jobs borrowing this model. */
  readonly references: number;
  /** Logical Float32 plus validity bytes, including shared storage; not physical ownership. */
  readonly payloadBytes: number;
}

/** A completed immutable correction-model lease on one WASM heap. */
export interface ElevationModel {
  /** @returns Independent fixed-size metadata, without reading sample arrays. */
  readonly info: () => ElevationModelInfo;
  /** @returns Independent array copies preserving masked NaN bits and signed zero.
   * @remarks Only complete returned copies count as elevationModelReadBytes.
   * A copy interrupted by heap growth or disposal throws without partial output. */
  readonly read: () => {
    readonly values: Float32Array;
    readonly validity: Uint8Array;
  };
  /** @returns Another independent lease with no payload copy. */
  readonly retain: () => ElevationModel;
  /** Closes the lease immediately; native release waits for any active borrow.
   * Repeated disposal is harmless. Other methods reject disposal or reentry. */
  readonly dispose: () => void;
}

/** Unpublished correction input, before transferring its completed reference. */
export interface ElevationModelBuilder {
  /** Copies both complete arrays once, without native allocation.
   * @param values Stored Float32 offsets, including arbitrary masked bits.
   * @param validity Stored zero/one validity bytes, checked later by step.
   * @remarks Obtain same-heap input views after creating the builder. A failed
   * copy permits a complete rewrite. Successful copies count payload bytes as
   * elevationModelInputBytes, separately from encoded TXT input. */
  readonly write: (values: Float32Array, validity: Uint8Array) => void;
  /** @param maxSamples Positive uint32 validation budget.
   * @returns True once complete. @throws RangeError for invalid values/masks/budget. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns A completed model, transferring the existing reference once.
   * @remarks Registration failure releases the transferred reference. After
   * take, every builder operation except dispose rejects, including info. */
  readonly take: () => ElevationModel;
  /** @returns Fixed-size metadata and progress, without unfinished arrays. */
  readonly info: () => ElevationModelInfo;
  /** Cancels unfinished work or closes the builder; taken models are independent.
   * Reentrant disposal defers native release until the borrowed operation ends. */
  readonly dispose: () => void;
}

/** Progress of bounded model equality, including values of masked cells. */
export interface ElevationModelComparisonInfo {
  /** First model's stored sample count. */
  readonly count: number;
  /** Cells inspected, including the first differing cell. */
  readonly comparedSamples: number;
  /** Zero pending, one equal, two different. */
  readonly status: 0 | 1 | 2;
}

/** Owns two model references until disposed, without exposing their arrays. */
export interface ElevationModelComparison extends Disposable {
  /** @param maxSamples Positive uint32 comparison budget.
   * @returns True for either equal or different; inspect info.status for the result. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Independent metadata; same-model comparison completes without a scan. */
  readonly info: () => ElevationModelComparisonInfo;
  /** Releases both references and this job; repeated calls are harmless. */
  readonly release: () => void;
}

/** Fixed-size progress and conservative output bounds of normalization. */
export interface ElevationNormalizeInfo {
  /** Stored columns. */
  readonly width: number;
  /** Stored rows. */
  readonly height: number;
  /** Stored cell count. */
  readonly count: number;
  /** Cells validated/interpolated so far. */
  readonly validatedSamples: number;
  /** Cells written to a separate result so far. */
  readonly writtenSamples: number;
  /** Zero pending, one complete, negative for the native failure category. */
  readonly status: number;
  /** Whether the completed result has been transferred. */
  readonly taken: boolean;
  /** Whether a completed result shares the original raw payload. */
  readonly shared: boolean;
  /** Conservative minimum including Float32 rounding. */
  readonly minimumBound: number;
  /** Conservative maximum including Float32 rounding. */
  readonly maximumBound: number;
}

/** A bounded direct or grid normalization job retaining its input owners. */
export interface ElevationNormalize {
  /** @param maxSamples Positive uint32 budget shared by validation and writes.
   * @returns Whether complete. @throws RangeError for drawing/precision, source
   * range, missing correction or coverage; Error for allocation/call failures. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Independent progress; remains available after take. */
  readonly info: () => ElevationNormalizeInfo;
  /** @returns One completed independent sample lease, with no JS sample copy.
   * @remarks Registration failure releases the transferred reference; the job
   * remains taken. Repeated take and step after take reject. */
  readonly take: () => ElevationSamples;
  /** Cancels/cleans this job without closing taken samples. Idempotent, with
   * native release deferred during any reentrant borrowed operation. */
  readonly dispose: () => void;
}

const uint32 = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

const budget = (value: number): void => {
  if (!uint32(value) || !value)
    throw new RangeError('Invalid elevation processing sample budget.');
};

/** Validates and detaches fixed-size grid geometry before native allocation.
 * @param input Caller-owned dimensions, projection, placement, halo and bounds.
 * @param raw Whether to apply raw-normalization limits (halo at most one and
 * 1,048,576 stored cells); otherwise permits halo two and 1,056,784 stored cells.
 * @returns Independent geometry and bounds, with each input field read once.
 * @throws RangeError for unsupported dimensions or geographic interpretation.
 * @remarks This internal preflight does not validate samples, projected-axis
 * rounding or drawing derivatives; the corresponding native owner does so. */
export const snapshotGeometry = (
  input: ElevationGridGeometry,
  raw: boolean
): ElevationGridGeometry => {
  // Read caller-controlled properties before allocating or borrowing owners.
  if (!input || typeof input !== 'object')
    throw new RangeError('Invalid elevation grid geometry.');
  const { width, height, tilingScheme, sampleLocation, halo, bounds } = input;
  if (!bounds || typeof bounds !== 'object')
    throw new RangeError('Invalid elevation grid geometry.');
  const { west, north, east, south } = bounds;
  const minimum = sampleLocation === 'nodes' ? 2 : 1;
  const limit = tilingScheme === 'web-mercator' ? 85.0511287798066 : 90;
  if (
    !uint32(width) ||
    !uint32(height) ||
    width < minimum ||
    height < minimum ||
    width * height > 1048576 ||
    !['web-mercator', 'equirectangular'].includes(tilingScheme) ||
    !['nodes', 'cell-centers'].includes(sampleLocation) ||
    !uint32(halo) ||
    halo > (raw ? 1 : 2) ||
    (width + 2 * halo) * (height + 2 * halo) > (raw ? 1048576 : 1056784) ||
    ![west, north, east, south].every(Number.isFinite) ||
    west < -180 ||
    west >= 180 ||
    east <= west ||
    east > west + 360 ||
    north <= south ||
    north > limit ||
    south < -limit
  )
    throw new RangeError('Invalid elevation grid geometry.');
  return {
    width,
    height,
    tilingScheme,
    sampleLocation,
    halo,
    bounds: { west, north, east, south },
  };
};

const withBounds = <T>(
  core: CoordinateCore,
  geometry: ElevationGridGeometry,
  operation: (pointer: number) => T
): T => {
  const pointer = core.allocate(32);
  try {
    const { west, north, east, south } = geometry.bounds;
    core.doubles(pointer, 4).set([west, north, east, south]);
    return operation(pointer);
  } finally {
    core.api.free(pointer);
  }
};

const modelHandles = new WeakMap<
  ElevationModel,
  { memory: WebAssembly.Memory; run: ReturnType<typeof borrowedOwner>['run'] }
>();

const withModel = <T>(
  core: CoordinateCore,
  model: ElevationModel,
  operation: (pointer: number, check: () => number) => T
): T => {
  const handle = modelHandles.get(model);
  if (!handle) throw new Error('Invalid elevation model owner.');
  if (handle.memory !== core.memory)
    throw new Error('Elevation model belongs to another heap.');
  return handle.run(operation);
};

const modelInfo = (
  core: CoordinateCore,
  pointer: number,
  check: () => number
): ElevationModelInfo => {
  const address = core.api.gm_elevation_model_info(pointer);
  check();
  if (!address) throw new Error('Elevation model metadata is unavailable.');
  const data = new Float64Array(core.memory.buffer, address, 19);
  return {
    width: data[0],
    height: data[1],
    stride: data[2],
    rows: data[3],
    count: data[4],
    tilingScheme: data[5] ? 'equirectangular' : 'web-mercator',
    sampleLocation: data[6] ? 'cell-centers' : 'nodes',
    halo: data[7] as 0 | 1 | 2,
    bounds: { west: data[8], north: data[9], east: data[10], south: data[11] },
    validatedSamples: data[12],
    validCount: data[13],
    minimum: data[14],
    maximum: data[15],
    status: data[16],
    references: data[17],
    payloadBytes: data[18],
  };
};

const adoptModel = (
  core: CoordinateCore,
  pointer: number,
  checkCaller: () => number
): ElevationModel => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_model_release(current)
  );
  const model: ElevationModel = {
    info: () => owner.run((current, check) => modelInfo(core, current, check)),
    read: () =>
      owner.run((current, check) => {
        const info = modelInfo(core, current, check);
        const address = core.api.gm_elevation_model_values(current);
        check();
        if (!address)
          throw new Error('Elevation model values are unavailable.');
        const values = new Float32Array(info.count);
        const source = new Float32Array(
          core.memory.buffer,
          address,
          info.count
        );
        values.set(source);
        check();
        if (source.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during a model copy.');
        const maskAddress = core.api.gm_elevation_model_mask(current);
        check();
        if (!maskAddress)
          throw new Error('Elevation model validity is unavailable.');
        const validity = new Uint8Array(info.count);
        const mask = new Uint8Array(
          core.memory.buffer,
          maskAddress,
          info.count
        );
        validity.set(mask);
        check();
        if (mask.buffer !== core.memory.buffer)
          throw new Error(
            'Elevation heap changed during a model validity copy.'
          );
        core.meter?.work('elevationModelReadBytes', info.payloadBytes);
        check();
        return { values, validity };
      }),
    retain: () =>
      owner.run((current, check) => {
        if (!core.api.gm_elevation_model_retain(current)) {
          check();
          throw new Error('Elevation model reference could not be retained.');
        }
        return adoptModel(core, current, check);
      }),
    dispose: owner.dispose,
  };
  try {
    checkCaller();
    modelHandles.set(model, { memory: core.memory, run: owner.run });
    checkCaller();
    owner.available();
    return model;
  } catch (error) {
    modelHandles.delete(model);
    owner.dispose();
    throw error;
  }
};

/** Creates a native correction-input builder, without borrowing sample arrays.
 * @param core Destination heap/facade. @param input Fixed geographic metadata.
 * @returns Owned builder; write every stored value and mask before stepping.
 * @throws RangeError for invalid geometry; Error for native allocation rejection.
 * @remarks At most 1,048,576 interior and 1,056,784 stored cells. Valid offsets
 * need only be finite; terrain radius/gradient constraints do not apply here. */
export const createElevationModel = (
  core: CoordinateCore,
  input: ElevationGridGeometry
): ElevationModelBuilder => {
  const geometry = snapshotGeometry(input, false);
  const count =
    (geometry.width + 2 * geometry.halo) *
    (geometry.height + 2 * geometry.halo);
  let pointer = 0;
  try {
    withBounds(core, geometry, (bounds) => {
      pointer = core.api.gm_elevation_model_create(
        geometry.width,
        geometry.height,
        Number(geometry.tilingScheme === 'equirectangular'),
        Number(geometry.sampleLocation === 'cell-centers'),
        geometry.halo,
        bounds
      );
      if (!pointer) throw new Error('Elevation model allocation failed.');
    });
  } catch (error) {
    if (pointer) core.api.gm_elevation_model_release(pointer);
    throw error;
  }
  let written = false,
    taken = false;
  // Once take adopts this reference, even a registration callback disposing the
  // builder must not release it a second time. adoptModel owns failure cleanup.
  const owner = borrowedOwner(pointer, (current) => {
    if (!taken) core.api.gm_elevation_model_release(current);
  });
  const untaken = (): void => {
    if (taken) throw new Error('Elevation model has already been taken.');
  };
  return {
    write: (values, validity) =>
      owner.run((current, check) => {
        untaken();
        if (written)
          throw new Error('Elevation model input has already been written.');
        if (
          !(values instanceof Float32Array) ||
          !(validity instanceof Uint8Array) ||
          values.length !== count ||
          validity.length !== count
        )
          throw new RangeError('Invalid elevation model input dimensions.');
        const address = core.api.gm_elevation_model_input_values(current);
        check();
        if (!address)
          throw new Error('Elevation model input is no longer writable.');
        const target = new Float32Array(core.memory.buffer, address, count);
        target.set(values);
        check();
        if (target.buffer !== core.memory.buffer)
          throw new Error('Elevation heap changed during model input copy.');
        const maskAddress = core.api.gm_elevation_model_input_mask(current);
        check();
        if (!maskAddress)
          throw new Error('Elevation model input is no longer writable.');
        const mask = new Uint8Array(core.memory.buffer, maskAddress, count);
        mask.set(validity);
        check();
        if (mask.buffer !== core.memory.buffer)
          throw new Error(
            'Elevation heap changed during model validity input copy.'
          );
        core.meter?.work('elevationModelInputBytes', count * 5);
        check();
        written = true;
      }),
    step: (maxSamples) =>
      owner.run((current, check) => {
        untaken();
        if (!written)
          throw new Error('Write elevation model input before stepping.');
        budget(maxSamples);
        const status = core.api.gm_elevation_model_step(current, maxSamples);
        check();
        if (status === 0 || status === 1) return status === 1;
        if (status === -1)
          throw new RangeError('Invalid valid elevation model sample or mask.');
        throw new Error('Invalid elevation model call state.');
      }),
    take: () =>
      owner.run((current, check) => {
        untaken();
        if (modelInfo(core, current, check).status !== 1)
          throw new Error('Elevation model is not complete.');
        taken = true;
        return adoptModel(core, current, check);
      }),
    info: () =>
      owner.run((current, check) => {
        untaken();
        return modelInfo(core, current, check);
      }),
    dispose: owner.dispose,
  };
};

/** Creates a completed correction model sharing immutable samples.
 * @param core Consumer's facade on the samples' heap.
 * @param samples Exact live completed sample lease.
 * @param geometry Interior dimensions, projection, placement, halo and bounds.
 * @returns Independent model retaining the samples once, without copying or rescanning.
 * @throws RangeError for invalid geometry or mismatched stored dimensions;
 * Error for invalid ownership, interrupted bounds transfer or native rejection.
 * @remarks Only 32 bounds bytes cross the input boundary. Valid finite offsets
 * need not satisfy drawing radius or gradient limits. The original samples can
 * be disposed after this call; the model owns its own reference. */
export const createElevationModelFromSamples = (
  core: CoordinateCore,
  samples: ElevationSamples,
  geometry: ElevationGridGeometry
): ElevationModel => {
  const snapshot = snapshotGeometry(geometry, false);
  let candidate = 0;
  try {
    return withElevationSamples(core, samples, (pointer, check) => {
      const address = core.api.gm_elevation_samples_info(pointer);
      check();
      if (!address) throw new Error('Elevation samples are not complete.');
      const data = new Float64Array(core.memory.buffer, address, 8);
      if (
        data[0] !== snapshot.width + 2 * snapshot.halo ||
        data[1] !== snapshot.height + 2 * snapshot.halo
      )
        throw new RangeError(
          'Elevation sample dimensions do not match model geometry.'
        );
      const bounds = core.allocate(32);
      try {
        check();
        const view = new Float64Array(core.memory.buffer, bounds, 4);
        const { west, north, east, south } = snapshot.bounds;
        view.set([west, north, east, south]);
        check();
        if (view.buffer !== core.memory.buffer)
          throw new Error(
            'Elevation heap changed during model bounds transfer.'
          );
        candidate = core.api.gm_elevation_model_from_samples(
          pointer,
          snapshot.width,
          snapshot.height,
          Number(snapshot.tilingScheme === 'equirectangular'),
          Number(snapshot.sampleLocation === 'cell-centers'),
          snapshot.halo,
          bounds
        );
        check();
        if (!candidate)
          throw new Error(
            'Elevation model allocation, validation or reference rejected.'
          );
      } finally {
        core.api.free(bounds);
      }
      // Scratch cleanup can reenter. Keep the candidate until all input checks
      // finish; adoption then owns cleanup for registration failure or disposal.
      check();
      const owned = candidate;
      candidate = 0;
      return adoptModel(core, owned, check);
    });
  } catch (error) {
    if (candidate) core.api.gm_elevation_model_release(candidate);
    throw error;
  }
};

/** Starts bounded Object.is-equivalent comparison of two completed models.
 * @param core Shared heap/facade. @param a First lease. @param b Second lease.
 * @returns Independent job retaining both models, even when a equals b.
 * @throws Error for foreign/forged/disposed/busy owners or native rejection.
 * @remarks No arrays are read into JS. Same-lease comparison borrows once and
 * lets native retain twice, without an extra temporary reference. */
export const createElevationModelComparison = (
  core: CoordinateCore,
  a: ElevationModel,
  b: ElevationModel
): ElevationModelComparison => {
  let pointer = 0;
  try {
    withModel(core, a, (first, checkFirst) => {
      const create = (second: number, checkSecond: () => number): void => {
        pointer = core.api.gm_elevation_model_compare_create(first, second);
        checkFirst();
        checkSecond();
        if (!pointer)
          throw new Error(
            'Elevation model comparison allocation or reference rejected.'
          );
      };
      if (a === b) create(first, checkFirst);
      else withModel(core, b, create);
    });
  } catch (error) {
    if (pointer) core.api.gm_elevation_model_compare_destroy(pointer);
    throw error;
  }
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_model_compare_destroy(current)
  );
  return {
    step: (maxSamples) =>
      owner.run((current, check) => {
        budget(maxSamples);
        const status = core.api.gm_elevation_model_compare_step(
          current,
          maxSamples
        );
        check();
        if (status === 0 || status === 1 || status === 2) return status !== 0;
        throw new Error('Invalid elevation model comparison call state.');
      }),
    info: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_model_compare_info(current);
        check();
        if (!address)
          throw new Error(
            'Elevation model comparison metadata is unavailable.'
          );
        const data = new Float64Array(core.memory.buffer, address, 3);
        return {
          count: data[0],
          comparedSamples: data[1],
          status: data[2] as 0 | 1 | 2,
        };
      }),
    ...releaseMethods(owner.dispose),
  };
};

const declaredRange = (minimum: number, maximum: number): void => {
  if (
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    minimum > maximum
  )
    throw new RangeError('Invalid declared elevation source range.');
};

/** Conservative output bounds available before raw samples have arrived. */
export interface ElevationNormalizationBounds {
  /** Inclusive minimum after correction and Float32 rounding. */
  readonly minimumMeters: number;
  /** Inclusive maximum after correction and Float32 rounding. */
  readonly maximumMeters: number;
}

/** Queries normalized bounds without allocating native storage or retaining inputs.
 * @param core Consumer's heap/facade. @param minimum Declared source minimum.
 * @param maximum Declared source maximum. @param model Completed offsets, or null
 * for direct/approximate conversion with positive-zero offset.
 * @returns Independent numeric bounds, unaffected by later queries.
 * @throws RangeError for invalid bounds or incomplete/all-missing model;
 * Error for a forged, foreign, busy or disposed model owner.
 * @remarks No raw samples are required. Model and datum identities remain the
 * caller's responsibility. Query rejection cannot be an allocation failure. */
export const getElevationNormalizationBounds = (
  core: CoordinateCore,
  minimum: number,
  maximum: number,
  model: ElevationModel | null
): ElevationNormalizationBounds => {
  declaredRange(minimum, maximum);
  const query = (
    pointer: number,
    check: () => number
  ): ElevationNormalizationBounds => {
    const address = core.api.gm_elevation_normalize_bounds(
      minimum,
      maximum,
      pointer
    );
    check();
    if (!address)
      throw new RangeError(
        'Corrected terrain bounds exceed the drawing range or the model has no valid samples.'
      );
    const values = new Float64Array(core.memory.buffer, address, 2);
    return { minimumMeters: values[0], maximumMeters: values[1] };
  };
  return model === null ? query(0, () => 0) : withModel(core, model, query);
};

const normalization = (
  core: CoordinateCore,
  pointer: number
): ElevationNormalize => {
  const owner = borrowedOwner(pointer, (current) =>
    core.api.gm_elevation_normalize_destroy(current)
  );
  let taken = false;
  return {
    step: (maxSamples) =>
      owner.run((current, check) => {
        if (taken)
          throw new Error(
            'Elevation normalized samples have already been taken.'
          );
        budget(maxSamples);
        const status = core.api.gm_elevation_normalize_step(
          current,
          maxSamples
        );
        check();
        if (status === 0 || status === 1) return status === 1;
        if (status === -1)
          throw new RangeError(
            'Elevation height is outside the drawing range or loses metre precision.'
          );
        if (status === -5)
          throw new RangeError(
            'No vertical correction covers this elevation sample.'
          );
        if (status === -6)
          throw new RangeError(
            'A required vertical correction sample is missing.'
          );
        if (status === -7)
          throw new RangeError(
            'Elevation exceeds the declared source height bounds.'
          );
        if (status === -3)
          throw new Error('Elevation normalization allocation failed.');
        throw new Error('Invalid elevation normalization call state.');
      }),
    info: () =>
      owner.run((current, check) => {
        const address = core.api.gm_elevation_normalize_info(current);
        check();
        if (!address)
          throw new Error('Elevation normalization metadata is unavailable.');
        const data = new Float64Array(core.memory.buffer, address, 10);
        return {
          width: data[0],
          height: data[1],
          count: data[2],
          validatedSamples: data[3],
          writtenSamples: data[4],
          status: data[5],
          taken: !!data[6],
          shared: !!data[7],
          minimumBound: data[8],
          maximumBound: data[9],
        };
      }),
    take: () =>
      owner.run((current, check) => {
        if (taken)
          throw new Error(
            'Elevation normalized samples have already been taken.'
          );
        const result = core.api.gm_elevation_normalize_take(current);
        if (!result) {
          check();
          throw new Error('Elevation normalized samples are not complete.');
        }
        taken = true;
        return adoptSamples(core, result, check);
      }),
    dispose: owner.dispose,
  };
};

/** Starts bounded direct/approximate numeric normalization, without array readback.
 * @param core Consumer's heap/facade. @param raw Completed sample lease.
 * @param minimum Inclusive declared minimum. @param maximum Inclusive maximum.
 * @returns Owned job; interpretation and datum-name checks belong to the caller.
 * @throws RangeError for nonfinite/reversed declarations; Error for invalid
 * ownership or native NULL (bounds, reference limit and OOM are indistinguishable).
 * @remarks Native validates conservative rounded bounds and shares payload only
 * when value + positive zero leaves all valid values unchanged. */
export const createElevationNormalize = (
  core: CoordinateCore,
  raw: ElevationSamples,
  minimum: number,
  maximum: number
): ElevationNormalize => {
  declaredRange(minimum, maximum);
  let pointer = 0;
  try {
    withElevationSamples(core, raw, (samples, check) => {
      pointer = core.api.gm_elevation_normalize_create(
        samples,
        minimum,
        maximum
      );
      check();
      if (!pointer)
        throw new Error(
          'Elevation normalization bounds, reference or allocation rejected.'
        );
    });
    return normalization(core, pointer);
  } catch (error) {
    if (pointer) core.api.gm_elevation_normalize_destroy(pointer);
    throw error;
  }
};

/** Starts bounded additive-grid normalization with independently retained inputs.
 * @param core Consumer's heap/facade. @param raw Completed raw samples.
 * @param input Raw geometry, restricted to halo zero/one and 1,048,576 stored cells.
 * @param minimum Declared raw minimum. @param maximum Declared raw maximum.
 * @param model Completed correction lease with at least one valid offset.
 * @returns Owned job producing a separate sample payload.
 * @throws RangeError for fixed metadata/range/model coverage prerequisites;
 * Error for owner rejection or native NULL (rounded bounds, reference limit or OOM).
 * @remarks Datum identity is the caller's responsibility. Actual geographic
 * coverage and required missing cells are checked later, within step's budget. */
export const createElevationGridNormalize = (
  core: CoordinateCore,
  raw: ElevationSamples,
  input: ElevationGridGeometry,
  minimum: number,
  maximum: number,
  model: ElevationModel
): ElevationNormalize => {
  const geometry = snapshotGeometry(input, true);
  declaredRange(minimum, maximum);
  let pointer = 0;
  try {
    withBounds(core, geometry, (bounds) =>
      withElevationSamples(core, raw, (samples, checkSamples) =>
        withModel(core, model, (correction, checkModel) => {
          const metadata = core.api.gm_elevation_samples_info(samples);
          checkSamples();
          checkModel();
          if (!metadata) throw new Error('Elevation samples are not complete.');
          const data = new Float64Array(core.memory.buffer, metadata, 8);
          if (
            data[0] !== geometry.width + 2 * geometry.halo ||
            data[1] !== geometry.height + 2 * geometry.halo
          )
            throw new RangeError(
              'Elevation sample dimensions differ from raw geometry.'
            );
          const description = modelInfo(core, correction, checkModel);
          checkSamples();
          if (!description.validCount)
            throw new RangeError(
              'The vertical correction has no valid samples.'
            );
          pointer = core.api.gm_elevation_normalize_grid_create(
            samples,
            geometry.width,
            geometry.height,
            Number(geometry.tilingScheme === 'equirectangular'),
            Number(geometry.sampleLocation === 'cell-centers'),
            geometry.halo,
            bounds,
            minimum,
            maximum,
            correction
          );
          checkSamples();
          checkModel();
          if (!pointer)
            throw new Error(
              'Elevation grid normalization bounds, reference or allocation rejected.'
            );
        })
      )
    );
    return normalization(core, pointer);
  } catch (error) {
    if (pointer) core.api.gm_elevation_normalize_destroy(pointer);
    throw error;
  }
};
