// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointId } from './types.ts';
import type { PointLiveEvaluation } from './point-live-evaluation-types.ts';
import type { PointHistoryInterpolation } from './point-history-types.ts';
import type {
  PointLiveSelection,
  PointLiveSelectionState,
  PointLiveStore,
  PointLiveStoreClock,
} from './point-live-store-types.ts';

/** Map-owned creation of live histories and shared logical budgets. */
export interface PointLiveHistoryFactory {
  /** Create a history without changing any displayed source.
   * @param options Initial recording policies. @param budget Shared budget on the same runtime.
   * @returns Independently disposable history, also released with its map.
   * @remarks The map also releases outstanding native selections and evaluations. */
  readonly createPointLiveHistory: (
    options: PointLiveHistoryOptions,
    budget: PointLiveHistoryBudget
  ) => PointLiveHistory;
  /** Create a shared budget for histories on this map's runtime.
   * @param maxBytes Nonnegative logical byte limit.
   * @returns Explicitly disposable budget reference, also released with its map. */
  readonly createPointLiveHistoryBudget: (
    maxBytes: number
  ) => PointLiveHistoryBudget;
}

/** Fixed metadata captured alongside a history's latest selection. */
export interface PointLiveHistorySelectionState extends PointLiveSelectionState {
  /** Selected membership clock. */
  readonly clock: PointLiveStoreClock;
  /** History revision at selection time. */
  readonly revision: number;
  /** IDs considered by the most recent accepted receipt's reconstruction. */
  readonly reconstructedIds: number;
}

/** Independent latest selection with captured history metadata. */
export interface PointLiveHistorySelection extends PointLiveSelection {
  /** @returns Fixed metadata without observing retained coverage or reading points. */
  readonly getState: () => PointLiveHistorySelectionState;
}

/** Optional policies for a native live-history owner. */
export interface PointLiveHistoryOptions {
  /** Initial membership clock; defaults to arrival. */
  readonly clock?: PointLiveStoreClock;
  /** Retained receipt duration; defaults to ten minutes. */
  readonly retentionMs?: number;
  /** Source history logical byte limit; defaults to 64 MiB. */
  readonly maxBytes?: number;
  /** Allowed event lead over receipt; defaults to five minutes. */
  readonly futureToleranceMs?: number;
  /** Valid-time sources permit forecasts without an event retention floor. */
  readonly timeDomain?: 'observation' | 'valid-time';
  /** Snapshot checkpoint interval; defaults to 32 retained receipts. */
  readonly checkpointInterval?: number;
}

/** Inclusive recorded coverage within one clock and recording generation. */
export interface PointLiveHistoryRange {
  /** Clock that supplies the membership times. */
  readonly clock: PointLiveStoreClock;
  /** Recording generation, independent of other generations' coverage. */
  readonly generation: number;
  /** Earliest retained time. */
  readonly startUtcTimeMs: number;
  /** Latest retained time or adopted validity end. */
  readonly endUtcTimeMs: number;
}

/** Missing observations which prevent interpolation across their interval. */
export interface PointLiveHistoryGap {
  /** Clock of the gap boundaries. */
  readonly clock: PointLiveStoreClock;
  /** Recording generation containing the gap. */
  readonly generation: number;
  /** First unknown millisecond, inclusive. */
  readonly startUtcTimeMs: number;
  /** Recovery snapshot time, exclusive; null denotes an open gap. */
  readonly endUtcTimeMs: number | null;
  /** Exact host reason or an internal recording/retention reason. */
  readonly reason: string;
}

/** Detached history metadata; point values remain in native storage. */
export interface PointLiveHistoryState {
  /** A complete current baseline is known without an unresolved gap. */
  readonly complete: boolean;
  /** Currently selected membership clock. */
  readonly clock: PointLiveStoreClock;
  /** Current recording generation. */
  readonly generation: number;
  /** Revision of retained observations and coverage. */
  readonly revision: number;
  /** User preference for recording; latest values continue when false. */
  readonly recording: boolean;
  /** Reason new history is accepted or suspended under the selected clock. */
  readonly recordingStatus:
    'recording' | 'disabled' | 'clock-rollback' | 'budget-exceeded';
  /** Receipt time moved backward and awaits explicit resume. */
  readonly receiptUncertain: boolean;
  /** The most recent receipt contained an event beyond future tolerance. */
  readonly futureEvent: boolean;
  /** Configured future tolerance, in milliseconds. */
  readonly futureToleranceMs: number;
  /** Configured receipt retention duration, in milliseconds. */
  readonly retentionMs: number;
  /** Configured source history logical byte limit. */
  readonly maxBytes: number;
  /** Current clock/generation coverage, or null without retained times. */
  readonly range: Pick<
    PointLiveHistoryRange,
    'startUtcTimeMs' | 'endUtcTimeMs'
  > | null;
  /** Available coverage in retained generation order, arrival before event. */
  readonly ranges: readonly PointLiveHistoryRange[];
  /** Retained missing intervals in insertion order. */
  readonly gaps: readonly PointLiveHistoryGap[];
  /** Most recent usable time for the selected clock, or null. */
  readonly latestUtcTimeMs: number | null;
  /** Retained receipts, including empty batches and snapshots. */
  readonly recordCount: number;
  /** Accepted conflicts at an already recorded event time. */
  readonly conflictCount: number;
  /** History, reconstruction, gaps and pin logical charges; not physical heap size. */
  readonly managedBytes: number;
  /** Fixed result's logical charge, already included in managedBytes. */
  readonly pinnedBytes: number;
  /** Latest values and projection metadata, outside the history budget. */
  readonly latestBytes: number;
  /** The pinned result predates the current history revision. */
  readonly pending: boolean;
  /** At least one receipt required by the pinned result was evicted. */
  readonly onlyPinned: boolean;
}

/** Detached fixed-size metadata without enumerating retained ranges or gaps. */
export interface PointLiveHistorySummary extends Omit<
  PointLiveHistoryState,
  'ranges' | 'gaps'
> {
  /** Retained coverage rows across both clocks and all generations. */
  readonly rangeCount: number;
  /** Retained missing intervals across both clocks and all generations. */
  readonly gapCount: number;
  /** Generations with retained coverage in the currently selected clock. */
  readonly clockGenerationCount: number;
}

/** One native core's shared budget for independently owned live histories. */
export interface PointLiveHistoryBudget extends Disposable {
  /** Read aggregate logical accounting without enumerating observations.
   * @returns Fixed-size aggregate state. */
  readonly getState: () => {
    /** Configured aggregate history limit. */
    readonly maxBytes: number;
    /** Sum of attached owners' logical history charges. */
    readonly managedBytes: number;
    /** Attached history owners. */
    readonly sourceCount: number;
  };
  /** Release this budget reference; attached histories retain their own ownership. */
  readonly release: () => void;
}

/** Retained native history with explicit metadata and latest-value readback boundaries. */
export interface PointLiveHistory
  extends
    Pick<PointLiveStore, 'accept' | 'acceptSnapshots' | 'acceptBatch'>,
    Disposable {
  /** @returns Whether this history has closed, including closure by its map.
   * @remarks Reads lifetime state without accessing native memory or retained coverage. */
  readonly isDisposed: () => boolean;
  /** Select a membership clock without rebuilding retained input.
   * @param clock Arrival or event clock. */
  readonly configureClock: (clock: PointLiveStoreClock) => void;
  /** Apply source limits and evict retained receipts as required.
   * @param limits New source history policy. */
  readonly configureLimits: (limits: {
    /** Nonnegative receipt retention duration. */
    readonly retentionMs: number;
    /** Nonnegative logical byte limit, at least the retained pin charge. */
    readonly maxBytes: number;
    /** Omitted preserves the current time domain. */
    readonly timeDomain?: 'observation' | 'valid-time';
  }) => void;
  /** Create an independent native latest selection.
   * @param maxAgeMs Inclusive maximum age, or null.
   * @param changes Consume changed IDs/deadlines instead of selecting all values.
   * @param reset Force a complete change selection.
   * @returns Owned selection; the caller releases it independently of this history.
   * @remarks Map disposal also releases outstanding selections and evaluations. */
  readonly selectLatest: (
    maxAgeMs: number | null,
    changes: boolean,
    reset: boolean
  ) => PointLiveHistorySelection;
  /** Select historical observations, with compatible interpolation and latest timeless values.
   * @param utcTimeMs Requested integer UTC instant.
   * @param maxAgeMs Inclusive maximum observation age, or null.
   * @param generation Recording generation; omission selects the current generation.
   * @param interpolation Application interpolation; omission/null holds application-controlled observations.
   * @returns Independent native result; the caller must dispose it.
   * @remarks Source-declared linear interpolation remains enabled when application interpolation is null. */
  readonly selectAt: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    generation?: number,
    interpolation?: PointHistoryInterpolation | null
  ) => PointLiveEvaluation;
  /** Select history through the latest instant, or age latest observations at a later instant.
   * @param utcTimeMs Requested integer UTC instant.
   * @param maxAgeMs Inclusive maximum observation age, or null.
   * @param interpolation Application interpolation for the historical branch, or null.
   * @returns Independent native result; the caller must dispose it. */
  readonly selectCurrent: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    interpolation: PointHistoryInterpolation | null
  ) => PointLiveEvaluation;
  /** Freeze an evaluated result within the source and shared history budgets.
   * @param utcTimeMs Requested integer UTC instant.
   * @param maxAgeMs Inclusive maximum observation age, or null.
   * @param generation Recording generation; omission selects the current generation.
   * @param interpolation Application interpolation; omission/null holds application-controlled observations.
   * @returns Independent reference to the pin present after notifications, or null
   * if a listener unpins or disposes this history. The caller must dispose the result.
   * @remarks Budget rejection preserves the previous pin. Notification exceptions
   * propagate after the mutation commits. Returned metadata is a fixed snapshot. */
  readonly pin: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    generation?: number,
    interpolation?: PointHistoryInterpolation | null
  ) => PointLiveEvaluation | null;
  /** Retain the current pin without evaluating history or reading point values.
   * @returns Independent result reference with current onlyPinned metadata, or null.
   * The caller must dispose it; its values and metadata remain fixed after return. */
  readonly pinned: () => PointLiveEvaluation | null;
  /** Release the history's pin reference without changing the recording preference.
   * @remarks Independently acquired results remain alive. No pin is a no-op. */
  readonly unpin: () => void;
  /** Read detached retained metadata.
   * @returns State with immutable ranges and gaps. */
  readonly getState: () => PointLiveHistoryState;
  /** Read fixed-size metadata and counts without enumerating ranges or gaps.
   * @returns Immutable detached summary; after closure, closed metadata with zero counts.
   * @remarks Observes and adopts validity ends in the same order as getState.
   * An exception from instrumentation after native completion does not undo adoption.
   * @throws Error if closure occurs during the query, while closing, or on reentry. */
  readonly getSummary: () => PointLiveHistorySummary;
  /** Read one generation's coverage in the currently selected clock.
   * @param generation Positive safe-integer recording generation; omission selects the current one.
   * @returns Immutable detached inclusive endpoints, or null without retained coverage.
   * @remarks Respects previously adopted validity ends without adopting new ones.
   * @throws RangeError for invalid input; Error after disposal, while closing, or on reentry. */
  readonly generationRange: (
    generation?: number
  ) => Pick<PointLiveHistoryRange, 'startUtcTimeMs' | 'endUtcTimeMs'> | null;
  /** Start unknown coverage while preserving latest observations.
   * @param reason Exact valid Unicode text. @param boundaryUtcTimeMs Inclusive gap boundary. */
  readonly markGap: (reason: string, boundaryUtcTimeMs: number) => void;
  /** Set the recording preference without stopping latest updates.
   * @param enabled Whether subsequent receipts may be recorded. */
  readonly setRecording: (enabled: boolean) => void;
  /** Resume recording in a new generation, retaining incomplete latest observations. */
  readonly resume: () => void;
  /** Discard source contents and pins in a new generation, preserving the recording preference. */
  readonly reset: () => void;
  /** Enumerate sorted unique retained instants in the current clock.
   * @param generation Recording generation; omitted selects the current one.
   * @returns Detached retained times. */
  readonly recordTimes: (generation?: number) => readonly number[];
  /** Select one retained instant in the current clock without enumerating all times.
   * @param time Finite UTC milliseconds within the Date range; fractions are allowed.
   * @param direction Select strictly before or strictly after time; equality is excluded.
   * @param generation Positive safe-integer recording generation; omission selects the current one.
   * @returns The nearest retained timestamp, or null when no candidate exists.
   * @remarks Uses the same retention boundaries as recordTimes without observing coverage ranges.
   * @throws RangeError for invalid input; Error after disposal or during a reentrant query. */
  readonly adjacentRecordTime: (
    time: number,
    direction: 'previous' | 'next',
    generation?: number
  ) => number | null;
  /** Look up one typed ID in retained evidence without reconstructing complete point arrays.
   * @param id Typed source identity. @param generation Generation; omitted selects the current one.
   * @returns Whether history, latest values or a pin retain evidence of this ID. */
  readonly hasRetainedId: (id: PointId, generation?: number) => boolean;
  /** Observe coherent changes after shared limits have been enforced.
   * @param listener Synchronous notification; reentry is permitted.
   * @returns Idempotent unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Release retained values and unregister from the shared budget.
   * @remarks Independent selections and evaluations remain readable until their own
   * disposal or map disposal. If closing fails, isDisposed reports whether it
   * committed: false permits retry; true also covers an exception from a listener
   * after closure. Repeated calls after closure have no effect. */
  readonly release: () => void;
}
