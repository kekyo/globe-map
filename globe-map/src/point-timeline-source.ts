// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { RecordTimeFactory } from './record-time-types.ts';
import type {
  PointTimelineSubscription,
  PointTimelineProvider,
  PointTimelineSource,
  PointTimelineRequest,
  PointTimelineSnapshot,
  PointTimelineRow,
} from './point-timeline-types.ts';
import type { PointId } from './types.ts';

const owners = new WeakMap<PointTimelineProvider, RecordTimeFactory>();

/** Verify the adapter's factory before replacing the view.
 * @param provider Registered adapter. @param owner Destination dataset. */
export const validateProvider = (
  provider: PointTimelineProvider,
  owner: RecordTimeFactory
) => {
  if (owners.get(provider) !== owner)
    throw new RangeError('Timeline provider belongs to another dataset.');
};

/** Create a read-only, view-independent connection factory.
 * @param owner Dataset identity. @param source Third-party reader.
 * @returns Adapter sharing the reader, never the pending requests. */
export const adaptTimeline = (
  owner: RecordTimeFactory,
  source: PointTimelineSource
): PointTimelineProvider => {
  const provider: PointTimelineProvider = {
    createDisplay: (target) => {
      const lifetime = new AbortController();
      let subscription: PointTimelineSubscription | undefined;
      let changed: (() => void) | undefined;
      const invalidate = () => changed?.();
      return {
        getRange: async () => await source.getRange(lifetime.signal),
        getLatestTime: async () => await source.getLatestTime(lifetime.signal),
        getAdjacentRecordTime: async (time, direction) =>
          await source.getAdjacentRecordTime(time, direction, lifetime.signal),
        render: async (request, signal) => {
          if (!subscription)
            subscription = source.subscribe?.(request.interest, invalidate);
          else subscription.setInterest(request.interest);
          const result = await source.read(request, signal);
          if (!signal.aborted) target.snapshot(request, result);
        },
        subscribe: (listener) => {
          changed = listener;
          return () => {
            changed = undefined;
          };
        },
        release: () => {
          lifetime.abort();
          subscription?.release();
        },
      };
    },
  };
  owners.set(provider, owner);
  return Object.freeze(provider);
};

const time = (value: number | null) =>
  value === null ||
  (Number.isInteger(value) && Math.abs(value) <= 8640000000000000);

/** Check provenance and detach source-owned values before atomic publication.
 * @param request Current selection. @param input Complete scoped response.
 * @returns Independently held detail index and validated projection commands. */
export const snapshotRows = (
  request: PointTimelineRequest,
  input: PointTimelineSnapshot
) => {
  const expired = input.expiredCount ?? 0;
  if (
    input.kind !== 'snapshot' ||
    !['ready', 'empty', 'gap', 'out-of-range'].includes(input.status) ||
    !time(input.utcTimeMs) ||
    (request.time !== null && input.utcTimeMs !== request.time) ||
    !Array.isArray(input.rows) ||
    input.rows.length > 100000 ||
    input.rows.length > 0 !== (input.status === 'ready') ||
    !Number.isSafeInteger(expired) ||
    expired < 0
  )
    throw new RangeError('Invalid timeline snapshot.');
  const rows = new Map<PointId, PointTimelineRow>();
  const changes = structuredClone(input.rows).map(
    ({ point, record }: PointTimelineRow) => {
      const { id, interpolation: span, lifetime } = record;
      if (
        rows.has(id) ||
        point.id !== id ||
        !time(record.observedUtcTimeMs) ||
        !Number.isSafeInteger(lifetime) ||
        lifetime < 1 ||
        (span !== null &&
          (!time(span.startUtcTimeMs) ||
            !time(span.endUtcTimeMs) ||
            span.startUtcTimeMs >= span.endUtcTimeMs ||
            input.utcTimeMs === null ||
            input.utcTimeMs < span.startUtcTimeMs ||
            input.utcTimeMs > span.endUtcTimeMs))
      )
        throw new RangeError('Invalid timeline row.');
      rows.set(id, { point, record });
      return {
        id,
        point,
        record: {
          lifetime,
          segment: 'segment' in record ? record.segment : null,
        },
      };
    }
  );
  return { changes, read: (id: PointId) => structuredClone(rows.get(id)) };
};
