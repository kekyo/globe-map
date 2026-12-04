// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointAttribute, PointHeight, PointId } from 'globe-map';
import { validatePointHeight } from 'globe-map';
import type {
  PointHistoryPoint as TemporalPoint,
  RecordTimeRange as TemporalRange,
} from 'globe-map';
import { validateTemporalMetadata } from './temporal-metadata.ts';
import type { TemporalMetadata } from './temporal-metadata.ts';
import {
  interpolateTemporalPosition,
  interpolateLinearTemporalPosition,
  validateTemporalInterpolation,
} from './temporal-interpolation.ts';
import type {
  TemporalInterpolationSettings,
  TemporalInterpolationSpan,
} from './temporal-interpolation.ts';

// Bounds used by the reference implementation for normalized membership.
const POINT_INPUT_LIMITS = {
  points: 100_000,
  membershipBytes: 32 * 1024 * 1024,
};

/** Clock used for snapshot membership and explicit ID changes. */
export type LiveHistoryClock = 'arrival' | 'event';

/** Complete point observation; unknown observation times remain null. */
export interface LiveHistoryPoint extends TemporalPoint {
  /** Original observation time, independently of the collection timestamp. */
  readonly observedUtcTimeMs: number | null;
  /** Exclusive validity end; omitted/null has no explicit expiry. */
  readonly endUtcTimeMs?: number | null;
  /** Explicit movement segment; changes break interpolation without asserting deletion. */
  readonly segment?: string | number | null;
  /** Source validity, interpolation and timestamp provenance. */
  readonly metadata?: TemporalMetadata;
}

/** One complete, validated receipt from a live input. */
export interface LiveHistorySnapshot {
  /** UTC Unix milliseconds sampled at receipt. */
  readonly receivedUtcTimeMs: number;
  /** Declared collection time; null means it is unavailable. */
  readonly eventUtcTimeMs: number | null;
  /** Publication of the complete collection, never inferred from individual points. */
  readonly issuedUtcTimeMs?: number | null;
  /** Complete membership and scalar point values. */
  readonly points: readonly LiveHistoryPoint[];
}

/** One explicit change; omitted event time uses the batch event time. */
export type LiveHistoryOperation = (
  | {
      /** Complete replacement of this ID's observation. */
      readonly kind: 'sample';
      /** Typed identity, values and observation provenance. */
      readonly point: LiveHistoryPoint;
    }
  | {
      /** Explicit removal; absent IDs are otherwise retained. */
      readonly kind: 'delete';
      /** Source-local typed identity. */
      readonly id: PointId;
    }
) & {
  /** Original operation instant; null leaves the event clock unavailable. */
  readonly eventUtcTimeMs?: number | null;
};

/** Atomically validated ID changes; it never implies complete membership. */
export interface LiveHistoryBatch {
  /** UTC receipt sampled once for the whole framed unit. */
  readonly receivedUtcTimeMs: number;
  /** Default event instant for operations without an explicit instant. */
  readonly eventUtcTimeMs: number | null;
  /** Operations in wire order; same-time conflicts use this order. */
  readonly operations: readonly LiveHistoryOperation[];
}

/** History resource settings, independent of the live display's current state. */
export interface LiveHistoryOptions {
  /** Initial membership clock; defaults to arrival. */
  readonly clock?: LiveHistoryClock;
  /** Retained duration per clock generation; defaults to ten minutes. */
  readonly retentionMs?: number;
  /** Source history byte limit; defaults to 64 MiB. */
  readonly maxBytes?: number;
  /** Maximum future event lead over receipt; defaults to five minutes. */
  readonly futureToleranceMs?: number;
  /** Valid-time sources allow forecasts and retain history by receipt age. */
  readonly timeDomain?: 'observation' | 'valid-time';
  /** Maximum records between complete reconstruction bases; defaults to 32. */
  readonly checkpointInterval?: number;
}

/** Independently covered interval; generations never imply continuity. */
export interface LiveHistoryRange extends TemporalRange {
  /** Membership clock for this coverage. */
  readonly clock: LiveHistoryClock;
  /** Explicit recording generation. */
  readonly generation: number;
}

/** Known interval whose missing observations must not be interpolated. */
export interface LiveHistoryGap {
  /** Clock in which the boundary is expressed. */
  readonly clock: LiveHistoryClock;
  /** Recording generation containing the gap. */
  readonly generation: number;
  /** First unknown millisecond, inclusive. */
  readonly startUtcTimeMs: number;
  /** First recovered snapshot time, exclusive; null means still open. */
  readonly endUtcTimeMs: number | null;
  /** Host-provided reason, or an internal retention/recording reason. */
  readonly reason: string;
}

/** Provenance and continuity of one displayed point. */
export interface LiveHistorySelectedRecord {
  /** Stable, typed identity. */
  readonly id: PointId;
  /** Original per-point observation instant, never synthesized. */
  readonly observedUtcTimeMs: number | null;
  /** Actual receipt of this observation, independently of later updates to other IDs. */
  readonly receivedUtcTimeMs: number;
  /** Observation time, or the explicitly selected collection clock as a fallback. */
  readonly ageBasisUtcTimeMs: number;
  /** Stable token within a revision; deletion and missing coverage break continuity. */
  readonly lifetime: number;
  /** Explicit movement continuity, independent of existence lifetime. */
  readonly segment: string | number | null;
  /** Membership-clock endpoints used for coordinates; null means recorded-value holding. */
  readonly interpolation: TemporalInterpolationSpan | null;
  /** Declared time semantics and issue version, when supplied. */
  readonly metadata?: TemporalMetadata;
}

/** Immutable evaluated frame; it never supplies a renderer clock value. */
export interface LiveHistoryEvaluation {
  /** A complete baseline is known and no unresolved gap precedes this frame. */
  readonly complete: boolean;
  /** Evaluation instant, or null before a usable latest collection exists. */
  readonly utcTimeMs: number | null;
  /** Empty is a valid known snapshot; gap and out-of-range are unknown coverage. */
  readonly status: 'ready' | 'empty' | 'gap' | 'out-of-range';
  /** Complete immediately applicable points. */
  readonly points: readonly TemporalPoint[];
  /** Provenance in the same order as points. */
  readonly records: readonly LiveHistorySelectedRecord[];
  /** Number hidden by the explicit maximum age. */
  readonly expiredCount: number;
  /** Selected clock. */
  readonly clock: LiveHistoryClock;
  /** Selected recording generation. */
  readonly generation: number;
  /** History revision used for evaluation. */
  readonly revision: number;
  /** Receipt instant of the selected update, if any. */
  readonly receivedUtcTimeMs: number | null;
  /** Original collection time, if any. */
  readonly eventUtcTimeMs: number | null;
  /** Whether receipt time was uncertain when this snapshot arrived. */
  readonly receiptUncertain: boolean;
  /** This pinned result survives after its underlying history was evicted. */
  readonly onlyPinned: boolean;
}

/** One changed visible identity, or its removal, after a latest-frame evaluation. */
export type LiveHistoryChange =
  | {
      /** Typed source identity. */
      readonly id: PointId;
      /** Complete visible value. */
      readonly point: TemporalPoint;
      /** Observation provenance and continuity. */
      readonly record: LiveHistorySelectedRecord;
    }
  | {
      /** Typed source identity removed from the display. */
      readonly id: PointId;
      /** No currently visible value. */
      readonly point: null;
      /** No displayed observation. */
      readonly record: null;
    };
/** Incremental latest projection; no full point array is constructed for ordinary batches. */
export interface LiveHistoryProjection {
  /** True when changes contain complete visible membership. */
  readonly reset: boolean;
  /** Changed or expired identities only unless reset is true. */
  readonly changes: readonly LiveHistoryChange[];
  /** Frame metadata without point/provenance arrays. */
  readonly frame: Omit<LiveHistoryEvaluation, 'points' | 'records'>;
  /** Actual identities inspected for this projection, including expirations. */
  readonly inspectedCount: number;
  /** At most one pending expiration per live identity. */
  readonly scheduledExpirations: number;
  /** Identities reconstructed for the most recent late event batch. */
  readonly reconstructedIds: number;
}

/** Small metadata; encoded history and live point arrays are held separately. */
export interface LiveHistoryState {
  /** Current membership has a complete baseline and no unresolved transport gap. */
  readonly complete: boolean;
  /** Selected membership clock. */
  readonly clock: LiveHistoryClock;
  /** Current recording generation. */
  readonly generation: number;
  /** Changes whenever recorded history or its coverage changes. */
  readonly revision: number;
  /** User preference for recording. */
  readonly recording: boolean;
  /** Why new history is or is not being accepted for the selected clock. */
  readonly recordingStatus:
    'recording' | 'disabled' | 'clock-rollback' | 'budget-exceeded';
  /** Receipt clock has moved backward and awaits explicit resume. */
  readonly receiptUncertain: boolean;
  /** Most recent receipt contained an event time beyond the future tolerance. */
  readonly futureEvent: boolean;
  /** Configured future tolerance, in milliseconds. */
  readonly futureToleranceMs: number;
  /** Configured history duration, in milliseconds. */
  readonly retentionMs: number;
  /** Configured source history byte limit. */
  readonly maxBytes: number;
  /** Selected clock's current generation coverage. */
  readonly range: TemporalRange | null;
  /** Available generations and clocks, including explicit boundaries. */
  readonly ranges: readonly LiveHistoryRange[];
  /** Retained known missing intervals. */
  readonly gaps: readonly LiveHistoryGap[];
  /** Latest usable timestamp under the selected clock. */
  readonly latestUtcTimeMs: number | null;
  /** Retained receipt count, including snapshots and atomic ID-change batches. */
  readonly recordCount: number;
  /** Accepted conflicts at an already recorded event timestamp. */
  readonly conflictCount: number;
  /** Encoded history, reconstruction metadata and the one pinned result; not total heap usage. */
  readonly managedBytes: number;
  /** Encoded size of the single pinned result, included in managedBytes. */
  readonly pinnedBytes: number;
  /** Encoded live values plus bounded latest-projection metadata, outside the history budget. */
  readonly latestBytes: number;
  /** Pinned historical display has a newer available history revision. */
  readonly pending: boolean;
  /** Pinned result's original history has been evicted. */
  readonly onlyPinned: boolean;
}

/** Shared application history budget; current live display states are reported separately. */
export interface LiveHistoryBudget {
  /** @returns Current aggregate history accounting and attached source count. */
  readonly getState: () => {
    readonly maxBytes: number;
    readonly managedBytes: number;
    readonly sourceCount: number;
  };
}

/** Source-independent synchronous live history. */
export interface LiveHistory {
  /** Validates the whole receipt before changing latest state or history.
   * @param snapshot Complete source snapshot. */
  readonly accept: (snapshot: LiveHistorySnapshot) => void;
  /** Validates all snapshots before committing one framed unit.
   * @param snapshots Complete snapshots in wire order. */
  readonly acceptSnapshots: (snapshots: readonly LiveHistorySnapshot[]) => void;
  /** Validates and applies only the explicitly changed IDs.
   * @param batch Complete atomic observation/deletion batch.
   * @throws RangeError before committing an invalid operation or cumulative live-state overflow.
   * @remarks Current encoded values and deletion markers are bounded by the shared
   * point-input document/identity limits. A batch never asserts complete membership. */
  readonly acceptBatch: (batch: LiveHistoryBatch) => void;
  /** @param clock Explicit membership clock; retained receipts are reused. */
  readonly configureClock: (clock: LiveHistoryClock) => void;
  /** Applies limits and evicts old history without replacing a pinned display.
   * @param limits Explicit source retention duration and byte limit. */
  readonly configureLimits: (limits: {
    readonly retentionMs: number;
    readonly timeDomain?: 'observation' | 'valid-time';
    readonly maxBytes: number;
  }) => void;
  /** @param maxAgeMs Inclusive maximum age, or null. @returns Current usable live state. */
  readonly latest: (maxAgeMs: number | null) => LiveHistoryEvaluation;
  /** Evaluates wall time, holding the last known state subject to validity and age.
   * @param utcTimeMs Current UTC. @param maxAgeMs Inclusive age limit.
   * @param interpolation Historical coordinate policy. @returns Current-time display frame. */
  readonly current: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    interpolation: TemporalInterpolationSettings | null
  ) => LiveHistoryEvaluation;
  /** Consumes pending latest changes and expiry deadlines for one display owner.
   * @param maxAgeMs Inclusive maximum age, or null. @param reset Rebuild after seek or explicit display replacement.
   * @returns Changed identities and bounded-work diagnostics; full membership only on reset.
   * @remarks Expiry metadata is bounded by the point-input identity limit and included in latestBytes. */
  readonly latestChanges: (
    maxAgeMs: number | null,
    reset?: boolean
  ) => LiveHistoryProjection;
  /** @param utcTimeMs Requested instant. @param maxAgeMs Inclusive age bound, or null.
   * @param generation Explicit generation; defaults to the current one.
   * @param interpolation Optional coordinate policy; null or omitted holds recorded values.
   * @returns Immutable historical state without modifying the pinned frame. */
  readonly evaluate: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    generation?: number,
    interpolation?: TemporalInterpolationSettings | null
  ) => LiveHistoryEvaluation;
  /** Replaces the one retained historical display, accounting for its bytes.
   * @param utcTimeMs Requested instant. @param maxAgeMs Inclusive age bound, or null.
   * @param generation Explicit generation; defaults to the current one.
   * @param interpolation Optional coordinate policy; the fixed result retains both endpoints.
   * @returns The new pinned result. @throws RangeError if it cannot fit the budget. */
  readonly pin: (
    utcTimeMs: number,
    maxAgeMs: number | null,
    generation?: number,
    interpolation?: TemporalInterpolationSettings | null
  ) => LiveHistoryEvaluation;
  /** @returns The fixed display, with updated onlyPinned metadata, or null. */
  readonly pinned: () => LiveHistoryEvaluation | null;
  /** Releases the fixed display without changing recording. */
  readonly unpin: () => void;
  /** Starts unknown coverage without clearing the current live display.
   * @param reason Human-readable reason. @param boundaryUtcTimeMs First unknown instant. */
  readonly markGap: (reason: string, boundaryUtcTimeMs: number) => void;
  /** @param enabled Whether new receipts should be recorded. Latest always continues. */
  readonly setRecording: (enabled: boolean) => void;
  /** Explicitly resumes recording in a new generation after clock or resource problems. */
  readonly resume: () => void;
  /** Discards old source contents and starts a new generation after URL/mapping changes. */
  readonly reset: () => void;
  /** @returns Current small metadata. */
  readonly getState: () => LiveHistoryState;
  /** Subscribes to coherent changes, including eviction caused by another source.
   * @param listener Called after the shared budget has finished enforcing all limits.
   * @returns Idempotent unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
  /** @param generation Selected generation; defaults to current.
   * @returns Sorted unique recorded instants in the selected clock. */
  readonly recordTimes: (generation?: number) => readonly number[];
  /** Checks one typed identity in available observations without rebuilding complete point maps.
   * @param id Source-local identity. @param generation Selected generation; defaults to current.
   * @returns Whether the selected clock/generation retains evidence of this ID in history, latest or a pinned frame.
   * @remarks False does not prove that an ID never existed: retention, recording and clock eligibility limit evidence. */
  readonly hasRetainedId: (id: PointId, generation?: number) => boolean;
  /** Releases all retained data and unregisters from the shared budget. */
  readonly release: () => void;
}

/** Creates an application-scoped aggregate budget.
 * @param maxBytes Aggregate encoded history limit; defaults to 256 MiB.
 * @returns Shared budget for independently owned histories. */
export const createLiveHistoryBudget = (
  maxBytes = 256 * 1024 * 1024
): LiveHistoryBudget => {
  nonnegative(maxBytes, 'Budget');
  const members = new Set<BudgetMember>();
  const pending = new Set<BudgetMember>();
  let depth = 0;
  const total = (): number =>
    [...members].reduce((sum, item) => sum + item.bytes(), 0);
  const enforce = (): void => {
    for (const member of members)
      while (member.bytes() > member.limit() && member.evict())
        pending.add(member);
    while (total() > maxBytes) {
      const oldest = [...members]
        .filter((item) => item.oldest() !== null)
        .sort((a, b) => a.oldest()! - b.oldest()!)[0];
      if (!oldest || !oldest.evict())
        throw new Error('Pinned history exceeds the shared budget.');
      pending.add(oldest);
    }
  };
  const api: LiveHistoryBudget = Object.freeze({
    getState: () =>
      Object.freeze({
        maxBytes,
        managedBytes: total(),
        sourceCount: members.size,
      }),
  });
  budgets.set(api, {
    maxBytes,
    members,
    mark: (member) => {
      pending.add(member);
    },
    run: (action) => {
      depth++;
      try {
        action();
        enforce();
      } finally {
        depth--;
        if (!depth) {
          const changed = [...pending];
          pending.clear();
          for (const member of changed)
            if (members.has(member)) member.notify();
        }
      }
    },
  });
  return api;
};

type RawPoint = readonly [
  PointId,
  number,
  number,
  number,
  readonly (readonly [string, PointAttribute])[],
  number | null,
  number | null,
  string | number | null,
  (TemporalMetadata | null)?,
  PointHeight?,
];
interface StoredPoint {
  readonly point: LiveHistoryPoint;
  readonly value: TemporalPoint;
  readonly raw: RawPoint;
  readonly signature: string;
}
interface Receipt {
  readonly sequence: number;
  readonly receivedUtcTimeMs: number;
  readonly eventUtcTimeMs: number | null;
  readonly issuedUtcTimeMs?: number | null;
  readonly generation: number;
  readonly segment: number;
  readonly receiptUncertain: boolean;
  readonly arrival: boolean;
  readonly event: boolean;
  readonly complete: boolean;
}
interface Frame extends Receipt {
  checkpoint: boolean;
  payload: Uint8Array;
  membership: Uint8Array;
  readonly operations?: Uint8Array;
  // Eviction moves this rolling reconstruction base instead of cloning every point for each delta.
  reconstruction?: Map<PointId, StoredPoint>;
  reconstructionBytes?: number;
  readonly validityEnds?: Readonly<Record<LiveHistoryClock, number | null>>;
}
interface LatestFrame extends Receipt {
  readonly points: ReadonlyMap<PointId, StoredPoint>;
  readonly bytes: number;
  readonly lifetimes: ReadonlyMap<PointId, number>;
  readonly pointReceipts?: ReadonlyMap<PointId, Receipt>;
}
type RawOperation =
  | readonly [0, RawPoint, number | null, boolean, number]
  | readonly [1, PointId, number | null, boolean, number];
interface NativeView {
  readonly points: Map<PointId, StoredPoint>;
  readonly lifetimes: Map<PointId, number>;
  readonly receipts: Map<PointId, Receipt>;
  readonly deleted: Map<PointId, Receipt>;
  complete: boolean;
  snapshotTime: number;
  bytes: number;
}
interface BudgetMember {
  readonly bytes: () => number;
  readonly pinnedBytes: () => number;
  readonly limit: () => number;
  readonly oldest: () => number | null;
  readonly evict: () => boolean;
  readonly notify: () => void;
}
interface BudgetInternal {
  readonly maxBytes: number;
  readonly members: Set<BudgetMember>;
  readonly mark: (member: BudgetMember) => void;
  readonly run: (action: () => void) => void;
}
const budgets = new WeakMap<LiveHistoryBudget, BudgetInternal>();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
// This is the encoded metadata contract, not an estimate of JavaScript object overhead.
const recordBytes = 96;
let nextSequence = 0;
let sharedBudget: LiveHistoryBudget | undefined;
const nonnegative = (value: number, label: string): void => {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`${label} must be a nonnegative safe integer.`);
};
const utc = (value: number): void => {
  if (!Number.isInteger(value) || Math.abs(value) > 8_640_000_000_000_000)
    throw new RangeError(
      'Time must be integer UTC milliseconds within the Date range.'
    );
};
const generationValue = (value: number): void => {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError('Generation must be a positive safe integer.');
};
const clockValue = (value: LiveHistoryClock): void => {
  if (value !== 'arrival' && value !== 'event')
    throw new RangeError('Expected arrival or event clock.');
};
const ageValue = (value: number | null): void => {
  if (value !== null) nonnegative(value, 'Maximum age');
};
const unicode = (value: string): void => {
  if (/[\uD800-\uDFFF]/u.test(value))
    throw new RangeError('Strings must contain valid Unicode.');
};
const encode = (value: unknown): Uint8Array =>
  encoder.encode(JSON.stringify(value));
const normalizePoints = (
  input: readonly LiveHistoryPoint[]
): Map<PointId, StoredPoint> => {
  if (!Array.isArray(input))
    throw new RangeError('Expected a complete point array.');
  if (input.length > POINT_INPUT_LIMITS.points)
    throw new RangeError('Live snapshot point identity limit exceeded.');
  const result = new Map<PointId, StoredPoint>();
  for (const value of input) {
    if (!value || typeof value !== 'object')
      throw new RangeError('Expected a point object.');
    const { id, lng, lat, z, observedUtcTimeMs, attributes } = value;
    const height =
      value.height === undefined
        ? undefined
        : validatePointHeight(value.height);
    if (typeof id === 'string') unicode(id);
    else if (typeof id !== 'number' || !Number.isFinite(id))
      throw new RangeError('IDs must be strings or finite numbers.');
    if (result.has(id)) throw new RangeError('Duplicate point identity.');
    if (
      ![lng, lat, z].every(
        (item) => typeof item === 'number' && Number.isFinite(item)
      ) ||
      lat < -90 ||
      lat > 90
    )
      throw new RangeError(
        'Coordinates must be finite; latitude must be within ±90°.'
      );
    if (observedUtcTimeMs !== null) utc(observedUtcTimeMs);
    const endUtcTimeMs = value.endUtcTimeMs ?? null,
      segment = value.segment ?? null;
    const metadata =
      value.metadata === undefined
        ? undefined
        : validateTemporalMetadata(value.metadata);
    if (endUtcTimeMs !== null) {
      utc(endUtcTimeMs);
      if (
        observedUtcTimeMs !== null &&
        (endUtcTimeMs < observedUtcTimeMs ||
          (endUtcTimeMs === observedUtcTimeMs && !metadata?.endInclusive))
      )
        throw new RangeError('Validity must end after the observation.');
    }
    if (typeof segment === 'string') unicode(segment);
    else if (
      segment !== null &&
      (typeof segment !== 'number' || !Number.isFinite(segment))
    )
      throw new RangeError('Segments must be strings or finite numbers.');
    if (
      !attributes ||
      typeof attributes !== 'object' ||
      Array.isArray(attributes)
    )
      throw new RangeError('Expected complete scalar attributes.');
    const properties: Record<string, PointAttribute> = Object.create(null);
    const pairs: (readonly [string, PointAttribute])[] = [];
    for (const key of Object.keys(attributes).sort()) {
      unicode(key);
      const attribute = attributes[key];
      if (typeof attribute === 'string') unicode(attribute);
      else if (
        attribute !== null &&
        typeof attribute !== 'boolean' &&
        !(typeof attribute === 'number' && Number.isFinite(attribute))
      )
        throw new RangeError('Attributes must contain finite scalar values.');
      properties[key] = attribute;
      pairs.push(Object.freeze([key, attribute]));
    }
    const raw: RawPoint = [
      id,
      lng,
      lat,
      z,
      pairs,
      observedUtcTimeMs,
      endUtcTimeMs,
      segment,
      ...(height
        ? ([metadata ?? null, height] as const)
        : metadata
          ? ([metadata] as const)
          : ([] as const)),
    ];
    result.set(id, {
      value: Object.freeze({
        id,
        lng,
        lat,
        z,
        ...(height ? { height } : {}),
        attributes: Object.freeze(properties),
      }),
      point: Object.freeze({
        id,
        lng,
        lat,
        z,
        ...(height ? { height } : {}),
        observedUtcTimeMs,
        endUtcTimeMs,
        segment,
        ...(metadata ? { metadata } : {}),
        attributes: Object.freeze(properties),
      }),
      raw,
      signature: JSON.stringify(raw),
    });
  }
  return result;
};
const fromRaw = (raw: RawPoint): StoredPoint => {
  const [
    id,
    lng,
    lat,
    z,
    pairs,
    observedUtcTimeMs,
    endUtcTimeMs,
    segment,
    metadata,
    rawHeight,
  ] = raw;
  const height =
    rawHeight === undefined ? undefined : validatePointHeight(rawHeight);
  const attributes = Object.freeze(Object.fromEntries(pairs));
  return {
    value: Object.freeze({
      id,
      lng,
      lat,
      z,
      attributes,
      ...(height ? { height } : {}),
    }),
    raw,
    signature: JSON.stringify(raw),
    point: Object.freeze({
      id,
      lng,
      lat,
      z,
      ...(height ? { height } : {}),
      observedUtcTimeMs,
      endUtcTimeMs,
      segment,
      ...(metadata ? { metadata } : {}),
      attributes,
    }),
  };
};
const samePoints = (
  left: ReadonlyMap<PointId, StoredPoint>,
  right: ReadonlyMap<PointId, StoredPoint>
): boolean =>
  left.size === right.size &&
  [...left].every(([id, item]) => right.get(id)?.signature === item.signature);
const fullPayload = (points: ReadonlyMap<PointId, StoredPoint>): Uint8Array =>
  encode([...points.values()].map((item) => item.raw));
const timeOf = (frame: Receipt, clock: LiveHistoryClock): number =>
  clock === 'arrival' ? frame.receivedUtcTimeMs : frame.eventUtcTimeMs!;
const eligible = (frame: Receipt, clock: LiveHistoryClock): boolean =>
  clock === 'arrival' ? frame.arrival : frame.event;
const applyPayload = (
  points: Map<PointId, StoredPoint>,
  frame: Frame
): void => {
  if (frame.checkpoint) {
    points.clear();
    if (frame.reconstruction) {
      for (const [id, value] of frame.reconstruction) points.set(id, value);
      return;
    }
    for (const raw of JSON.parse(decoder.decode(frame.payload)) as RawPoint[])
      points.set(raw[0], fromRaw(raw));
  } else if (frame.payload.byteLength) {
    const [upserts, removed] = JSON.parse(decoder.decode(frame.payload)) as [
      RawPoint[],
      PointId[],
    ];
    for (const id of removed) points.delete(id);
    for (const raw of upserts) points.set(raw[0], fromRaw(raw));
  }
};

const pointBytes = (point: StoredPoint): number =>
  encoder.encode(point.signature).byteLength + 1;
const nativeView = (): NativeView => ({
  points: new Map(),
  lifetimes: new Map(),
  receipts: new Map(),
  deleted: new Map(),
  complete: false,
  snapshotTime: -Infinity,
  bytes: 2,
});
const validateEnd = (point: LiveHistoryPoint, fallback: number): void => {
  if (
    point.endUtcTimeMs !== null &&
    point.endUtcTimeMs !== undefined &&
    (point.endUtcTimeMs < (point.observedUtcTimeMs ?? fallback) ||
      (point.endUtcTimeMs === (point.observedUtcTimeMs ?? fallback) &&
        !point.metadata?.endInclusive))
  )
    throw new RangeError('Validity must end after the observation.');
};
const expiry = (point: LiveHistoryPoint, basis: number): number => {
  if (point.metadata?.timeBasis === 'timeless') return Infinity;
  if (
    point.metadata?.kind === 'instant' ||
    point.metadata?.interpolation === 'discrete'
  )
    return basis >= 8_640_000_000_000_000 ? Infinity : basis + 1;
  const end = point.endUtcTimeMs;
  return end == null
    ? Infinity
    : point.metadata?.endInclusive
      ? end >= 8_640_000_000_000_000
        ? Infinity
        : end + 1
      : end;
};
const expiredAt = (
  point: LiveHistoryPoint,
  time: number,
  basis: number
): boolean => time >= expiry(point, basis);
const viewFromLatest = (
  latest: LatestFrame | null,
  generation: number,
  selectedClock: LiveHistoryClock
): NativeView =>
  latest
    ? {
        points: new Map(latest.points),
        lifetimes: new Map(latest.lifetimes),
        receipts: latest.pointReceipts
          ? new Map(latest.pointReceipts)
          : new Map([...latest.points.keys()].map((id) => [id, latest])),
        deleted: new Map(),
        complete: latest.generation === generation && latest.complete,
        snapshotTime:
          latest.generation === generation && !latest.pointReceipts
            ? timeOf(latest, selectedClock)
            : -Infinity,
        bytes: latest.bytes - recordBytes,
      }
    : nativeView();
const copyView = (view: NativeView): NativeView => ({
  ...view,
  points: new Map(view.points),
  lifetimes: new Map(view.lifetimes),
  receipts: new Map(view.receipts),
  deleted: new Map(view.deleted),
});
const operationTime = (
  frame: Receipt,
  operation: RawOperation,
  selectedClock: LiveHistoryClock
): number | null =>
  selectedClock === 'arrival' ? frame.receivedUtcTimeMs : operation[2];
const operationReceipt = (
  frame: Receipt,
  operation: RawOperation
): Receipt => ({
  ...frame,
  sequence: operation[4],
  eventUtcTimeMs: operation[2],
});
const applyOperation = (
  view: NativeView,
  operation: RawOperation,
  receipt: Receipt,
  selectedClock: LiveHistoryClock
): void => {
  const id = operation[0] === 0 ? operation[1][0] : operation[1];
  const time = timeOf(receipt, selectedClock),
    before = view.receipts.get(id) ?? view.deleted.get(id);
  if (
    selectedClock === 'event' &&
    (time < view.snapshotTime ||
      (before &&
        (time < timeOf(before, selectedClock) ||
          (time === timeOf(before, selectedClock) &&
            receipt.sequence < before.sequence))))
  )
    return;
  const old = view.points.get(id);
  // Issue time selects a correction of the same target instant. Receipt order
  // only breaks ties between versions; it must not revive an older forecast.
  if (
    operation[0] === 0 &&
    old &&
    before &&
    (operation[1][8]?.timeBasis === 'timeless' ||
      operation[1][5] === old.point.observedUtcTimeMs) &&
    (operation[1][8]?.issuedUtcTimeMs ?? -Infinity) <
      (old.point.metadata?.issuedUtcTimeMs ?? -Infinity)
  )
    return;
  if (old) view.bytes -= pointBytes(old);
  if (operation[0] === 1) {
    view.points.delete(id);
    view.lifetimes.delete(id);
    view.receipts.delete(id);
    if (selectedClock === 'event') view.deleted.set(id, receipt);
  } else {
    const point = fromRaw(operation[1]);
    view.points.set(id, point);
    view.lifetimes.set(
      id,
      !old ||
        expiredAt(
          old.point,
          time,
          before ? timeOf(before, selectedClock) : time
        ) ||
        (before && before.segment !== receipt.segment)
        ? receipt.sequence
        : Math.min(view.lifetimes.get(id) ?? receipt.sequence, receipt.sequence)
    );
    view.receipts.set(id, receipt);
    view.deleted.delete(id);
    view.bytes += pointBytes(point);
  }
};
const snapshotView = (
  points: ReadonlyMap<PointId, StoredPoint>,
  receipt: Receipt,
  selectedClock: LiveHistoryClock,
  previous: NativeView
): NativeView => {
  if (timeOf(receipt, selectedClock) < previous.snapshotTime) return previous;
  const view = nativeView();
  view.complete = true;
  view.snapshotTime = timeOf(receipt, selectedClock);
  for (const [id, value] of points) {
    view.points.set(id, value);
    view.receipts.set(id, receipt);
    view.lifetimes.set(
      id,
      previous.receipts.get(id)?.segment === receipt.segment &&
        (previous.points.get(id)?.point.endUtcTimeMs ?? Infinity) >
          timeOf(receipt, selectedClock)
        ? Math.min(
            previous.lifetimes.get(id) ?? receipt.sequence,
            receipt.sequence
          )
        : receipt.sequence
    );
    view.bytes += pointBytes(value);
  }
  return view;
};

const checkBatchCapacity = (
  view: NativeView,
  operations: readonly RawOperation[],
  receipt: Receipt,
  selectedClock: LiveHistoryClock,
  expired: ReadonlySet<PointId>
): void => {
  // Only changed IDs are staged. Untouched point values and their provenance are shared.
  const touched = new Set(
    operations.map((operation) =>
      operation[0] === 0 ? operation[1][0] : operation[1]
    )
  );
  const selected = nativeView();
  selected.snapshotTime = view.snapshotTime;
  for (const id of touched) {
    const point = view.points.get(id),
      prior = view.receipts.get(id),
      removed = view.deleted.get(id);
    if (point) {
      selected.points.set(id, point);
      selected.bytes += pointBytes(point);
    }
    if (prior) selected.receipts.set(id, prior);
    if (removed && !expired.has(id)) selected.deleted.set(id, removed);
  }
  const initialBytes = selected.bytes,
    initialSlots = selected.points.size + selected.deleted.size,
    initialDeletes = selected.deleted.size;
  for (const operation of operations)
    if (selectedClock === 'arrival' || operation[3])
      applyOperation(
        selected,
        operation,
        operationReceipt(receipt, operation),
        selectedClock
      );
  const deleted =
    view.deleted.size - expired.size - initialDeletes + selected.deleted.size;
  if (
    view.bytes - initialBytes + selected.bytes + deleted * recordBytes >
      POINT_INPUT_LIMITS.membershipBytes ||
    view.points.size +
      view.deleted.size -
      expired.size -
      initialSlots +
      selected.points.size +
      selected.deleted.size >
      POINT_INPUT_LIMITS.points
  )
    throw new RangeError('Incremental live-state limit exceeded.');
};

// Indexed deadlines replace an ID's previous entry rather than accumulating stale heap nodes.
const createDeadlines = () => {
  const entries: { id: PointId; time: number }[] = [],
    positions = new Map<PointId, number>();
  const swap = (left: number, right: number): void => {
    [entries[left], entries[right]] = [entries[right], entries[left]];
    positions.set(entries[left].id, left);
    positions.set(entries[right].id, right);
  };
  const repair = (position: number): void => {
    while (position > 0) {
      const parent = (position - 1) >> 1;
      if (entries[parent].time <= entries[position].time) break;
      swap(parent, position);
      position = parent;
    }
    for (;;) {
      const left = position * 2 + 1,
        right = left + 1;
      if (left >= entries.length) break;
      const next =
        right < entries.length && entries[right].time < entries[left].time
          ? right
          : left;
      if (entries[position].time <= entries[next].time) break;
      swap(position, next);
      position = next;
    }
  };
  const remove = (id: PointId): void => {
    const position = positions.get(id);
    if (position === undefined) return;
    const last = entries.pop()!;
    positions.delete(id);
    if (position < entries.length) {
      entries[position] = last;
      positions.set(last.id, position);
      repair(position);
    }
  };
  return {
    size: (): number => entries.length,
    set: (id: PointId, time: number | null): void => {
      if (time === null) {
        remove(id);
        return;
      }
      const position = positions.get(id);
      if (position === undefined) {
        if (entries.length >= POINT_INPUT_LIMITS.points)
          throw new RangeError('Latest expiry identity limit exceeded.');
        positions.set(id, entries.length);
        entries.push({ id, time });
        repair(entries.length - 1);
      } else {
        entries[position].time = time;
        repair(position);
      }
    },
    before: (time: number): readonly PointId[] => {
      const result: PointId[] = [],
        pending = [0];
      while (pending.length) {
        const index = pending.pop()!,
          entry = entries[index];
        if (!entry || entry.time >= time) continue;
        result.push(entry.id);
        pending.push(index * 2 + 1, index * 2 + 2);
      }
      return result;
    },
    due: (time: number): PointId | null => {
      const first = entries[0];
      if (!first || first.time > time) return null;
      remove(first.id);
      return first.id;
    },
  };
};
interface LatestProjectionCache {
  readonly clock: LiveHistoryClock;
  readonly generation: number;
  readonly maxAgeMs: number | null;
  time: number;
  readonly visible: Set<PointId>;
  readonly deadlines: ReturnType<typeof createDeadlines>;
}

/** Creates a live history without sockets, sources, timers or renderer access.
 * @param options Explicit history settings. @param budget Optional shared application budget.
 * @returns Synchronous validation, evaluation and resource controls.
 * @remarks Current live snapshots are measured as latestBytes outside the history
 * budget so an oversized historical checkpoint never stops ordinary live display. */
export const createLiveHistory = (
  options: LiveHistoryOptions = {},
  budget?: LiveHistoryBudget
): LiveHistory => {
  let clock = options.clock ?? 'arrival';
  let retentionMs = options.retentionMs ?? 600_000;
  let maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  const futureToleranceMs = options.futureToleranceMs ?? 300_000;
  let timeDomain = options.timeDomain ?? 'observation';
  const validDomain = (value: string): void => {
    if (!['observation', 'valid-time'].includes(value))
      throw new RangeError('Invalid temporal domain.');
  };
  validDomain(timeDomain);
  const eventFloor = (end: number): number =>
    timeDomain === 'valid-time' ? -Infinity : end - retentionMs;
  const futureAllowed = (time: number, reference: number): boolean =>
    timeDomain === 'valid-time' || time - reference <= futureToleranceMs;
  const checkpointInterval = options.checkpointInterval ?? 32;
  clockValue(clock);
  nonnegative(retentionMs, 'Retention');
  nonnegative(maxBytes, 'Source budget');
  nonnegative(futureToleranceMs, 'Future tolerance');
  if (!Number.isSafeInteger(checkpointInterval) || checkpointInterval < 1)
    throw new RangeError('Checkpoint interval must be a positive integer.');
  const selectedBudget = budget ?? (sharedBudget ??= createLiveHistoryBudget());
  const pool = budgets.get(selectedBudget);
  if (!pool)
    throw new RangeError('Use a budget created by createLiveHistoryBudget.');
  let generation = 1,
    segment = 1,
    revision = 0,
    conflictCount = 0;
  let recording = true,
    stoppedForBudget = false,
    receiptUncertain = false;
  let futureEvent = false,
    disposed = false;
  let lastReceipt: number | null = null,
    reliableReceipt: number | null = null;
  let arrivalLatest: LatestFrame | null = null,
    eventLatest: LatestFrame | null = null;
  let arrivalNative: NativeView | null = null,
    eventNative: NativeView | null = null;
  let intervalMetadata = false;
  let versionedIntervals = false;
  const validityCache = new Map<number, number>();
  let hasTimeless = false;
  let projection: LatestProjectionCache | null = null;
  const projectionDirty = new Set<PointId>();
  let reconstructedIds = 0;
  let deleteDeadlines = createDeadlines();
  const frames: Frame[] = [];
  const nativeBases = new Map<string, NativeView>();
  const nativeKey = (
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ): string => `${selectedClock}:${selectedGeneration}`;
  const operationsOf = (frame: Frame): readonly RawOperation[] =>
    frame.operations
      ? (JSON.parse(decoder.decode(frame.operations)) as RawOperation[])
      : [];
  const nativeTimes = (
    frame: Frame,
    selectedClock: LiveHistoryClock
  ): number[] => {
    if (!frame.operations || selectedClock === 'arrival')
      return [timeOf(frame, selectedClock)];
    const operations = operationsOf(frame);
    return operations.length
      ? operations.flatMap((operation) =>
          operation[2] !== null &&
          operation[3] &&
          !(operation[0] === 0 && operation[1][8]?.timeBasis === 'timeless')
            ? [operation[2]]
            : []
        )
      : [timeOf(frame, selectedClock)];
  };
  let gaps: LiveHistoryGap[] = [];
  const listeners = new Set<() => void>();
  let fixed: {
    readonly result: LiveHistoryEvaluation;
    readonly sequences: readonly number[];
    readonly payload: Uint8Array;
  } | null = null;
  const active = (): void => {
    if (disposed) throw new Error('Live history has been disposed.');
  };
  const touch = (): void => {
    pool.mark(member);
  };
  const changed = (): void => {
    revision++;
    validityCache.clear();
    touch();
  };
  const bytes = (): number =>
    frames.reduce(
      (sum, frame) =>
        sum +
        recordBytes +
        frame.payload.byteLength +
        frame.membership.byteLength +
        (frame.operations?.byteLength ?? 0) +
        (frame.reconstructionBytes ?? 0),
      0
    ) +
    gaps.reduce(
      (sum, gap) => sum + 48 + encoder.encode(gap.reason).byteLength,
      0
    ) +
    (fixed?.payload.byteLength ?? 0) +
    [...nativeBases.values()].reduce(
      (sum, base) =>
        sum + base.bytes + recordBytes * (base.points.size + base.deleted.size),
      0
    );
  const materialize = (index: number): Map<PointId, StoredPoint> => {
    let first = index;
    while (first > 0 && !frames[first].checkpoint) first--;
    const points = new Map<PointId, StoredPoint>();
    for (let i = first; i <= index; i++) applyPayload(points, frames[i]);
    return points;
  };
  const selectedFrames = (
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ): Frame[] => {
    const records = frames
      .filter(
        (frame) =>
          frame.generation === selectedGeneration &&
          eligible(frame, selectedClock)
      )
      .sort(
        (a, b) =>
          timeOf(a, selectedClock) - timeOf(b, selectedClock) ||
          a.sequence - b.sequence
      );
    if (selectedClock === 'arrival' || !records.length) return records;
    const end = Math.max(
      timeOf(records[records.length - 1], 'event'),
      eventLatest?.generation === selectedGeneration
        ? eventLatest.eventUtcTimeMs!
        : -Infinity
    );
    return records.filter((frame) => timeOf(frame, 'event') >= eventFloor(end));
  };
  const retainedTimes = (
    records: readonly Frame[],
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ): number[] => {
    const times = records.flatMap((frame) => nativeTimes(frame, selectedClock));
    if (selectedClock === 'arrival') return times;
    const end = times.reduce(
      (a, b) => Math.max(a, b),
      eventLatest?.generation === selectedGeneration
        ? eventLatest.eventUtcTimeMs!
        : -Infinity
    );
    return times.filter((time) => time >= eventFloor(end));
  };
  const rangeFor = (
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ): TemporalRange | null => {
    const records = selectedFrames(selectedClock, selectedGeneration);
    const times = retainedTimes(records, selectedClock, selectedGeneration);
    return times.length
      ? Object.freeze({
          startUtcTimeMs: times.reduce((a, b) => Math.min(a, b)),
          endUtcTimeMs:
            selectedClock === 'event' && versionedIntervals
              ? Math.max(
                  times.reduce((a, b) => Math.max(a, b)),
                  adoptedValidityEnd(selectedGeneration, records)
                )
              : records.reduce(
                  (end, frame) =>
                    Math.max(
                      end,
                      frame.validityEnds?.[selectedClock] ?? -Infinity
                    ),
                  times.reduce((a, b) => Math.max(a, b))
                ),
        })
      : null;
  };
  const addGap = (
    selectedClock: LiveHistoryClock,
    selectedGeneration: number,
    start: number,
    end: number | null,
    reason: string
  ): void => {
    if (end !== null && end <= start) return;
    const previous = gaps.find(
      (gap) =>
        gap.clock === selectedClock &&
        gap.generation === selectedGeneration &&
        gap.reason === reason &&
        gap.startUtcTimeMs <= start &&
        (gap.endUtcTimeMs === null || gap.endUtcTimeMs >= start)
    );
    if (previous) {
      gaps = gaps.map((gap) =>
        gap !== previous
          ? gap
          : Object.freeze({
              ...gap,
              endUtcTimeMs:
                gap.endUtcTimeMs === null || end === null
                  ? null
                  : Math.max(gap.endUtcTimeMs, end),
            })
      );
      return;
    }
    gaps.push(
      Object.freeze({
        clock: selectedClock,
        generation: selectedGeneration,
        startUtcTimeMs: start,
        endUtcTimeMs: end,
        reason,
      })
    );
  };
  const trimGaps = (): void => {
    gaps = gaps.filter((gap) => {
      const range = rangeFor(gap.clock, gap.generation);
      return (
        range !== null &&
        (gap.endUtcTimeMs === null || gap.endUtcTimeMs > range.startUtcTimeMs)
      );
    });
  };
  const evict = (): boolean => {
    if (!frames.length) {
      if (!gaps.length) return false;
      gaps = [];
      changed();
      return true;
    }
    const removed = frames[0];
    if (
      intervalMetadata ||
      frames.some((frame) => frame.operations) ||
      nativeBases.size
    ) {
      for (const selectedClock of ['arrival', 'event'] as const) {
        if (!eligible(removed, selectedClock)) continue;
        const key = nativeKey(selectedClock, removed.generation);
        const remaining = frames
          .slice(1)
          .filter(
            (frame) =>
              frame.generation === removed.generation &&
              eligible(frame, selectedClock)
          );
        if (!remaining.length) {
          nativeBases.delete(key);
          continue;
        }
        const boundary = remaining
          .flatMap((frame) => nativeTimes(frame, selectedClock))
          .reduce((a, b) => Math.min(a, b), Infinity);
        let base = nativeBases.get(key) ?? nativeView();
        if (removed.operations) {
          const operations = [...operationsOf(removed)].sort(
            (a, b) =>
              (operationTime(removed, a, selectedClock) ?? Infinity) -
              (operationTime(removed, b, selectedClock) ?? Infinity)
          );
          for (const operation of operations) {
            const time = operationTime(removed, operation, selectedClock);
            if (
              time !== null &&
              (selectedClock === 'arrival' || operation[3]) &&
              time < boundary
            )
              applyOperation(
                base,
                operation,
                operationReceipt(removed, operation),
                selectedClock
              );
          }
        } else if (timeOf(removed, selectedClock) < boundary)
          base = snapshotView(materialize(0), removed, selectedClock, base);
        nativeBases.set(key, base);
      }
    }
    if (frames.length > 1 && !frames[1].checkpoint) {
      const reconstruction = removed.reconstruction ?? materialize(0);
      let size =
        removed.reconstructionBytes ?? fullPayload(reconstruction).byteLength;
      const frame = frames[1];
      if (frame.payload.byteLength) {
        const [upserts, removedIds] = JSON.parse(
          decoder.decode(frame.payload)
        ) as [RawPoint[], PointId[]];
        for (const id of removedIds) {
          const old = reconstruction.get(id);
          if (old) size -= pointBytes(old);
          reconstruction.delete(id);
        }
        for (const raw of upserts) {
          const old = reconstruction.get(raw[0]);
          if (old) size -= pointBytes(old);
          const value = fromRaw(raw);
          reconstruction.set(raw[0], value);
          size += pointBytes(value);
        }
      }
      frames[1].payload = new Uint8Array();
      frames[1].reconstruction = reconstruction;
      frames[1].reconstructionBytes = size;
      frames[1].checkpoint = true;
    }
    frames.shift();
    if (frames.length) frames[0].membership = new Uint8Array();
    for (const selectedClock of ['arrival', 'event'] as const) {
      if (!eligible(removed, selectedClock)) continue;
      const remaining = selectedFrames(selectedClock, removed.generation);
      const earliest = remaining
        .flatMap((frame) => nativeTimes(frame, selectedClock))
        .reduce((a, b) => Math.min(a, b), Infinity);
      const time = nativeTimes(removed, selectedClock)
        .filter((time) => time >= earliest)
        .reduce((a, b) => Math.min(a, b), timeOf(removed, selectedClock));
      const sameTime = remaining.find(
        (frame) =>
          nativeTimes(frame, selectedClock).includes(time) &&
          frame.sequence > removed.sequence
      );
      const before = remaining.some((frame) =>
        nativeTimes(frame, selectedClock).some((value) => value < time)
      );
      if (!sameTime && before) {
        const next = remaining.find(
          (frame) => !frame.operations && timeOf(frame, selectedClock) > time
        );
        addGap(
          selectedClock,
          removed.generation,
          time,
          next ? timeOf(next, selectedClock) : null,
          'evicted'
        );
      }
    }
    trimGaps();
    changed();
    return true;
  };
  const member: BudgetMember = {
    bytes,
    pinnedBytes: () => fixed?.payload.byteLength ?? 0,
    limit: () => maxBytes,
    oldest: () => frames[0]?.sequence ?? (gaps.length ? -1 : null),
    evict,
    notify: () => {
      for (const listener of [...listeners]) listener();
    },
  };
  pool.members.add(member);
  const expire = (): void => {
    // Retention is receipt-relative: switching to delayed event time must not
    // keep old receipts alive indefinitely. Rollback generations remain separate.
    while (frames.length) {
      const first = frames[0];
      const newest = frames
        .filter(
          (frame) => frame.generation === first.generation && frame.arrival
        )
        .reduce(
          (value, frame) => Math.max(value, frame.receivedUtcTimeMs),
          first.receivedUtcTimeMs
        );
      if (first.receivedUtcTimeMs >= newest - retentionMs) break;
      evict();
    }
  };
  const isGap = (
    time: number,
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ): boolean =>
    gaps.some(
      (gap) =>
        gap.clock === selectedClock &&
        gap.generation === selectedGeneration &&
        time >= gap.startUtcTimeMs &&
        (gap.endUtcTimeMs === null || time < gap.endUtcTimeMs)
    );
  const emptyResult = (
    time: number | null,
    selectedGeneration: number,
    selectedClock: LiveHistoryClock,
    status: LiveHistoryEvaluation['status']
  ): LiveHistoryEvaluation =>
    Object.freeze({
      utcTimeMs: time,
      complete: false,
      status,
      points: Object.freeze([]),
      records: Object.freeze([]),
      expiredCount: 0,
      clock: selectedClock,
      generation: selectedGeneration,
      revision,
      receivedUtcTimeMs: null,
      eventUtcTimeMs: null,
      receiptUncertain: false,
      onlyPinned: false,
    });
  const resultFrom = (
    receipt: Receipt,
    points: ReadonlyMap<PointId, StoredPoint>,
    lifetimes: ReadonlyMap<PointId, number>,
    time: number,
    maxAgeMs: number | null,
    selectedClock: LiveHistoryClock,
    next: {
      readonly points: ReadonlyMap<PointId, StoredPoint>;
      readonly lifetimes: ReadonlyMap<PointId, number>;
      readonly span: TemporalInterpolationSpan;
      readonly spans?: ReadonlyMap<PointId, TemporalInterpolationSpan>;
    } | null,
    pointReceipts: ReadonlyMap<PointId, Receipt> | undefined
  ): LiveHistoryEvaluation => {
    const selected: TemporalPoint[] = [],
      records: LiveHistorySelectedRecord[] = [];
    let expiredCount = 0;
    for (const item of points.values()) {
      const observed = item.point.observedUtcTimeMs;
      const ageBasisUtcTimeMs =
        observed ??
        timeOf(pointReceipts?.get(item.point.id) ?? receipt, selectedClock);
      if (
        (item.point.metadata?.timeBasis !== 'timeless' &&
          maxAgeMs !== null &&
          time - ageBasisUtcTimeMs > maxAgeMs) ||
        expiredAt(item.point, time, ageBasisUtcTimeMs)
      ) {
        expiredCount++;
        continue;
      }
      const { id } = item.point;
      const lifetime = lifetimes.get(id) ?? receipt.sequence;
      let point = item.value;
      let span: TemporalInterpolationSpan | null = null;
      const target = next?.points.get(id);
      const candidateSpan = next?.spans?.get(id) ?? next?.span;
      if (
        next &&
        target &&
        candidateSpan &&
        next.lifetimes.get(id) === lifetime &&
        target.point.segment === item.point.segment &&
        (item.point.metadata?.issuedUtcTimeMs ?? null) ===
          (target.point.metadata?.issuedUtcTimeMs ?? null) &&
        ['application', 'linear'].includes(
          item.point.metadata?.interpolation ?? 'application'
        )
      ) {
        const position = (
          item.point.metadata?.interpolation === 'linear'
            ? interpolateLinearTemporalPosition
            : interpolateTemporalPosition
        )(
          point,
          target.point,
          (time - candidateSpan.startUtcTimeMs) /
            (candidateSpan.endUtcTimeMs - candidateSpan.startUtcTimeMs)
        );
        if (position !== null) {
          point = Object.freeze({ ...point, ...position });
          span = candidateSpan;
        }
      }
      selected.push(point);
      records.push(
        Object.freeze({
          id,
          observedUtcTimeMs: observed,
          receivedUtcTimeMs: (pointReceipts?.get(id) ?? receipt)
            .receivedUtcTimeMs,
          ageBasisUtcTimeMs,
          lifetime,
          segment: item.point.segment ?? null,
          interpolation: span,
          ...(item.point.metadata ? { metadata: item.point.metadata } : {}),
        })
      );
    }
    return Object.freeze({
      utcTimeMs: time,
      complete: receipt.complete,
      status: selected.length ? 'ready' : 'empty',
      points: Object.freeze(selected),
      records: Object.freeze(records),
      expiredCount,
      clock: selectedClock,
      generation: receipt.generation,
      revision,
      receivedUtcTimeMs: receipt.receivedUtcTimeMs,
      eventUtcTimeMs: receipt.eventUtcTimeMs,
      receiptUncertain: receipt.receiptUncertain,
      onlyPinned: false,
    });
  };
  const nativeUnits = (
    selectedClock: LiveHistoryClock,
    selectedGeneration: number
  ) =>
    frames
      .flatMap((frame) => {
        if (
          frame.generation !== selectedGeneration ||
          !eligible(frame, selectedClock)
        )
          return [];
        const operations = operationsOf(frame);
        if (!operations.length)
          return [
            {
              frame,
              operation: null as RawOperation | null,
              time: timeOf(frame, selectedClock),
              sequence: frame.sequence,
            },
          ];
        return operations.flatMap((operation) => {
          const time = operationTime(frame, operation, selectedClock);
          return time === null || (selectedClock === 'event' && !operation[3])
            ? []
            : [
                {
                  frame,
                  operation: operation as RawOperation | null,
                  time,
                  sequence: operation[4],
                },
              ];
        });
      })
      .sort((a, b) => a.time - b.time || a.sequence - b.sequence);
  const adoptedValidityEnd = (
    selectedGeneration: number,
    records: readonly Frame[]
  ): number => {
    const cached = validityCache.get(selectedGeneration);
    if (cached !== undefined) return cached;
    const retained = new Set(records);
    let time: number | undefined,
      view = nativeView(),
      end = -Infinity;
    const finish = (): void => {
      for (const item of view.points.values())
        if (item.point.metadata?.timeBasis !== 'timeless')
          end = Math.max(end, item.point.endUtcTimeMs ?? -Infinity);
    };
    // Coverage describes the adopted publication at each target instant. The
    // original receipt frames remain available under the arrival clock.
    for (const unit of nativeUnits('event', selectedGeneration)) {
      if (!retained.has(unit.frame)) continue;
      if (unit.time !== time) {
        finish();
        view = nativeView();
        time = unit.time;
      }
      if (unit.operation)
        applyOperation(
          view,
          unit.operation,
          operationReceipt(unit.frame, unit.operation),
          'event'
        );
      else if (!unit.frame.operations)
        view = snapshotView(
          materialize(frames.indexOf(unit.frame)),
          unit.frame,
          'event',
          view
        );
    }
    finish();
    validityCache.set(selectedGeneration, end);
    return end;
  };
  const selectedNativeView = (
    base: NativeView,
    ids: ReadonlySet<PointId>
  ): NativeView => {
    const selected = nativeView();
    selected.complete = base.complete;
    selected.snapshotTime = base.snapshotTime;
    for (const id of ids) {
      const point = base.points.get(id),
        lifetime = base.lifetimes.get(id),
        receipt = base.receipts.get(id),
        deleted = base.deleted.get(id);
      if (point) {
        selected.points.set(id, point);
        selected.bytes += pointBytes(point);
      }
      if (lifetime !== undefined) selected.lifetimes.set(id, lifetime);
      if (receipt) selected.receipts.set(id, receipt);
      if (deleted) selected.deleted.set(id, deleted);
    }
    return selected;
  };
  const materializeSelected = (
    index: number,
    ids: ReadonlySet<PointId>
  ): Map<PointId, StoredPoint> => {
    let first = index;
    while (first > 0 && !frames[first].checkpoint) first--;
    const selected = new Map<PointId, StoredPoint>();
    for (let at = first; at <= index; at++) {
      const frame = frames[at];
      if (frame.checkpoint) {
        selected.clear();
        if (frame.reconstruction) {
          for (const id of ids) {
            const point = frame.reconstruction.get(id);
            if (point) selected.set(id, point);
          }
        } else {
          for (const raw of JSON.parse(
            decoder.decode(frame.payload)
          ) as RawPoint[])
            if (ids.has(raw[0])) selected.set(raw[0], fromRaw(raw));
        }
      } else if (frame.payload.byteLength) {
        const [upserts, removed] = JSON.parse(
          decoder.decode(frame.payload)
        ) as [RawPoint[], PointId[]];
        for (const id of removed) if (ids.has(id)) selected.delete(id);
        for (const raw of upserts)
          if (ids.has(raw[0])) selected.set(raw[0], fromRaw(raw));
      }
    }
    return selected;
  };
  const rebuildEventLatest = (ids: ReadonlySet<PointId> | null): void => {
    if (!eventLatest || eventLatest.generation !== generation) return;
    const base =
      nativeBases.get(nativeKey('event', generation)) ?? nativeView();
    let view = ids === null ? copyView(base) : selectedNativeView(base, ids);
    reconstructedIds = ids?.size ?? base.points.size;
    for (const unit of nativeUnits('event', generation)) {
      if (unit.operation) {
        if (
          ids !== null &&
          !ids.has(
            unit.operation[0] === 0 ? unit.operation[1][0] : unit.operation[1]
          )
        )
          continue;
        applyOperation(
          view,
          unit.operation,
          operationReceipt(unit.frame, unit.operation),
          'event'
        );
      } else if (!unit.frame.operations)
        view = snapshotView(
          ids === null
            ? materialize(frames.indexOf(unit.frame))
            : materializeSelected(frames.indexOf(unit.frame), ids),
          unit.frame,
          'event',
          view
        );
    }
    view.complete &&= !isGap(eventLatest.eventUtcTimeMs!, 'event', generation);
    const current =
      eventNative ?? viewFromLatest(eventLatest, generation, 'event');
    for (const id of ids ??
      new Set([
        ...current.points.keys(),
        ...current.deleted.keys(),
        ...view.points.keys(),
        ...view.deleted.keys(),
      ])) {
      const before = current.receipts.get(id) ?? current.deleted.get(id),
        after = view.receipts.get(id) ?? view.deleted.get(id);
      // Retention can remove a future event's history while its live value is still known.
      // A late delta cannot replace that value with an older reconstruction base.
      if (
        before &&
        before.eventUtcTimeMs! > (after?.eventUtcTimeMs ?? view.snapshotTime)
      )
        continue;
      const old = current.points.get(id),
        replacement = view.points.get(id);
      if (old) current.bytes -= pointBytes(old);
      current.points.delete(id);
      current.lifetimes.delete(id);
      current.receipts.delete(id);
      current.deleted.delete(id);
      if (replacement) {
        current.points.set(id, replacement);
        current.bytes += pointBytes(replacement);
        current.lifetimes.set(id, view.lifetimes.get(id)!);
        current.receipts.set(id, view.receipts.get(id)!);
      } else if (after) current.deleted.set(id, after);
      deleteDeadlines.set(id, current.deleted.get(id)?.eventUtcTimeMs ?? null);
    }
    current.complete ||= view.complete;
    current.snapshotTime = Math.max(current.snapshotTime, view.snapshotTime);
    eventNative = current;
    eventLatest = {
      ...eventLatest,
      complete: current.complete,
      points: current.points,
      lifetimes: current.lifetimes,
      pointReceipts: current.receipts,
      bytes: recordBytes + current.bytes,
    };
  };
  const evaluateNative = (
    time: number,
    maxAgeMs: number | null,
    selectedGeneration: number,
    selectedClock: LiveHistoryClock,
    interpolation: TemporalInterpolationSettings | null
  ): { result: LiveHistoryEvaluation; sequences: readonly number[] } => {
    const range = rangeFor(selectedClock, selectedGeneration);
    if (isGap(time, selectedClock, selectedGeneration))
      return {
        result: emptyResult(time, selectedGeneration, selectedClock, 'gap'),
        sequences: [],
      };
    if (
      !range ||
      time < range.startUtcTimeMs ||
      (time > range.endUtcTimeMs &&
        !gaps.some(
          (gap) =>
            gap.generation === selectedGeneration &&
            gap.clock === selectedClock &&
            gap.startUtcTimeMs > time
        ))
    )
      return {
        result: emptyResult(
          time,
          selectedGeneration,
          selectedClock,
          'out-of-range'
        ),
        sequences: [],
      };
    const units = nativeUnits(selectedClock, selectedGeneration);
    let view = copyView(
      nativeBases.get(nativeKey(selectedClock, selectedGeneration)) ??
        nativeView()
    );
    let chosen: Receipt | undefined;
    const sequences = new Set<number>();
    for (const unit of units) {
      if (unit.time > time) break;
      if (unit.operation)
        applyOperation(
          view,
          unit.operation,
          operationReceipt(unit.frame, unit.operation),
          selectedClock
        );
      else if (!unit.frame.operations)
        view = snapshotView(
          materialize(frames.indexOf(unit.frame)),
          unit.frame,
          selectedClock,
          view
        );
      chosen = unit.operation
        ? operationReceipt(unit.frame, unit.operation)
        : unit.frame;
      sequences.add(unit.frame.sequence);
    }
    if (!chosen)
      return {
        result: emptyResult(
          time,
          selectedGeneration,
          selectedClock,
          'out-of-range'
        ),
        sequences: [],
      };
    let next: Parameters<typeof resultFrom>[6] = null;
    if (
      interpolation !== null ||
      [...view.points.values()].some(
        (item) => item.point.metadata?.interpolation === 'linear'
      )
    ) {
      const targets = new Map<PointId, StoredPoint>(),
        lifetimes = new Map<PointId, number>(),
        spans = new Map<PointId, TemporalInterpolationSpan>(),
        pending = new Set(view.points.keys());
      let future = copyView(view);
      for (let index = 0; index < units.length && pending.size;) {
        const endTime = units[index].time;
        const group = [];
        while (index < units.length && units[index].time === endTime)
          group.push(units[index++]);
        if (endTime <= time) continue;
        if (
          gaps.some(
            (gap) =>
              gap.clock === selectedClock &&
              gap.generation === selectedGeneration &&
              gap.startUtcTimeMs > time &&
              gap.startUtcTimeMs <= endTime
          )
        )
          break;
        const ids = new Set<PointId>();
        for (const unit of group) {
          if (unit.operation) {
            ids.add(
              unit.operation[0] === 0 ? unit.operation[1][0] : unit.operation[1]
            );
            applyOperation(
              future,
              unit.operation,
              operationReceipt(unit.frame, unit.operation),
              selectedClock
            );
          } else if (!unit.frame.operations) {
            for (const id of pending) ids.add(id);
            future = snapshotView(
              materialize(frames.indexOf(unit.frame)),
              unit.frame,
              selectedClock,
              future
            );
          }
        }
        for (const id of ids) {
          if (!pending.delete(id)) continue;
          const start = timeOf(view.receipts.get(id)!, selectedClock),
            target = future.points.get(id);
          if (
            target &&
            future.lifetimes.get(id) === view.lifetimes.get(id) &&
            target.point.segment === view.points.get(id)?.point.segment &&
            endTime > start &&
            (view.points.get(id)?.point.metadata?.interpolation === 'linear' ||
              (interpolation !== null &&
                endTime - start <= interpolation.maxGapMs))
          ) {
            targets.set(id, target);
            lifetimes.set(id, future.lifetimes.get(id)!);
            spans.set(id, { startUtcTimeMs: start, endUtcTimeMs: endTime });
            for (const unit of group) sequences.add(unit.frame.sequence);
          }
        }
      }
      next = {
        points: targets,
        lifetimes,
        spans,
        span: { startUtcTimeMs: time, endUtcTimeMs: time },
      };
    }
    return {
      result: resultFrom(
        { ...chosen, complete: view.complete },
        view.points,
        view.lifetimes,
        time,
        maxAgeMs,
        selectedClock,
        next,
        view.receipts
      ),
      sequences: [...sequences],
    };
  };
  const evaluateHistorical = (
    time: number,
    maxAgeMs: number | null,
    selectedGeneration: number,
    selectedClock: LiveHistoryClock,
    interpolation: TemporalInterpolationSettings | null
  ): { result: LiveHistoryEvaluation; sequences: readonly number[] } => {
    if (
      intervalMetadata ||
      nativeBases.size ||
      frames.some((frame) => frame.operations)
    )
      return evaluateNative(
        time,
        maxAgeMs,
        selectedGeneration,
        selectedClock,
        interpolation
      );
    const records = selectedFrames(selectedClock, selectedGeneration);
    const gap = isGap(time, selectedClock, selectedGeneration);
    if (gap)
      return {
        result: emptyResult(time, selectedGeneration, selectedClock, 'gap'),
        sequences: [],
      };
    const range = rangeFor(selectedClock, selectedGeneration);
    if (!range || time < range.startUtcTimeMs || time > range.endUtcTimeMs) {
      // A known future gap start also establishes coverage up to that boundary.
      const boundary = gaps.some(
        (item) =>
          item.clock === selectedClock &&
          item.generation === selectedGeneration &&
          item.startUtcTimeMs > time &&
          range !== null &&
          time >= range.endUtcTimeMs
      );
      if (!boundary)
        return {
          result: emptyResult(
            time,
            selectedGeneration,
            selectedClock,
            'out-of-range'
          ),
          sequences: [],
        };
    }
    const chosen = [...records]
      .reverse()
      .find((frame) => timeOf(frame, selectedClock) <= time);
    if (!chosen)
      return {
        result: emptyResult(
          time,
          selectedGeneration,
          selectedClock,
          'out-of-range'
        ),
        sequences: [],
      };
    let next: Frame | undefined;
    if (interpolation !== null && time > timeOf(chosen, selectedClock)) {
      for (const frame of records) {
        const end = timeOf(frame, selectedClock);
        if (end <= time) continue;
        if (next && end > timeOf(next, selectedClock)) break;
        next = frame;
      }
      if (
        next &&
        timeOf(next, selectedClock) - timeOf(chosen, selectedClock) >
          interpolation.maxGapMs
      )
        next = undefined;
    }
    let previous: Frame | undefined;
    let physicalIndex = -2;
    let groups = new Map<PointId, { token: number }>();
    let selectedGroups = new Map<PointId, { token: number }>();
    let nextGroups = new Map<PointId, { token: number }>();
    // Group objects keep the minimum arrival sequence of a complete contiguous
    // presence interval. A late earlier event cannot rename a continuous object.
    for (const frame of records) {
      const index = frames.indexOf(frame);
      const discontinuity =
        !previous ||
        previous.segment !== frame.segment ||
        gaps.some(
          (item) =>
            item.clock === selectedClock &&
            item.generation === selectedGeneration &&
            item.startUtcTimeMs >= timeOf(previous!, selectedClock) &&
            item.startUtcTimeMs <= timeOf(frame, selectedClock)
        );
      if (index === physicalIndex + 1) {
        // Position changes do not affect lifetime. Keep membership deltas
        // separately so moving every point never requires replaying its values.
        if (frame.membership.byteLength) {
          const [added, removed] = JSON.parse(
            decoder.decode(frame.membership)
          ) as [PointId[], PointId[]];
          for (const id of removed) groups.delete(id);
          for (const id of added) groups.set(id, { token: frame.sequence });
        }
        if (discontinuity)
          groups = new Map(
            [...groups.keys()].map((id) => [id, { token: frame.sequence }])
          );
      } else {
        const points = materialize(index);
        if (discontinuity) groups = new Map();
        for (const id of groups.keys()) if (!points.has(id)) groups.delete(id);
        for (const id of points.keys()) {
          const group = groups.get(id);
          if (group) group.token = Math.min(group.token, frame.sequence);
          else groups.set(id, { token: frame.sequence });
        }
      }
      if (frame === chosen) {
        selectedGroups = new Map(groups);
      }
      if (frame === next) nextGroups = new Map(groups);
      physicalIndex = index;
      previous = frame;
    }
    const chosenIndex = frames.indexOf(chosen);
    const points = materialize(chosenIndex);
    let nextPoints: Map<PointId, StoredPoint> | null = null;
    if (next) {
      const nextIndex = frames.indexOf(next);
      // Adjacent receipts share a reconstruction base. Apply only the next
      // delta; a pure evaluation retains neither map after returning.
      if (nextIndex === chosenIndex + 1) {
        nextPoints = new Map(points);
        applyPayload(nextPoints, next);
      } else nextPoints = materialize(nextIndex);
    }
    const result = resultFrom(
      chosen,
      points,
      new Map([...selectedGroups].map(([id, group]) => [id, group.token])),
      time,
      maxAgeMs,
      selectedClock,
      next && nextPoints
        ? {
            points: nextPoints,
            lifetimes: new Map(
              [...nextGroups].map(([id, group]) => [id, group.token])
            ),
            span: Object.freeze({
              startUtcTimeMs: timeOf(chosen, selectedClock),
              endUtcTimeMs: timeOf(next, selectedClock),
            }),
          }
        : null,
      undefined
    );
    return {
      result,
      sequences:
        next && result.records.some((record) => record.interpolation !== null)
          ? [chosen.sequence, next.sequence]
          : [chosen.sequence],
    };
  };
  const evaluateInternal = (
    ...args: Parameters<typeof evaluateHistorical>
  ): ReturnType<typeof evaluateHistorical> => {
    const evaluated = evaluateHistorical(...args);
    if (!hasTimeless) return evaluated;
    const latest = args[3] === 'event' ? eventLatest : arrivalLatest;
    if (!latest || latest.generation !== args[2]) return evaluated;
    const staticFrame = resultFrom(
      latest,
      new Map(
        [...latest.points].filter(
          ([, item]) => item.point.metadata?.timeBasis === 'timeless'
        )
      ),
      latest.lifetimes,
      args[0],
      null,
      args[3],
      null,
      latest.pointReceipts
    );
    const ids = new Set(staticFrame.points.map((point) => point.id));
    if (!ids.size) return evaluated;
    const points = [
      ...evaluated.result.points.filter((point) => !ids.has(point.id)),
      ...staticFrame.points,
    ];
    const records = [
      ...evaluated.result.records.filter((point) => !ids.has(point.id)),
      ...staticFrame.records,
    ];
    return {
      ...evaluated,
      result: Object.freeze({
        ...evaluated.result,
        status: 'ready',
        points: Object.freeze(points),
        records: Object.freeze(records),
      }),
    };
  };
  const validateTemporalIdentities = (
    points: readonly Pick<LiveHistoryPoint, 'id' | 'metadata'>[]
  ): void => {
    if (
      !hasTimeless &&
      !points.some((point) => point.metadata?.timeBasis === 'timeless')
    )
      return;
    const proposed = new Map<PointId, boolean>();
    const inspect = (id: PointId, timeless: boolean): void => {
      const existing = proposed.get(id);
      if (existing !== undefined && existing !== timeless)
        throw new RangeError(
          'An ID cannot mix timeless and timestamped observations.'
        );
    };
    for (const point of points) {
      const timeless = point.metadata?.timeBasis === 'timeless';
      inspect(point.id, timeless);
      proposed.set(point.id, timeless);
    }
    for (const item of arrivalLatest?.points.values() ?? [])
      inspect(item.point.id, item.point.metadata?.timeBasis === 'timeless');
    for (const id of eventNative?.deleted.keys() ?? []) inspect(id, false);
    for (const frame of frames) {
      if (frame.operations) {
        for (const operation of operationsOf(frame))
          if (operation[0] === 0)
            inspect(operation[1][0], operation[1][8]?.timeBasis === 'timeless');
          else inspect(operation[1], false);
      } else {
        for (const item of materialize(frames.indexOf(frame)).values())
          inspect(item.point.id, item.point.metadata?.timeBasis === 'timeless');
      }
    }
  };
  const onlyPinned = (): boolean =>
    !!fixed &&
    fixed.sequences.some(
      (sequence) => !frames.some((frame) => frame.sequence === sequence)
    );
  const pinnedResult = (): LiveHistoryEvaluation | null =>
    fixed
      ? fixed.result.onlyPinned === onlyPinned()
        ? fixed.result
        : Object.freeze({ ...fixed.result, onlyPinned: onlyPinned() })
      : null;
  const markGapInternal = (
    reason: string,
    boundary: number,
    eventBoundary: number | null
  ): void => {
    segment++;
    if (arrivalLatest) arrivalLatest = { ...arrivalLatest, complete: false };
    if (eventLatest) eventLatest = { ...eventLatest, complete: false };
    if (arrivalNative) arrivalNative.complete = false;
    if (eventNative) eventNative.complete = false;
    addGap('arrival', generation, boundary, null, reason);
    if (eventBoundary !== null)
      addGap('event', generation, eventBoundary, null, reason);
    changed();
  };
  const api: LiveHistory = {
    accept: (input) => {
      active();
      if (!input || typeof input !== 'object')
        throw new RangeError('Expected a complete snapshot.');
      utc(input.receivedUtcTimeMs);
      if (input.eventUtcTimeMs !== null) utc(input.eventUtcTimeMs);
      if (input.issuedUtcTimeMs != null) utc(input.issuedUtcTimeMs);
      const normalized = normalizePoints(input.points);
      validateTemporalIdentities(
        [...normalized.values()].map((item) => item.point)
      );
      for (const value of normalized.values())
        validateEnd(
          value.point,
          input.eventUtcTimeMs ?? input.receivedUtcTimeMs
        );
      const payload = fullPayload(normalized);
      if (
        input.eventUtcTimeMs !== null &&
        Object.hasOwn(input, 'issuedUtcTimeMs')
      ) {
        const previousIssue = [...frames, ...(eventLatest ? [eventLatest] : [])]
          .filter(
            (receipt) =>
              receipt.generation === generation &&
              receipt.eventUtcTimeMs === input.eventUtcTimeMs
          )
          .reduce(
            (latest, receipt) =>
              Math.max(latest, receipt.issuedUtcTimeMs ?? -Infinity),
            -Infinity
          );
        if ((input.issuedUtcTimeMs ?? -Infinity) < previousIssue) return;
      }
      pool.run(() => {
        versionedIntervals ||=
          input.issuedUtcTimeMs != null &&
          input.points.some((point) => point.endUtcTimeMs != null);
        hasTimeless ||= input.points.some(
          (point) => point.metadata?.timeBasis === 'timeless'
        );
        projection = null;
        projectionDirty.clear();
        reconstructedIds = 0;
        intervalMetadata ||= [...normalized.values()].some(
          (value) =>
            value.point.endUtcTimeMs !== null ||
            value.point.segment !== null ||
            value.point.metadata !== undefined
        );
        if (
          lastReceipt !== null &&
          input.receivedUtcTimeMs < lastReceipt &&
          !receiptUncertain
        ) {
          receiptUncertain = true;
          addGap(
            'arrival',
            generation,
            Math.min(lastReceipt + 1, 8_640_000_000_000_000),
            null,
            'clock-rollback'
          );
          changed();
        }
        if (!receiptUncertain) reliableReceipt = input.receivedUtcTimeMs;
        lastReceipt = input.receivedUtcTimeMs;
        const reference = receiptUncertain
          ? Math.max(
              reliableReceipt ?? input.receivedUtcTimeMs,
              eventLatest?.eventUtcTimeMs ?? -Infinity
            )
          : input.receivedUtcTimeMs;
        futureEvent =
          input.eventUtcTimeMs !== null &&
          !futureAllowed(input.eventUtcTimeMs, reference);
        const receipt: Receipt = {
          sequence: ++nextSequence,
          receivedUtcTimeMs: input.receivedUtcTimeMs,
          eventUtcTimeMs: input.eventUtcTimeMs,
          ...(Object.hasOwn(input, 'issuedUtcTimeMs')
            ? { issuedUtcTimeMs: input.issuedUtcTimeMs }
            : {}),
          generation,
          segment,
          receiptUncertain,
          arrival: !receiptUncertain,
          event: input.eventUtcTimeMs !== null && !futureEvent,
          complete: true,
        };
        const previousArrival = arrivalLatest,
          previousEvent = eventLatest;
        const lifetimes = new Map<PointId, number>();
        for (const id of normalized.keys())
          lifetimes.set(
            id,
            previousArrival?.generation === generation &&
              previousArrival.segment === segment &&
              (previousArrival.points.get(id)?.point.endUtcTimeMs ?? Infinity) >
                receipt.receivedUtcTimeMs
              ? (previousArrival.lifetimes.get(id) ?? receipt.sequence)
              : receipt.sequence
          );
        arrivalLatest = {
          ...receipt,
          points: normalized,
          bytes: recordBytes + payload.byteLength,
          lifetimes,
        };
        arrivalNative = viewFromLatest(arrivalLatest, generation, 'arrival');
        if (
          receipt.event &&
          (!previousEvent ||
            previousEvent.generation !== generation ||
            timeOf(receipt, 'event') >= timeOf(previousEvent, 'event'))
        ) {
          const eventLifetimes = new Map<PointId, number>();
          for (const id of normalized.keys())
            eventLifetimes.set(
              id,
              previousEvent?.generation === generation &&
                previousEvent.segment === segment &&
                (previousEvent.points.get(id)?.point.endUtcTimeMs ?? Infinity) >
                  receipt.eventUtcTimeMs!
                ? (previousEvent.lifetimes.get(id) ?? receipt.sequence)
                : receipt.sequence
            );
          eventLatest = { ...arrivalLatest, lifetimes: eventLifetimes };
          eventNative = viewFromLatest(eventLatest, generation, 'event');
          deleteDeadlines = createDeadlines();
        }
        touch();
        if (
          !recording ||
          stoppedForBudget ||
          (!receipt.arrival && !receipt.event)
        )
          return;
        const available = Math.min(
          maxBytes - member.pinnedBytes(),
          pool.maxBytes -
            [...pool.members].reduce((sum, item) => sum + item.pinnedBytes(), 0)
        );
        if (recordBytes + payload.byteLength > available) {
          stoppedForBudget = true;
          markGapInternal(
            'budget-exceeded',
            input.receivedUtcTimeMs,
            receipt.event ? input.eventUtcTimeMs : null
          );
          return;
        }
        if (receipt.event) {
          const conflict = selectedFrames('event', generation)
            .reverse()
            .find((frame) => frame.eventUtcTimeMs === receipt.eventUtcTimeMs);
          if (
            conflict &&
            !samePoints(materialize(frames.indexOf(conflict)), normalized)
          )
            conflictCount++;
        }
        const last = frames.at(-1);
        let checkpoint =
          !last ||
          last.generation !== generation ||
          frames.length % checkpointInterval === 0;
        let encoded = payload;
        const previous = !last
          ? new Map<PointId, StoredPoint>()
          : previousArrival?.sequence === last.sequence
            ? previousArrival.points
            : materialize(frames.length - 1);
        const added = last
          ? [...normalized.keys()].filter((id) => !previous.has(id))
          : [];
        const removed = [...previous.keys()].filter(
          (id) => !normalized.has(id)
        );
        const membership =
          added.length || removed.length
            ? encode([added, removed])
            : new Uint8Array();
        if (!checkpoint) {
          const upserts = [...normalized]
            .filter(
              ([id, item]) => previous.get(id)?.signature !== item.signature
            )
            .map(([, item]) => item.raw);
          if (upserts.length === normalized.size && upserts.length)
            checkpoint = true;
          else {
            encoded =
              upserts.length || removed.length
                ? encode([upserts, removed])
                : new Uint8Array();
            if (encoded.byteLength >= payload.byteLength) {
              checkpoint = true;
              encoded = payload;
            }
          }
        }
        const validityEnd = [...normalized.values()].reduce<number | null>(
          (end, value) =>
            value.point.endUtcTimeMs == null
              ? end
              : Math.max(end ?? -Infinity, value.point.endUtcTimeMs),
          null
        );
        frames.push({
          ...receipt,
          checkpoint,
          payload: encoded,
          membership,
          validityEnds: { arrival: validityEnd, event: validityEnd },
        });
        gaps = gaps.map((gap) =>
          gap.generation === generation &&
          gap.endUtcTimeMs === null &&
          eligible(receipt, gap.clock) &&
          timeOf(receipt, gap.clock) >= gap.startUtcTimeMs
            ? Object.freeze({
                ...gap,
                endUtcTimeMs: timeOf(receipt, gap.clock),
              })
            : gap
        );
        changed();
        expire();
        if (
          receipt.event &&
          eventLatest &&
          receipt.eventUtcTimeMs! < eventLatest.eventUtcTimeMs! &&
          receipt.eventUtcTimeMs! >= eventFloor(eventLatest.eventUtcTimeMs!) &&
          frames.some((frame) => frame.operations)
        ) {
          rebuildEventLatest(null);
          return;
        }
        if (
          receipt.event &&
          eventLatest &&
          eventLatest.sequence !== receipt.sequence &&
          eventLatest.generation === generation &&
          receipt.eventUtcTimeMs! >= eventFloor(eventLatest.eventUtcTimeMs!) &&
          (receipt.segment !== eventLatest.segment ||
            [...eventLatest.points.keys()].some((id) => !normalized.has(id)))
        ) {
          const evaluated = evaluateInternal(
            timeOf(eventLatest, 'event'),
            null,
            generation,
            'event',
            null
          ).result;
          if (evaluated.status === 'ready' || evaluated.status === 'empty') {
            const previousLifetimes = eventLatest.lifetimes;
            const sameSegment = receipt.segment === eventLatest.segment;
            eventLatest = {
              ...eventLatest,
              lifetimes: new Map(
                // A retained base may have lost an earlier birth. A late receipt
                // that still contains this point does not establish a deletion.
                evaluated.records.map((record) => [
                  record.id,
                  sameSegment && normalized.has(record.id)
                    ? (previousLifetimes.get(record.id) ?? record.lifetime)
                    : record.lifetime,
                ])
              ),
            };
          }
        }
      });
    },
    acceptSnapshots: (snapshots) => {
      active();
      if (!Array.isArray(snapshots))
        throw new RangeError('Expected a snapshot array.');
      const validated = snapshots.map((snapshot) => {
        if (!snapshot || typeof snapshot !== 'object')
          throw new RangeError('Expected a complete snapshot.');
        utc(snapshot.receivedUtcTimeMs);
        if (snapshot.eventUtcTimeMs !== null) utc(snapshot.eventUtcTimeMs);
        if (snapshot.issuedUtcTimeMs != null) utc(snapshot.issuedUtcTimeMs);
        const normalized = normalizePoints(snapshot.points);
        for (const value of normalized.values())
          validateEnd(
            value.point,
            snapshot.eventUtcTimeMs ?? snapshot.receivedUtcTimeMs
          );
        return {
          receivedUtcTimeMs: snapshot.receivedUtcTimeMs,
          eventUtcTimeMs: snapshot.eventUtcTimeMs,
          ...(Object.hasOwn(snapshot, 'issuedUtcTimeMs')
            ? { issuedUtcTimeMs: snapshot.issuedUtcTimeMs }
            : {}),
          points: [...normalized.values()].map((value) => value.point),
        };
      });
      validateTemporalIdentities(
        validated.flatMap((snapshot) => snapshot.points)
      );
      pool.run(() => {
        for (const snapshot of validated) api.accept(snapshot);
      });
    },
    acceptBatch: (input) => {
      active();
      if (
        !input ||
        typeof input !== 'object' ||
        !Array.isArray(input.operations)
      )
        throw new RangeError('Expected an operation batch.');
      utc(input.receivedUtcTimeMs);
      if (input.eventUtcTimeMs !== null) utc(input.eventUtcTimeMs);
      const validated = input.operations.map((operation) => {
        if (!operation || typeof operation !== 'object')
          throw new RangeError('Expected an operation.');
        const eventTime =
          operation.eventUtcTimeMs === undefined
            ? input.eventUtcTimeMs
            : operation.eventUtcTimeMs;
        if (eventTime !== null) utc(eventTime);
        if (operation.kind === 'sample') {
          const normalized = normalizePoints([operation.point])
            .values()
            .next().value!;
          validateEnd(normalized.point, eventTime ?? input.receivedUtcTimeMs);
          return {
            kind: 0 as const,
            value: normalized.raw,
            eventTime,
          };
        }
        if (operation.kind !== 'delete')
          throw new RangeError('Expected sample or delete.');
        const id = operation.id;
        if (typeof id === 'string') unicode(id);
        else if (typeof id !== 'number' || !Number.isFinite(id))
          throw new RangeError('IDs must be strings or finite numbers.');
        return { kind: 1 as const, value: id, eventTime };
      });
      validateTemporalIdentities(
        validated.map((operation) =>
          operation.kind === 0
            ? {
                id: operation.value[0],
                metadata: operation.value[8] ?? undefined,
              }
            : { id: operation.value }
        )
      );
      const uncertain =
        receiptUncertain ||
        (lastReceipt !== null && input.receivedUtcTimeMs < lastReceipt);
      const reference = uncertain
        ? Math.max(
            reliableReceipt ?? input.receivedUtcTimeMs,
            eventLatest?.eventUtcTimeMs ?? -Infinity
          )
        : input.receivedUtcTimeMs;
      const floor = eventFloor(eventLatest?.eventUtcTimeMs ?? -Infinity);
      const proposedOperations: RawOperation[] = validated.map(
        (operation, index) =>
          [
            operation.kind,
            operation.value,
            operation.eventTime,
            operation.eventTime !== null &&
              futureAllowed(operation.eventTime, reference) &&
              operation.eventTime >= floor,
            nextSequence + index + 2,
          ] as RawOperation
      );
      const prospectiveArrival =
        arrivalNative ?? viewFromLatest(arrivalLatest, generation, 'arrival');
      const prospectiveEvent =
        eventNative ?? viewFromLatest(eventLatest, generation, 'event');
      const latestEvent = proposedOperations.reduce(
        (value, operation) =>
          operation[3] ? Math.max(value, operation[2]!) : value,
        eventLatest?.eventUtcTimeMs ?? -Infinity
      );
      const expiredDeletes = new Set(
        deleteDeadlines.before(eventFloor(latestEvent))
      );
      const proposedReceipt: Receipt = {
        sequence: nextSequence + 1,
        receivedUtcTimeMs: input.receivedUtcTimeMs,
        eventUtcTimeMs: input.eventUtcTimeMs,
        generation,
        segment,
        receiptUncertain: uncertain,
        arrival: !uncertain,
        event: false,
        complete: false,
      };
      checkBatchCapacity(
        prospectiveArrival,
        proposedOperations,
        proposedReceipt,
        'arrival',
        new Set()
      );
      checkBatchCapacity(
        prospectiveEvent,
        proposedOperations,
        proposedReceipt,
        'event',
        expiredDeletes
      );
      pool.run(() => {
        reconstructedIds = 0;
        versionedIntervals ||= validated.some(
          (operation) =>
            operation.kind === 0 &&
            operation.value[6] !== null &&
            operation.value[8]?.issuedUtcTimeMs != null
        );
        hasTimeless ||= validated.some(
          (operation) =>
            operation.kind === 0 && operation.value[8]?.timeBasis === 'timeless'
        );
        if (projection)
          for (const operation of proposedOperations) {
            projectionDirty.add(
              operation[0] === 0 ? operation[1][0] : operation[1]
            );
            if (projectionDirty.size > POINT_INPUT_LIMITS.points) {
              projection = null;
              projectionDirty.clear();
              break;
            }
          }
        if (
          lastReceipt !== null &&
          input.receivedUtcTimeMs < lastReceipt &&
          !receiptUncertain
        ) {
          receiptUncertain = true;
          addGap(
            'arrival',
            generation,
            Math.min(lastReceipt + 1, 8_640_000_000_000_000),
            null,
            'clock-rollback'
          );
          changed();
        }
        if (!receiptUncertain) reliableReceipt = input.receivedUtcTimeMs;
        lastReceipt = input.receivedUtcTimeMs;
        futureEvent = validated.some(
          (operation) =>
            operation.eventTime !== null &&
            !futureAllowed(operation.eventTime, reference)
        );
        const sequence = ++nextSequence;
        const operations = proposedOperations;
        nextSequence += operations.length;
        const eventTimes = operations.flatMap((operation) =>
          operation[3] && operation[2] !== null ? [operation[2]] : []
        );
        const eventTime = eventTimes.length
          ? eventTimes.reduce((a, b) => Math.max(a, b))
          : !operations.length &&
              input.eventUtcTimeMs !== null &&
              futureAllowed(input.eventUtcTimeMs, reference) &&
              input.eventUtcTimeMs >= floor
            ? input.eventUtcTimeMs
            : null;
        const receipt: Receipt = {
          sequence,
          receivedUtcTimeMs: input.receivedUtcTimeMs,
          eventUtcTimeMs: eventTime,
          generation,
          segment,
          receiptUncertain,
          arrival: !receiptUncertain,
          event: eventTime !== null,
          complete: false,
        };
        arrivalNative = prospectiveArrival;
        if (receipt.event) {
          eventNative = prospectiveEvent;
          for (const id of expiredDeletes) {
            eventNative.deleted.delete(id);
            deleteDeadlines.set(id, null);
          }
        }
        const beforeArrival = arrivalLatest;
        const beforeEventTime = eventLatest?.eventUtcTimeMs ?? -Infinity;
        for (const operation of operations) {
          applyOperation(
            arrivalNative,
            operation,
            operationReceipt(receipt, operation),
            'arrival'
          );
          if (operation[3] && eventNative) {
            applyOperation(
              eventNative,
              operation,
              operationReceipt(receipt, operation),
              'event'
            );
            const id = operation[0] === 0 ? operation[1][0] : operation[1];
            deleteDeadlines.set(
              id,
              eventNative.deleted.get(id)?.eventUtcTimeMs ?? null
            );
          }
        }
        arrivalLatest = {
          ...receipt,
          complete: arrivalNative.complete,
          points: arrivalNative.points,
          lifetimes: arrivalNative.lifetimes,
          pointReceipts: arrivalNative.receipts,
          bytes: recordBytes + arrivalNative.bytes,
        };
        if (receipt.event && eventNative)
          eventLatest = {
            ...(eventLatest && eventTime! < beforeEventTime
              ? eventLatest
              : receipt),
            eventUtcTimeMs: Math.max(eventTime!, beforeEventTime),
            complete: eventNative.complete,
            points: eventNative.points,
            lifetimes: eventNative.lifetimes,
            pointReceipts: eventNative.receipts,
            bytes: recordBytes + eventNative.bytes,
          };
        touch();
        if (
          !recording ||
          stoppedForBudget ||
          (!receipt.arrival && !receipt.event)
        )
          return;
        const available = Math.min(
          maxBytes - member.pinnedBytes(),
          pool.maxBytes -
            [...pool.members].reduce((sum, item) => sum + item.pinnedBytes(), 0)
        );
        const rawOperations = encode(operations);
        const last = frames.at(-1);
        const checkpoint =
          !last ||
          last.generation !== generation ||
          beforeArrival?.sequence !== last.sequence;
        const touched = new Set(
          operations.map((operation) =>
            operation[0] === 0 ? operation[1][0] : operation[1]
          )
        );
        const upserts: RawPoint[] = [],
          removed: PointId[] = [];
        for (const id of touched) {
          const value = arrivalNative.points.get(id);
          if (value) upserts.push(value.raw);
          else removed.push(id);
        }
        const payload = checkpoint
          ? fullPayload(arrivalNative.points)
          : encode([upserts, removed]);
        if (
          recordBytes + payload.byteLength + rawOperations.byteLength >
          available
        ) {
          stoppedForBudget = true;
          markGapInternal(
            'budget-exceeded',
            receipt.receivedUtcTimeMs,
            receipt.eventUtcTimeMs
          );
          return;
        }
        if (
          receipt.event &&
          operations.some(
            (operation) => operation[3] && operation[2]! <= beforeEventTime
          )
        ) {
          const previous = nativeUnits('event', generation);
          if (
            operations.some(
              (operation) =>
                operation[3] &&
                previous.some(
                  (unit) =>
                    unit.time === operation[2] &&
                    (!unit.operation ||
                      (unit.operation[0] === 0
                        ? unit.operation[1][0]
                        : unit.operation[1]) ===
                        (operation[0] === 0 ? operation[1][0] : operation[1]))
                )
            )
          )
            conflictCount++;
        }
        frames.push({
          ...receipt,
          checkpoint,
          payload,
          membership: new Uint8Array(),
          operations: rawOperations,
          validityEnds: Object.fromEntries(
            (['arrival', 'event'] as const).map((selectedClock) => [
              selectedClock,
              operations.reduce<number | null>(
                (end, operation) =>
                  operation[0] !== 0 ||
                  (selectedClock === 'event' && !operation[3]) ||
                  operation[1][6] === null
                    ? end
                    : Math.max(end ?? -Infinity, operation[1][6]),
                null
              ),
            ])
          ) as Record<LiveHistoryClock, number | null>,
        });
        changed();
        expire();
        if (
          receipt.event &&
          operations.some(
            (operation) =>
              operation[3] &&
              operation[2]! < beforeEventTime &&
              operation[2]! >= eventFloor(beforeEventTime)
          )
        )
          rebuildEventLatest(
            new Set(
              operations.map((operation) =>
                operation[0] === 0 ? operation[1][0] : operation[1]
              )
            )
          );
      });
    },
    configureClock: (selectedClock) => {
      active();
      clockValue(selectedClock);
      if (clock === selectedClock) return;
      pool.run(() => {
        clock = selectedClock;
        touch();
      });
    },
    configureLimits: (limits) => {
      active();
      nonnegative(limits.retentionMs, 'Retention');
      validDomain(limits.timeDomain ?? timeDomain);
      nonnegative(limits.maxBytes, 'Source budget');
      if (limits.maxBytes < member.pinnedBytes())
        throw new RangeError(
          'The pinned frame exceeds the proposed source budget.'
        );
      pool.run(() => {
        retentionMs = limits.retentionMs;
        timeDomain = limits.timeDomain ?? timeDomain;
        validityCache.clear();
        maxBytes = limits.maxBytes;
        expire();
        touch();
      });
    },
    latest: (maxAgeMs) => {
      active();
      ageValue(maxAgeMs);
      const latest = clock === 'arrival' ? arrivalLatest : eventLatest;
      if (!latest) return emptyResult(null, generation, clock, 'out-of-range');
      return resultFrom(
        latest,
        latest.points,
        latest.lifetimes,
        timeOf(latest, clock),
        maxAgeMs,
        clock,
        null,
        latest.pointReceipts
      );
    },
    current: (time, maxAgeMs, interpolation) => {
      active();
      utc(time);
      ageValue(maxAgeMs);
      validateTemporalInterpolation(interpolation);
      const latest = clock === 'arrival' ? arrivalLatest : eventLatest;
      if (!latest || time <= timeOf(latest, clock))
        return evaluateInternal(
          time,
          maxAgeMs,
          generation,
          clock,
          interpolation
        ).result;
      return resultFrom(
        latest,
        latest.points,
        latest.lifetimes,
        time,
        maxAgeMs,
        clock,
        null,
        latest.pointReceipts
      );
    },
    latestChanges: (maxAgeMs, force = false) => {
      active();
      ageValue(maxAgeMs);
      const latest = clock === 'arrival' ? arrivalLatest : eventLatest;
      if (!latest) {
        projection = null;
        projectionDirty.clear();
        const {
          points: _points,
          records: _records,
          ...frame
        } = emptyResult(null, generation, clock, 'out-of-range');
        return {
          reset: true,
          changes: [],
          frame,
          inspectedCount: 0,
          scheduledExpirations: 0,
          reconstructedIds,
        };
      }
      const time = timeOf(latest, clock);
      const reset =
        force ||
        projection === null ||
        projection.clock !== clock ||
        projection.generation !== latest.generation ||
        projection.maxAgeMs !== maxAgeMs ||
        time < projection.time;
      if (reset)
        projection = {
          clock,
          generation: latest.generation,
          maxAgeMs,
          time,
          visible: new Set(),
          deadlines: createDeadlines(),
        };
      const cache = projection!;
      const candidates = reset
        ? new Set(latest.points.keys())
        : new Set(projectionDirty);
      projectionDirty.clear();
      let expired: PointId | null;
      while ((expired = cache.deadlines.due(time)) !== null)
        candidates.add(expired);
      const changes: LiveHistoryChange[] = [];
      for (const id of candidates) {
        const item = latest.points.get(id);
        if (!item) {
          cache.deadlines.set(id, null);
          if (cache.visible.delete(id))
            changes.push({ id, point: null, record: null });
          continue;
        }
        const observed = item.point.observedUtcTimeMs;
        const ageBasisUtcTimeMs =
          observed ?? timeOf(latest.pointReceipts?.get(id) ?? latest, clock);
        const end = expiry(item.point, ageBasisUtcTimeMs);
        const ageEnd =
          maxAgeMs === null || item.point.metadata?.timeBasis === 'timeless'
            ? Infinity
            : ageBasisUtcTimeMs + maxAgeMs;
        const deadline = Math.min(
          end,
          ageEnd >= 8_640_000_000_000_000 ? Infinity : ageEnd + 1
        );
        if (
          (item.point.metadata?.timeBasis !== 'timeless' &&
            maxAgeMs !== null &&
            time - ageBasisUtcTimeMs > maxAgeMs) ||
          time >= end
        ) {
          cache.deadlines.set(id, null);
          if (cache.visible.delete(id))
            changes.push({ id, point: null, record: null });
          continue;
        }
        cache.visible.add(id);
        cache.deadlines.set(id, Number.isFinite(deadline) ? deadline : null);
        changes.push({
          id,
          point: item.value,
          record: Object.freeze({
            id,
            observedUtcTimeMs: observed,
            receivedUtcTimeMs: (latest.pointReceipts?.get(id) ?? latest)
              .receivedUtcTimeMs,
            ageBasisUtcTimeMs,
            lifetime: latest.lifetimes.get(id) ?? latest.sequence,
            segment: item.point.segment ?? null,
            interpolation: null,
            ...(item.point.metadata ? { metadata: item.point.metadata } : {}),
          }),
        });
      }
      cache.time = time;
      return Object.freeze({
        reset,
        changes: Object.freeze(changes),
        inspectedCount: candidates.size,
        scheduledExpirations: cache.deadlines.size(),
        reconstructedIds,
        frame: Object.freeze({
          utcTimeMs: time,
          complete: latest.complete,
          status: cache.visible.size ? 'ready' : 'empty',
          expiredCount: latest.points.size - cache.visible.size,
          clock,
          generation: latest.generation,
          revision,
          receivedUtcTimeMs: latest.receivedUtcTimeMs,
          eventUtcTimeMs: latest.eventUtcTimeMs,
          receiptUncertain: latest.receiptUncertain,
          onlyPinned: false,
        }),
      });
    },
    evaluate: (
      time,
      maxAgeMs,
      selectedGeneration = generation,
      interpolation = null
    ) => {
      active();
      utc(time);
      ageValue(maxAgeMs);
      generationValue(selectedGeneration);
      validateTemporalInterpolation(interpolation);
      return evaluateInternal(
        time,
        maxAgeMs,
        selectedGeneration,
        clock,
        interpolation
      ).result;
    },
    pin: (
      time,
      maxAgeMs,
      selectedGeneration = generation,
      interpolation = null
    ) => {
      active();
      utc(time);
      ageValue(maxAgeMs);
      generationValue(selectedGeneration);
      validateTemporalInterpolation(interpolation);
      const candidate = evaluateInternal(
        time,
        maxAgeMs,
        selectedGeneration,
        clock,
        interpolation
      );
      const payload = encode(candidate.result);
      const otherPins = [...pool.members].reduce(
        (sum, item) => sum + (item === member ? 0 : item.pinnedBytes()),
        0
      );
      if (
        payload.byteLength > maxBytes ||
        payload.byteLength + otherPins > pool.maxBytes
      )
        throw new RangeError(
          'The pinned result cannot fit the history budget.'
        );
      pool.run(() => {
        fixed = { ...candidate, payload };
        touch();
      });
      return pinnedResult()!;
    },
    pinned: () => {
      active();
      return pinnedResult();
    },
    unpin: () => {
      active();
      if (!fixed) return;
      pool.run(() => {
        fixed = null;
        touch();
      });
    },
    markGap: (reason, boundary) => {
      active();
      utc(boundary);
      if (typeof reason !== 'string' || !reason.trim())
        throw new RangeError('A gap requires a reason.');
      unicode(reason);
      pool.run(() => {
        markGapInternal(reason, boundary, boundary);
      });
    },
    setRecording: (enabled) => {
      active();
      if (typeof enabled !== 'boolean')
        throw new RangeError('Recording must be boolean.');
      if (recording === enabled) return;
      pool.run(() => {
        recording = enabled;
        if (!enabled && lastReceipt !== null)
          markGapInternal(
            'recording-disabled',
            Math.min(lastReceipt + 1, 8_640_000_000_000_000),
            eventLatest
              ? Math.min(eventLatest.eventUtcTimeMs! + 1, 8_640_000_000_000_000)
              : null
          );
        touch();
      });
    },
    resume: () => {
      active();
      pool.run(() => {
        generation++;
        segment++;
        recording = true;
        arrivalNative = eventNative = null;
        deleteDeadlines = createDeadlines();
        if (arrivalLatest)
          arrivalLatest = { ...arrivalLatest, complete: false };
        if (eventLatest) eventLatest = { ...eventLatest, complete: false };
        stoppedForBudget = false;
        receiptUncertain = false;
        lastReceipt = reliableReceipt = null;
        changed();
      });
    },
    reset: () => {
      active();
      pool.run(() => {
        generation++;
        segment++;
        frames.length = 0;
        gaps = [];
        fixed = null;
        arrivalLatest = eventLatest = null;
        arrivalNative = eventNative = null;
        deleteDeadlines = createDeadlines();
        nativeBases.clear();
        intervalMetadata = false;
        versionedIntervals = false;
        validityCache.clear();
        hasTimeless = false;
        projection = null;
        projectionDirty.clear();
        stoppedForBudget = receiptUncertain = futureEvent = false;
        lastReceipt = reliableReceipt = null;
        conflictCount = 0;
        changed();
      });
    },
    getState: () => {
      const ranges: LiveHistoryRange[] = [];
      for (const selectedGeneration of new Set(
        frames.map((frame) => frame.generation)
      ))
        for (const selectedClock of ['arrival', 'event'] as const) {
          const range = rangeFor(selectedClock, selectedGeneration);
          if (range)
            ranges.push(
              Object.freeze({
                ...range,
                clock: selectedClock,
                generation: selectedGeneration,
              })
            );
        }
      const latest = clock === 'arrival' ? arrivalLatest : eventLatest;
      return Object.freeze({
        complete: latest?.complete ?? false,
        clock,
        generation,
        revision,
        recording,
        recordingStatus: !recording
          ? 'disabled'
          : stoppedForBudget
            ? 'budget-exceeded'
            : clock === 'arrival' && receiptUncertain
              ? 'clock-rollback'
              : 'recording',
        receiptUncertain,
        futureEvent,
        futureToleranceMs,
        retentionMs,
        maxBytes,
        range: rangeFor(clock, generation),
        ranges: Object.freeze(ranges),
        gaps: Object.freeze([...gaps]),
        latestUtcTimeMs: latest ? timeOf(latest, clock) : null,
        recordCount: frames.length,
        conflictCount,
        managedBytes: bytes(),
        pinnedBytes: member.pinnedBytes(),
        latestBytes:
          (arrivalLatest?.bytes ?? 0) +
          (eventLatest
            ? eventLatest.points === arrivalLatest?.points
              ? recordBytes
              : eventLatest.bytes
            : 0) +
          (projection
            ? projection.visible.size * 24 + projection.deadlines.size() * 48
            : 0) +
          projectionDirty.size * 24 +
          deleteDeadlines.size() * 48,
        pending: !!fixed && fixed.result.revision !== revision,
        onlyPinned: onlyPinned(),
      });
    },
    subscribe: (listener) => {
      active();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    recordTimes: (selectedGeneration = generation) => {
      active();
      generationValue(selectedGeneration);
      return Object.freeze(
        [
          ...new Set(
            retainedTimes(
              selectedFrames(clock, selectedGeneration),
              clock,
              selectedGeneration
            )
          ),
        ].sort((a, b) => a - b)
      );
    },
    hasRetainedId: (id, selectedGeneration = generation) => {
      active();
      generationValue(selectedGeneration);
      const latest = clock === 'arrival' ? arrivalLatest : eventLatest;
      if (latest?.generation === selectedGeneration && latest.points.has(id))
        return true;
      if (
        fixed?.result.clock === clock &&
        fixed.result.generation === selectedGeneration &&
        fixed.result.records.some((record) => record.id === id)
      )
        return true;
      const selected = new Set(selectedFrames(clock, selectedGeneration));
      if (!selected.size) return false;
      if (nativeBases.get(nativeKey(clock, selectedGeneration))?.points.has(id))
        return true;
      if (
        [...selected].some((frame) =>
          operationsOf(frame).some(
            (operation) =>
              (operation[0] === 0 ? operation[1][0] : operation[1]) === id
          )
        )
      )
        return true;
      let present = false;
      for (let index = 0; index < frames.length; index++) {
        const frame = frames[index];
        // Eviction keeps the first frame as a complete checkpoint. Afterwards
        // membership deltas suffice: moving unrelated points does not require
        // decoding their coordinates or reconstructing a complete source map.
        if (index === 0)
          present = frame.reconstruction
            ? frame.reconstruction.has(id)
            : (JSON.parse(decoder.decode(frame.payload)) as RawPoint[]).some(
                (point) => point[0] === id
              );
        else if (frame.membership.byteLength) {
          const [added, removed] = JSON.parse(
            decoder.decode(frame.membership)
          ) as [PointId[], PointId[]];
          if (removed.includes(id)) present = false;
          if (added.includes(id)) present = true;
        }
        if (present && selected.has(frame)) return true;
      }
      return false;
    },
    release: () => {
      if (disposed) return;
      pool.run(() => {
        disposed = true;
        frames.length = 0;
        gaps = [];
        fixed = null;
        arrivalLatest = eventLatest = null;
        arrivalNative = eventNative = null;
        deleteDeadlines = createDeadlines();
        nativeBases.clear();
        projection = null;
        projectionDirty.clear();
        listeners.clear();
        pool.members.delete(member);
      });
    },
  };
  return api;
};
