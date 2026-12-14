// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  TimelineInterest,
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
export type Mutation = 'tick' | 'late' | 'correct' | 'delete';
export type Command =
  | { change: Mutation }
  | { subscription: number; interest: TimelineInterest | null }
  | { id: number; query: Query; simulation: Simulation }
  | { cancel: number };
export type Reply =
  { id: number; value: Result } | { id: number; error: string };
export type Message =
  | Reply
  | { notify: number }
  | {
      stats: {
        revision: number;
        updates: number;
        subjects: number;
        subscriptions: number;
      };
    };
