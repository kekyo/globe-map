// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createStars, defaultStars, validateStars } from '../src/stars';

it('validates atomic star settings and retains deterministic uniform native directions across visibility and brightness changes', async () => {
  const backends = [];
  for (const variant of ['scalar', 'simd'] as const) {
    const stars = createStars(await createCore(variant), defaultStars);
    try {
      expect(stars.observer.getSnapshot()).toEqual({
        enabled: true,
        brightness: 1,
        seed: 1,
        count: 1000,
        maxDiameter: 3.5,
      });
      const initial = stars.data()!;
      const saved = [...initial.values];
      backends.push(saved);
      const means = [0, 0, 0],
        squares = [0, 0, 0];
      for (let i = 0; i < 1000; i++) {
        const direction = saved.slice(i * 5, i * 5 + 3);
        expect(Math.hypot(...direction)).toBeCloseTo(1, 6);
        for (let c = 0; c < 3; c++) {
          means[c] += direction[c] / 1000;
          squares[c] += direction[c] ** 2 / 1000;
        }
        expect(saved[i * 5 + 3]).toBeGreaterThanOrEqual(0.35);
        expect(saved[i * 5 + 3]).toBeLessThanOrEqual(1);
        expect(saved[i * 5 + 4]).toBeGreaterThanOrEqual(3 / 7 - 1e-7);
        expect(saved[i * 5 + 4]).toBeLessThanOrEqual(1);
      }
      for (let c = 0; c < 3; c++) {
        expect(Math.abs(means[c])).toBeLessThan(0.04);
        expect(Math.abs(squares[c] - 1 / 3)).toBeLessThan(0.04);
      }
      stars.set({ ...defaultStars, enabled: false });
      expect(stars.data()).toBeUndefined();
      stars.set({ ...defaultStars, brightness: 0 });
      expect(stars.data()).toBeUndefined();
      stars.set({ ...defaultStars, brightness: 0.5 });
      expect(stars.data()!.version).toBe(initial.version);
      expect([...stars.data()!.values]).toEqual(saved);
      stars.set({ ...defaultStars, maxDiameter: 7 });
      expect(stars.observer.getSnapshot().maxDiameter).toBe(7);
      expect(stars.data()!.version).toBe(initial.version);
      expect([...stars.data()!.values]).toEqual(saved);
      stars.set({ ...defaultStars, count: 500 });
      expect(stars.data()!.values.length).toBe(2500);
      expect([...stars.data()!.values]).toEqual(saved.slice(0, 2500));
      stars.set({ ...defaultStars, seed: 0 });
      expect([...stars.data()!.values]).not.toEqual(saved);
      stars.set(defaultStars);
      expect([...stars.data()!.values]).toEqual(saved);
      const before = stars.observer.getSnapshot();
      expect(stars.set(defaultStars)).toBe(false);
      expect(stars.observer.getSnapshot()).toBe(before);
      for (const bad of [
        { enabled: 1 },
        { brightness: -1 },
        { brightness: 2 },
        { seed: NaN },
        { seed: -1 },
        { seed: 2 ** 32 },
        { count: 0.5 },
        { count: 10001 },
        { maxDiameter: 0 },
        { maxDiameter: 33 },
        { maxDiameter: NaN },
        { maxDiameter: Infinity },
        { extra: 1 },
      ]) {
        expect(() => stars.set({ ...defaultStars, ...bad } as never)).toThrow(
          RangeError
        );
        expect(stars.observer.getSnapshot()).toBe(before);
      }
      stars.set({ ...defaultStars, count: 0 });
      expect(stars.data()).toBeUndefined();
    } finally {
      stars.dispose();
      stars.dispose();
    }
    expect(() => stars.data()).toThrow();
  }
  expect(backends[0]).toEqual(backends[1]);
  expect(Object.isFrozen(validateStars(defaultStars))).toBe(true);
});
