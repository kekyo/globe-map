// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  PointHistoryRange,
  PointTimelineRequest,
  PointTimelineSnapshot,
} from 'globe-map';

export type Query =
  | { kind: 'range' | 'latest' }
  | { kind: 'adjacent'; time: number; direction: 'previous' | 'next' }
  | { kind: 'read'; request: PointTimelineRequest };
export type Result = PointHistoryRange | number | null | PointTimelineSnapshot;
export interface Simulation {
  delay: number;
  reverse: boolean;
  fail: boolean;
}
export type Command =
  { id: number; query: Query; simulation: Simulation } | { cancel: number };
export type Message =
  { id: number; value: Result } | { id: number; error: string };
