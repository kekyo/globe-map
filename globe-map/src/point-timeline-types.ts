// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  PointHistory,
  PointHistoryRecord,
  PointHistoryRange,
  PointHistorySeekOptions,
  PointHistorySeekResult,
  PointHistoryPoint,
  PointHistorySelection,
} from './point-history-types.ts';
import type { PointLiveHistorySelection } from './point-live-history-types.ts';
import type {
  PointLiveEvaluation,
  PointLiveEvaluationRecord,
} from './point-live-evaluation-types.ts';
import type { PointId } from './types.ts';

/** Coordinate and provenance of one explicitly requested observation. */
export interface PointTimelineRow {
  /** Original height and attributes, independent of drawing policy. */
  readonly point: PointHistoryPoint;
  /** History or live provenance, including interpolation endpoints. */
  readonly record: PointHistorySelection | PointLiveEvaluationRecord;
}

/** Small publication result. A null requested time means follow the latest observation. */
export interface PointTimelineState extends Omit<
  PointHistorySeekResult,
  'status'
> {
  /** Coverage of the last request. */
  readonly status:
    PointHistorySeekResult['status'] | 'gap' | 'pending' | 'error';
  /** Failure of the current request. Last confirmed values are preserved. */
  readonly error?: Error;
  /** Requested UTC millisecond or null for latest. */
  readonly requestedTime: number | null;
  /** UTC millisecond of the confirmed selection. */
  readonly displayedTime: number | null;
  /** Whether the application froze the selected values. */
  readonly pinned: boolean;
  /** A frozen selection has received changes since confirmation. */
  readonly stale: boolean;
}

/** Time index shared by synchronous and remote providers. */
export interface PointTimelineQueries {
  /** @param listener Called when the global time index may have changed, independently of the view.
   * @returns Remove the listener. Absent for providers without index notifications. */
  readonly subscribeIndex?: (listener: () => void) => () => void;
  /** @returns Retained UTC coverage, or null without timed observations. */
  readonly getRange: () =>
    PointHistoryRange | null | Promise<PointHistoryRange | null>;
  /** @returns Most recent observation time, independently of retention. */
  readonly getLatestTime: () => number | null | Promise<number | null>;
  /** @param time UTC milliseconds. @param direction Strict search direction.
   * @returns Nearest distinct time or null when exhausted. */
  readonly getAdjacentRecordTime: (
    time: number,
    direction: 'previous' | 'next'
  ) => number | null | Promise<number | null>;
}

/** A complete membership for the request, including the time actually evaluated. */
export interface PointTimelineSnapshot {
  /** Discriminator for a server-evaluated result. */
  readonly kind: 'snapshot';
  /** Ready requires visible rows. All other statuses require empty rows. */
  readonly status: PointHistorySeekResult['status'] | 'gap';
  /** Selected UTC milliseconds, or null for an empty latest value. */
  readonly utcTimeMs: number | null;
  /** Original coordinates and the observations used to evaluate them. */
  readonly rows: readonly PointTimelineRow[];
  /** Observations excluded by validity or age. */
  readonly expiredCount?: number;
}

/** Geographic coverage in equirectangular tiles. Level zero has two columns. */
export interface TimelineArea {
  /** Complete tile set. An empty array selects no area. */
  readonly tiles: readonly {
    readonly z: number;
    readonly x: number;
    readonly y: number;
  }[];
  /** Points to include even outside the area. */
  readonly trackedIds: readonly PointId[];
}

/** One view's space and time subscription. */
export interface TimelineInterest extends TimelineArea {
  /** Latest observations or the inclusive range affected by a historical selection. */
  readonly time:
    | { readonly kind: 'latest' }
    | ({ readonly kind: 'range' } & PointHistoryRange);
}

/** The source owns delivery until release. */
export interface PointTimelineSubscription {
  /** @param interest Replacement for the entire subscription. */
  readonly setInterest: (interest: TimelineInterest) => void;
  /** Stop delivery and release transport resources. */
  readonly release: () => void;
}

/** Complete observation interval. Split windows at gaps, clock changes and recording restarts. */
export interface PointTimelineWindow {
  /** Discriminator for native evaluation. */
  readonly kind: 'window';
  /** Inclusive coverage, possibly narrower than requested. */
  readonly range: PointHistoryRange;
  /** Time basis of all records in this interval. */
  readonly clock: 'event' | 'arrival';
  /** Recording generation. Notify the subscriber when it changes. */
  readonly generation: number;
  /** Include timeless subjects, predecessor samples, deletions and the next interpolation endpoints. */
  readonly records: readonly PointHistoryRecord[];
  /** One-based lifetime of the first retained sample for each subject. Omission starts at one. */
  readonly lifetimes?: readonly {
    readonly id: PointId;
    readonly lifetime: number;
  }[];
}

/** Per-display policy for prefetch and native retention. */
export interface PointTimelineProviderOptions {
  /** Total interval in milliseconds, centered on the playhead. Zero requests a single instant. */
  readonly windowMs?: number;
  /** Maximum retained native history bytes, excluding the active drawing frame. Defaults to 8 MiB. */
  readonly maxBytes?: number;
}

/** Adapter counters since the display was bound. */
export interface PointTimelineCacheStats {
  /** Completed selections from local windows. */
  readonly hits: number;
  /** External observation reads, including retries. */
  readonly reads: number;
  /** Native memory currently retained by cached histories. */
  readonly bytes: number;
  /** Current capacity of the shared WebAssembly heap, including free space. */
  readonly heapBytes: number;
  /** Currently reusable coverage and its recording identity, if any. */
  readonly window: Pick<
    PointTimelineWindow,
    'range' | 'clock' | 'generation'
  > | null;
}

/** Read-only connection to an independently written timeline. */
export interface PointTimelineSource {
  /** @param listener Notify changes to global search results, without sending observations.
   * @returns Remove the listener. */
  readonly subscribeIndex?: (listener: () => void) => () => void;
  /** @param signal Cancel on teardown. @returns Full retained range. */
  readonly getRange: (signal: AbortSignal) => Promise<PointHistoryRange | null>;
  /** @param signal Cancel on teardown. @returns Latest committed observation. */
  readonly getLatestTime: (signal: AbortSignal) => Promise<number | null>;
  /** @param time UTC milliseconds. @param direction Strict search direction.
   * @param signal Cancel on teardown. @returns Nearest individual record time. */
  readonly getAdjacentRecordTime: (
    time: number,
    direction: 'previous' | 'next',
    signal: AbortSignal
  ) => Promise<number | null>;
  /** @param request Time and evaluation options. @param signal Cancel obsolete work.
   * @returns One complete response. Reject transport failures. */
  readonly read: (
    request: PointTimelineRequest,
    signal: AbortSignal
  ) => Promise<PointTimelineSnapshot | PointTimelineWindow>;
  /** @param interest Initial subscription, installed before the first read.
   * @param listener Notify once changes can be read, including on reconnect.
   * @returns Independent subscription for this display. */
  readonly subscribe?: (
    interest: TimelineInterest,
    listener: () => void
  ) => PointTimelineSubscription;
}

/** Selection request issued by one display. */
export interface PointTimelineRequest {
  /** UTC millisecond or null to follow latest. */
  readonly time: number | null;
  /** Complete membership to read. */
  readonly interest: TimelineInterest;
  /** Immutable presentation policy for this display. */
  readonly options: PointHistorySeekOptions;
}

/** View-owned destination. All inputs are borrowed for a single synchronous call. */
export interface PointTimelineTarget {
  /** @param request Current request. @param result Complete evaluated snapshot. */
  readonly snapshot: (
    request: PointTimelineRequest,
    result: PointTimelineSnapshot
  ) => void;
  /** @param request Active request. @param history Finite history. @param time Effective UTC instant. */
  readonly history: (
    request: PointTimelineRequest,
    history: PointHistory,
    time: number
  ) => void;
  /** @param request Active request. @param selection Complete latest selection. */
  readonly latest: (
    request: PointTimelineRequest,
    selection: PointLiveHistorySelection
  ) => void;
  /** @param request Active request. @param evaluation Complete historical evaluation. */
  readonly evaluation: (
    request: PointTimelineRequest,
    evaluation: PointLiveEvaluation
  ) => void;
}

/** One renderer per display. */
export interface PointTimelineRenderer extends PointTimelineQueries {
  /** @param request Selection to publish on the bound target.
   * @param signal Aborted on interruption or disposal.
   * @returns Nothing after synchronous publication, or a promise for asynchronous work.
   * @remarks Publish exactly once with the original request object. Obsolete requests are rejected. */
  readonly render: (
    request: PointTimelineRequest,
    signal: AbortSignal
  ) => void | Promise<void>;
  /** Drop cached observations before a manual re-read. */
  readonly invalidate?: () => void;
  /** @returns Counters for this display. */
  readonly getCacheStats?: () => PointTimelineCacheStats;
  /** @param listener Invalidate the current selection after an observable change.
   * @returns Idempotent removal function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Release private resources, leaving shared history ownership with the caller. */
  readonly release: () => void;
}

/** Factory for a view-local renderer.
 * @remarks Borrow the target only while its renderer is open. The renderer owns its
 * subscriptions, outstanding reads and native inputs. Release each temporary
 * input after the synchronous target call, including when the call throws. */
export interface PointTimelineProvider {
  /** @param target View-owned destination. @returns An independent renderer. */
  readonly createDisplay: (
    target: PointTimelineTarget
  ) => PointTimelineRenderer;
}

/** History bound to one view. Replacing the display closes its previous binding. */
export interface PointTimelineDisplay extends PointTimelineQueries, Disposable {
  /** @param time UTC milliseconds. @returns Immediate selection status. */
  readonly seek: (time: number) => PointTimelineState;
  /** @returns Current selection, following subsequent observations. */
  readonly followLatest: () => PointTimelineState;
  /** @returns Status after re-evaluating the current request. */
  readonly refresh: () => PointTimelineState;
  /** @param area Complete geographic interest and explicitly tracked identities.
   * @returns Current state. Re-reads an active selection if the scope changed. */
  readonly setInterest: (area: TimelineArea) => PointTimelineState;
  /** Freeze confirmed values while continuing to observe invalidations. */
  readonly pin: () => void;
  /** @returns The most recent result for the selected time or latest mode. */
  readonly unpin: () => PointTimelineState;
  /** @returns Memory and read counts for the current display. */
  readonly getCacheStats: () => PointTimelineCacheStats;
  /** @returns Current immutable selection state. */
  readonly getState: () => PointTimelineState;
  /** @param id Point identity. @returns Confirmed observation or undefined. */
  readonly getSelected: (id: PointId) => PointTimelineRow | undefined;
  /** @param listener Called after state changes. @returns Unsubscribe function. */
  readonly subscribe: (
    listener: (state: PointTimelineState) => void
  ) => () => void;
  /** Close this display without releasing the supplied history. */
  readonly release: () => void;
}
