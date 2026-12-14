// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type { PointHistoryFactory } from './point-history-types.ts';
import { loadWindow } from './point-timeline-window.ts';
import type { RecordTimeFactory } from './record-time-types.ts';
import type {
  TimelineInterest,
  PointTimelineProviderOptions,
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
  if (typeof provider.createDisplay !== 'function')
    throw new TypeError('Missing timeline renderer.');
  if (owners.has(provider) && owners.get(provider) !== owner)
    throw new RangeError('Timeline provider belongs to another dataset.');
};

/** Create a read-only, view-independent connection factory.
 * @param owner Dataset identity. @param source Third-party reader.
 * @param options Prefetch and memory limits. @param core Shared heap.
 * @param heights Height ownership. @param histories Private history factory.
 * @returns Adapter sharing the reader, never the pending requests. */
export const adaptTimeline = (
  owner: RecordTimeFactory,
  source: PointTimelineSource,
  options: PointTimelineProviderOptions,
  core: CoordinateCore,
  heights: PointHeightContext,
  histories: PointHistoryFactory
): PointTimelineProvider => {
  const { windowMs = 0, maxBytes = 8 * 1024 * 1024 } = options;
  if (
    !Number.isSafeInteger(windowMs) ||
    windowMs < 0 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0
  )
    throw new RangeError('Invalid timeline cache policy.');
  const provider: PointTimelineProvider = {
    createDisplay: (target) => {
      const lifetime = new AbortController();
      let subscription: PointTimelineSubscription | undefined;
      let changed: (() => void) | undefined;
      let cache:
        | (ReturnType<typeof loadWindow> & { interest: TimelineInterest })
        | undefined;
      let revision = 0;
      let hits = 0,
        reads = 0;
      const clear = () => {
        const old = cache;
        cache = undefined;
        old?.history.release();
      };
      const invalidate = () => {
        revision++;
        clear();
        changed?.();
      };
      const read = async (
        request: PointTimelineRequest,
        signal: AbortSignal
      ) => {
        // One slot per view. Leaving its area removes the subscription that kept it fresh.
        clear();
        const time = request.time;
        const interest: TimelineInterest =
          windowMs && time !== null
            ? {
                ...request.interest,
                time: {
                  kind: 'range',
                  startUtcTimeMs: Math.max(
                    -8640000000000000,
                    time - Math.floor(windowMs / 2)
                  ),
                  endUtcTimeMs: Math.min(
                    8640000000000000,
                    time + Math.ceil(windowMs / 2)
                  ),
                },
              }
            : request.interest;
        if (!subscription)
          subscription = source.subscribe?.(interest, invalidate);
        else subscription.setInterest(interest);
        if (signal.aborted) return;
        const observed = revision;
        reads++;
        const result = await source.read({ ...request, interest }, signal);
        if (signal.aborted) return;
        if (result.kind === 'snapshot') {
          target.snapshot(request, result);
          return;
        }
        const { range } = result;
        if (
          time === null ||
          interest.time.kind !== 'range' ||
          !Number.isInteger(range.startUtcTimeMs) ||
          !Number.isInteger(range.endUtcTimeMs) ||
          time < range.startUtcTimeMs ||
          time > range.endUtcTimeMs ||
          range.startUtcTimeMs < interest.time.startUtcTimeMs ||
          range.endUtcTimeMs > interest.time.endUtcTimeMs
        )
          throw new RangeError(
            'Window must cover the playhead within the subscription.'
          );
        const loaded = loadWindow(core, heights, histories, result);
        // A notification during the read requires a new lookup after publication.
        const retain = observed === revision && loaded.bytes <= maxBytes;
        if (retain) cache = { ...loaded, interest };
        try {
          target.history(request, loaded.history, time);
        } catch (error) {
          if (cache?.history === loaded.history) clear();
          throw error;
        } finally {
          if (!retain) loaded.history.release();
        }
      };
      return {
        ...(source.subscribeIndex
          ? { subscribeIndex: source.subscribeIndex }
          : {}),
        getRange: async () => {
          const range = await source.getRange(lifetime.signal);
          lifetime.signal.throwIfAborted();
          if (range === null) return null;
          const { startUtcTimeMs: start, endUtcTimeMs: end } = range;
          if (
            !Number.isInteger(start) ||
            !Number.isInteger(end) ||
            !time(start) ||
            !time(end) ||
            end < start
          )
            throw new RangeError('Invalid timeline extent.');
          return { startUtcTimeMs: start, endUtcTimeMs: end };
        },
        getLatestTime: async () => {
          const latest = await source.getLatestTime(lifetime.signal);
          lifetime.signal.throwIfAborted();
          if (!time(latest)) throw new RangeError('Invalid latest time.');
          return latest;
        },
        getAdjacentRecordTime: async (when, direction) => {
          const candidate = await source.getAdjacentRecordTime(
            when,
            direction,
            lifetime.signal
          );
          lifetime.signal.throwIfAborted();
          if (
            !time(candidate) ||
            (candidate !== null &&
              (direction === 'next' ? candidate <= when : candidate >= when))
          )
            throw new RangeError('Invalid adjacent record time.');
          return candidate;
        },
        render: (request, signal) => {
          const { time, interest } = request;
          if (
            cache &&
            time !== null &&
            interest.tiles === cache.interest.tiles &&
            interest.trackedIds === cache.interest.trackedIds &&
            time >= cache.window.range.startUtcTimeMs &&
            time <= cache.window.range.endUtcTimeMs
          ) {
            target.history(request, cache.history, time);
            hits++;
            return;
          }
          return read(request, signal);
        },
        getCacheStats: () => ({
          hits,
          reads,
          bytes: cache?.bytes ?? 0,
          heapBytes: core.memory.buffer.byteLength,
          window: cache?.window ?? null,
        }),
        invalidate: clear,
        subscribe: (listener) => {
          changed = listener;
          return () => {
            changed = undefined;
          };
        },
        release: () => {
          clear();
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
