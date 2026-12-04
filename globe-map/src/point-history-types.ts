// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobePoint, PointAttribute, PointId } from './types.ts';
import type { PointHeight, PointPlacement } from './height.ts';

/** Time semantics explicitly supplied by an observation format. */
export interface PointHistoryMetadata {
  /** Held observation, isolated instant, or explicitly bounded interval. */
  readonly kind: 'sample' | 'instant' | 'interval';
  /** Whether the validity end is included. */
  readonly endInclusive: boolean;
  /** Coordinate interpolation declared by the source, or delegated to the display. */
  readonly interpolation: 'application' | 'linear' | 'step' | 'discrete';
  /** Origin of the timestamp, independently of the rendering clock. */
  readonly timeBasis: 'source' | 'constant' | 'arrival' | 'timeless';
  /** Publication timestamp, or null when no version timestamp is supplied. */
  readonly issuedUtcTimeMs: number | null;
}

/** Original observation coordinates and scalar attributes, before drawing-height interpretation. */
export interface PointHistoryPoint extends GlobePoint {
  /** Original height, including missing values and source units; omission retains legacy coordinates. */
  readonly height?: PointHeight;
  /** Complete attributes; absent keys never inherit an earlier observation's values. */
  readonly attributes: Readonly<Record<string, PointAttribute>>;
}

/** An input observation or deletion. Input order breaks ties at equal timestamps. */
export type PointHistoryRecord =
  | {
      /** Explicit deletion. */
      readonly kind: 'delete';
      /** Typed source-local identity. */
      readonly id: PointId;
      /** UTC Unix milliseconds within the Date range. */
      readonly utcTimeMs: number;
    }
  | {
      /** Complete timestamped observation. */
      readonly kind: 'sample';
      /** Typed identity, equal to point.id. */
      readonly id: PointId;
      /** UTC Unix milliseconds within the Date range. */
      readonly utcTimeMs: number;
      /** Explicit validity end, or null to hold until the next record. */
      readonly endUtcTimeMs: number | null;
      /** Continuity group; changes prevent interpolation without asserting deletion. */
      readonly segment: string | number | null;
      /** Complete original point. */
      readonly point: PointHistoryPoint;
      /** Explicit source semantics; omission means an ordinary held sample. */
      readonly metadata?: PointHistoryMetadata;
    }
  | {
      /** A point that has no observation clock and remains present outside timed coverage. */
      readonly kind: 'timeless';
      /** Typed identity, equal to point.id; cannot also have timed records. */
      readonly id: PointId;
      /** Complete original point. */
      readonly point: PointHistoryPoint;
      /** Explicit source semantics, including an optional publication version. */
      readonly metadata?: PointHistoryMetadata;
    };

/** Coordinate interpolation requested by a display. */
export interface PointHistoryInterpolation {
  /** Inclusive maximum endpoint separation in safe-integer milliseconds; zero holds samples. */
  readonly maxGapMs: number;
}

/** Recorded coverage, including an explicit validity end. */
export interface PointHistoryRange {
  /** First recorded instant, inclusive. */
  readonly startUtcTimeMs: number;
  /** Last record or validity end, inclusive for coverage queries. */
  readonly endUtcTimeMs: number;
}

/** Provenance of one selected observation. */
export interface PointHistorySelection {
  /** Typed subject identity. */
  readonly id: PointId;
  /** Selected observation instant, or null for a timeless point. */
  readonly observedUtcTimeMs: number | null;
  /** One-based existence interval, separated by recorded deletions or validity gaps. */
  readonly lifetime: number;
  /** Used interpolation endpoints, or null for a recorded value. */
  readonly interpolation: PointHistoryRange | null;
  /** Explicit source semantics, when supplied. */
  readonly metadata?: PointHistoryMetadata;
}

/** Detached snapshot produced only by an explicit history evaluation request. */
export interface PointHistoryEvaluation {
  /** Requested UTC instant. */
  readonly utcTimeMs: number;
  /** Coverage result, including timeless membership outside timed coverage. */
  readonly status: 'ready' | 'empty' | 'out-of-range';
  /** Selected original points in first-identity order, with timeless points first. */
  readonly points: readonly PointHistoryPoint[];
  /** Provenance in the same order as points. */
  readonly records: readonly PointHistorySelection[];
  /** Selected observations excluded by validity or maximum age. */
  readonly expiredCount: number;
}

/** Immutable native observations. The creating map or runtime bounds their lifetime. */
export interface PointHistory extends Disposable {
  /** Validated input rows, including duplicates and deletions. */
  readonly recordCount: number;
  /** Differing records superseded at the same subject and timestamp. */
  readonly conflictCount: number;
  /** Timed coverage, or null when no timed records exist. */
  readonly range: PointHistoryRange | null;
  /** Sorted unique observation/deletion times; excludes implicit validity ends. */
  readonly recordTimes: readonly number[];
  /** Select one observation/deletion time without enumerating the complete index.
   * @param time Finite UTC milliseconds within the Date range; fractions are allowed.
   * @param direction Select strictly before or strictly after time; equality is excluded.
   * @returns The nearest recorded timestamp, or null when no candidate exists.
   * @throws RangeError for invalid input; Error after disposal or during a reentrant query. */
  readonly adjacentRecordTime: (
    time: number,
    direction: 'previous' | 'next'
  ) => number | null;
  /** Last actual record timestamp, or null when no timed records exist. */
  readonly latestUtcTimeMs: number | null;
  /** @param id Typed identity. @returns Whether any accepted row names this subject. */
  readonly hasId: (id: PointId) => boolean;
  /** Explicitly reads a detached complete snapshot; playback should use PointHistoryDisplay.seek.
   * @param utcTimeMs Requested UTC instant. @param maxAgeMs Inclusive maximum age, or null.
   * @param interpolation Display interpolation; omission/null holds observations.
   * @returns Independent immutable point values and provenance. */
  readonly evaluate: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    interpolation?: PointHistoryInterpolation | null
  ) => PointHistoryEvaluation;
  /** Releases this history; previously returned snapshots remain valid. */
  readonly release: () => void;
}

/** Unpublished import candidate, accepting bounded batches without changing a source. */
export interface PointHistoryBuilder extends Disposable {
  /** @param records Ordered observations. Invalid batches leave earlier candidate records intact.
   * @throws Error with a zero-based recordIndex when one original row is invalid, counted across accepted batches. */
  readonly append: (records: readonly PointHistoryRecord[]) => void;
  /** Validates temporal relationships and transfers the candidate into an immutable history.
   * @returns Owned history. No source display is changed.
   * @throws Error with a zero-based recordIndex when temporal relationships make one original row invalid. */
  readonly finish: () => PointHistory;
  /** Releases an unfinished candidate; harmless after finish or previous disposal. */
  readonly release: () => void;
}

/** Synchronous history construction on an already initialized native runtime. */
export interface PointHistoryFactory {
  /** @returns An unpublished import candidate. */
  readonly beginPointHistory: () => PointHistoryBuilder;
  /** @param records Complete ordered input. @returns Owned validated history, detached from input objects. */
  readonly createPointHistory: (
    records: readonly PointHistoryRecord[]
  ) => PointHistory;
}

/** Source-wide interpretation applied only to drawing, preserving original observations. */
export interface PointHistoryHeightPolicy {
  /** Common interpretation choices. */
  readonly settings: {
    /** Preserve each observation's placement or explicitly override it. */
    readonly placement: 'source' | PointPlacement;
    /** Preserve original units or interpret numeric values in the selected units. */
    readonly unit: 'source' | 'meters' | 'feet';
    /** Datum override, or null to retain each observation's reference. */
    readonly reference: string | null;
    /** Explicit correction for absolute heights, or null. */
    readonly correctionId: string | null;
    /** Deliberate fallback for missing heights. */
    readonly missing: 'zero' | 'clamp-to-terrain';
  };
  /** Explicit format policy flattening absolute heights to scene zero. */
  readonly absoluteZero: boolean;
  /** Explicit format policy flattening relative heights to scene zero. */
  readonly relativeZero: boolean;
}

/** Options for evaluating and drawing a history at one instant. */
export interface PointHistorySeekOptions {
  /** Starts a new existence generation for every retained identity; normally lifetime changes are detected automatically. */
  readonly resetGeneration?: boolean;
  /** Inclusive maximum observation age; omission/null holds until the next record. */
  readonly maxAgeMs?: number | null;
  /** Application movement policy; omission/null holds recorded values. */
  readonly interpolation?: PointHistoryInterpolation | null;
  /** Drawing interpretation; omission preserves the existing default height behavior. */
  readonly heightPolicy?: PointHistoryHeightPolicy;
}

/** Small completion metadata; contains no per-point coordinate readback. */
export interface PointHistorySeekResult {
  /** Coverage outcome. */
  readonly status: 'ready' | 'empty' | 'out-of-range';
  /** Number of selected points. */
  readonly count: number;
  /** Observations excluded by validity or maximum age. */
  readonly expiredCount: number;
  /** Whether this view’s displayed points changed. */
  readonly changed: boolean;
}

/** Historical display owned by one point view. Completed selection data survives disposal of its history. */
export interface PointHistoryDisplay extends Disposable {
  /** Atomically evaluates history and replaces this view’s drawing snapshot.
   * @param history History registered on the view’s dataset. @param utcTimeMs Requested UTC instant.
   * @param options Validity, interpolation and drawing interpretation.
   * @returns Completion metadata without expanding selected coordinates into JavaScript. */
  readonly seek: (
    history: PointHistory,
    utcTimeMs: number,
    options?: PointHistorySeekOptions
  ) => PointHistorySeekResult;
  /** Reads one detached original observation and its provenance.
   * @param id Typed identity. @returns Selected original point and provenance, or undefined. */
  readonly getSelected: (id: PointId) =>
    | {
        readonly point: PointHistoryPoint;
        readonly record: PointHistorySelection;
      }
    | undefined;
  /** Releases selection resources while preserving the displayed positions. */
  readonly release: () => void;
}
