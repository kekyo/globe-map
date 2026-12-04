// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { readVectorFixture } from './vector-fixture.ts';
import { indexMvtBuildings } from '../src/mvt-buildings.ts';
import type { MvtTileData } from '../src/mvt-decoding.ts';

it('prepares only intersecting building blocks and shares a crossing footprint between children', () => {
  const prepared: string[] = [];
  const data: MvtTileData = {
    part: {
      group: 'building',
      data: {
        space: { projection: 'web-mercator', z: 0, x: 0, y: 0, extent: 64 },
        features: ['station', 'park'].map((id) => ({
          id,
          properties: { height: 10 },
        })),
        paths: [
          { feature: 0, kind: 'outer', start: 0, count: 4 },
          { feature: 0, kind: 'hole', start: 4, count: 4 },
          { feature: 1, kind: 'outer', start: 8, count: 4 },
        ],
        coordinates: Float64Array.from(
          [
            [5, 5],
            [19, 5],
            [10, 14],
            [5, 5],
            [8, 7],
            [10, 9],
            [12, 7],
            [8, 7],
            [51, 51],
            [59, 51],
            [55, 57],
            [51, 51],
          ].flatMap(([x, y]) => [x, y, NaN])
        ),
      },
    },
    featureCount: 2,
    points: [],
    tilePoints: new Float64Array(0),
    originalIds: new Map(),
  };
  const lookup = indexMvtBuildings(data, 0, (part) => {
    prepared.push(part.data.features[0].id.toString());
    return part;
  });
  expect(lookup({ z: 2, x: 2, y: 0 })).toEqual([]);
  expect(prepared).toEqual([]);
  const [station] = lookup({ z: 2, x: 0, y: 0 });
  expect(lookup({ z: 2, x: 1, y: 0 })[0].part).toBe(station.part);
  expect(station.part.data.paths.map((p) => p.kind)).toEqual(['outer', 'hole']);
  expect(prepared).toEqual(['building/station/0']);
  expect(lookup({ z: 2, x: 3, y: 3 })[0].part.data.features).toHaveLength(1);
  expect(prepared).toEqual(['building/station/0', 'building/park/8']);
});

it('keeps the Tokyo courtyard open and clips crossing roofs without adding a wall along a tile edge', async () => {
  const tile = { z: 14, x: 14552, y: 6451 },
    n = 2 ** tile.z;
  const [data] = await readVectorFixture('14-14552-6451-extruded');
  const core = await createCore('scalar'),
    store = createVectorStore(core),
    result = core.allocate(16 * 8);
  let cutWalls = 0,
    crossingWalls = 0;
  const covers = (xs: number[], ys: number[], x: number, y: number) => {
    let inside = false;
    for (let i = 0, j = xs.length - 1; i < xs.length; j = i++)
      if (
        ys[i] > y !== ys[j] > y &&
        x < xs[i] + ((xs[j] - xs[i]) * (y - ys[i])) / (ys[j] - ys[i])
      )
        inside = !inside;
    return inside;
  };
  const hit = [false, false];
  try {
    store.commit(store.prepare(data));
    for (let face = 0; ; face++) {
      const count = core.api.gm_vector_extrusion_face(
        store.pointer(),
        face,
        1,
        result
      );
      if (count < 0) break;
      if (!count) continue;
      const row = core.doubles(result, 2 + 2 * count),
        xs: number[] = [],
        ys: number[] = [];
      for (let i = 0; i < count; i++) {
        xs.push((((row[2 + 2 * i] + 180) * n) / 360 - tile.x) * 4096);
        ys.push((((180 - row[3 + 2 * i]) * n) / 360 - tile.y) * 4096);
      }
      if (row[1] === 1) {
        for (const axis of [xs, ys])
          for (const edge of [0, 4096]) {
            const touches = axis.filter(
              (v) => Math.abs(v - edge) < 1e-5
            ).length;
            if (
              touches === 2 &&
              Math.hypot(xs[1] - xs[0], ys[1] - ys[0]) > 1e-5
            )
              cutWalls++;
            if (touches === 1) crossingWalls++;
          }
      } else {
        hit[0] ||= covers(xs, ys, 355, 1988);
        hit[1] ||= covers(xs, ys, 355, 1999);
      }
    }
    expect(hit).toEqual([false, true]);
    expect(crossingWalls).toBeGreaterThan(0);
    expect(cutWalls).toBe(0);
  } finally {
    core.api.free(result);
    store.dispose();
  }
});

it('leaves subpixel footprints in the basemap without allocating their spatial geometry', async () => {
  const [input] = await readVectorFixture('14-14552-6451-extruded');
  const space = input.space!;
  let prepared = 0;
  const blocks = indexMvtBuildings(
    {
      part: { group: 'building', data: input },
      featureCount: input.features.length,
      points: [],
      tilePoints: new Float64Array(),
      originalIds: new Map(),
    },
    5,
    (part) => {
      prepared++;
      return part;
    }
  )(space);
  expect(blocks.length).toBeGreaterThan(0);
  expect(prepared).toBe(0);
  expect(blocks[0].part.data.features.length).toBeGreaterThan(0);
  expect(prepared).toBe(1);
});

it('bases individual missing roofs on covered area, excluding courtyards and tile buffers', () => {
  type Ring = [number, number][];
  const box = (x: number, y: number, w: number, h: number): Ring => [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
    [x, y],
  ];
  const a = box(12, 12, 4, 5),
    b = box(25, 20, 4, 5);
  const roofs = (
    parts: { ring: Ring; hole?: boolean; feature?: number }[],
    mode: 'density' | 'fixed' = 'density',
    fallback = 5
  ) => {
    const coordinates: number[] = [];
    const paths = parts.map(({ ring, hole, feature }) => {
      const start = coordinates.length / 3;
      for (const [x, y] of ring) coordinates.push(x, y, 0);
      return {
        start,
        count: ring.length,
        kind: hole ? ('hole' as const) : ('outer' as const),
        feature: feature ?? 0,
      };
    });
    const space = {
      z: 14,
      x: 12,
      y: 7,
      extent: 100,
      projection: 'web-mercator' as const,
    };
    const data = {
      paths,
      space,
      coordinates: new Float64Array(coordinates),
      features: [
        { id: 'group', properties: {} },
        { id: 'known', properties: { render_height: 40, min_height: 12 } },
        { id: 'hidden', properties: { hide_3d: true } },
        { id: 'zero', properties: { height: 0 } },
        { id: 'keyed', properties: { osm_id: 0 } },
      ],
    };
    const tile = {
      part: { group: 'buildings', data },
      featureCount: data.features.length,
      points: [],
      tilePoints: new Float64Array(),
      originalIds: new Map(),
    };
    const indexed = indexMvtBuildings(tile, fallback, undefined, mode)(space);
    const heights = new Map(
      indexed.flatMap((block) =>
        block.part.data.features.map((f) => [f.id, f.properties] as const)
      )
    );
    return parts.map(({ feature }, i) =>
      heights.get(
        'buildings/' + data.features[feature ?? 0].id + '/' + paths[i].start
      )
    );
  };
  const sparse = roofs([{ ring: a }, { ring: b }]);
  const dense = roofs([
    { ring: a },
    { ring: b },
    { ring: box(40, -50, 90, 180) },
  ]);
  const halfway = roofs([
    { ring: a },
    { ring: b },
    { ring: box(50, 5, 30, 82) },
  ]);
  const hollow = roofs([
    { ring: a },
    { ring: b },
    { ring: box(40, -50, 90, 180) },
    { ring: box(42, 1, 56, 98), hole: true },
  ]);
  expect(sparse[0]!.top).not.toBe(sparse[1]!.top);
  for (let i = 0; i < 2; i++) {
    expect(sparse[i]!.top).toBeGreaterThanOrEqual(2.5);
    expect(sparse[i]!.top).toBeLessThanOrEqual(7.5);
    expect(dense[i]!.top).toBeCloseTo(2 * Number(sparse[i]!.top));
    expect(halfway[i]!.top).toBeCloseTo(1.5 * Number(sparse[i]!.top));
    expect(hollow[i]!.top).toBe(sparse[i]!.top);
  }
  const rotated = [a[2], a[1], a[0], a[3], a[2]];
  expect(roofs([{ ring: b }, { ring: rotated }])[1]!.top).toBe(sparse[0]!.top);
  expect(dense[2]!.top).toBe(5);
  expect(roofs([{ ring: a, feature: 4 }])[0]).toEqual(
    roofs([{ ring: b, feature: 4 }])[0]
  );
  expect(
    roofs([
      { ring: a, feature: 1 },
      { ring: b, feature: 2 },
      { ring: a, feature: 3 },
    ])
  ).toEqual([
    expect.objectContaining({ top: 40, base: 12 }),
    undefined,
    undefined,
  ]);
  expect(roofs([{ ring: a }], 'density', 0)).toEqual([undefined]);
  expect(roofs([{ ring: a }, { ring: b }], 'fixed').map((v) => v!.top)).toEqual(
    [5, 5]
  );
});

it('omits the wall and roof rim along a source tile cut while retaining both crossing walls', async () => {
  const space = {
    projection: 'web-mercator' as const,
    z: 12,
    x: 20,
    y: 50,
    extent: 128,
  };
  const tile: MvtTileData = {
    part: {
      group: 'building',
      data: {
        space,
        features: [{ id: 0, properties: { height: 20 } }],
        paths: [{ kind: 'outer', feature: 0, start: 0, count: 5 }],
        coordinates: new Float64Array([
          0, 20, 0, 80, 20, 0, 80, 90, 0, 0, 90, 0, 0, 20, 0,
        ]),
      },
    },
    tilePoints: new Float64Array(),
    points: [],
    originalIds: new Map(),
    featureCount: 1,
  };
  const block = indexMvtBuildings(tile, 5)(space)[0];
  const core = await createCore('scalar'),
    store = createVectorStore(core),
    out = core.allocate(128);
  try {
    store.commit(store.prepare(block.part.data));
    const west = (space.x * 360) / 2 ** space.z - 180;
    let real = 0,
      cut = 0;
    for (let i = 0; ; i++) {
      const n = core.api.gm_vector_extrusion_face(store.pointer(), i, 1, out);
      if (n < 0) break;
      const row = core.doubles(out, 2 + 2 * n);
      if (n === 2 && row[1] === 1) {
        if (row[2] === west && row[4] === west) cut++;
        else real++;
      }
    }
    expect({ cut, real }).toEqual({ cut: 0, real: 3 });
  } finally {
    core.api.free(out);
    store.dispose();
  }
});
