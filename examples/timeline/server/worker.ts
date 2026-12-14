// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Command, Message } from '../protocol.ts';
import { createStore } from './store.ts';
const store = createStore();
const send = (reply: Message) => globalThis.postMessage(reply);
const inFlight = new Map<number, ReturnType<typeof setTimeout>>();
globalThis.onmessage = ({ data }: MessageEvent<Command>) => {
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
