// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createMvtQueue } from '../src/mvt-queue.ts';

it('rechecks the latest priorities just before processing and skips obsolete responses', async () => {
  const queue = createMvtQueue();
  const order: number[] = [];
  const priority = [0, 1, 2];
  const obsolete = new AbortController();
  const results = priority.map(async (_, i) => {
    const signal = i ? new AbortController().signal : obsolete.signal;
    await queue(signal, () => priority[i]);
    order.push(i);
  });
  priority[2] = 0;
  obsolete.abort();
  const settled = await Promise.allSettled(results);
  expect(settled[0]).toMatchObject({
    status: 'rejected',
    reason: { name: 'AbortError' },
  });
  expect(order).toEqual([2, 1]);
});

it('shares one time budget across layers and views, rechecks priority and cancels paused jobs', async () => {
  const { createMvtBudget } = await import('../src/mvt-queue.ts');
  const frames: (() => void)[] = [];
  let now = 10;
  const budget = createMvtBudget(
    () => now,
    (frame: () => void) => frames.push(frame)
  );
  const signal = new AbortController().signal,
    cancel = new AbortController();
  budget.moved();
  expect(budget.checkpoint(signal, () => 1)).toBeUndefined();
  now += 6;
  const order: number[] = [];
  const work = async (id: number, owner: AbortSignal) => {
    const waiting = budget.checkpoint(owner, () => id);
    if (waiting) await waiting;
    order.push(id);
  };
  const done = Promise.allSettled([
    work(4, signal),
    work(0, cancel.signal),
    work(2, signal),
  ]);
  expect(order).toEqual([]);
  cancel.abort();
  now += 17;
  frames.shift()!();
  const results = await done;
  expect(order).toEqual([2, 4]);
  expect(results[1]).toMatchObject({
    status: 'rejected',
    reason: { name: 'AbortError' },
  });
  now += 150;
  frames.shift()?.();
  expect(budget.checkpoint(signal, () => 0)).toBeUndefined();
  now += 7;
  expect(budget.checkpoint(signal, () => 0)).toBeUndefined();
});

it('lets uncovered tiles through, coalesces covered work during input and bounds the wait on a long drag', async () => {
  const { createMvtDetailQueue } = await import('../src/mvt-queue.ts');
  let now = 0,
    input = -Infinity;
  const wakes: { callback: () => void; time: number }[] = [];
  const defer = createMvtDetailQueue(
    () => now,
    () => input,
    (callback, delay) => wakes.push({ callback, time: now + delay })
  );
  const wake = () => {
    const { time, callback } = wakes.shift()!;
    now = time;
    callback();
  };
  const signal = new AbortController().signal;
  const rank = () => 1;
  expect(defer(signal, rank, () => true)).toBeUndefined();
  input = 0;
  expect(defer(signal, rank, () => false)).toBeUndefined();
  const job = defer(signal, rank, () => true);
  const obsolete = new AbortController();
  const abandoned = defer(obsolete.signal, rank, () => true);
  obsolete.abort();
  await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
  expect(wakes).toHaveLength(1);
  input = 60;
  wake();
  expect(wakes).toHaveLength(1);
  wake();
  await job;
  expect(now).toBe(140);
  expect(defer(signal, rank, () => true)).toBeUndefined();
  input = now;
  const long = defer(signal, rank, () => true);
  for (const target of [220, 290, 360, 430, 440]) {
    expect(wakes[0]?.time).toBe(target);
    input = target - 10;
    wake();
  }
  expect(wakes).toHaveLength(0);
  await long;
  expect(now).toBe(440);
});
