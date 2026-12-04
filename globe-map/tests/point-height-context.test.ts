// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createTerrain } from '../src/terrain.ts';

it.each(['scalar', 'simd'] as const)(
  'evaluates %s datum corrections at the interpolated position and preserves the input values',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const terrain = createTerrain(core, 'scene-reference');
    const bounds = { west: -1, east: 1, north: 1, south: -1 };
    terrain.set({
      sourceId: 'correction',
      id: 'offsets',
      revision: '1',
      verticalReference: 'scene-reference',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 3,
      height: 3,
      halo: 0,
      sampleLocation: 'nodes',
      bounds,
      values: new Float32Array([0, 40, 0, 0, 40, 0, 0, 40, 0]),
      validity: new Uint8Array(9).fill(1),
    });
    const owner = api.gm_height_context_create(1),
      buffer = core.allocate(144);
    const sample = (model: number, reference: number, input: number[]) => {
      core.doubles(buffer + 32, input.length).set(input);
      api.gm_height_context_sample_many(
        owner,
        model,
        reference,
        buffer + 32,
        3,
        buffer + 104,
        buffer + 128
      );
      return {
        heights: [...core.doubles(buffer + 104, 3)],
        statuses: [...core.integers(buffer + 128, 3)],
      };
    };
    try {
      core.integers(buffer, 4).set([7, 2, 2, terrain.native()]);
      expect(api.gm_height_context_replace(owner, buffer, 1)).toBe(1);
      const input = [-1, 0, 1, 0, 0, 0, 100, 100, 100];
      expect(sample(7, 2, input)).toEqual({
        heights: [100, 140, 100],
        statuses: [1, 1, 1],
      });
      expect([...core.doubles(buffer + 32, 9)]).toEqual(input);
      expect(sample(0, 1, input)).toEqual({
        heights: [100, 100, 100],
        statuses: [1, 1, 1],
      });
      expect(sample(0, 2, input).statuses).toEqual([2, 2, 2]);
      expect(sample(7, 3, input).statuses).toEqual([2, 2, 2]);
      expect(sample(99, 2, input).statuses).toEqual([3, 3, 3]);
      expect(sample(7, 2, [2, 2, 2, 0, 0, 0, 100, 100, 100]).statuses).toEqual([
        3, 3, 3,
      ]);
      const originalRevision = api.gm_height_context_model_revision(owner, 7);
      expect(originalRevision).toBeGreaterThan(0);
      core
        .integers(buffer, 8)
        .set([8, 0xffffffff, 1, 0, 7, 2, 2, terrain.native()]);
      expect(api.gm_height_context_replace(owner, buffer, 2)).toBe(1);
      expect(api.gm_height_context_model_revision(owner, 7)).toBe(
        originalRevision
      );
      const approximationRevision = api.gm_height_context_model_revision(
        owner,
        8
      );
      // Invalid replacement is atomic, including a duplicate model identity.
      core.integers(buffer, 8).set([7, 2, 1, 0, 7, 2, 2, terrain.native()]);
      expect(api.gm_height_context_replace(owner, buffer, 2)).toBe(0);
      expect(api.gm_height_context_model_revision(owner, 7)).toBe(
        originalRevision
      );
      expect(sample(7, 2, input).heights).toEqual([100, 140, 100]);
      core.integers(buffer, 4).set([7, 0xffffffff, 2, terrain.native()]);
      expect(api.gm_height_context_replace(owner, buffer, 1)).toBe(0);
      expect(sample(7, 2, input).heights).toEqual([100, 140, 100]);
      core.integers(buffer, 4).set([8, 0xffffffff, 1, 0]);
      expect(api.gm_height_context_replace(owner, buffer, 1)).toBe(1);
      expect(api.gm_height_context_model_revision(owner, 8)).toBe(
        approximationRevision
      );
      expect(api.gm_height_context_model_revision(owner, 7)).toBe(0);
      expect(sample(8, 0xffffffff, input)).toEqual({
        heights: [100, 100, 100],
        statuses: [1, 1, 1],
      });
      expect(sample(0, 0xffffffff, input).statuses).toEqual([2, 2, 2]);
      expect(api.gm_height_context_replace(owner, 0, 0)).toBe(1);
      expect(sample(7, 2, input).statuses).toEqual([3, 3, 3]);
      core.integers(buffer, 4).set([7, 2, 2, terrain.native()]);
      expect(api.gm_height_context_replace(owner, buffer, 1)).toBe(1);
      expect(api.gm_height_context_model_revision(owner, 7)).toBeGreaterThan(
        originalRevision
      );
    } finally {
      api.gm_height_context_destroy(owner);
      core.api.free(buffer);
      terrain.dispose();
    }
  }
);

it('accepts empty height batches and rejects invalid or overlapping buffers without changing output', async () => {
  const core = await createCore('scalar'),
    api = core.api;
  const owner = api.gm_height_context_create(1),
    buffer = core.allocate(64);
  try {
    expect(api.gm_height_context_sample_many(owner, 0, 0, 0, 0, 0, 0)).toBe(1);
    core.doubles(buffer, 6).set([0, 0, 100, 123, 456, 789]);
    expect(
      api.gm_height_context_sample_many(
        owner,
        0,
        0,
        0,
        1,
        buffer + 24,
        buffer + 48
      )
    ).toBe(0);
    expect(
      api.gm_height_context_sample_many(
        owner,
        0,
        0,
        buffer,
        1,
        buffer + 16,
        buffer + 48
      )
    ).toBe(0);
    expect([...core.doubles(buffer, 6)]).toEqual([0, 0, 100, 123, 456, 789]);
  } finally {
    api.gm_height_context_destroy(owner);
    core.api.free(buffer);
  }
});
