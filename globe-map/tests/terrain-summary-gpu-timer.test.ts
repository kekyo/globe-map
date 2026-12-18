// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createGpuTimer } from '../src/gpu-timer.ts';

const fixture = () => {
  const queries: { available: boolean; nanos: number; deleted: boolean }[] = [];
  const calls: string[] = [];
  const frames: (() => void)[] = [];
  const deadlines = new Set<{ at: number; callback: () => void }>();
  let now = 0;
  const state = {
    supported: true,
    disjoint: false,
    refuse: false,
    fail: '',
    alwaysFail: '',
  };
  const call = (name: string) => {
    calls.push(name);
    if (state.fail === name || state.alwaysFail === name) {
      state.fail = '';
      throw new Error(`failed ${name}`);
    }
  };
  const gl = {
    QUERY_RESULT_AVAILABLE: 3,
    QUERY_RESULT: 4,
    getExtension: () => {
      call('extension');
      return state.supported
        ? { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }
        : null;
    },
    getParameter: () => {
      call('disjoint');
      const value = state.disjoint;
      state.disjoint = false;
      return value;
    },
    createQuery: () => {
      call('allocate');
      if (state.refuse) return null;
      const query = { available: false, nanos: 2_500_000, deleted: false };
      queries.push(query);
      return query;
    },
    beginQuery: () => call('begin'),
    endQuery: () => call('end'),
    getQueryParameter: (query: (typeof queries)[number], kind: number) => {
      call(kind === 3 ? 'available' : 'result');
      if (kind === 3) return query.available;
      if (!query.available) throw new Error('Blocking result read.');
      return query.nanos;
    },
    deleteQuery: (query: (typeof queries)[number]) => {
      call('delete');
      if (query.deleted) throw new Error('Double deletion.');
      query.deleted = true;
    },
    finish: () => call('forbidden-finish'),
    readPixels: () => call('forbidden-readPixels'),
  } as unknown as WebGL2RenderingContext;
  const timing = {
    now: () => {
      call('clock');
      return now;
    },
    nextFrame: async () => {
      call('raf');
      await new Promise<void>((resolve) => frames.push(resolve));
    },
    scheduleTimeout: (callback: () => void, ms: number) => {
      call('schedule');
      const item = { at: now + ms, callback };
      deadlines.add(item);
      return () => {
        call('unschedule');
        deadlines.delete(item);
      };
    },
  };
  return {
    gl,
    timing,
    state,
    queries,
    calls,
    deadlines,
    frame: () => {
      for (const resolve of frames.splice(0)) resolve();
    },
    advance: (ms: number) => {
      now += ms;
      for (const item of [...deadlines])
        if (item.at <= now) {
          deadlines.delete(item);
          item.callback();
        }
    },
  };
};

it('waits without blocking, records every submitted frame in order, and consumes each drain', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  timer.begin(20);
  timer.end();
  const drained = timer.drain();
  expect(f.calls.includes('raf')).toBe(true);
  expect(f.calls.includes('result')).toBe(false);
  expect(f.queries.some((q) => q.deleted)).toBe(false);
  f.queries[0].available = f.queries[1].available = true;
  f.queries[1].nanos = 1_000_000;
  f.frame();
  expect(await drained).toEqual([
    { at: 10, ms: 2.5, status: 'ready', error: null },
    { at: 20, ms: 1, status: 'ready', error: null },
  ]);
  expect(await timer.drain()).toEqual([]);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.deadlines.size).toBe(0);
  expect(f.calls.some((c) => c.startsWith('forbidden'))).toBe(false);
});

it('invalidates every outstanding query on disjoint without reading a duration', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  timer.begin(20);
  timer.end();
  f.state.disjoint = true;
  f.queries[0].available = true;
  expect(await timer.drain()).toEqual([
    { at: 10, ms: null, status: 'disjoint', error: null },
    { at: 20, ms: null, status: 'disjoint', error: null },
  ]);
  expect(f.calls.includes('result')).toBe(false);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
});

it('expires while RAF is stopped and releases all queries and the deadline', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  const drained = timer.drain();
  f.advance(50);
  expect(await drained).toEqual([
    { at: 10, ms: null, status: 'timeout', error: null },
  ]);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.deadlines.size).toBe(0);
  expect(f.calls.includes('result')).toBe(false);
});

it('preserves completed results when another frame expires and separates the next action', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  timer.begin(20);
  timer.end();
  f.queries[0].available = true;
  const drained = timer.drain();
  f.advance(50);
  expect(await drained).toEqual([
    { at: 10, ms: 2.5, status: 'ready', error: null },
    { at: 20, ms: null, status: 'timeout', error: null },
  ]);
  timer.begin(30);
  timer.end();
  f.queries[2].available = true;
  f.queries[2].nanos = 0;
  expect(await timer.drain()).toEqual([
    { at: 30, ms: 0, status: 'ready', error: null },
  ]);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.deadlines.size).toBe(0);
});

it('handles a disjoint clock that appears while awaiting the next RAF', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  const drained = timer.drain();
  f.state.disjoint = true;
  f.queries[0].available = true;
  f.frame();
  expect(await drained).toEqual([
    { at: 10, ms: null, status: 'disjoint', error: null },
  ]);
  expect(f.calls.includes('result')).toBe(false);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
});

it('cancels an unfinished frame before beginning the next query and implicitly ends during drain', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.begin(20);
  f.queries[1].available = true;
  expect(await timer.drain()).toEqual([
    { at: 10, ms: null, status: 'cancelled', error: null },
    { at: 20, ms: 2.5, status: 'ready', error: null },
  ]);
  expect(f.calls.filter((c) => c === 'end')).toHaveLength(2);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
});

it('dispose interrupts a pending drain, cancels ownership, and is idempotent', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  const drained = timer.drain();
  timer.dispose();
  timer.dispose();
  expect(await drained).toEqual([
    { at: 10, ms: null, status: 'cancelled', error: null },
  ]);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.calls.filter((c) => c === 'delete')).toHaveLength(1);
  expect(f.deadlines.size).toBe(0);
  expect(() => timer.begin(20)).toThrow('disposed');
});

it('dispose ends an active query and leaves its cancellation available for drain', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.dispose();
  expect(await timer.drain()).toEqual([
    { at: 10, ms: null, status: 'cancelled', error: null },
  ]);
  expect(f.calls.filter((c) => c === 'end')).toHaveLength(1);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
});

it('reports unsupported extension and allocation rejection explicitly', async () => {
  const f = fixture();
  f.state.supported = false;
  const unsupported = createGpuTimer(f.gl, f.timing, 50);
  unsupported.begin(10);
  unsupported.end();
  expect(unsupported.supported).toBe(false);
  expect(await unsupported.drain()).toEqual([
    { at: 10, ms: null, status: 'unsupported', error: null },
  ]);
  f.state.supported = true;
  f.state.refuse = true;
  const refused = createGpuTimer(f.gl, f.timing, 50);
  refused.begin(20);
  refused.end();
  expect(refused.supported).toBe(true);
  expect(await refused.drain()).toEqual([
    { at: 20, ms: null, status: 'allocation-failed', error: null },
  ]);
  expect(f.queries).toHaveLength(0);
});

it.each([
  'allocate',
  'begin',
  'end',
  'disjoint',
  'available',
  'result',
  'clock',
  'schedule',
  'raf',
])('reports %s exceptions and releases every owned query', async (method) => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  if (method === 'allocate' || method === 'begin') {
    f.state.fail = method;
    timer.begin(20);
  } else {
    timer.begin(20);
    if (method === 'end') f.state.fail = method;
    timer.end();
    if (method !== 'end') f.state.fail = method;
    if (method === 'result')
      f.queries.forEach((q) => {
        q.available = true;
      });
  }
  const result = await timer.drain();
  expect(result).toHaveLength(2);
  expect(
    result.every(
      (s) => s.status === 'error' && s.ms === null && s.error?.includes(method)
    )
  ).toBe(true);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.deadlines.size).toBe(0);
});

it('retries a one-shot deletion error while releasing the remaining queries', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  timer.begin(20);
  timer.end();
  f.queries.forEach((q) => {
    q.available = true;
  });
  f.state.fail = 'delete';
  const samples = await timer.drain();
  expect(
    samples.every(
      (s) =>
        s.status === 'error' && s.ms === null && s.error?.includes('delete')
    )
  ).toBe(true);
  expect(f.queries.every((q) => q.deleted)).toBe(true);
});

it('retains handles if deletion itself remains broken and retries them on dispose', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  timer.begin(20);
  timer.end();
  f.queries.forEach((q) => {
    q.available = true;
  });
  f.state.alwaysFail = 'delete';
  const samples = await timer.drain();
  expect(
    samples.every(
      (s) =>
        s.status === 'error' && s.ms === null && s.error?.includes('delete')
    )
  ).toBe(true);
  f.state.alwaysFail = '';
  timer.dispose();
  timer.dispose();
  expect(f.queries.every((q) => q.deleted)).toBe(true);
  expect(f.deadlines.size).toBe(0);
});

it.each([-1, Infinity, NaN])(
  'rejects an invalid duration %s instead of claiming zero',
  async (nanos) => {
    const f = fixture(),
      timer = createGpuTimer(f.gl, f.timing, 50);
    timer.begin(10);
    timer.end();
    f.queries[0].available = true;
    f.queries[0].nanos = nanos;
    const samples = await timer.drain();
    expect(samples[0]).toEqual({
      at: 10,
      ms: null,
      status: 'error',
      error: 'Invalid GPU query duration.',
    });
    expect(f.queries.every((q) => q.deleted)).toBe(true);
  }
);

it('rejects overlapping drains and input without disturbing the original drain', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(10);
  timer.end();
  const drained = timer.drain();
  await expect(timer.drain()).rejects.toThrow('draining');
  expect(() => timer.begin(20)).toThrow('draining');
  f.queries[0].available = true;
  f.frame();
  expect(await drained).toEqual([
    { at: 10, ms: 2.5, status: 'ready', error: null },
  ]);
});

it.each([0, -1, Infinity, NaN])(
  'rejects an invalid timeout %s before allocating',
  (timeout) => {
    const f = fixture();
    expect(() => createGpuTimer(f.gl, f.timing, timeout)).toThrow('timeout');
    expect(f.queries).toHaveLength(0);
  }
);

it('does not report an unavailable query result as zero milliseconds', async () => {
  const f = fixture(),
    timer = createGpuTimer(f.gl, f.timing, 50);
  timer.begin(1);
  timer.end();
  f.queries[0].available = true;
  f.queries[0].nanos = null as unknown as number;
  expect(await timer.drain()).toMatchObject([{ ms: null, status: 'error' }]);
  expect(f.queries[0].deleted).toBe(true);
});
