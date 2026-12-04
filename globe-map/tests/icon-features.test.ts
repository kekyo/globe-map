// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createPublication } from '../src/publication';
import { createValueStore } from '../src/value-store';
import { createIconFeatures } from '../src/icon-features';
import { createIconAtlas } from '../src/icon-atlas.ts';
import type { IconImages } from '../src/icon-images';
import type { IconImage } from '../src/types';

it.each(['scalar', 'simd'] as const)(
  'owns atomic feature appearance and independent interpolation in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      publication = createPublication(core, clock),
      points = createPointStore(core);
    points.bindClock(clock, publication);
    const values = createValueStore(
      core,
      clock,
      [0.5, 24, 32, 350, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const atlas = createIconAtlas(core),
      registry = atlas.nativeOwner(),
      entries = new Map<IconImage, number>();
    const image = (id: string): IconImage => {
      const handle = atlas.register(new Uint8Array(16).fill(255), 2, 2, 2);
      const result = {
        id,
        width: 2,
        height: 2,
        ...releaseMethods(() => {
          if (!atlas.remove(handle)) throw new Error('In use');
          entries.delete(result);
        }),
      };
      entries.set(result, handle);
      return result;
    };
    const white = image('white'),
      red = image('red');
    const images = {
      nativeOwner: () => registry,
      handle: (item: IconImage) => {
        const handle = entries.get(item);
        if (!handle) throw new RangeError('Invalid image');
        return handle;
      },
      fromHandle: (handle: number) =>
        [...entries].find(([, value]) => value === handle)![0],
    } as unknown as IconImages;
    const features = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      images,
      white
    );
    const second = createIconFeatures(
      core,
      clock,
      points,
      values.nativeOwner(),
      images,
      white
    );
    const feedback = { mode: 'feedback' as const, durationMs: 1000 };
    try {
      points.add([
        { id: 'a', lng: 0, lat: 0, z: 0 },
        { id: 'b', lng: 0, lat: 0, z: 0 },
      ]);
      expect(features.get('missing', undefined)).toBeUndefined();
      expect(features.get('a', undefined)).toMatchObject({
        image: white,
        opacity: 1,
        rotation: 350,
        scaleX: 1,
        color: [1, 1, 1, 1],
      });
      features.set(
        [
          {
            id: 'a',
            image: red,
            rotation: { value: 10, interpolation: feedback },
            opacity: { value: 0, interpolation: feedback },
            scaleX: { value: 3, interpolation: feedback },
          },
        ],
        0
      );
      points.updateMany(
        [{ id: 'a', lng: { value: 1, interpolation: feedback } }],
        0
      );
      const future = features.get('a', 500)!;
      expect(future).toMatchObject({
        image: red,
        rotation: 360,
        opacity: 0.5,
        scaleX: 2,
      });
      expect(features.get('a', undefined)?.rotation).toBe(350);
      expect(second.get('a', 500)?.rotation).toBe(350);
      expect(() => red.release()).toThrow();
      expect(() =>
        features.set(
          [
            { id: 'a', rotation: 90 },
            { id: 'b', color: [1, 0, 0, 2] },
          ],
          0
        )
      ).toThrow(RangeError);
      expect(() =>
        features.set(
          [
            { id: 'a', rotation: 90 },
            { id: 'missing', rotation: 0 },
          ],
          0
        )
      ).toThrow(RangeError);
      expect(features.get('a', 500)).toEqual(future);
      core.api.gm_scene_tick(clock, 500);
      expect(points.getState('a')?.current.lng).toBe(0.5);
      features.set([{ id: 'a', rotation: { value: 180 }, image: white }], 500);
      expect(features.get('a', 1000)?.rotation).toBe(450);
      expect(features.get('a', 1000)?.scaleX).toBe(3);
      red.release();
      const observer = features.observe('a');
      let notifications = 0;
      const off = observer.subscribe(() => notifications++);
      core.api.gm_scene_tick(clock, 1000);
      features.capture();
      features.notify(() => true);
      expect(observer.getSnapshot()?.rotation).toBe(450);
      expect(notifications).toBeGreaterThan(0);
      const generation = features.get('a', undefined)!.generation;
      points.remove(['a']);
      points.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
      features.capture();
      features.notify(() => true);
      expect(observer.getSnapshot()).toMatchObject({
        image: white,
        rotation: 350,
        opacity: 1,
        scaleX: 1,
      });
      expect(observer.getSnapshot()!.generation).not.toBe(generation);
      features.set([{ id: 'a', scaleY: 4 }], 1000);
      features.clear(['a']);
      expect(features.get('a', undefined)?.scaleY).toBe(1);
      off();
      const blue = image('blue');
      features.set(
        [
          {
            id: 'a',
            opacity: {
              value: 0.5,
              interpolation: { mode: 'feedforward', durationMs: 1000 },
            },
          },
        ],
        1000
      );
      expect(features.get('a', 2000)?.interpolation.opacity).toMatchObject({
        current: 0,
        target: 0.5,
        resolvedTarget: 0,
      });
      // Numerical re-entry stays invisible during the current publication; both
      // source and appearance commit together at the following scene evaluation.
      publication.publish(() => {
        features.set([{ id: 'a', image: blue, scaleX: 2 }], 1000);
        points.updateMany([{ id: 'a', lng: 2 }], 1000);
        expect(features.get('a', undefined)?.scaleX).toBe(1);
        expect(points.getState('a')?.current.lng).toBe(0);
        expect(() => blue.release()).toThrow();
      });
      core.api.gm_scene_tick(clock, 1000);
      expect(features.get('a', undefined)).toMatchObject({
        image: blue,
        scaleX: 2,
      });
      expect(points.getState('a')?.current.lng).toBe(2);
      publication.publish(() => {
        features.set([{ id: 'a', rotation: 200 }], 1000);
        points.remove(['a']);
        points.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
      });
      blue.release();
      core.api.gm_scene_tick(clock, 2000);
      expect(features.get('a', undefined)).toMatchObject({
        image: white,
        rotation: 350,
        scaleX: 1,
      });
      const rejected = image('rejected');
      expect(() =>
        features.set(
          [
            { id: 'a', image: rejected },
            { id: 'absent', opacity: 0 },
          ],
          2000
        )
      ).toThrow(RangeError);
      rejected.release();
      const many = Array.from({ length: 1200 }, (_, id) => ({
        id,
        lng: 0,
        lat: 0,
        z: 0,
      }));
      points.add(many);
      features.set(
        many.map(({ id }) => ({
          id,
          scaleY: { value: 3, interpolation: feedback },
        })),
        2000
      );
      const beforeMemory = core.memory.buffer,
        allocation = core.allocate(beforeMemory.byteLength + 1024);
      expect(core.memory.buffer).not.toBe(beforeMemory);
      expect(features.get(1199, 2500)?.scaleY).toBe(2);
      core.api.free(allocation);
      features.clear(many.map(({ id }) => id));
      expect(features.get(1199, 3000)?.scaleY).toBe(1);
    } finally {
      second.dispose();
      features.dispose();
      values.dispose();
      points.dispose();
      publication.dispose();
      atlas.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
