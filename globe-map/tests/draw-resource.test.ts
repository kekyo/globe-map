// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createDrawFrame } from '../src/draw-frame.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps %s frame output after rejection and refreshes heap views',
  async (variant) => {
    const native = await createCore(variant);
    const core = { ...native, api: { ...native.api } };
    const camera = createCamera(
      core,
      { lng: 15, lat: 20, z: 1000000, bearing: 42, pitch: 20 },
      800,
      600,
      45
    );
    const draw = createDrawFrame(core);
    try {
      expect(() => draw.frame.values(0, 9)).toThrow();
      const frame = draw.prepare(camera, { mode: 'none' });
      expect(frame).toBe(draw.frame);
      const values = [...frame.values(0, 41)];
      const prepare = core.api.gm_draw_frame_prepare;
      core.api.gm_draw_frame_prepare = () => -1;
      expect(() => draw.prepare(camera, { mode: 'none' })).toThrow();
      expect([...frame.values(0, 41)]).toEqual(values);
      core.api.gm_draw_frame_prepare = prepare;
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      try {
        expect(frame.values(0, 41).buffer).toBe(core.memory.buffer);
        expect([...frame.values(0, 41)]).toEqual(values);
      } finally {
        core.api.free(allocation);
      }
    } finally {
      draw.dispose();
      camera.dispose();
    }
    draw.dispose();
    expect(() => draw.frame.values(0, 1)).toThrow('disposed');
    expect(Object.values(core.getDrawMemory())).toEqual([0, 0]);
  }
);

it('rejects foreign heaps and failed factories without leaking an owner', async () => {
  const native = await createCore('scalar');
  const core = { ...native, api: { ...native.api } };
  const foreign = await createCore('scalar');
  const camera = createCamera(
    foreign,
    { lng: 0, lat: 0, z: 10000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  const draw = createDrawFrame(core);
  try {
    expect(() => draw.prepare(camera, { mode: 'none' })).toThrow('heap');
    const memory = core.getDrawMemory();
    core.api.gm_draw_frame_create = () => 0;
    expect(() => createDrawFrame(core)).toThrow();
    expect(core.getDrawMemory()).toEqual(memory);
  } finally {
    draw.dispose();
    camera.dispose();
  }
  expect(Object.values(core.getDrawMemory())).toEqual([0, 0]);
  expect(Object.values(foreign.getDrawMemory())).toEqual([0, 0]);
});
