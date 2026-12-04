// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  PointHistoryHeightPolicy,
  PointHistoryPoint,
} from './point-history-types.ts';
import type { PointCoordinateInterpolation } from './point-coordinate-types.ts';
import type { PointId } from './types.ts';
import type { PointLiveSelection } from './point-live-store-types.ts';
import type {
  PointLiveEvaluation,
  PointLiveEvaluationRow,
} from './point-live-evaluation-types.ts';

/** One selected live observation or removal, independent of its receive clock.
 * @remarks Additional observation metadata does not affect the drawing projection.
 * Numeric IDs and string IDs remain distinct; positive and negative zero identify
 * the same numeric point. Coordinates and attributes are complete snapshots. */
export type PointLiveProjectionChange =
  | {
      /** Source identity, equal to the point identity. */
      readonly id: PointId;
      /** Original coordinates, scalar attributes and optional height provenance. */
      readonly point: PointHistoryPoint;
      /** Boundaries which can require a new drawing generation. */
      readonly record: {
        /** Positive safe integer identifying this observation lifetime. */
        readonly lifetime: number;
        /** Optional typed segment identity within the lifetime. */
        readonly segment: string | number | null;
      };
    }
  | {
      /** Source identity to remove. */
      readonly id: PointId;
      /** A null point denotes removal. */
      readonly point: null;
      /** Removals have no observation metadata. */
      readonly record: null;
    };

/** Encodes selected changes for one native height-reference context. */
export interface PointLiveProjectionEncoder {
  /** Validate and copy a complete input batch into an independent native wire buffer.
   * @param changes At most 100,000 observations or removals.
   * @returns A detached packed input, at most 64 MiB including its header.
   * @throws TypeError or RangeError for invalid coordinates, identities, metadata,
   * attributes, Unicode or capacity. No partial buffer is returned.
   * @remarks Reusing a point object preserves its observation token while its
   * current values are copied on every call. The encoder does not retain points. */
  readonly encode: (
    changes: readonly PointLiveProjectionChange[]
  ) => Uint8Array;
}

/** One publication within a prepared live selection. */
export type PointLiveOperation = 'remove' | 'add' | 'update' | 'replace';

/** Common interpretation and update settings copied when preparing a selection. */
export interface PointLivePrepareOptions {
  /** Per-axis settings applied only to changed targets; omission of an axis preserves its configuration. */
  readonly interpolation: PointCoordinateInterpolation;
  /** Optional drawing policy; original point provenance remains unchanged. */
  readonly heightPolicy?: PointHistoryHeightPolicy;
  /** Prepare one complete source replacement instead of three incremental publications. Default false. */
  readonly snapshot?: boolean;
  /** Finite nonnegative drawing time, default performance.now(); never a UTC observation time.
   * Actual updates must not precede the source's accepted or evaluated time. Removal,
   * addition, identical-target skips and snapshots leave that clock unchanged. */
  readonly timestampMs?: number;
}

/** Fixed-size completion metadata for one accepted source publication. */
export interface PointLiveApplyResult {
  /** Whether this phase changed source state or accepted a nonempty incremental update. */
  readonly changed: boolean;
  /** Number of native commands applied by this phase; replacement reports its selected point count. */
  readonly count: number;
}

/** Owned validated selection awaiting explicit, individually atomic publications.
 * @remarks Apply remove, add and update exactly once in that order, including empty
 * phases. Snapshot preparations instead accept one replace. Each phase rechecks
 * current source state. Previously accepted phases remain applied if a later phase
 * fails or this preparation is disposed. Public callbacks may run between phases. */
export interface PointLivePreparation extends Disposable {
  /** Publish the next phase without reading point coordinates back into JavaScript.
   * @param operation Next incremental phase, or replace for a snapshot.
   * @returns Counts and change status for this phase.
   * @throws RangeError for invalid ordering, stale preparations, generation exhaustion
   * or invalid commands; Error for allocation failure or disposal.
   * @remarks A failed phase leaves source values, pending updates and accepted time
   * unchanged. Updates created after a callback recheck the source clock.
   * Preparing another accepted selection supersedes this preparation. */
  readonly apply: (operation: PointLiveOperation) => PointLiveApplyResult;
  /** Confirm native selected values after every publication and callback completes.
   * @throws RangeError when phases are incomplete, selection was already confirmed,
   * this is a raw-array preparation, or another preparation superseded it.
   * @remarks Only prepareSelection/prepareEvaluation support confirmation. This
   * operation does not publish source changes or allocate native selected storage.
   * Until confirmation, getSelected continues to return the preceding selection.
   * Callers must stop after callback-driven reconfiguration or disposal. */
  readonly commitSelected: () => void;
  /** Release remaining prepared work without undoing published phases; repeated disposal has no effect. */
  readonly release: () => void;
}

/** View-owned live projection with separately confirmed selected values. */
export interface PointLiveProjection extends Disposable {
  /** Validate and copy all selected changes before publishing any phase.
   * @param changes Complete values for changed identities, or removals; snapshot input contains complete membership.
   * @param options Common interpolation, drawing interpretation and input time.
   * @returns An independently owned preparation. Source state and clocks are unchanged.
   * @throws RangeError for invalid input or exhausted preparation identity; Error for allocation failure or disposal.
   * @remarks Rejected input leaves older preparations usable. Accepted input supersedes
   * older preparations. All owned preparations are released with this projection or point view. */
  readonly prepare: (
    changes: readonly PointLiveProjectionChange[],
    options: PointLivePrepareOptions
  ) => PointLivePreparation;
  /** Prepare native latest values without copying their coordinates into JavaScript.
   * @param selection Live selection from the same dataset.
   * @param options Drawing settings; snapshot requires complete membership.
   * @returns Owned work; the input may be disposed immediately after preparation.
   * @throws RangeError for copied/foreign results, incomplete snapshot membership,
   * invalid input or exhausted references; Error for disposed owners, allocation failure or retained-capacity limits.
   * @remarks Full selections derive removals from their complete membership; ordinary
   * change selections touch only their supplied IDs. All notifications must finish
   * before commitSelected confirms values for explicit queries. */
  readonly prepareSelection: (
    selection: PointLiveSelection,
    options: PointLivePrepareOptions
  ) => PointLivePreparation;
  /** Prepare a complete evaluated membership without explicit result readback.
   * @param evaluation Independent evaluation from the same dataset.
   * @param options Drawing settings; snapshot chooses one immediate replacement.
   * @returns Owned work retaining required rows independently of the input result.
   * @throws RangeError for copied/foreign results, invalid input or exhausted references;
   * Error for disposed owners, allocation failure or retained-capacity limits. */
  readonly prepareEvaluation: (
    evaluation: PointLiveEvaluation,
    options: PointLivePrepareOptions
  ) => PointLivePreparation;
  /** Explicitly read one confirmed observation and its provenance.
   * @param id Typed point identity; numeric zero signs identify the same point.
   * @returns Detached selected row, or undefined when absent.
   * @throws RangeError for invalid identity; Error for allocation failure or disposal.
   * @remarks Reads the last commitSelected result, independently of source current
   * interpolated coordinates and any applied but unconfirmed preparation.
   * Point and record identities preserve the selected point's numeric zero sign. */
  readonly getSelected: (id: PointId) => PointLiveEvaluationRow | undefined;
  /** Release this projection and every outstanding preparation, preserving already drawn points. */
  readonly release: () => void;
}
