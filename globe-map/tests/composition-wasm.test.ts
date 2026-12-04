// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';
import { createCamera, RADIUS } from './camera-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps %s source and sharing order independent of draw order and heap growth',
  async (variant) => {
    const core = await createCore(variant);
    const owner = core.api.gm_composition_create();
    const clock = core.api.gm_clock_create();
    const first = createPointStore(core);
    const second = createPointStore(core);
    const atlas = createIconAtlas(core);
    const images = atlas.nativeOwner();
    const image = atlas.register(new Uint8Array(16).fill(255), 2, 2, 2);
    const values = Array.from({ length: 3 }, (_, index) =>
      createValueStore(
        core,
        clock,
        index === 2 ? [1] : [1, 12, 16, 0, 1, 1, 1, 1, 1, 1],
        index === 2
          ? [[0, 1]]
          : [
              [0, 1],
              ...Array.from({ length: 9 }, () => [-1e12, 1e12] as const),
            ],
        Array(index === 2 ? 1 : 10).fill(0),
        Array(index === 2 ? 1 : 10).fill(0)
      )
    );
    const styles = values.slice(0, 2).map((value) => {
      const style = core.api.gm_icon_styles_create(
        second.nativeOwner(),
        value.nativeOwner(),
        images,
        clock
      );
      expect(core.api.gm_icon_styles_default(style, image)).toBe(1);
      return style;
    });
    const settings = (visible: boolean, mode: number): void => {
      const pointer = core.api.gm_composition_input(owner);
      new Uint8Array(core.memory.buffer, pointer, 40).fill(0);
      const view = new DataView(core.memory.buffer);
      view.setUint32(pointer, Number(visible), true);
      view.setUint32(pointer + 4, mode, true);
      view.setFloat64(pointer + 16, 0.5, true);
      view.setFloat64(pointer + 24, 0.5, true);
    };
    const referenced = (): number[] => {
      expect(core.api.gm_composition_referenced(owner)).toBe(0);
      return [
        ...new Uint32Array(
          core.memory.buffer,
          core.api.gm_composition_referenced_data(owner),
          core.api.gm_composition_referenced_count(owner)
        ),
      ];
    };
    const groups = (): number[] => {
      expect(core.api.gm_composition_icon_groups(owner)).toBe(0);
      return [
        ...new Uint32Array(
          core.memory.buffer,
          core.api.gm_composition_icon_groups_data(owner),
          core.api.gm_composition_icon_groups_count(owner) * 3
        ),
      ];
    };
    try {
      expect(
        core.api.gm_composition_source_add(owner, 11, 1, first.nativePoints())
      ).toBe(0);
      expect(
        core.api.gm_composition_source_add(owner, 22, 1, second.nativePoints())
      ).toBe(0);
      expect(core.api.gm_composition_source_add(owner, 33, 0, 0)).toBe(0);
      settings(true, 0);
      expect(
        core.api.gm_composition_layer_add(
          owner,
          101,
          22,
          0,
          values[0].nativeOwner(),
          styles[0]
        )
      ).toBe(0);
      expect(
        core.api.gm_composition_layer_add(
          owner,
          102,
          22,
          0,
          values[1].nativeOwner(),
          styles[1]
        )
      ).toBe(0);
      // Raster settings do not carry icon anchors.
      settings(true, 0);
      const pointer = core.api.gm_composition_input(owner);
      new DataView(core.memory.buffer).setFloat64(pointer + 16, 0, true);
      new DataView(core.memory.buffer).setFloat64(pointer + 24, 0, true);
      expect(
        core.api.gm_composition_layer_add(
          owner,
          200,
          33,
          0,
          values[2].nativeOwner(),
          0
        )
      ).toBe(0);
      expect(referenced()).toEqual([22, 33]);
      expect(core.api.gm_composition_point_sources(owner)).toBe(0);
      expect([
        ...new Uint32Array(
          core.memory.buffer,
          core.api.gm_composition_point_sources_data(owner),
          core.api.gm_composition_point_sources_count(owner)
        ),
      ]).toEqual([11, 22]);
      expect(groups()).toEqual([101, 101, 1, 102, 101, 1]);
      expect(core.api.gm_composition_layer_move(owner, 200, 101)).toBe(0);
      expect(core.api.gm_composition_layer_move(owner, 101, 0)).toBe(0);
      expect(referenced()).toEqual([33, 22]);
      expect(groups()).toEqual([101, 101, 1, 102, 101, 1]);
      expect(core.api.gm_composition_source_remove(owner, 22)).toBeLessThan(0);
      settings(true, 99);
      expect(core.api.gm_composition_layer_update(owner, 101)).toBeLessThan(0);
      expect(groups()).toEqual([101, 101, 1, 102, 101, 1]);
      values[0].apply([0, {}, {}, {}, {}, {}, {}, {}, {}, {}], 0, undefined);
      expect(core.api.gm_composition_displayed(owner, 101)).toBe(0);
      expect(groups()).toEqual([101, 0, 0, 102, 102, 1]);
      values[0].apply([1, {}, {}, {}, {}, {}, {}, {}, {}, {}], 0, undefined);
      expect(groups()).toEqual([101, 101, 1, 102, 101, 1]);
      const before = core.memory.buffer;
      const allocation = core.allocate(before.byteLength + 1024);
      try {
        expect(core.memory.buffer).not.toBe(before);
        expect(referenced()).toEqual([33, 22]);
        expect(groups()).toEqual([101, 101, 1, 102, 101, 1]);
      } finally {
        core.api.free(allocation);
      }
      expect(core.api.gm_composition_layer_remove(owner, 101)).toBe(0);
      expect(groups()).toEqual([102, 102, 1]);
      expect(core.api.gm_composition_layer_remove(owner, 102)).toBe(0);
      expect(core.api.gm_composition_source_remove(owner, 22)).toBe(0);
      expect(
        core.api.gm_composition_source_add(owner, 44, 1, second.nativePoints())
      ).toBe(0);
      expect(referenced()).toEqual([33]);
    } finally {
      core.api.gm_composition_clear(owner);
      for (const style of styles) core.api.gm_icon_styles_destroy(style);
      for (const value of values) value.dispose();
      first.dispose();
      second.dispose();
      atlas.dispose();
      core.api.gm_clock_destroy(clock);
      core.api.gm_composition_destroy(owner);
    }
    expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'ignores unreferenced %s point heights and uses current raster placement for clip',
  async (variant) => {
    const core = await createCore(variant);
    const owner = core.api.gm_composition_create();
    const clock = core.api.gm_clock_create();
    const points = createPointStore(core);
    const values = createValueStore(core, clock, [1], [[0, 1]], [0], [0]);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000, bearing: 0, pitch: 30 },
      800,
      600,
      45
    );
    const prepare = (): void => {
      expect(core.api.gm_composition_clip(owner, camera.pointer, 0)).toBe(0);
    };
    try {
      prepare();
      expect(camera.near).toBe(1200);
      expect(camera.far).toBe(12000 + 2 * RADIUS);
      expect(core.api.gm_composition_source_add(owner, 1, 0, 0)).toBe(0);
      expect(
        core.api.gm_composition_source_add(owner, 2, 1, points.nativePoints())
      ).toBe(0);
      points.add([{ id: 'hidden', lng: 0, lat: 0, z: 100000 }]);
      const pointer = core.api.gm_composition_input(owner);
      new Uint8Array(core.memory.buffer, pointer, 40).fill(0);
      const input = new DataView(core.memory.buffer);
      input.setUint32(pointer, 1, true);
      input.setUint32(pointer + 4, 1, true);
      input.setFloat64(pointer + 32, 5000, true);
      expect(
        core.api.gm_composition_layer_add(
          owner,
          10,
          1,
          0,
          values.nativeOwner(),
          0
        )
      ).toBe(0);
      prepare();
      expect(camera.near).toBe(0.1);
      expect(camera.far).toBe(12000 + 2 * RADIUS + 10000);
      input.setFloat64(pointer + 32, -50, true);
      expect(core.api.gm_composition_layer_update(owner, 10)).toBe(0);
      prepare();
      expect(camera.near).toBe(0.1);
      expect(camera.far).toBe(12000 + 2 * RADIUS);
      values.apply([0], 0, undefined);
      prepare();
      expect(camera.near).toBe(1200);
      expect(camera.far).toBe(12000 + 2 * RADIUS);
    } finally {
      core.api.gm_composition_clear(owner);
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
      core.api.gm_composition_destroy(owner);
    }
    expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
  }
);
