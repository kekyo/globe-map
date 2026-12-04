// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointId } from './types.ts';
import type {
  PointHistoryMetadata,
  PointHistoryPoint,
} from './point-history-types.ts';

/** Membership clock used by the native latest-value store. */
export type PointLiveStoreClock = 'arrival' | 'event';

/** Complete original observation, independent of receipt and rendering time. */
export interface PointLiveStorePoint extends PointHistoryPoint {
  /** Original observation time, or null when unavailable. */
  readonly observedUtcTimeMs: number | null;
  /** Explicit validity end; omission/null has no explicit limit. */
  readonly endUtcTimeMs?: number | null;
  /** Typed movement segment; omission/null does not establish a segment. */
  readonly segment?: string | number | null;
  /** Source time semantics and publication version, when supplied. */
  readonly metadata?: PointHistoryMetadata;
}

/** A complete source membership received at one instant. */
export interface PointLiveStoreSnapshot {
  /** Integer UTC receipt time. */
  readonly receivedUtcTimeMs: number;
  /** Collection event time, or null. */
  readonly eventUtcTimeMs: number | null;
  /** Collection publication time; omission remains distinct from explicit null. */
  readonly issuedUtcTimeMs?: number | null;
  /** Complete observations in source order. */
  readonly points: readonly PointLiveStorePoint[];
}

/** Explicit observation/deletion; omitted event time inherits its batch's event time. */
export type PointLiveStoreOperation = (
  | {
      /** Complete new observation. */
      readonly kind: 'sample';
      /** Original values. */
      readonly point: PointLiveStorePoint;
    }
  | {
      /** Explicit deletion. */
      readonly kind: 'delete';
      /** Typed source identity. */
      readonly id: PointId;
    }
) & {
  /** Explicit event time; null does not inherit a batch timestamp. */
  readonly eventUtcTimeMs?: number | null;
};

/** One ordered operation batch; missing IDs remain unchanged. */
export interface PointLiveStoreBatch {
  /** Integer UTC receipt time. */
  readonly receivedUtcTimeMs: number;
  /** Default event time, or null. */
  readonly eventUtcTimeMs: number | null;
  /** Ordered complete observations and explicit deletions. */
  readonly operations: readonly PointLiveStoreOperation[];
}

/** Native latest-value admission settings; history retention is composed separately. */
export interface PointLiveStoreOptions {
  /** Event membership retention window in nonnegative safe-integer milliseconds. */
  readonly retentionMs: number;
  /** Maximum future lead over reliable receipt time. */
  readonly futureToleranceMs: number;
  /** Valid-time admits source forecasts without the observation-time window. */
  readonly timeDomain: 'observation' | 'valid-time';
}

/** Provenance copied only for an explicitly requested native selection. */
export interface PointLiveStoreRecord {
  /** Typed source identity. */
  readonly id: PointId;
  /** Original observation time, or null. */
  readonly observedUtcTimeMs: number | null;
  /** Receipt of this observation, unaffected by unrelated ID updates. */
  readonly receivedUtcTimeMs: number;
  /** Observation time, falling back to the selected receipt clock. */
  readonly ageBasisUtcTimeMs: number;
  /** Exact safe-integer existence token. */
  readonly lifetime: number;
  /** Original typed movement segment. */
  readonly segment: string | number | null;
  /** Exact safe-integer receipt/operation sequence. */
  readonly sequence: number;
  /** Recording generation of the observation. */
  readonly generation: number;
  /** Transport continuity segment of the observation. */
  readonly continuitySegment: number;
  /** Source semantics, when supplied. */
  readonly metadata?: PointHistoryMetadata;
}

/** Explicitly materialized value or removal from one selection. */
export type PointLiveStoreChange =
  | {
      /** Typed identity. */
      readonly id: PointId;
      /** Original observation. */
      readonly point: PointHistoryPoint;
      /** Source provenance. */
      readonly record: PointLiveStoreRecord;
    }
  | {
      /** Removed typed identity. */
      readonly id: PointId;
      /** Removal marker. */
      readonly point: null;
      /** No retained observation. */
      readonly record: null;
    };

/** Fixed-size completion metadata for a native selection. */
export interface PointLiveSelectionState {
  /** Selected latest instant, or null before a usable receipt. */
  readonly utcTimeMs: number | null;
  /** Availability and visible membership of the selected clock. */
  readonly status: 'ready' | 'empty' | 'out-of-range';
  /** Rows in this selection; a change selection may include removals. */
  readonly count: number;
  /** Visible IDs in the selected scope: full projected membership for changes, the requested ID for a query. */
  readonly visibleCount: number;
  /** Observations in the selected scope hidden by age or validity. */
  readonly expiredCount: number;
  /** Whether the change selection supplies the complete visible membership. */
  readonly reset: boolean;
  /** IDs inspected for this selection. */
  readonly inspectedCount: number;
  /** Pending indexed display expirations. */
  readonly scheduledExpirations: number;
  /** Latest receipt time, or null before a usable receipt. */
  readonly receivedUtcTimeMs: number | null;
  /** Latest event time, or null. */
  readonly eventUtcTimeMs: number | null;
  /** Whether the selected receipt clock had rolled back. */
  readonly receiptUncertain: boolean;
  /** Whether a complete membership baseline is known. */
  readonly complete: boolean;
  /** Recording generation of the selected latest receipt. */
  readonly generation: number;
  /** Transport continuity segment of the selected latest receipt. */
  readonly continuitySegment: number;
}

/** Independently owned native selected values; disposal of the store does not invalidate them. */
export interface PointLiveSelection extends Disposable {
  /** @returns Fixed-size metadata without reading any selected value. */
  readonly getState: () => PointLiveSelectionState;
  /** Explicitly materializes a detached slice.
   * @param first Zero-based first row; defaults to zero.
   * @param count Requested rows; omission reads the remaining slice.
   * @returns Immutable original values and provenance, including explicit removal markers. */
  readonly read: (
    first?: number,
    count?: number
  ) => readonly PointLiveStoreChange[];
  /** Releases selected native references; previously read JS values stay valid. */
  readonly release: () => void;
}

/** Latest membership and logical charges; no per-point values are included. */
export interface PointLiveStoreState {
  /** Stored arrival-clock point count before display expiry. */
  readonly arrivalCount: number;
  /** Stored event-clock point count before display expiry. */
  readonly eventCount: number;
  /** Retained event deletion markers. */
  readonly eventDeletedCount: number;
  /** Whether any arrival receipt exists. */
  readonly hasArrival: boolean;
  /** Whether any usable event receipt exists. */
  readonly hasEvent: boolean;
  /** Most recent receipt, or null. */
  readonly lastReceivedUtcTimeMs: number | null;
  /** Receipt clock has rolled back. */
  readonly receiptUncertain: boolean;
  /** The last receipt included an event beyond future tolerance. */
  readonly futureEvent: boolean;
  /** Existing logical JSON charges plus bounded latest-projection metadata. */
  readonly latestBytes: number;
  /** Current recording generation. */
  readonly generation: number;
  /** Current transport continuity segment. */
  readonly continuitySegment: number;
}

/** Internal native latest-value owner, composed into the complete live-history owner. */
export interface PointLiveStore extends Disposable {
  /** @param snapshot Complete membership. Invalid input leaves accepted state unchanged. */
  readonly accept: (snapshot: PointLiveStoreSnapshot) => void;
  /** @param snapshots A framed group, completely validated before any receipt commits. */
  readonly acceptSnapshots: (
    snapshots: readonly PointLiveStoreSnapshot[]
  ) => void;
  /** @param batch Ordered changes. Invalid input or final membership overflow commits nothing. */
  readonly acceptBatch: (batch: PointLiveStoreBatch) => void;
  /** @returns Fixed-size current metadata. */
  readonly getState: () => PointLiveStoreState;
  /** Selects native references without materializing coordinates in JS.
   * @param clock Membership clock. @param maxAgeMs Inclusive maximum age, or null.
   * @param changes Consume dirty IDs and expiry deadlines rather than selecting all values.
   * @param reset Rebuild a change projection explicitly.
   * @returns Independently owned selection, which the caller must dispose. */
  readonly select: (
    clock: PointLiveStoreClock,
    maxAgeMs: number | null,
    changes: boolean,
    reset: boolean
  ) => PointLiveSelection;
  /** Selects only one requested typed identity without consuming changes.
   * @param clock Membership clock. @param id Requested identity.
   * @param maxAgeMs Inclusive maximum age, or null. @returns An owned zero/one-row selection. */
  readonly query: (
    clock: PointLiveStoreClock,
    id: PointId,
    maxAgeMs: number | null
  ) => PointLiveSelection;
  /** Releases store-owned state; independent selections survive. Idempotent. */
  readonly release: () => void;
}

/** Current native ownership totals, excluding allocator overhead and WASM page capacity. */
export interface PointLiveStoreMemory {
  /** Active stores. */
  readonly stores: number;
  /** Store descriptors, transport reservations, views and indexes. */
  readonly storeExclusiveBytes: number;
  /** Immutable observation owners. */
  readonly observations: number;
  /** Immutable observation descriptors and exclusive data. */
  readonly observationExclusiveBytes: number;
  /** Canonical typed identity/segment owners. */
  readonly keys: number;
  /** Exclusive canonical identity/segment storage. */
  readonly keyExclusiveBytes: number;
  /** Independently owned selections. */
  readonly selections: number;
  /** Selection descriptors, rows and query reservations. */
  readonly selectionExclusiveBytes: number;
  /** Logical attribute references; do not add shared references as physical bytes. */
  readonly attributeReferenceBytes: number;
  /** Currently live transaction scratch. */
  readonly temporaryBytes: number;
}
