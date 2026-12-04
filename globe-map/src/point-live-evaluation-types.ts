// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointHistoryPoint } from './point-history-types.ts';
import type {
  PointLiveStoreClock,
  PointLiveStoreRecord,
} from './point-live-store-types.ts';

/** Provenance of an evaluated observation, copied only on explicit readback. */
export interface PointLiveEvaluationRecord extends PointLiveStoreRecord {
  /** Interpolation interval, or null when the recorded value is held. */
  readonly interpolation: {
    /** Inclusive membership-clock start. */
    readonly startUtcTimeMs: number;
    /** Inclusive membership-clock end. */
    readonly endUtcTimeMs: number;
  } | null;
}

/** One explicitly materialized value with its historical provenance. */
export interface PointLiveEvaluationRow {
  /** Evaluated geographic coordinates, original attributes and height. */
  readonly point: PointHistoryPoint;
  /** Receipt, continuous lifetime and interpolation provenance. */
  readonly record: PointLiveEvaluationRecord;
}

/** Fixed-size metadata of an independently owned historical evaluation. */
export interface PointLiveEvaluationState {
  /** Requested UTC, or null when no instant was selected. */
  readonly utcTimeMs: number | null;
  /** Whether a complete membership baseline is known. */
  readonly complete: boolean;
  /** Availability and visible membership at the requested instant. */
  readonly status: 'ready' | 'empty' | 'gap' | 'out-of-range';
  /** Visible rows without materializing their values. */
  readonly count: number;
  /** Observations hidden by age or validity. */
  readonly expiredCount: number;
  /** Membership clock captured by this result. */
  readonly clock: PointLiveStoreClock;
  /** Recording generation captured by this result. */
  readonly generation: number;
  /** History revision captured by this result. */
  readonly revision: number;
  /** Last selected receipt time, or null. */
  readonly receivedUtcTimeMs: number | null;
  /** Last selected event time, or null. */
  readonly eventUtcTimeMs: number | null;
  /** Whether the selected receipt clock was uncertain. */
  readonly receiptUncertain: boolean;
  /** Whether a pinned result's required receipts were evicted. */
  readonly onlyPinned: boolean;
  /** Frozen application evaluation JSON charge, independent of native heap size. */
  readonly managedBytes: number;
}

/** Native historical selection whose observations outlive the history owner. */
export interface PointLiveEvaluation extends Disposable {
  /** Opaque result identity; acquisitions of the same retained pin share this token.
   * @remarks New evaluations and replacement pins have distinct identities. The token
   * has no native address and remains safe to compare after disposal. */
  readonly identity: object;
  /** @returns Fixed-size metadata without copying observations into JavaScript. */
  readonly getState: () => PointLiveEvaluationState;
  /** Explicitly materialize a detached slice.
   * @param first Zero-based first row; defaults to zero.
   * @param count Number of rows; omission reads the remaining rows.
   * @returns Immutable evaluated values and provenance.
   * @remarks The originating map must remain alive through readback. */
  readonly read: (
    first?: number,
    count?: number
  ) => readonly PointLiveEvaluationRow[];
  /** Release the native observations; previously read JavaScript values remain valid. */
  readonly release: () => void;
}
