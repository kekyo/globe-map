// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createTerrain } from '../src/terrain.ts';

it('uses the deliberate reference sphere without DEM, while an active DEM without rendered triangles stays unresolved', async () => {
  const core = await createCore('scalar'),
    terrain = createTerrain(core, 'sphere'),
    points = createPointStore(core);
  try {
    points.add([
      {
        id: 'ground',
        lng: 0,
        lat: 0,
        z: 999,
        placement: { mode: 'clamp-to-terrain', heightPresent: false },
      },
      {
        id: 'above',
        lng: 0,
        lat: 0,
        z: 5000,
        placement: { mode: 'relative-to-terrain' },
      },
      {
        id: 'below',
        lng: 0,
        lat: 0,
        z: -100,
        placement: { mode: 'relative-to-terrain' },
      },
    ]);
    points.resolveHeights(0, terrain.native());
    expect(
      points
        .getHeights(['ground', 'above', 'below'])
        .map((point) => point?.position?.z)
    ).toEqual([0, 5000, -100]);
    expect(points.getHeights(['ground'])[0]?.surfaceStatus).toBe('base');
    terrain.set({
      sourceId: 'mountain',
      id: 'a',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      halo: 0,
      sampleLocation: 'nodes',
      bounds: { west: -1, north: 1, east: 1, south: -1 },
      values: new Float32Array(4).fill(1000),
      validity: new Uint8Array(4).fill(1),
    });
    points.resolveHeights(0, terrain.native());
    expect(points.getHeights(['ground'])[0]?.status).toBe(
      'surface-unavailable'
    );
    terrain.set(null);
    points.resolveHeights(0, terrain.native());
    expect(points.getHeights(['ground'])[0]?.position?.z).toBe(0);
  } finally {
    points.dispose();
    terrain.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'applies %s height corrections at interpolated positions and updates only dependent anchors',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'scene'),
      points = createPointStore(core, context);
    const grid = {
      unit: 'meters' as const,
      tilingScheme: 'equirectangular' as const,
      width: 3,
      height: 3,
      halo: 0 as const,
      sampleLocation: 'nodes' as const,
      bounds: { west: -1, north: 1, east: 1, south: -1 },
      values: new Float32Array([0, 40, 0, 0, 40, 0, 0, 40, 0]),
      validity: new Uint8Array(9).fill(1),
    };
    const model = {
      id: 'datum',
      revision: '1',
      mode: 'grid' as const,
      fromReference: 'source',
      toReference: 'scene',
      grid,
    };
    try {
      context.setCorrections([model]);
      points.add([
        {
          id: 'moving',
          lng: -1,
          lat: 0,
          z: 100,
          placement: {
            mode: 'absolute',
            reference: 'source',
            correctionId: 'datum',
          },
        },
        { id: 'direct', lng: 0, lat: 0, z: 5000 },
      ]);
      points.advance(0);
      points.resolveHeights(0, 0);
      points.updateMany(
        [
          {
            id: 'moving',
            lng: {
              value: 1,
              interpolation: {
                mode: 'feedback',
                durationMs: 1000,
                easing: { type: 'linear' },
              },
            },
          },
        ],
        0
      );
      points.advance(500);
      points.resolveHeights(0, 0);
      expect(points.getState('moving')?.current).toEqual({
        lng: 0,
        lat: 0,
        z: 100,
      });
      expect(points.getHeights(['moving'])[0]?.position?.z).toBe(140);
      const original = points.getState('moving');
      expect(points.resolveHeights(0, 0)).toBe(0);
      context.setCorrections([
        model,
        {
          id: 'unused',
          revision: '1',
          mode: 'approximate',
          fromReference: 'unknown',
          toReference: 'scene',
        },
      ]);
      expect(points.resolveHeights(0, 0)).toBe(0);
      context.setCorrections([
        {
          ...model,
          revision: '2',
          grid: { ...grid, values: new Float32Array(9).fill(80) },
        },
      ]);
      expect(points.resolveHeights(0, 0)).toBe(1);
      expect(
        points
          .getHeights(['moving', 'direct'])
          .map((point) => point?.position?.z)
      ).toEqual([180, 5000]);
      expect(points.getState('moving')).toEqual(original);
    } finally {
      points.dispose();
      context.dispose();
    }
  }
);
