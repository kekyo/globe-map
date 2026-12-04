// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  createMvtPool,
  resolveMvtWorkerCount,
  type MvtRequest,
} from '../src/mvt-pool.ts';

const worker = () => ({
  onmessage: undefined as ((e: { data: unknown }) => void) | undefined,
  onerror: undefined as
    ((event: { preventDefault: () => void }) => void) | undefined,
  postMessage: vi.fn(),
  terminate: vi.fn(),
});
const request = { wire: new Uint8Array([1, 2, 3]) } as MvtRequest;

it('leaves small devices at two workers and honors explicit limits on larger hosts', () => {
  expect(resolveMvtWorkerCount(undefined, undefined)).toBe(2);
  expect(resolveMvtWorkerCount(undefined, 4)).toBe(2);
  expect(resolveMvtWorkerCount(undefined, 8)).toBe(4);
  expect(resolveMvtWorkerCount(undefined, 64)).toBe(4);
  for (const count of [0, 1, 2, 3, 4]) {
    expect(resolveMvtWorkerCount(count, 4)).toBe(count);
    expect(resolveMvtWorkerCount(count, 16)).toBe(count);
  }
  for (const count of [-1, 1.5, 5, NaN])
    expect(() => resolveMvtWorkerCount(count, 8)).toThrow(RangeError);
});

it('matches results in reverse order and respects the latest priority of queued work', async () => {
  const a = worker(),
    b = worker(),
    available = [a, b];
  const pool = createMvtPool(2, () => available.shift()! as unknown as Worker);
  const load = (priority: () => number) =>
    pool.run(request, new AbortController().signal, priority);
  let rank = 3;
  const one = load(() => 1),
    two = load(() => 2),
    three = load(() => rank),
    four = load(() => 4);
  rank = 5;
  expect(a.postMessage).toHaveBeenCalledOnce();
  const result = (w: typeof a, n: number) => {
    const payload = w.postMessage.mock.lastCall![0];
    expect(payload.wire.buffer).not.toBe(request.wire.buffer);
    w.onmessage!({ data: { id: payload.id, result: { decodeMs: n } } });
  };
  result(b, 2);
  expect((await two)?.decodeMs).toBe(2);
  result(b, 4);
  result(a, 1);
  result(b, 3);
  expect((await four)?.decodeMs).toBe(4);
  expect((await one)?.decodeMs).toBe(1);
  expect((await three)?.decodeMs).toBe(3);
  pool.dispose();
  expect(a.terminate).toHaveBeenCalledOnce();
  expect(b.terminate).toHaveBeenCalledOnce();
});

it('cancels running and waiting tiles, and closes late bitmaps without disturbing newer jobs', async () => {
  const a = worker();
  const pool = createMvtPool(1, () => a as unknown as Worker);
  const controllers = [
    new AbortController(),
    new AbortController(),
    new AbortController(),
  ];
  const [first, second, third] = controllers.map((c) =>
    pool.run(request, c.signal, () => 0)
  );
  const id = a.postMessage.mock.calls[0][0].id;
  controllers[1].abort();
  controllers[0].abort();
  const abandoned = await Promise.allSettled([first, second]);
  expect(abandoned.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  const close = vi.fn();
  a.onmessage!({ data: { id, result: { image: { close } } } });
  expect(close).toHaveBeenCalledOnce();
  const current = a.postMessage.mock.lastCall![0].id;
  expect(current).not.toBe(id);
  a.onmessage!({ data: { id, result: { image: { close } } } });
  expect(close).toHaveBeenCalledTimes(2);
  a.onmessage!({ data: { id: current, result: { decodeMs: 5 } } });
  expect((await third)?.decodeMs).toBe(5);
  pool.dispose();
});

it('falls back on startup or runtime failure, and releases every pending request on disposal', async () => {
  const create = vi.fn(() => {
    throw new Error('unavailable');
  });
  const disabled = createMvtPool(2, create);
  const signal = new AbortController().signal;
  for (let i = 0; i < 2; i++)
    expect(await disabled.run(request, signal, () => 1)).toBeUndefined();
  expect(create).toHaveBeenCalledOnce();
  disabled.dispose();
  for (const failure of ['error', 'dispose', 'post']) {
    const a = worker(),
      pool = createMvtPool(1, () => a as unknown as Worker);
    if (failure === 'post')
      a.postMessage.mockImplementation(() => {
        throw new Error('clone');
      });
    const pending = [
      pool.run(request, signal, () => 1),
      pool.run(request, signal, () => 2),
    ];
    if (failure === 'error') a.onerror!({ preventDefault: vi.fn() });
    else pool.dispose();
    expect(await Promise.all(pending)).toEqual([undefined, undefined]);
    expect(a.terminate).toHaveBeenCalledOnce();
    pool.dispose();
  }
});
