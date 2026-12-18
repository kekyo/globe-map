// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMvtPaintCache } from '../src/mvt-painted-tile.ts';
import { mvtTheme } from '../src/mvt-theme.ts';

const started = vi.hoisted(() => vi.fn());
const closed = vi.hoisted(() => vi.fn());
vi.mock('../src/mvt-drawing.ts', () => ({
  drawMvtTile: async () => {
    started();
    return { image: { close: closed }, captions: [], painted: [] };
  },
  createMvtLabelDisplay: vi.fn(),
}));

it('starts a second street tile in the same turn once the painter is ready', async () => {
  const paint = createMvtPaintCache(await createCore('scalar'));
  const theme = mvtTheme('light');
  const draw = (x: number) =>
    paint(new Map(), theme, { z: 1, x, y: 0 }, 512, 5, 'flat');
  const first = await draw(0);
  first.dispose();
  const second = draw(1);
  try {
    await Promise.resolve();
    expect(started).toHaveBeenCalledTimes(2);
  } finally {
    (await second).dispose();
  }
});

it('shares one painted image between views highlighting different footprints', async () => {
  const paint = createMvtPaintCache(await createCore('scalar'));
  const view = (footprintId: string) =>
    paint(
      new Map(),
      mvtTheme({ buildingHighlight: { footprintId, color: '#ff9900' } }),
      { z: 0, x: 0, y: 0 },
      512,
      5,
      'extruded'
    );
  const first = await view('buildings/0/0/0/0/0');
  const second = await view('buildings/0/0/0/0/10');
  try {
    expect(second.image).toBe(first.image);
  } finally {
    first.dispose();
    second.dispose();
  }
});

it('skips an abandoned paint and keeps a shared paint until its last viewer leaves', async () => {
  const paint = createMvtPaintCache(await createCore('scalar'));
  const theme = mvtTheme('light');
  const draw = (signal: AbortSignal) =>
    paint(
      new Map(),
      theme,
      { z: 1, x: 0, y: 0 },
      512,
      5,
      'flat',
      'fixed',
      signal
    );
  started.mockClear();
  const cancelled = new AbortController();
  const obsolete = draw(cancelled.signal);
  cancelled.abort();
  await expect(obsolete).rejects.toMatchObject({ name: 'AbortError' });
  expect(started).not.toHaveBeenCalled();
  const a = new AbortController(),
    b = new AbortController();
  const first = draw(a.signal),
    second = draw(b.signal);
  a.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  (await second).dispose();
  expect(started).toHaveBeenCalledOnce();
});

it('closes a completed bitmap if its last viewer leaves before delivery', async () => {
  const paint = createMvtPaintCache(await createCore('scalar'));
  const draw = (signal: AbortSignal) =>
    paint(
      new Map(),
      mvtTheme('light'),
      { z: 1, x: 1, y: 0 },
      512,
      0,
      'flat',
      'fixed',
      signal
    );
  const job = new AbortController();
  (await draw(job.signal)).dispose();
  closed.mockClear();
  const waiting = draw(job.signal);
  await Promise.resolve();
  job.abort();
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  expect(closed).toHaveBeenCalledOnce();
});

it('follows the most urgent remaining viewer while a shared tile is waiting for a worker', async () => {
  let queued!: (get: () => number) => void;
  const pending = new Promise<() => number>((resolve) => {
    queued = resolve;
  });
  let complete!: () => void;
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const dispatch = vi.fn(
    async (_request: unknown, _signal: AbortSignal, priority: () => number) => {
      queued(priority);
      await done;
      return undefined;
    }
  );
  const paint = createMvtPaintCache(
    await createCore('scalar'),
    undefined,
    dispatch
  );
  const wire = new Uint8Array([0]);
  const address = { z: 0, x: 0, y: 0 };
  const release = vi.fn();
  const draw = (signal: AbortSignal, priority: () => number) =>
    paint(
      {
        reader: {
          wire,
          address,
          names: ['roads'],
          blocks: new Map(),
          decode: vi.fn(),
          dispose: release,
        },
        names: ['roads'],
      },
      mvtTheme('light'),
      address,
      512,
      0,
      'flat',
      'fixed',
      signal,
      priority
    );
  const a = new AbortController(),
    b = new AbortController();
  let rank = 1;
  const first = draw(a.signal, () => rank);
  const priority = await pending;
  const second = draw(b.signal, () => 5);
  const ranks = [priority()];
  rank = 8;
  ranks.push(priority());
  a.abort();
  rank = 0;
  ranks.push(priority());
  complete();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  const tile = await second;
  expect(release).toHaveBeenCalledOnce();
  tile.dispose();
  expect(release).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(ranks).toEqual([1, 5, 5]);
});
