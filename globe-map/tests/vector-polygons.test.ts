// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { buildExtrusionMesh, extrusionLevels } from '../src/extrusion-mesh.ts';
import { createTerrain } from '../src/terrain.ts';
import { RADIUS } from '../src/camera.ts';
import type { VectorPath } from '../src/vector-types.ts';

const polygon = (...rings: number[][][]) => {
  const coordinates: number[] = [],
    paths: VectorPath[] = [];
  for (const [i, ring] of rings.entries()) {
    paths.push({
      feature: 0,
      kind: i ? 'hole' : 'outer',
      start: coordinates.length / 3,
      count: ring.length,
    });
    for (const [x, y] of ring) coordinates.push(x, y, NaN);
  }
  return {
    features: [{ id: 'area', properties: {} }],
    paths,
    coordinates: new Float64Array(coordinates),
  };
};
const exterior = [
  [178, 0],
  [-178, 0],
  [-178, 4],
  [178, 4],
  [178, 0],
];
const hole = [
  [179, 1],
  [-179, 1],
  [-179, 3],
  [179, 3],
  [179, 1],
];

it('shares projected latitudes across roof and wall triangles while preserving both heights', async () => {
  const core = await createCore('scalar');
  const store = createVectorStore(core);
  const terrain = createTerrain(core, 'sphere');
  try {
    store.commit(
      store.prepare({
        ...polygon([
          [8, 12],
          [40, 12],
          [40, 36],
          [8, 36],
          [8, 12],
        ]),
        space: { projection: 'web-mercator', z: 6, x: 37, y: 25, extent: 64 },
        features: [{ id: 'house', properties: { base: 4, top: 23 } }],
      })
    );
    const { levels } = extrusionLevels(store, {
      heightProperty: 'top',
      baseProperty: 'base',
    });
    const projection = vi.spyOn(Math, 'sinh');
    try {
      const mesh = buildExtrusionMesh(
        core,
        store,
        levels,
        terrain,
        { mode: 'terrain' },
        undefined,
        true
      );
      try {
        const heights = new Set<number>();
        const vertices = mesh.data;
        for (let i = 0; i < vertices.length; i += 8) {
          heights.add(
            Math.round(
              Math.hypot(
                vertices[i] + vertices[i + 3],
                vertices[i + 1] + vertices[i + 4],
                vertices[i + 2] + vertices[i + 5]
              ) - RADIUS
            )
          );
        }
        expect([...heights].sort((a, b) => a - b)).toEqual([4, 23]);
        expect(mesh.roofEdges).toHaveLength(8);
        expect(mesh.faceCount).toBe(10);
        expect(projection.mock.calls.length).toBeLessThanOrEqual(2);
      } finally {
        mesh.dispose();
      }
    } finally {
      projection.mockRestore();
    }
  } finally {
    terrain.dispose();
    store.dispose();
  }
});

it('bounds work on a polygon with thousands of edges crossing the same scanline', async () => {
  const store = createVectorStore(await createCore('scalar'));
  const teeth = Array.from({ length: 9001 }, (_, i) => [i / 10000, i % 2]);
  try {
    store.commit(store.prepare(polygon(exterior, hole)));
    expect(() =>
      store.prepare(polygon([...teeth, [0.9, -1], [0, -1], teeth[0]]))
    ).toThrow('processing budget');
    expect(store.feature('area')?.paths).toHaveLength(2);
  } finally {
    store.dispose();
  }
});
it.each(['scalar', 'simd'] as const)(
  'preserves the transparent hole across the dateline and emits only original outlines (%s)',
  async (variant) => {
    const core = await createCore(variant),
      store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    try {
      store.commit(store.prepare(polygon(exterior, hole)));
      const covers = (lng: number, lat: number) => {
        const west = lng < 0 ? -180 : 176,
          span = 4;
        const count = core.api.gm_vector_select(
          store.pointer(),
          output,
          west,
          4,
          span,
          0,
          3
        );
        const rows = core.floats(core.api.gm_vector_packet(output), count * 16);
        const x = (lng - west) / span,
          y = (4 - lat) / span;
        for (let i = 0; i < rows.length; i += 16) {
          const signs = [0, 2, 4].map((j) => {
            const k = (j + 2) % 6;
            return (
              (rows[i + k] - rows[i + j]) * (y - rows[i + j + 1]) -
              (rows[i + k + 1] - rows[i + j + 1]) * (x - rows[i + j])
            );
          });
          if (signs.every((n) => n >= 0) || signs.every((n) => n <= 0))
            return true;
        }
        return false;
      };
      expect([
        covers(178.5, 2),
        covers(179.5, 2),
        covers(-179.5, 2),
        covers(-178.5, 2),
        covers(177, 2),
      ]).toEqual([true, false, false, true, false]);
      const count = core.api.gm_vector_select(
        store.pointer(),
        output,
        176,
        4,
        4,
        0,
        1
      );
      expect(count).toBeGreaterThan(0);
      const rows = core.floats(core.api.gm_vector_packet(output), count * 16);
      for (let i = 0; i < rows.length; i += 16)
        expect(rows[i] === 1 && rows[i + 2] === 1).toBe(false);
      for (const broken of [
        polygon([
          [0, 0],
          [2, 2],
          [0, 2],
          [2, 0],
          [0, 0],
        ]),
        polygon(exterior, [
          [177, 1],
          [178, 2],
          [177, 3],
          [177, 1],
        ]),
        polygon([
          [0, 0],
          [2, 0],
          [1, 1],
          [0, 0.1],
        ]),
        polygon([
          [0, 0],
          [1, 0],
          [2, 0],
          [0, 0],
        ]),
        polygon([
          [0, 89],
          [120, 89],
          [-120, 89],
          [0, 89],
        ]),
        polygon(exterior, hole, hole),
      ])
        expect(() => store.prepare(broken)).toThrow();
      expect(store.feature('area')?.paths).toHaveLength(2);
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);

it('releases native shape, spatial index and selected packet storage after disposal', async () => {
  const core = await createCore('scalar');
  const read = () => Array.from(core.doubles(core.api.gm_vector_observe(0), 5));
  const before = read();
  const store = createVectorStore(core);
  const output = core.api.gm_vector_output_create();
  try {
    store.commit(store.prepare(polygon(exterior, hole)));
    expect(
      core.api.gm_vector_select(store.pointer(), output, 176, 4, 4, 0, 3)
    ).toBeGreaterThan(0);
    const live = read();
    expect(live[0]).toBeGreaterThan(before[0]);
    expect(live[1]).toBeGreaterThanOrEqual(live[0]);
    expect(live[2] - before[2]).toBe(1);
    expect(live[3] - before[3]).toBe(1);
  } finally {
    core.api.gm_vector_output_destroy(output);
    store.dispose();
  }
  expect(read()[0]).toBe(before[0]);
});

it('retains sub-tile precision when a regional face is viewed close to a long diagonal', async () => {
  const core = await createCore('scalar'),
    store = createVectorStore(core);
  const output = core.api.gm_vector_output_create();
  try {
    store.commit(
      store.prepare(
        polygon([
          [-60, -60],
          [60, 60],
          [-60, 60],
          [-60, -60],
        ])
      )
    );
    const west = 30,
      span = 180 / 2 ** 22;
    const count = core.api.gm_vector_select(
      store.pointer(),
      output,
      west,
      west + span,
      span,
      0,
      3
    );
    const rows = core.floats(core.api.gm_vector_packet(output), count * 16);
    const covers = (x: number, y: number) => {
      for (let i = 0; i < rows.length; i += 16) {
        const edges = [0, 2, 4].map((j) => {
          const k = (j + 2) % 6;
          return Math.fround(
            Math.fround((rows[i + k] - rows[i + j]) * (y - rows[i + j + 1])) -
              Math.fround(
                (rows[i + k + 1] - rows[i + j + 1]) * (x - rows[i + j])
              )
          );
        });
        if (edges.every((e) => e >= 0) || edges.every((e) => e <= 0))
          return true;
      }
      return false;
    };
    expect([covers(0.5, 0.48), covers(0.5, 0.52)]).toEqual([true, false]);
  } finally {
    core.api.gm_vector_output_destroy(output);
    store.dispose();
  }
});

it('skips distant stroke groups within a visible patch without visiting each short segment', async () => {
  const core = await createCore('scalar'),
    store = createVectorStore(core);
  const output = core.api.gm_vector_output_create();
  try {
    const n = 256,
      positions = Float64Array.from({ length: (n + 1) * 3 }, (_, i) =>
        i % 3 === 0 ? i / 3 / n : i % 3 === 1 ? 0.5 : NaN
      );
    store.commit(
      store.prepare({
        features: [{ id: 'road', properties: {} }],
        paths: [{ feature: 0, kind: 'line', start: 0, count: n + 1 }],
        coordinates: positions,
      })
    );
    const count = core.api.gm_vector_select(
        store.pointer(),
        output,
        0,
        1,
        1,
        0,
        0
      ),
      rows = core.floats(core.api.gm_vector_packet(output), count * 16);
    let visits = 0,
      candidates = 0;
    for (let i = 0; i < count;) {
      visits++;
      const box = rows.subarray(i * 16 + 12, i * 16 + 16);
      if (0.2 < box[0] || 0.5 < box[1] || 0.2 > box[2] || 0.5 > box[3]) {
        i += i ? i & -i : count;
        continue;
      }
      if (rows[i * 16] <= 0.2 && rows[i * 16 + 2] >= 0.2) candidates++;
      i++;
    }
    expect(candidates).toBe(1);
    expect(visits).toBeLessThan(40);
  } finally {
    core.api.gm_vector_output_destroy(output);
    store.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'draws a rotated four-corner footprint with two faces and four original edges (%s)',
  async (variant) => {
    const core = await createCore(variant);
    const store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    const ring = [
      [1, 2],
      [3, 1],
      [4, 3],
      [2, 4],
      [1, 2],
    ];
    try {
      for (const winding of [ring, [...ring].reverse()]) {
        store.commit(store.prepare(polygon(winding)));
        const faces = core.api.gm_vector_select(
          store.pointer(),
          output,
          0,
          8,
          8,
          0,
          3
        );
        expect(faces).toBe(2);
        const rows = core.floats(core.api.gm_vector_packet(output), faces * 16);
        let area = 0;
        for (let i = 0; i < rows.length; i += 16) {
          const [ax, ay, bx, by, cx, cy] = rows.subarray(i, i + 6);
          area += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) * 32;
        }
        expect(area).toBe(5);
        expect(
          core.api.gm_vector_select(store.pointer(), output, 0, 8, 8, 0, 1)
        ).toBe(4);
      }
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);

it('clips roof triangles and original walls independently at a tile edge', async () => {
  const core = await createCore('scalar');
  const store = createVectorStore(core);
  const out = core.allocate(16 * 8);
  try {
    store.commit(
      store.prepare({
        ...polygon([
          [-8, 16],
          [32, 16],
          [32, 48],
          [-8, 48],
          [-8, 16],
        ]),
        space: { projection: 'web-mercator', z: 2, x: 2, y: 2, extent: 64 },
        clipToTile: true,
      })
    );
    let walls = 0,
      roofArea = 0;
    for (let i = 0; ; i++) {
      const count = core.api.gm_vector_extrusion_face(
        store.pointer(),
        i,
        1,
        out
      );
      if (count < 0) break;
      if (!count) continue;
      const [id, kind, ...xy] = core.doubles(out, 2 + 2 * count);
      expect(id).toBe(0);
      const xs = xy.filter((_, i) => i % 2 === 0);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
      if (kind === 1) {
        walls++;
        expect(xs.some((x) => x > 0)).toBe(true);
      } else {
        for (let j = 2; j < count; j++)
          roofArea +=
            Math.abs(
              (xy[2 * j - 2] - xy[0]) * (xy[2 * j + 1] - xy[1]) -
                (xy[2 * j] - xy[0]) * (xy[2 * j - 1] - xy[1])
            ) / 2;
      }
    }
    expect(walls).toBe(3);
    expect(roofArea).toBeCloseTo(45 * 45, 8);
  } finally {
    core.api.free(out);
    store.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'preserves metre heights above revised and sloping terrain in %s',
  async (variant) => {
    const core = await createCore(variant),
      store = createVectorStore(core);
    const terrain = createTerrain(core, 'sphere');
    try {
      const outline = polygon([
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
        [-0.5, -0.5],
      ]);
      store.commit(
        store.prepare({
          ...outline,
          features: [{ id: 'tower', properties: { base: 34, top: 201 } }],
        })
      );
      const { levels } = extrusionLevels(store, {
        heightProperty: 'top',
        baseProperty: 'base',
      });
      const samples = vi.spyOn(terrain, 'sample');
      const heights = (west: number, east: number) => {
        samples.mockClear();
        terrain.set({
          sourceId: 'survey',
          id: 'grid',
          revision: west + '/' + east,
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          sampleLocation: 'nodes',
          width: 2,
          height: 2,
          halo: 0,
          bounds: { west: -1, east: 1, south: -1, north: 1 },
          values: Float32Array.of(west, east, west, east),
          validity: new Uint8Array(4).fill(1),
        });
        const mesh = buildExtrusionMesh(
          core,
          store,
          levels,
          terrain,
          {
            mode: 'terrain',
          },
          undefined
        );
        try {
          const { data } = mesh;
          // Four ground positions supply both the roof and every wall triangle.
          expect(samples.mock.calls.map(([xy]) => xy.length / 2)).toEqual([4]);
          const measured = new Set<number>();
          for (let i = 0; i < data.length; i += 8) {
            const altitude =
              Math.hypot(
                data[i] + data[i + 3],
                data[i + 1] + data[i + 4],
                data[i + 2] + data[i + 5]
              ) - RADIUS;
            measured.add(Math.round(altitude * 1000) / 1000);
          }
          return [...measured].sort((a, b) => a - b);
        } finally {
          mesh.dispose();
        }
      };
      expect(heights(0, 0)).toEqual([34, 201]);
      expect(heights(100, 100)).toEqual([134, 301]);
      // The west and east walls sample the slope at one quarter and three quarters.
      expect(heights(0, 100)).toEqual([59, 109, 226, 276]);
    } finally {
      store.dispose();
      terrain.dispose();
    }
  }
);
