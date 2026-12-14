// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Command, Message } from '../protocol.ts';
import { createStore } from './store.ts';
const store = createStore();
const send = (reply: Message) => globalThis.postMessage(reply);
const subscriptions = new Map<number, import('globe-map').TimelineInterest>();
const change = (mutation: import('../protocol.ts').Mutation) => {
  const event = store.change(mutation);
  for (const [notify, { time }] of subscriptions) {
    if (
      time.kind === 'latest'
        ? event.latest
        : time.startUtcTimeMs <= event.end && time.endUtcTimeMs >= event.start
    )
      send({ notify });
  }
  send({ stats: { ...store.stats(), subscriptions: subscriptions.size } });
};
setInterval(() => change('tick'), 1000);
const inFlight = new Map<number, ReturnType<typeof setTimeout>>();
globalThis.onmessage = ({ data }: MessageEvent<Command>) => {
  if ('change' in data) return change(data.change);
  if ('subscription' in data) {
    if (data.interest) subscriptions.set(data.subscription, data.interest);
    else subscriptions.delete(data.subscription);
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
