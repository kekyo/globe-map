// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createMvtAnchorProjection } from '../src/mvt-label-projection.ts';
import { createTerrain } from '../src/terrain.ts';
import {
  layoutMvtCaptions,
  orderedMvtCaptions,
} from '../src/mvt-cartography.ts';
import { mvtTheme } from '../src/mvt-theme.ts';

it('keeps tile priorities and projection inputs when neighbours enter, leave or change order', async () => {
  const core = await createCore('scalar');
  const pose = { lng: 0, lat: 0, z: 4000, bearing: 0, pitch: 0 };
  const camera = createCamera(core, pose, 800, 600, 45);
  const projection = createMvtAnchorProjection(core);
  const style = mvtTheme('light').style('place', {});
  const ctx = {
    measureText: () => ({ width: 24 }),
  } as unknown as CanvasRenderingContext2D;
  const read = vi.fn();
  const label = (text: string, priority: number, x: number) => {
    const at = camera.unproject({ x, y: 300 })!;
    return {
      source: { sourceLayer: 'place', id: text },
      text,
      style,
      marker: false,
      length: Infinity,
      along:
        text === 'B' ? camera.unproject({ x: x + 10, y: 300 })! : undefined,
      get at() {
        read(text);
        return at;
      },
      get priority() {
        read(text);
        return priority;
      },
    };
  };
  const a = { captions: [label('A', 2, 300), label('First', 1, 500)] };
  const b = { captions: [label('B', 2, 300), label('Last', 3, 500)] };
  const draw = (tiles: (typeof a)[]) => {
    const rows = projection.project(camera, orderedMvtCaptions(tiles).groups);
    return layoutMvtCaptions(
      ctx,
      tiles,
      camera.projectLine,
      800,
      600,
      { placement: 'fixed', rotation: 'auto' },
      null,
      undefined,
      rows
    ).map((p) => p.text);
  };
  try {
    expect(draw([a])).toEqual(['First', 'A']);
    expect(draw([a, b])).toEqual(['First', 'A']);
    read.mockClear();
    core.memory.grow(1);
    camera.update({ ...pose, bearing: 25 }, 800, 600);
    expect(draw([b, a])).toEqual(['First', 'B']);
    expect(draw([b])).toEqual(['B', 'Last']);
    expect(draw([a])).toEqual(['First', 'A']);
    expect(draw([a, b])).toEqual(['First', 'A']);
    expect(read).not.toHaveBeenCalled();
  } finally {
    projection.dispose();
    camera.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'places fixed road names in one %s projection batch even when the tangent leaves the viewport',
  async (variant) => {
    const core = await createCore(variant);
    const pose = { lng: 179.99, lat: 50, z: 4000, bearing: 0, pitch: 0 };
    const camera = createCamera(core, pose, 800, 600, 45);
    const projection = createMvtAnchorProjection(core);
    const style = mvtTheme('light').style('street_labels', {});
    const ctx = {
      measureText: () => ({ width: 24 }),
    } as unknown as CanvasRenderingContext2D;
    const captions = [
      { at: { lng: 0, lat: -50 } },
      {
        at: camera.unproject({ x: 770, y: 300 })!,
        along: camera.unproject({ x: 799, y: 290 })!,
      },
      {
        at: camera.unproject({ x: 400, y: 300 })!,
        along: { lng: 0, lat: -50 },
      },
      { at: camera.unproject({ x: 200, y: 200 })! },
    ].map((location, id) => ({
      ...location,
      text: String(id),
      source: { sourceLayer: 'street_labels', id },
      style,
      marker: false,
      priority: 1,
      length: 10,
    }));
    const tiles = [{ captions }];
    const groups = [captions];
    const layout = { placement: 'fixed', rotation: 'auto' } as const;
    try {
      for (const bearing of [0, 10, 0]) {
        camera.update({ ...pose, lng: pose.lng - 0.0006, bearing }, 800, 600);
        core.memory.grow(1);
        const expected = layoutMvtCaptions(
          ctx,
          tiles,
          camera.projectLine,
          800,
          600,
          layout,
          null
        );
        const single = vi.fn(camera.projectLine);
        const actual = layoutMvtCaptions(
          ctx,
          tiles,
          single,
          800,
          600,
          layout,
          null,
          undefined,
          projection.project(camera, groups)
        );
        expect(actual).toEqual(expected);
        expect(actual.map((label) => label.text)).toEqual(['1', '3']);
        expect(single).not.toHaveBeenCalled();
      }
    } finally {
      projection.dispose();
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'visits only on-screen anchors, in tile order and exactly at the %s ground camera coordinates',
  async (variant) => {
    const core = await createCore(variant);
    const pose = { lng: 179.99, lat: 50, z: 4000, bearing: 0, pitch: 67 };
    const camera = createCamera(core, pose, 800, 600, 45);
    const projection = createMvtAnchorProjection(core);
    const edges = [
      [0, 0],
      [1e-5, 300],
      [799.999, 300],
      [400, 0.001],
      [400, 599.999],
    ];
    const tiles = [
      {
        captions: [
          { at: { lng: 179.99, lat: 50.02 } },
          { at: { lng: -179.99, lat: 50.08 } },
        ],
      },
      { captions: [{ at: { lng: 0, lat: -50 } }] },
      {
        captions: edges.flatMap(([x, y]) => {
          const at = camera.unproject({ x, y });
          return at ? [{ at }] : [];
        }),
      },
    ];
    const all = tiles.flatMap((tile) => tile.captions);
    try {
      for (const [bearing, captions] of [
        [0, all],
        [135, all],
        [80, all.slice(2)],
        [50, all],
      ] as const) {
        camera.update({ ...pose, bearing }, 800, 600);
        core.memory.grow(1);
        const pixels = projection.project(camera, [captions]).points;
        const expected = captions.flatMap(({ at }, index) => {
          const p = camera.projectLine(at);
          return p && p.x >= 0 && p.x < 800 && p.y >= 0 && p.y < 600
            ? [index, p.x, p.y, p.inverseDepth]
            : [];
        });
        expect([...pixels]).toEqual(expected);
      }
    } finally {
      projection.dispose();
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'avoids ground raycasts for off-screen %s terrain labels while matching individual terrain picks',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    const terrain = createTerrain(core, 'sphere');
    terrain.set({
      sourceId: 'ground',
      id: 'slope',
      revision: '1',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      halo: 0,
      width: 2,
      height: 2,
      bounds: { west: 0, north: 0, east: 180 / 1024, south: -180 / 1024 },
      values: Float32Array.of(-250, 1800, 600, 1200),
      validity: Uint8Array.of(1, 1, 1, 1),
    });
    const surface = api.gm_surface_create(),
      mesh = api.gm_mesh_create(
        1,
        10,
        1024,
        512,
        14,
        0,
        0,
        0,
        terrain.native()
      );
    const list = core.allocate(4);
    const pose = { lng: 0.09, lat: -0.09, z: 4300, bearing: 0, pitch: 48 };
    const camera = createCamera(core, pose, 800, 600, 45),
      projection = createMvtAnchorProjection(core);
    try {
      core.integers(list, 1)[0] = mesh;
      expect(api.gm_surface_replace(surface, list, 1)).toBe(1);
      expect(
        api.gm_camera_bind_surface(
          camera.pointer,
          surface,
          terrain.native(),
          100
        )
      ).toBe(1);
      const captions = Array.from({ length: 25 }, (_, i) => ({
        at: {
          lng: pose.lng + ((i % 5) - 2) * 0.03,
          lat: pose.lat + (Math.floor(i / 5) - 2) * 0.03,
        },
      }));
      for (const bearing of [0, 150, 310]) {
        camera.update({ ...pose, bearing }, 800, 600);
        const expected = captions.flatMap(({ at }, index) => {
          const p = camera.projectLine(at);
          return p && p.x >= 0 && p.x < 800 && p.y >= 0 && p.y < 600
            ? [index, p.x, p.y, p.inverseDepth]
            : [];
        });
        expect(expected.length).toBeGreaterThan(0);
        core.setSurfaceObservation(true);
        const before = core.getSurfaceStatistics().radialRayBuilds;
        expect([...projection.project(camera, [captions]).points]).toEqual(
          expected
        );
        expect(
          core.getSurfaceStatistics().radialRayBuilds - before
        ).toBeLessThan(captions.length);
        const searches = core.getSurfaceStatistics().searches;
        expect([...projection.project(camera, [captions]).points]).toEqual(
          expected
        );
        expect(core.getSurfaceStatistics().searches).toBe(searches);
      }
      // An eye translation must still test the sightline, even for fixed labels.
      camera.update({ ...pose, lng: pose.lng + 0.005, bearing: 310 }, 800, 600);
      const beforePan = core.getSurfaceStatistics();
      const moved = [...projection.project(camera, [captions]).points];
      const afterPan = core.getSurfaceStatistics();
      expect(afterPan.searches).toBeGreaterThan(beforePan.searches);
      expect(afterPan.radialRayBuilds).toBe(beforePan.radialRayBuilds);
      expect(moved).toEqual(
        captions.flatMap(({ at }, index) => {
          const p = camera.projectLine(at);
          return p && p.x >= 0 && p.x < 800 && p.y >= 0 && p.y < 600
            ? [index, p.x, p.y, p.inverseDepth]
            : [];
        })
      );
      api.gm_surface_clear(surface);
      expect([...projection.project(camera, [captions]).points]).toEqual([]);
      expect(api.gm_surface_replace(surface, list, 1)).toBe(1);
      expect([...projection.project(camera, [captions]).points]).toEqual(moved);
    } finally {
      core.setSurfaceObservation(false);
      projection.dispose();
      camera.dispose();
      api.free(list);
      api.gm_mesh_destroy(mesh);
      api.gm_surface_destroy(surface);
      terrain.dispose();
    }
  }
);
