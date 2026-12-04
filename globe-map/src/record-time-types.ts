// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointHistory } from './point-history-types.ts';
import type { PointLiveHistory } from './point-live-history-types.ts';

/** Provider-declared record times, copied once when a schedule is created. */
export type RecordTimeScheduleInput =
  | {
      /** A nonempty strictly ascending list of integer Date-range UTC values. */
      readonly kind: 'list';
      /** Values are copied before native allocation; later mutations have no effect. */
      readonly utcTimesMs: readonly number[] | Float64Array;
    }
  | {
      /** Equally spaced values without materializing the complete sequence. */
      readonly kind: 'range';
      /** First integer UTC millisecond within the Date range. */
      readonly startUtcTimeMs: number;
      /** Inclusive integer UTC bound; the start-to-end span must be a safe integer. */
      readonly endUtcTimeMs: number;
      /** Positive safe-integer step in milliseconds. */
      readonly stepMs: number;
    };

/** Immutable provider schedule owned by its map, independently of any query. */
export interface RecordTimeSchedule extends Disposable {
  /** Release this schedule; repeated calls have no effect.
   * @remarks Active queries defer physical release and reject their result after closure. */
  readonly release: () => void;
}

/** One ordered candidate source; repeated owners and different live generations are allowed. */
export type RecordTimeSource =
  | {
      /** Provider-declared schedule. */
      readonly kind: 'schedule';
      /** Live schedule created on the query's map runtime. */
      readonly schedule: RecordTimeSchedule;
    }
  | {
      /** Immutable finite history. */
      readonly kind: 'history';
      /** Undisposed finite history created on the query's map runtime. */
      readonly history: PointHistory;
    }
  | {
      /** Retained live observations. */
      readonly kind: 'live-history';
      /** Live history created on the query's map runtime. */
      readonly history: PointLiveHistory;
      /** Positive safe generation; omission selects the current generation without enumerating times. */
      readonly generation?: number;
    };

/** One source for latestTime; live candidates use the current clock without selecting a generation.
 * @remarks Schedule and finite-history ownership follows RecordTimeSource. Extra live
 * generation properties are not inspected at runtime; numeric generations are not part of this type. */
export type RecordTimeLatestSource =
  | Exclude<RecordTimeSource, { readonly kind: 'live-history' }>
  | {
      /** Committed latest live observation, independent of retained history. */
      readonly kind: 'live-history';
      /** Open live history created on the query's map runtime. */
      readonly history: PointLiveHistory;
      /** Latest observations do not select a recording generation. */
      readonly generation?: never;
    };

/** Inclusive UTC coverage extent; fractional endpoints are allowed for display ranges. */
export interface RecordTimeRange {
  /** Inclusive beginning in finite Date-range UTC milliseconds. */
  readonly startUtcTimeMs: number;
  /** Inclusive ending, at least the beginning. */
  readonly endUtcTimeMs: number;
}

/** Source availability and display padding, without changing the selected instant. */
export interface ResolvedRecordTimeRange {
  /** Fixed or automatic available range, or null when no range is known. */
  readonly available: RecordTimeRange | null;
  /** Available range extended to include an out-of-range selection, or null. */
  readonly display: RecordTimeRange | null;
  /** Whether a supplied selection lies outside a present available range. */
  readonly outOfRange: boolean;
}

/** One maximal occupied run in a bounded coverage grid. */
export interface RecordTimeCoverageRun {
  /** Inclusive starting bin index. */
  readonly start: number;
  /** Exclusive ending bin index. */
  readonly end: number;
  /** Left position as a percentage of the grid width. */
  readonly leftPercent: number;
  /** Run width as a percentage of the grid width. */
  readonly widthPercent: number;
}

/** Reusable mixed time lookup with independently owned, reusable native storage. */
export interface RecordTimeQuery extends Disposable {
  /** Find the closest record strictly before or after a finite Date-range instant.
   * @param sources Ordered owners from this map; borrowed only during this call.
   * @param utcTimeMs Search boundary in UTC milliseconds; fractions are allowed.
   * @param direction Select strictly earlier or later times; equal times are excluded.
   * @returns The selected UTC time, or null when no candidate exists.
   * @remarks Ties use the first source, including its zero sign. Empty input returns null.
   * Regular schedules retain double-precision index rounding, including at extreme Date bounds.
   * Reentry on this query or a borrowed owner is rejected. Disposed, forged and foreign
   * owners are rejected; no history times or regular schedule are fully enumerated. */
  readonly adjacentRecordTime: (
    sources: readonly RecordTimeSource[],
    utcTimeMs: number,
    direction: 'previous' | 'next'
  ) => number | null;
  /** Select the greatest latest time from the supplied native owners.
   * @param sources Synchronously borrowed owners from this map; live inputs select no generation.
   * @returns Detached UTC milliseconds, or null for empty input or no candidate.
   * @remarks Finite inputs use the actual last record/deletion time, schedules use the list
   * end or declared regular end without rounding to its final scheduled instant, and live
   * inputs use the committed receipt time in their current clock. Live latest is independent
   * of recording, retained coverage, point count and recording generation. No history times,
   * ranges or gaps are enumerated and no new live validity end is adopted. Equal zero values
   * prefer +0 regardless of source order; all -0 remains -0. All methods share query/owner
   * exclusion. Forged, foreign, disposed and currently closing live owners are rejected.
   * Returned values survive later queries, memory growth, input changes and disposal. */
  readonly latestTime: (
    sources: readonly RecordTimeLatestSource[]
  ) => number | null;
  /** Read the extent of source availability without enumerating history times or gaps.
   * @param sources Synchronously borrowed owners from this map, as for adjacentRecordTime.
   * @param mode Union uses raw extents before gaps; intersection uses actual common known
   * intervals after gaps. An empty input has no range; an empty source prevents intersection.
   * @returns Frozen, detached inclusive range, or null when none exists.
   * @remarks Finite histories and regular schedules cover continuous extents; a list covers
   * its declared isolated times. Live inputs use the selected generation/current clock and
   * respect previously adopted ends without adopting new ones. All methods share query and
   * owner exclusion. Closed owners and live owners currently closing are rejected. */
  readonly range: (
    sources: readonly RecordTimeSource[],
    mode: 'union' | 'intersection'
  ) => RecordTimeRange | null;
  /** Resolve available coverage and display padding without changing the selection.
   * @param sources Borrowed owners; validated even when a fixed range is supplied.
   * @param fixed Explicit inclusive range, or null for the raw source union.
   * @param now Finite Date-range UTC milliseconds; only automatic current-generation live
   * extents with existing coverage are extended to include this instant.
   * @param selected Finite Date-range UTC milliseconds, or null for no absolute selection.
   * @returns Frozen, detached ranges and out-of-range status. An in-range selection preserves
   * available endpoints; an outside selection extends display only. Fractions are allowed.
   * @remarks Input lifetime, exclusion and non-adopting live behavior follow range. */
  readonly resolveRange: (
    sources: readonly RecordTimeSource[],
    fixed: RecordTimeRange | null,
    now: number,
    selected: number | null
  ) => ResolvedRecordTimeRange;
  /** Compress known source intervals into maximal occupied visual runs.
   * @param sources Borrowed owners; their known coverage is combined as a union.
   * @param range Inclusive display extent with finite Date-range endpoints; fractions allowed.
   * @param width Integer grid width from one through 4096.
   * @returns Frozen detached array of frozen runs; empty coverage returns an empty array.
   * @remarks Isolated observations occupy at least one bin. Regular coverage uses its
   * declared end, without expanding scheduled times. Gap and percentage arithmetic retains
   * double rounding and signed-zero behavior. Lifetime and exclusion follow range; returned
   * values survive later queries, memory growth, input changes and owner/map disposal. */
  readonly coverageBins: (
    sources: readonly RecordTimeSource[],
    range: RecordTimeRange,
    width: number
  ) => readonly RecordTimeCoverageRun[];
  /** Release this query without releasing its input owners; idempotent. */
  readonly release: () => void;
}

/** Map-owned creation boundary for immutable schedules and reusable mixed queries. */
export interface RecordTimeFactory {
  /** Copy and validate a provider schedule without changing any earlier owner.
   * @param input Ordered discrete values or a bounded regular sequence.
   * @returns Owned immutable schedule; dispose it after replacing an old declaration. */
  readonly createRecordTimeSchedule: (
    input: RecordTimeScheduleInput
  ) => RecordTimeSchedule;
  /** @returns Independently disposable mixed query sharing this map's runtime. */
  readonly createRecordTimeQuery: () => RecordTimeQuery;
}
