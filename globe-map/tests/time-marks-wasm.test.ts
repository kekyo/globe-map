// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { describe, expect, it } from 'vitest';
import { createCore } from '../src/core.ts';

describe.each(['scalar', 'simd'] as const)('%s marks ABI', (variant) => {
  it('plans fractional ranges and preserves output on invalid ranges', async () => {
    const core = await createCore(variant);
    expect(core.api.gm_time_marks_plan).toBeTypeOf('function');
    const pointer = core.allocate(40);
    try {
      expect(core.api.gm_time_marks_plan(-0.5, 100.25, 105, pointer)).toBe(0);
      expect([...core.doubles(pointer, 5)]).toEqual([1, 0, 1, 1000, 1]);
      expect(core.api.gm_time_marks_plan(NaN, 100, NaN, pointer)).toBe(-1);
      expect([...core.doubles(pointer, 5)]).toEqual([1, 0, 1, 1000, 1]);
      expect(core.api.gm_time_marks_plan(0, 1000, NaN, pointer)).toBe(0);
      expect([...core.doubles(pointer, 5)]).toEqual([0, 0, 0, 0, 10]);
    } finally {
      core.api.free(pointer);
    }
  });

  it('measures UTF16 pairs, lone halves and sequential ASCII additions', async () => {
    const core = await createCore(variant);
    expect(core.api.gm_time_marks_label_width).toBeTypeOf('function');
    const pointer = core.allocate(48);
    try {
      for (const [label, expected] of [
        ['aaaaaaaaaa', 62.000000000000014],
        ['A\u00ff\u0100😀\ud800B\udc00', 58.6],
      ] as const) {
        const text = new Uint16Array(core.memory.buffer, pointer, label.length);
        for (let i = 0; i < label.length; i++) text[i] = label.charCodeAt(i);
        expect(
          core.api.gm_time_marks_label_width(
            pointer,
            label.length,
            1000,
            pointer + 40
          )
        ).toBe(0);
        expect(core.doubles(pointer + 40, 1)[0]).toBe(expected);
      }
      expect(core.api.gm_time_marks_label_width(0, 1, 1000, pointer + 40)).toBe(
        -1
      );
      expect(core.doubles(pointer + 40, 1)[0]).toBe(58.6);
    } finally {
      core.api.free(pointer);
    }
  });

  it('retains 1001 stable rows and rejects invalid input before writing', async () => {
    const core = await createCore(variant);
    expect(core.api.gm_time_marks_layout).toBeTypeOf('function');
    const pointer = core.allocate(24000 + 32032);
    const output = pointer + 24000;
    try {
      const candidates = core.doubles(pointer, 3000);
      for (let i = 0; i < 1000; i++) {
        candidates[i * 3] = i + 1;
        candidates[i * 3 + 1] = 0;
        candidates[i * 3 + 2] = 0;
      }
      expect(
        core.api.gm_time_marks_layout(
          0,
          1001,
          Number.MAX_VALUE,
          500,
          pointer,
          1000,
          0,
          0,
          0,
          0,
          output,
          1001
        )
      ).toBe(1001);
      const saved = [...core.doubles(output, 4004)];
      expect(saved.slice(499 * 4, 501 * 4)).toEqual([
        499, 500, 0, 1, 1000, 500, 0, 1,
      ]);
      expect(
        core.api.gm_time_marks_layout(
          0,
          1001,
          Number.MAX_VALUE,
          500,
          pointer,
          1000,
          0,
          0,
          0,
          0,
          output,
          1000
        )
      ).toBe(-1);
      expect([...core.doubles(output, 4004)]).toEqual(saved);
      core.doubles(pointer, 3000)[2999] = 1;
      expect(
        core.api.gm_time_marks_layout(
          0,
          1001,
          Number.MAX_VALUE,
          500,
          pointer,
          1000,
          0,
          0,
          0,
          0,
          output,
          1001
        )
      ).toBe(-1);
      expect([...core.doubles(output, 4004)]).toEqual(saved);
      expect(
        core.api.gm_time_marks_layout(
          0,
          1,
          NaN,
          NaN,
          1,
          0xffffffff,
          1,
          0xffffffff,
          0xffffffff,
          0xffffffff,
          1,
          0xffffffff
        )
      ).toBe(0);
      core.memory.grow(1);
      expect([...core.doubles(output, 4004)]).toEqual(saved);
    } finally {
      core.api.free(pointer);
    }
  });
});
