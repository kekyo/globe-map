// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { leaseCanvas } from '../src/react-canvas-lease.ts';

it('waits only on the same canvas and disposes a late map before its successor attaches', async () => {
  const first = {},
    other = {};
  const events: string[] = [];
  let start!: () => void, finish!: (map: { release: () => void }) => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const pending = new Promise<{ release: () => void }>((resolve) => {
    finish = resolve;
  });
  const failed = vi.fn();
  const obsolete = leaseCanvas(
    first,
    async () => {
      start();
      return await pending;
    },
    () => {
      throw new Error('Obsolete map attached');
    },
    failed
  );
  await started;
  obsolete.dispose();
  obsolete.dispose();
  const mount = (canvas: object, name: string) =>
    leaseCanvas(
      canvas,
      async () => {
        events.push('create ' + name);
        return { release: () => events.push('dispose ' + name) };
      },
      () => {
        events.push('attach ' + name);
        return () => {
          events.push('detach ' + name);
        };
      },
      failed
    );
  const second = mount(first, 'second'),
    independent = mount(other, 'other');
  await independent.ready;
  expect(events).toEqual(['create other', 'attach other']);
  finish({ release: () => events.push('dispose first') });
  await second.ready;
  expect(events.slice(2)).toEqual([
    'dispose first',
    'create second',
    'attach second',
  ]);
  second.dispose();
  await second.done;
  expect(events.slice(-2)).toEqual(['detach second', 'dispose second']);
  independent.dispose();
  await independent.done;
  expect(failed).not.toHaveBeenCalled();
});
