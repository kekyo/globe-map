// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCoreFacade, createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';

it.each([
  ['scalar', 'owner'],
  ['scalar', 'slot'],
  ['simd', 'owner'],
  ['simd', 'slot'],
] as const)(
  'releases earlier %s map resources when request %s construction fails',
  async (variant, failure) => {
    const raw = await createCore(variant);
    const clocks = new Set<number>(),
      terrains = new Set<number>(),
      contexts = new Set<number>();
    let reject = true;
    const core = Object.assign(createCoreFacade(raw, undefined), {
      api: {
        ...raw.api,
        gm_clock_create: () => {
          const value = raw.api.gm_clock_create();
          clocks.add(value);
          return value;
        },
        gm_clock_destroy: (value: number) => {
          clocks.delete(value);
          raw.api.gm_clock_destroy(value);
        },
        gm_terrain_create: () => {
          const value = raw.api.gm_terrain_create();
          terrains.add(value);
          return value;
        },
        gm_terrain_destroy: (value: number) => {
          terrains.delete(value);
          raw.api.gm_terrain_destroy(value);
        },
        gm_height_context_create: (reference: number) => {
          const value = raw.api.gm_height_context_create(reference);
          contexts.add(value);
          return value;
        },
        gm_height_context_destroy: (value: number) => {
          contexts.delete(value);
          raw.api.gm_height_context_destroy(value);
        },
        gm_requests_create: () => {
          if (reject && failure === 'owner') {
            reject = false;
            return 0;
          }
          return raw.api.gm_requests_create();
        },
        gm_requests_add: (owner: number) => {
          if (reject && failure === 'slot') {
            reject = false;
            return 0;
          }
          return raw.api.gm_requests_add(owner);
        },
      },
    });
    const gl = {
      getParameter: () => 4096,
      isContextLost: () => true,
    } as unknown as WebGL2RenderingContext;
    try {
      expect(() =>
        createLayerEngine(
          core,
          gl,
          () => {},
          () => {},
          () => {}
        )
      ).toThrow(/allocation/);
      expect([clocks.size, terrains.size, contexts.size], failure).toEqual([
        0, 0, 0,
      ]);
      expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      try {
        expect(core.getRequestMemory().owners).toBe(1);
      } finally {
        engine.dispose();
      }
      expect([clocks.size, terrains.size, contexts.size]).toEqual([0, 0, 0]);
      expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
    } finally {
      // Complete cleanup even while the initial regression assertion is RED.
      for (const value of contexts) raw.api.gm_height_context_destroy(value);
      for (const value of terrains) raw.api.gm_terrain_destroy(value);
      for (const value of clocks) raw.api.gm_clock_destroy(value);
    }
  }
);
