// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera, RADIUS } from './camera-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  'prepares %s float uniforms atomically and retains an independent camera snapshot',
  async (variant) => {
    const core = await createCore(variant);
    const camera = createCamera(
      core,
      { lng: 172, lat: 38, z: 12000, bearing: 137, pitch: 35 },
      1200,
      700,
      51
    );
    const frame = core.api.gm_draw_frame_create();
    const scratch = core.allocate(24);
    try {
      expect(frame).not.toBe(0);
      camera.setClip(0.1, 18000000);
      expect(
        core.api.gm_draw_frame_prepare(
          frame,
          camera.pointer,
          1,
          -2,
          3,
          5,
          0,
          0.25,
          0.15
        )
      ).toBe(0);
      const pointer = core.api.gm_draw_frame_data(frame);
      const direction = core.api.gm_lighting_fixed(
        camera.pointer,
        -2,
        3,
        5,
        scratch
      );
      expect(direction).toBe(1);
      const pitch = (camera.view.pitch * Math.PI) / 180;
      const distance = RADIUS + camera.view.z;
      const expected = new Float32Array([
        camera.right[0],
        camera.up[0],
        camera.back[0],
        camera.right[1],
        camera.up[1],
        camera.back[1],
        camera.right[2],
        camera.up[2],
        camera.back[2],
        ...camera.right,
        ...camera.up,
        ...camera.back,
        (camera.tan * camera.width) / camera.height,
        camera.tan,
        -(camera.far + camera.near) / (camera.far - camera.near),
        (-2 * camera.far * camera.near) / (camera.far - camera.near),
        camera.near,
        camera.view.z,
        0,
        -distance * Math.sin(pitch),
        -distance * Math.cos(pitch),
        camera.width,
        camera.height,
        ...core.doubles(scratch, 3),
        0.25,
        0.15,
        1,
        ...camera.eye.map(Math.fround),
        ...camera.eye.map((value) => value - Math.fround(value)),
      ]);
      expect(core.floats(pointer, 41)).toEqual(expected);
      expect(
        core.api.gm_draw_frame_prepare(
          frame,
          camera.pointer,
          1,
          0,
          0,
          0,
          0,
          0,
          0
        )
      ).toBeLessThan(0);
      expect(core.floats(pointer, 41)).toEqual(expected);
      camera.update(
        { lng: 10, lat: -55, z: 40000, bearing: 45, pitch: 20 },
        600,
        900
      );
      expect(core.floats(pointer, 41)).toEqual(expected);
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      try {
        expect(core.floats(pointer, 41).buffer).toBe(core.memory.buffer);
        expect(core.floats(pointer, 41)).toEqual(expected);
        const utc = Date.UTC(2026, 9, 30, 12);
        expect(
          core.api.gm_draw_frame_prepare(
            frame,
            camera.pointer,
            2,
            0,
            0,
            0,
            utc,
            0.2,
            0.1
          )
        ).toBe(0);
        expect(core.api.gm_lighting_sunlight(utc, scratch)).toBe(1);
        expect(core.floats(pointer + 29 * 4, 3)).toEqual(
          new Float32Array(core.doubles(scratch, 3))
        );
      } finally {
        core.api.free(allocation);
      }
    } finally {
      core.api.free(scratch);
      core.api.gm_draw_frame_destroy(frame);
      camera.dispose();
    }
    expect(Object.values(core.getDrawMemory())).toEqual([0, 0]);
  }
);
