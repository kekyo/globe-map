// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { difference } from '../protocol.ts';
import Worker from '../server/worker.ts?worker';
import type {
  Query,
  Message,
  Mutation,
  Reply,
  Command,
  Simulation,
  Result,
} from '../protocol.ts';
import type {
  TimelineInterest,
  PointHistoryRange,
  PointTimelineRequest,
  PointTimelineWindow,
  PointTimelineSnapshot,
} from 'globe-map';

export const createClient = () => {
  const worker = new Worker();
  let serial = 0;
  const calls = new Map<number, (reply: Reply) => void>();
  const simulation: Simulation = { delay: 0, reverse: false, fail: false };
  const index = new Set<() => void>();
  let offline = false;
  const subscriptions = new Map<
    number,
    { interest: TimelineInterest; listener: () => void; count: number }
  >();
  const stats = {
    revision: 0,
    updates: 0,
    subjects: 0,
    notifications: 0,
    subscriptions: 0,
    requests: 0,
    bytes: 0,
    received: 0,
  };
  const send = (command: Command) => worker.postMessage(command);
  worker.onmessage = ({ data }: MessageEvent<Message>) => {
    if ('stats' in data) {
      Object.assign(stats, data.stats);
      if (!offline) for (const listener of index) listener();
      return;
    }
    if ('notify' in data) {
      const sub = subscriptions.get(data.notify);
      if (sub && !offline) {
        stats.notifications++;
        sub.count++;
        sub.listener();
      }
      return;
    }
    if ('value' in data) {
      stats.bytes += new TextEncoder().encode(
        JSON.stringify(data.value)
      ).length;
      if (typeof data.value === 'object' && data.value && 'rows' in data.value)
        stats.received += data.value.rows.length;
      if (
        typeof data.value === 'object' &&
        data.value &&
        'records' in data.value
      )
        stats.received += data.value.records.length;
    }
    calls.get(data.id)?.(data);
  };
  const fail = (error: string) => {
    for (const [id, reply] of calls) reply({ id, error });
  };
  worker.onerror = (event) => fail(event.message);
  const query = async <T extends Result>(query: Query, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (offline) throw new Error('Disconnected');
    const id = ++serial;
    stats.requests++;
    const cancel = () => {
      send({ cancel: id });
      calls.get(id)?.({ id, error: 'Cancelled' });
    };
    try {
      return await new Promise<T>((resolve, reject) => {
        calls.set(id, (reply) => {
          if ('error' in reply) reject(new Error(reply.error));
          else resolve(reply.value as T);
        });
        signal.addEventListener('abort', cancel, { once: true });
        send({ id, query, simulation });
      });
    } finally {
      calls.delete(id);
      signal.removeEventListener('abort', cancel);
    }
  };
  return {
    getRange: async (signal: AbortSignal) =>
      await query<PointHistoryRange | null>({ kind: 'range' }, signal),
    getLatestTime: async (signal: AbortSignal) =>
      await query<number | null>({ kind: 'latest' }, signal),
    getAdjacentRecordTime: async (
      time: number,
      direction: 'previous' | 'next',
      signal: AbortSignal
    ) =>
      await query<number | null>({ kind: 'adjacent', time, direction }, signal),
    read: async (request: PointTimelineRequest, signal: AbortSignal) =>
      await query<PointTimelineSnapshot | PointTimelineWindow>(
        { kind: 'read', request },
        signal
      ),
    subscribeIndex: (listener: () => void) => {
      index.add(listener);
      return () => index.delete(listener);
    },
    subscribe: (interest: TimelineInterest, listener: () => void) => {
      const subscription = ++serial;
      const entry = { interest, listener, count: 0 };
      subscriptions.set(subscription, entry);
      if (!offline) send({ subscription, interest });
      return {
        setInterest: (next: TimelineInterest) => {
          const previous = entry.interest;
          entry.interest = next;
          if (offline || previous === next) return;
          const added = difference(next.tiles, previous.tiles),
            removed = difference(previous.tiles, next.tiles);
          if (
            !added.length &&
            !removed.length &&
            JSON.stringify(next.trackedIds) ===
              JSON.stringify(previous.trackedIds) &&
            JSON.stringify(next.time) === JSON.stringify(previous.time)
          )
            return;
          send({
            patch: subscription,
            added,
            removed,
            time: next.time,
            trackedIds: next.trackedIds,
          });
        },
        release: () => {
          subscriptions.delete(subscription);
          send({ subscription, interest: null });
        },
      };
    },
    change: (change: Mutation) => send({ change }),
    setOffline: (value: boolean) => {
      offline = value;
      if (offline) fail('Disconnected');
      else for (const listener of index) listener();
      for (const [subscription, entry] of subscriptions) {
        send({ subscription, interest: offline ? null : entry.interest });
        if (!offline) entry.listener();
      }
    },
    simulation,
    stats: () => ({
      ...stats,
      offline,
      counts: Array.from(subscriptions.values(), (s) => s.count),
      pending: calls.size,
    }),
    release: () => {
      fail('Worker closed');
      index.clear();
      worker.terminate();
    },
  };
};
export type DemoServerClient = ReturnType<typeof createClient>;
