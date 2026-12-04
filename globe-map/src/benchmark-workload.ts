// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobePoint } from './types.ts';
import type { FrameMeasurement } from './measurement.ts';

/** @param count Total points, at most 100,000. @param moving Updated prefix count.
 * @param seed Nonzero uint32 seed. @returns Repeatable initial coordinates and target keyframe. */
export const createWorkload = (count: number, moving: number, seed: number) => {
  if (
    ![count, moving, seed].every(Number.isInteger) ||
    count < 0 ||
    count > 100000 ||
    moving < 0 ||
    moving > count ||
    seed < 1 ||
    seed > 0xffffffff
  )
    throw new RangeError('Invalid workload size or seed.');
  let state = seed;
  const random = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const points: GlobePoint[] = [];
  const targets: GlobePoint[] = [];
  // One-time caller input. Replay never creates JS point arrays or transforms vertices.
  for (let id = 0; id < count; id++)
    points.push({
      id,
      lng: 139.7 + (random() - 0.5) * 0.03,
      lat: 35.7 + (random() - 0.5) * 0.03,
      z: 10 + random() * 50,
    });
  for (let id = 0; id < moving; id++)
    targets.push({
      ...points[id],
      lng: points[id].lng + (id % 2 ? 0.03 : -0.03),
      lat: points[id].lat + 0.02,
      z: points[id].z + 100,
    });
  return { points, targets };
};

/** Manual recording lifecycle; construction and warmup never create result rows. */
export type RecordingState = 'ready' | 'running' | 'completed' | 'aborted';

/** @param warmup Frames to exclude. @param count Frames to retain.
 * @returns Clock-independent recorder, started only by its explicit start method. */
export const createRecording = (warmup: number, count: number) => {
  if (
    ![warmup, count].every(Number.isInteger) ||
    warmup < 0 ||
    warmup > 10000 ||
    count < 1 ||
    count > 10000
  )
    throw new RangeError('Invalid recording length.');
  let state: RecordingState = 'ready';
  let index = 0;
  let reason: string | null = null;
  const frames: FrameMeasurement[] = [];
  return {
    state: (): RecordingState => state,
    frame: (): number => index + 1,
    start: (): void => {
      if (state !== 'ready')
        throw new Error('Prepare a new recording before starting again.');
      state = 'running';
    },
    push: (frame: FrameMeasurement): void => {
      if (state !== 'running') return;
      if (index++ >= warmup) frames.push(frame);
      if (frames.length === count) state = 'completed';
    },
    cancel: (message: string): void => {
      if (state !== 'running' && state !== 'ready') return;
      state = 'aborted';
      reason = message;
    },
    result: () =>
      state === 'completed' || state === 'aborted'
        ? { valid: state === 'completed', reason, frames: [...frames] }
        : undefined,
  };
};
