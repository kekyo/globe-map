// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { InterpolationOptions } from './interpolation-types.ts';

/** Settings applied independently to each supplied coordinate column. */
export interface PointCoordinateInterpolation {
  /** Longitude settings; omission preserves each point's configuration, null clears it. */
  readonly lng?: InterpolationOptions | null;
  /** Latitude settings; omission preserves each point's configuration, null clears it. */
  readonly lat?: InterpolationOptions | null;
  /** Height settings; omission preserves each point's configuration, null clears it. */
  readonly z?: InterpolationOptions | null;
}

/** Persistent behavior of a batch bound to existing point identities. */
export interface PointCoordinateBatchOptions {
  /** Common settings, copied on registration and applied only to supplied axes. */
  readonly interpolation?: PointCoordinateInterpolation;
  /** Skip axes equal to their input target, preserving their current interval and settings. Default false. */
  readonly skipEqual?: boolean;
  /** Reject the whole update if a selected point has attributes, including pending changes. Default false. */
  readonly requireEmptyAttributes?: boolean;
}

/** Consecutive values in binding order, or in the order selected by indices.
 * @remarks All supplied columns must have the same length. Omitted axes retain their state.
 * At least one coordinate column is required. Values are copied synchronously on acceptance. */
export interface PointCoordinateColumns {
  /** Optional indices into the registered IDs; repeated indices apply in order. */
  readonly indices?: Uint32Array;
  /** Longitude targets in degrees, without wrapping to ±180°. */
  readonly lng?: Float64Array;
  /** Latitude targets in degrees within ±90°. */
  readonly lat?: Float64Array;
  /** Original height targets in metres, interpreted using each point's existing placement. */
  readonly z?: Float64Array;
}

/** Reusable coordinate binding owned by one point source.
 * @remarks Registration preserves numeric/string ID distinction. Removing and recreating a point
 * invalidates that identity in the binding. Source disposal releases all batches. No native memory view is exposed. */
export interface PointCoordinateBatch extends Disposable {
  /** Number of registered identities, fixed at creation. */
  readonly count: number;
  /** Replace the batch's common settings without changing points or their time.
   * @param interpolation New per-axis settings; omitted axes preserve point configurations on updates.
   * @remarks The settings are copied. Invalid settings leave the previous settings intact. */
  readonly configure: (interpolation: PointCoordinateInterpolation) => void;
  /** Atomically update coordinate columns using one shared input time.
   * @param columns Targets and optional binding indices.
   * @param timestampMs Monotonic input time, default performance.now().
   * @returns True when accepted; false when a selected point's generation or attribute precondition fails.
   * @throws RangeError for invalid columns, numbers, time or capacity; Error on allocation failure or disposal.
   * @remarks Failure preserves all point values, pending updates and accepted time. During notification,
   * accepted updates become visible at the next frame. Attributes and placement remain unchanged. */
  readonly update: (
    columns: PointCoordinateColumns,
    timestampMs?: number
  ) => boolean;
  /** Release this binding; repeated disposal has no effect. */
  readonly release: () => void;
}
