// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createCamera } from '../src/camera.ts';
import { defaultQuality } from '../src/quality.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
it.each(['scalar', 'simd'] as const)(
  'reinterprets only explicitly named known direct references without changing raw values or selected models (%s)',
  async (mode) => {
    const core = await createCore(mode),
      engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {},
        'old'
      ),
      camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
    try {
      const source = engine.addSource({ id: 'p', type: 'points' });
      source.add([
        {
          id: 'direct',
          lng: 0,
          lat: 0,
          z: 10,
          placement: { mode: 'absolute', reference: 'old' },
        },
        {
          id: 'unknown',
          lng: 0,
          lat: 0,
          z: 20,
          placement: { mode: 'absolute', reference: 'unknown' },
        },
        {
          id: 'selected',
          lng: 0,
          lat: 0,
          z: 30,
          placement: {
            mode: 'absolute',
            reference: 'old',
            correctionId: 'specific',
          },
        },
        {
          id: 'other',
          lng: 0,
          lat: 0,
          z: 40,
          placement: { mode: 'absolute', reference: 'other' },
        },
      ]);
      engine.advance(50);
      const raw = source.getPointStates([
        'direct',
        'unknown',
        'selected',
        'other',
      ]);
      engine.setHeightScene({
        verticalReference: 'new',
        terrain: null,
        corrections: [],
        reinterpretReferences: ['old'],
      });
      expect(
        engine
          .getPointView(source)
          .getPointHeights(['direct', 'unknown', 'selected', 'other'])
          .map((p) => p?.status)
      ).toEqual([
        'resolved',
        'reference-mismatch',
        'correction-unavailable',
        'reference-mismatch',
      ]);
      expect(
        engine.getPointView(source).getPointHeight('direct')
      ).toMatchObject({
        inputMeters: 10,
        position: { z: 10 },
        placement: { reference: 'old' },
      });
      expect(
        source.getPointStates(['direct', 'unknown', 'selected', 'other'])
      ).toEqual(raw);
      engine.setHeightCorrections([
        {
          id: 'specific',
          revision: '1',
          mode: 'approximate',
          fromReference: 'old',
          toReference: 'new',
        },
      ]);
      engine.select(camera, 1, defaultQuality, () => true);
      engine.prepare(camera);
      expect(engine.getPointView(source).getPointHeight('direct')?.status).toBe(
        'resolved'
      );
      expect(
        engine.getPointView(source).getPointHeight('selected')?.status
      ).toBe('resolved');
      engine.setHeightScene({
        verticalReference: 'third',
        terrain: null,
        corrections: [],
        reinterpretReferences: ['old', 'new'],
      });
      expect(engine.getPointView(source).getPointHeight('direct')?.status).toBe(
        'resolved'
      );
      engine.setHeightScene({
        verticalReference: 'third',
        terrain: null,
        corrections: [],
      });
      expect(engine.getPointView(source).getPointHeight('direct')?.status).toBe(
        'reference-mismatch'
      );
      expect(
        source.getPointStates(['direct', 'unknown', 'selected', 'other'])
      ).toEqual(raw);
    } finally {
      engine.dispose();
      camera.dispose();
    }
  }
);

it('rejects unknown or invalid aliases atomically and never overrides an explicit correction reference', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {},
      'old'
    );
  try {
    const source = engine.addSource({ id: 'p', type: 'points' });
    source.add([
      {
        id: 'direct',
        lng: 0,
        lat: 0,
        z: 10,
        placement: { mode: 'absolute', reference: 'old' },
      },
      {
        id: 'selected',
        lng: 0,
        lat: 0,
        z: 10,
        placement: {
          mode: 'absolute',
          reference: 'old',
          correctionId: 'specific',
        },
      },
    ]);
    engine.setHeightScene({
      verticalReference: 'new',
      terrain: null,
      corrections: [
        {
          id: 'specific',
          revision: '1',
          fromReference: 'different',
          toReference: 'new',
          mode: 'approximate',
        },
      ],
      reinterpretReferences: ['old'],
    });
    expect(engine.getPointView(source).getPointHeight('selected')?.status).toBe(
      'reference-mismatch'
    );
    const state = engine.getTerrainState(),
      height = engine.getPointView(source).getPointHeight('direct');
    for (const aliases of [
      ['unknown'],
      [''],
      [' old'],
      ['old', 'old'],
      Array.from({ length: 65 }, (_, i) => 'ref' + i),
    ]) {
      expect(() =>
        engine.setHeightScene({
          verticalReference: 'third',
          terrain: null,
          corrections: [],
          reinterpretReferences: aliases,
        })
      ).toThrow(/reinterpret|reference/i);
      expect(engine.getTerrainState()).toBe(state);
      expect(engine.getPointView(source).getPointHeight('direct')).toEqual(
        height
      );
    }
  } finally {
    engine.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'bounds native alias admission and seals it before model publication (%s)',
  async (mode) => {
    const core = await createCore(mode),
      context = core.api.gm_height_context_create(1),
      refs = core.allocate(8);
    try {
      core.integers(refs, 2).set([2, 0xffffffff]);
      expect(core.api.gm_height_context_reinterpret(context, refs, 2)).toBe(0);
      core.integers(refs, 2).set([2, 2]);
      expect(core.api.gm_height_context_reinterpret(context, refs, 2)).toBe(0);
      core.integers(refs, 2).set([2, 3]);
      expect(core.api.gm_height_context_reinterpret(context, refs, 65)).toBe(0);
      expect(core.api.gm_height_context_reinterpret(context, refs, 2)).toBe(1);
      expect(core.api.gm_height_context_replace(context, 0, 0)).toBe(1);
      expect(core.api.gm_height_context_reinterpret(context, 0, 0)).toBe(0);
    } finally {
      core.api.gm_height_context_destroy(context);
      core.api.free(refs);
    }
  }
);
