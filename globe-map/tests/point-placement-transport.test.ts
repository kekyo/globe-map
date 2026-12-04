// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointUpdate } from '../src/types.ts';

it('keeps raw state queries unchanged while transporting explicit reference, model and height presence', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere'),
    store = createPointStore(core, context);
  try {
    context.setCorrections([
      {
        id: 'selected',
        revision: '1',
        mode: 'approximate',
        fromReference: 'unknown',
        toReference: 'sphere',
      },
    ]);
    store.add([
      {
        id: 'known',
        lng: 10,
        lat: 20,
        z: 0,
        placement: { mode: 'absolute', reference: 'sphere' },
      },
      {
        id: 'unknown',
        lng: 10,
        lat: 20,
        z: 30,
        placement: { mode: 'absolute', reference: 'unknown' },
      },
      {
        id: 'approximate',
        lng: 10,
        lat: 20,
        z: 40,
        placement: {
          mode: 'absolute',
          reference: 'unknown',
          correctionId: 'selected',
        },
      },
      {
        id: 'waiting',
        lng: 10,
        lat: 20,
        z: 50,
        placement: {
          mode: 'absolute',
          reference: 'datum',
          correctionId: 'not-arrived',
        },
      },
    ]);
    const raw = store.getStates(['known', 'unknown', 'approximate', 'waiting']);
    expect(
      raw.every(
        (state) => state && !('height' in state) && !('placement' in state)
      )
    ).toBe(true);
    store.resolveHeights(0, 0);
    const heights = store.getHeights([
      'known',
      'unknown',
      'approximate',
      'waiting',
      'absent',
    ]);
    expect(heights.map((height) => height?.status)).toEqual([
      'resolved',
      'reference-mismatch',
      'resolved',
      'correction-unavailable',
      undefined,
    ]);
    expect(heights[0]).toMatchObject({
      inputMeters: 0,
      placement: { reference: 'sphere', heightPresent: true },
      position: { lng: 10, lat: 20, z: 0 },
      surfaceStatus: null,
    });
    expect(heights[2]).toMatchObject({
      inputMeters: 40,
      placement: { reference: 'unknown', correctionId: 'selected' },
      position: { z: 40 },
    });
    expect(
      store.getStates(['known', 'unknown', 'approximate', 'waiting'])
    ).toEqual(raw);
    store.updateMany([{ id: 'unknown', placement: null }], 0);
    store.resolveHeights(0, 0);
    expect(store.getHeights(['unknown'])[0]).toMatchObject({
      status: 'resolved',
      inputMeters: 30,
      placement: { mode: 'absolute', reference: null, correctionId: null },
      position: { z: 30 },
    });
  } finally {
    store.dispose();
  }
  // The caller-owned scene context outlives a referencing point source.
  expect(context.native()).toBeGreaterThan(0);
  context.dispose();
});

it('publishes independently frozen height observations and distinguishes absent input from measured zero', async () => {
  const store = createPointStore(await createCore('scalar'));
  let notices = 0;
  const observer = store.observe('point', ['height']),
    off = observer.subscribe(() => {
      notices++;
    });
  try {
    store.add([
      {
        id: 'point',
        lng: 1,
        lat: 2,
        z: 0,
        placement: { mode: 'absolute', heightPresent: false },
      },
    ]);
    store.resolveHeights(0, 0);
    store.capture();
    store.notify();
    const absent = observer.getSnapshot()!;
    expect(absent.height).toMatchObject({
      inputMeters: null,
      position: null,
      status: 'missing',
    });
    expect(absent.current).toBeUndefined();
    expect(Object.isFrozen(absent.height)).toBe(true);
    expect(Object.isFrozen(absent.height!.placement)).toBe(true);
    store.updateMany(
      [{ id: 'point', placement: { mode: 'absolute', heightPresent: true } }],
      0
    );
    store.resolveHeights(0, 0);
    store.capture();
    store.notify();
    const zero = observer.getSnapshot()!;
    expect(zero.height).toMatchObject({
      inputMeters: 0,
      position: { lng: 1, lat: 2, z: 0 },
      status: 'resolved',
    });
    expect(zero).not.toBe(absent);
    expect(Object.isFrozen(zero.height!.position)).toBe(true);
    const count = notices;
    store.resolveHeights(0, 0);
    store.capture();
    store.notify();
    expect(notices).toBe(count);
    expect(observer.getSnapshot()).toBe(zero);
    store.remove(['point']);
    store.capture();
    store.notify();
    expect(observer.getSnapshot()).toBeUndefined();
  } finally {
    off();
    store.dispose();
  }
});

it('rejects invalid placement batches before mutating either raw inputs or accepted height settings', async () => {
  const store = createPointStore(await createCore('scalar'));
  try {
    store.add([
      { id: 'first', lng: 1, lat: 2, z: 3 },
      { id: 'second', lng: 4, lat: 5, z: 6 },
    ]);
    const raw = store.getStates(['first', 'second']);
    const heights = store.getHeights(['first', 'second']);
    for (const placement of [
      { mode: 'invalid' },
      { mode: 'absolute', reference: '' },
      { mode: 'absolute', heightPresent: undefined },
      { mode: 'clamp-to-terrain', correctionId: 'model' },
      { mode: 'absolute', unexpected: true },
    ]) {
      expect(() =>
        store.updateMany(
          [
            { id: 'first', z: 100 },
            { id: 'second', placement } as unknown as PointUpdate,
          ],
          0
        )
      ).toThrow();
      expect(store.getStates(['first', 'second'])).toEqual(raw);
      expect(store.getHeights(['first', 'second'])).toEqual(heights);
    }
    store.replace([
      {
        id: 'first',
        lng: 1,
        lat: 2,
        z: 3,
        placement: { mode: 'absolute', heightPresent: false },
      },
    ]);
    store.resolveHeights(0, 0);
    expect(store.getHeights(['first'])[0]!.status).toBe('missing');
    store.replace([{ id: 'first', lng: 1, lat: 2, z: 3 }]);
    store.resolveHeights(0, 0);
    expect(store.getHeights(['first'])[0]!.status).toBe('resolved');
  } finally {
    store.dispose();
  }
});
