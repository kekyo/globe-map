// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createSubscriptions } from './subscriptions.ts';
import { difference } from '../protocol.ts';
import type { Command, Message, Mutation } from '../protocol.ts';
import { createStore } from './store.ts';
const store = createStore();
const send = (reply: Message) => globalThis.postMessage(reply);
const subscriptions = createSubscriptions();
const change = (mutation: Mutation) => {
  const event = store.change(mutation);
  for (const notify of subscriptions.match(event)) send({ notify });
  send({ stats: { ...store.stats(), subscriptions: subscriptions.size } });
};
setInterval(() => change('tick'), 1000);
const inFlight = new Map<number, ReturnType<typeof setTimeout>>();
globalThis.onmessage = ({ data }: MessageEvent<Command>) => {
  if ('change' in data) return change(data.change);
  if ('patch' in data) {
    const previous = subscriptions.get(data.patch);
    if (previous)
      subscriptions.set(data.patch, {
        time: data.time,
        trackedIds: data.trackedIds,
        tiles: [...difference(previous.tiles, data.removed), ...data.added],
      });
    return;
  }
  if ('subscription' in data) {
    subscriptions.set(data.subscription, data.interest);
    return;
  }
  if ('cancel' in data) {
    clearTimeout(inFlight.get(data.cancel));
    inFlight.delete(data.cancel);
    return;
  }
  const { id, query, simulation } = data;
  // Capture before delaying delivery so tests can interleave updates and reads.
  try {
    if (simulation.fail) throw new Error('Simulated connection failure');
    const value = store.lookup(query);
    const delay = simulation.delay + (simulation.reverse && id % 2 ? 600 : 0);
    if (!delay) send({ id, value });
    else if (simulation.reverse) setTimeout(() => send({ id, value }), delay);
    else
      inFlight.set(
        id,
        setTimeout(() => {
          inFlight.delete(id);
          send({ id, value });
        }, delay)
      );
  } catch (error) {
    send({ id, error: String(error) });
  }
};
