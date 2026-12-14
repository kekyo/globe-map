// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointTimelineSource } from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

// This is the entire application-specific adapter. The display owns the WASM results.
export const createDemoTimelineSource = (
  client: DemoServerClient
): PointTimelineSource => ({
  getRange: async (signal) => await client.getRange(signal),
  getLatestTime: async (signal) => await client.getLatestTime(signal),
  getAdjacentRecordTime: async (time, direction, signal) =>
    await client.getAdjacentRecordTime(time, direction, signal),
  subscribeIndex: client.subscribeIndex,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  read: async (request, signal) => await client.read(request, signal),
});
