// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createComposition } from '../src/composition.ts';
import { createValueStore } from '../src/value-store.ts';
import { createCamera } from './camera-fixture.ts';
import type { RasterLayerState } from '../src/types.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps %s composition registrations usable after refused input and heap growth',
  async (variant) => {
    const raw = await createCore(variant);
    let rejected = '';
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_composition_source_add: (
          ...args: Parameters<typeof raw.api.gm_composition_source_add>
        ) =>
          rejected === 'source'
            ? -2
            : raw.api.gm_composition_source_add(...args),
        gm_composition_layer_add: (
          ...args: Parameters<typeof raw.api.gm_composition_layer_add>
        ) =>
          rejected === 'layer' ? -2 : raw.api.gm_composition_layer_add(...args),
        gm_composition_layer_update: (
          ...args: Parameters<typeof raw.api.gm_composition_layer_update>
        ) =>
          rejected === 'settings'
            ? -2
            : raw.api.gm_composition_layer_update(...args),
      },
    };
    const composition = createComposition(core);
    const clock = core.api.gm_clock_create();
    const values = createValueStore(core, clock, [1], [[0, 1]], [0], [0]);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const state: RasterLayerState = {
      title: 'surface',
      visible: true,
      opacity: 1,
      disposed: false,
      placement: { mode: 'constant', heightMeters: 5000 },
    };
    const sources = (): number[] => {
      const output: number[] = [];
      composition.referenced(
        (id) => {
          output.push(id);
          return true;
        },
        () => true
      );
      return output;
    };
    try {
      rejected = 'source';
      expect(() => composition.addSource(1, undefined)).toThrow(/failed/);
      expect(core.getCompositionMemory().sources).toBe(0);
      rejected = '';
      composition.addSource(1, undefined);
      rejected = 'layer';
      expect(() =>
        composition.addLayer(10, 1, 0, values.nativeOwner(), undefined, state)
      ).toThrow(/failed/);
      expect(core.getCompositionMemory().layers).toBe(0);
      expect(sources()).toEqual([]);
      rejected = '';
      composition.addLayer(10, 1, 0, values.nativeOwner(), undefined, state);
      composition.clip(camera, 0);
      const clip = [camera.near, camera.far];
      rejected = 'settings';
      expect(() =>
        composition.updateLayer(10, { ...state, visible: false })
      ).toThrow(/failed/);
      expect(sources()).toEqual([1]);
      composition.clip(camera, 0);
      expect([camera.near, camera.far]).toEqual(clip);
      rejected = '';
      composition.addSource(2, undefined);
      composition.addLayer(20, 2, 0, values.nativeOwner(), undefined, state);
      const ids: number[] = [];
      let allocation = 0;
      try {
        composition.referenced(
          (id) => {
            ids.push(id);
            if (id === 1)
              allocation = core.allocate(core.memory.buffer.byteLength + 1024);
            return true;
          },
          () => true
        );
        expect(ids).toEqual([1, 2]);
      } finally {
        if (allocation) core.api.free(allocation);
      }
      composition.moveLayer(20, 10);
      expect(sources()).toEqual([2, 1]);
      expect(() => composition.removeSource(1)).toThrow();
      let current = true;
      const stopped: number[] = [];
      composition.referenced(
        (id) => {
          stopped.push(id);
          current = false;
          composition.removeLayer(10);
          composition.removeSource(1);
          return true;
        },
        () => current
      );
      expect(stopped).toEqual([2]);
      expect(sources()).toEqual([2]);
      composition.clear();
      expect(sources()).toEqual([]);
      expect(core.getCompositionMemory()).toMatchObject({
        owners: 1,
        sources: 0,
        layers: 0,
      });
    } finally {
      composition.dispose();
      composition.dispose();
      values.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
    expect(() => composition.addSource(3, undefined)).toThrow(/disposed/);
    expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s composition on callback disposal and rejects failed construction without ownership',
  async (variant) => {
    const core = await createCore(variant);
    expect(() =>
      createComposition({
        ...core,
        api: { ...core.api, gm_composition_create: () => 0 },
      })
    ).toThrow(/allocation/);
    expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
    const composition = createComposition(core);
    const clock = core.api.gm_clock_create();
    const values = createValueStore(core, clock, [1], [[0, 1]], [0], [0]);
    const state: RasterLayerState = {
      title: 'raster',
      visible: true,
      opacity: 1,
      disposed: false,
      placement: { mode: 'terrain' },
    };
    try {
      for (const id of [1, 2]) {
        composition.addSource(id, undefined);
        composition.addLayer(id, id, 0, values.nativeOwner(), undefined, state);
      }
      const visited: number[] = [];
      composition.referenced(
        (id) => {
          visited.push(id);
          composition.dispose();
          return true;
        },
        () => true
      );
      expect(visited).toEqual([1]);
    } finally {
      composition.dispose();
      values.dispose();
      core.api.gm_clock_destroy(clock);
    }
    expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
  }
);
