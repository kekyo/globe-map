// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore, type CoordinateCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type { PointHeightCorrection } from '../src/height-context-types.ts';

const correction = (
  id: string,
  revision: string,
  offset: number
): PointHeightCorrection => ({
  id,
  revision,
  fromReference: 'input-datum',
  toReference: 'sphere',
  mode: 'grid',
  grid: {
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 2,
    height: 2,
    sampleLocation: 'nodes',
    halo: 0,
    bounds: { west: -1, north: 1, east: 1, south: -1 },
    values: new Float32Array(4).fill(offset),
    validity: new Uint8Array(4).fill(1),
  },
});

const sample = (
  core: CoordinateCore,
  owner: ReturnType<typeof createPointHeightContext>,
  model: string | null,
  reference: string | undefined
) => {
  const buffer = core.allocate(40);
  try {
    core.doubles(buffer, 3).set([0, 0, 100]);
    expect(
      core.api.gm_height_context_sample_many(
        owner.native(),
        owner.modelId(model),
        owner.referenceId(reference),
        buffer,
        1,
        buffer + 24,
        buffer + 32
      )
    ).toBe(1);
    return {
      height: core.doubles(buffer + 24, 1)[0],
      status: core.integers(buffer + 32, 1)[0],
    };
  } finally {
    core.api.free(buffer);
  }
};

it.each(['scalar', 'simd'] as const)(
  'owns immutable %s corrections and retains only unchanged model dependencies',
  async (variant) => {
    const core = await createCore(variant),
      owner = createPointHeightContext(core, 'sphere');
    const first = correction('first', '1', 40),
      second = correction('second', '1', -20);
    try {
      expect(owner.referenceId(undefined)).toBe(0);
      expect(owner.referenceName(0)).toBeUndefined();
      expect(owner.referenceId('unknown')).toBe(0xffffffff);
      expect(owner.referenceName(0xffffffff)).toBe('unknown');
      expect(owner.referenceName(owner.referenceId('sphere'))).toBe('sphere');
      expect(owner.modelId(null)).toBe(0);
      expect(owner.modelName(0)).toBeNull();
      const key = owner.modelId('first');
      expect(owner.modelName(key)).toBe('first');
      owner.setCorrections([first, second]);
      const revision = core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      const otherRevision = core.api.gm_height_context_model_revision(
        owner.native(),
        owner.modelId('second')
      );
      expect(sample(core, owner, 'first', 'input-datum')).toEqual({
        height: 140,
        status: 1,
      });
      if (first.mode !== 'grid' || 'data' in first.grid)
        throw new Error('Expected array grid fixture.');
      first.grid.values.fill(900);
      first.grid.validity.fill(0);
      expect(sample(core, owner, 'first', 'input-datum')).toEqual({
        height: 140,
        status: 1,
      });
      expect(() => owner.setCorrections([first, second])).toThrow(/revision/i);
      owner.setCorrections([
        correction('second', '1', -20),
        correction('first', '1', 40),
      ]);
      expect(
        core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(revision);
      owner.setCorrections([
        correction('first', '2', 60),
        correction('second', '1', -20),
      ]);
      expect(sample(core, owner, 'first', 'input-datum')).toEqual({
        height: 160,
        status: 1,
      });
      expect(
        core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBeGreaterThan(revision);
      expect(
        core.api.gm_height_context_model_revision(
          owner.native(),
          owner.modelId('second')
        )
      ).toBe(otherRevision);
      owner.setCorrections([]);
      expect(owner.modelId('first')).toBe(key);
      expect(sample(core, owner, 'first', 'input-datum').status).toBe(3);
      owner.setCorrections([correction('first', '1', 40)]);
      expect(
        core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBeGreaterThan(revision);
    } finally {
      owner.dispose();
    }
    owner.dispose();
    expect(() => owner.native()).toThrow(/disposed/i);
    expect(() => owner.referenceId('new')).toThrow(/disposed/i);
    expect(() => owner.modelId('new')).toThrow(/disposed/i);
    expect(() => owner.setCorrections([])).toThrow(/disposed/i);
  }
);

it('rejects invalid sets atomically and distinguishes unknown approximation from an unavailable grid', async () => {
  const core = await createCore('scalar'),
    owner = createPointHeightContext(core, 'sphere');
  const valid = correction('grid', '1', 40);
  if (valid.mode !== 'grid' || 'data' in valid.grid)
    throw new Error('Expected array grid fixture.');
  try {
    owner.setCorrections([valid]);
    const invalidSets: unknown[] = [
      [valid, valid],
      [{ ...valid, id: '' }],
      [{ ...valid, revision: '' }],
      [{ ...valid, toReference: 'other-scene' }],
      [{ ...valid, fromReference: 'unknown' }],
      [{ ...valid, mode: 'unspecified' }],
      [{ ...valid, unexpected: true }],
      [
        {
          ...valid,
          revision: '2',
          grid: { ...valid.grid, verticalReference: 'sphere' },
        },
      ],
      [{ ...valid, revision: '2', grid: { ...valid.grid, width: 3 } }],
      [
        {
          ...valid,
          revision: '2',
          grid: { ...valid.grid, validity: new Uint8Array([1, 1, 2, 1]) },
        },
      ],
      [
        {
          ...valid,
          revision: '2',
          grid: { ...valid.grid, values: new Float32Array([0, NaN, 0, 0]) },
        },
      ],
      [
        {
          ...valid,
          revision: '2',
          grid: { ...valid.grid, bounds: { ...valid.grid.bounds, north: 100 } },
        },
      ],
      null,
    ];
    for (const invalid of invalidSets) {
      expect(() =>
        owner.setCorrections(invalid as readonly PointHeightCorrection[])
      ).toThrow();
      expect(sample(core, owner, 'grid', 'input-datum')).toEqual({
        height: 140,
        status: 1,
      });
    }
    expect(() => owner.referenceId(' datum ')).toThrow();
    expect(() => owner.modelId('')).toThrow();
    expect(() => owner.referenceName(100_000)).toThrow();
    expect(() => owner.modelName(-1)).toThrow();
    expect(sample(core, owner, null, undefined)).toEqual({
      height: 100,
      status: 1,
    });
    expect(sample(core, owner, null, 'unknown').status).toBe(2);
    const noData = correction('missing', '1', 10);
    if (noData.mode !== 'grid' || 'data' in noData.grid)
      throw new Error('Expected array grid fixture.');
    noData.grid.validity.fill(0);
    noData.grid.values.fill(NaN);
    owner.setCorrections([
      noData,
      {
        id: 'approximate',
        revision: '1',
        fromReference: 'unknown',
        toReference: 'sphere',
        mode: 'approximate',
      },
    ]);
    expect(sample(core, owner, 'missing', 'input-datum').status).toBe(3);
    expect(sample(core, owner, 'approximate', 'unknown')).toEqual({
      height: 100,
      status: 1,
    });
    expect(sample(core, owner, 'approximate', 'input-datum').status).toBe(2);
  } finally {
    owner.dispose();
  }
  expect(() => createPointHeightContext(core, 'unknown')).toThrow();
});

it('bounds accepted model and grid memory while retaining the prior models on rejection', async () => {
  const core = await createCore('scalar'),
    owner = createPointHeightContext(core, 'sphere');
  const models: PointHeightCorrection[] = Array.from(
    { length: 64 },
    (_, i) => ({
      id: `model-${i}`,
      revision: '1',
      fromReference: 'input-datum',
      toReference: 'sphere',
      mode: 'approximate',
    })
  );
  try {
    owner.setCorrections(models);
    expect(() =>
      owner.setCorrections([...models, { ...models[0], id: 'extra' }])
    ).toThrow(/64/);
    expect(sample(core, owner, 'model-0', 'input-datum').status).toBe(1);
    const large = correction('large', '1', 0);
    if (large.mode !== 'grid') throw new Error('Expected grid fixture.');
    const grid = {
      ...large.grid,
      width: 1024,
      height: 1024,
      values: new Float32Array(1024 * 1024),
      validity: new Uint8Array(1024 * 1024).fill(1),
    };
    expect(() =>
      owner.setCorrections(
        Array.from({ length: 13 }, (_, i) => ({
          ...large,
          id: `large-${i}`,
          grid,
        }))
      )
    ).toThrow(/64 MiB/);
    expect(sample(core, owner, 'model-0', 'input-datum').status).toBe(1);
  } finally {
    owner.dispose();
  }
});

it('releases rejected candidates and removes native borrows before destroying owned grids', async () => {
  const original = await createCore('scalar');
  let fail = false;
  const events: string[] = [];
  const core: CoordinateCore = {
    ...original,
    api: {
      ...original.api,
      gm_height_context_replace: (owner, records, count) => {
        if (fail) {
          events.push('rejected');
          return 0;
        }
        const result = original.api.gm_height_context_replace(
          owner,
          records,
          count
        );
        events.push('replaced');
        return result;
      },
      gm_height_context_destroy: (owner) => {
        events.push('context-destroyed');
        original.api.gm_height_context_destroy(owner);
      },
      gm_terrain_destroy: (owner) => {
        events.push('grid-destroyed');
        original.api.gm_terrain_destroy(owner);
      },
    },
  };
  const owner = createPointHeightContext(core, 'sphere');
  try {
    owner.setCorrections([correction('grid', '1', 40)]);
    events.length = 0;
    fail = true;
    expect(() => owner.setCorrections([correction('grid', '2', 60)])).toThrow(
      /replacement/i
    );
    expect(events).toEqual(['rejected', 'grid-destroyed']);
    expect(sample(core, owner, 'grid', 'input-datum')).toEqual({
      height: 140,
      status: 1,
    });
    fail = false;
    events.length = 0;
    owner.setCorrections([correction('grid', '2', 60)]);
    expect(events).toEqual(['replaced', 'grid-destroyed']);
    expect(sample(core, owner, 'grid', 'input-datum')).toEqual({
      height: 160,
      status: 1,
    });
    events.length = 0;
    owner.dispose();
    expect(events).toEqual(['context-destroyed', 'grid-destroyed']);
  } finally {
    owner.dispose();
  }
});

it('copies all heap-backed correction inputs before an allocation detaches their views', async () => {
  const original = await createCore('scalar');
  const buffer = original.allocate(40);
  let grow = false;
  const core: CoordinateCore = {
    ...original,
    api: {
      ...original.api,
      gm_terrain_create: () => {
        if (grow) {
          grow = false;
          original.memory.grow(1);
        }
        return original.api.gm_terrain_create();
      },
    },
  };
  const owner = createPointHeightContext(core, 'sphere');
  try {
    const first = correction('first', '1', 40),
      second = correction('second', '1', 60);
    if (first.mode !== 'grid' || second.mode !== 'grid')
      throw new Error('Expected grid fixture.');
    original.floats(buffer, 8).set([40, 40, 40, 40, 60, 60, 60, 60]);
    new Uint8Array(original.memory.buffer, buffer + 32, 8).fill(1);
    const inputs = [first, second].map((model, i) => ({
      ...model,
      grid: {
        ...model.grid,
        values: original.floats(buffer + i * 16, 4),
        validity: new Uint8Array(
          original.memory.buffer,
          buffer + 32 + i * 4,
          4
        ),
      },
    }));
    grow = true;
    owner.setCorrections(inputs);
    expect(sample(core, owner, 'first', 'input-datum')).toEqual({
      height: 140,
      status: 1,
    });
    expect(sample(core, owner, 'second', 'input-datum')).toEqual({
      height: 160,
      status: 1,
    });
  } finally {
    owner.dispose();
    original.api.free(buffer);
  }
});
