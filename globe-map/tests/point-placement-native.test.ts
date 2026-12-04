// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';
import { createPointHeightContext } from '../src/height-context.ts';

it.each(['scalar', 'simd'] as const)(
  'anchors %s points to the rendered triangles without rewriting original heights',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'sphere');
    const store = createPointStore(core, context),
      api = core.api;
    const surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(1, 10, 1024, 512, 10, 0, 0, 5000, 0);
    const input = core.allocate(4),
      lng = 0.05,
      lat = -0.05;
    try {
      core.integers(input, 1)[0] = mesh;
      expect(api.gm_surface_replace(surface, input, 1)).toBe(1);
      const height = core.doubles(
        api.gm_surface_sample(surface, lng, lat),
        7
      )[4];
      expect(height).toBeLessThan(4999.9);
      store.add([
        {
          id: 'ground',
          lng,
          lat,
          z: 999,
          placement: { mode: 'clamp-to-terrain', heightPresent: false },
        },
        {
          id: 'above',
          lng,
          lat,
          z: 100,
          placement: { mode: 'relative-to-terrain' },
        },
        {
          id: 'below',
          lng,
          lat,
          z: -100,
          placement: { mode: 'relative-to-terrain' },
        },
        { id: 'absolute', lng, lat, z: 4000 },
        {
          id: 'missing',
          lng,
          lat,
          z: 0,
          placement: { mode: 'absolute', heightPresent: false },
        },
      ]);
      const original = store.getStates([
        'ground',
        'above',
        'below',
        'absolute',
        'missing',
      ]);
      store.resolveHeights(surface, 0);
      const states = store.getHeights([
        'ground',
        'above',
        'below',
        'absolute',
        'missing',
      ]);
      expect(states[0]!.position!.z).toBeCloseTo(height, 6);
      expect(states[0]!.inputMeters).toBeNull();
      expect(states[1]!.position!.z).toBeCloseTo(height + 100, 6);
      expect(states[2]!.position!.z).toBeCloseTo(height - 100, 6);
      expect(states[3]!.position!.z).toBe(4000);
      expect(states[4]!.status).toBe('missing');
      expect(states[4]!.position).toBeNull();
      expect(
        store.getStates(['ground', 'above', 'below', 'absolute', 'missing'])
      ).toEqual(original);
      api.gm_surface_clear(surface);
      store.resolveHeights(surface, 0);
      expect(store.getHeights(['ground'])[0]!.status).toBe(
        'surface-unavailable'
      );
      expect(store.getHeights(['absolute'])[0]!.position!.z).toBe(4000);
    } finally {
      store.dispose();
      context.dispose();
      api.gm_surface_destroy(surface);
      api.gm_mesh_destroy(mesh);
      api.free(input);
    }
  }
);
