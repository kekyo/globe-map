// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createFrameProbe } from '../benchmarks/frame-probe';

it('includes camera updates and submission in the same CPU interval', () => {
  let time = 0;
  let reads = 0;
  const probe = createFrameProbe(() => {
    reads++;
    return time;
  });
  const frames: number[] = [];
  probe.request((timestamp) => {
    frames.push(timestamp);
    time += 5;
  });
  expect(probe.flush(0)).toBe(true);
  expect(probe.flush(1)).toBe(false);
  expect(reads).toBe(0);
  expect(
    probe.measure(20, () => {
      time += 2;
    })
  ).toBe(7);
  expect(frames).toEqual([0, 20]);
  expect(reads).toBe(2);
  // A camera update can schedule a new callback. That frame replaces the cached one.
  expect(
    probe.measure(40, () => {
      time += 3;
      probe.request((timestamp) => {
        frames.push(timestamp);
        time += 11;
      });
    })
  ).toBe(14);
  expect(probe.measure(60, () => {})).toBe(11);
  expect(frames).toEqual([0, 20, 40, 60]);
});

it('honors cancellation and rejects ambiguous frame ownership', () => {
  const probe = createFrameProbe(() => 0);
  const cancelled = probe.request(() => {
    throw new Error('Cancelled frame ran');
  });
  probe.cancel(cancelled);
  expect(probe.flush(0)).toBe(false);
  expect(() => probe.measure(20, () => {})).toThrow('No globe frame');
  probe.request(() => {});
  probe.request(() => {});
  expect(() => probe.flush(0)).toThrow('Multiple globe frames');
});
