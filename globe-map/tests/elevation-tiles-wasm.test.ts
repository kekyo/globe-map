// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import type { TerrainTileRequest } from 'globe-map';
import { createCore, type CoordinateCore } from '../src/core.ts';
import {
  createElevationTxt,
  elevationSamplesPointer,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import {
  javaScriptNeighborHalo,
  type JavaScriptHaloTile,
} from './elevation-halo-fixture.ts';

const decoded = (
  core: CoordinateCore,
  text: string,
  width: number,
  height: number
) => {
  const bytes = new TextEncoder().encode(text);
  const decoder = createElevationTxt(core, width, height, bytes.length);
  try {
    decoder.write(bytes);
    while (!decoder.step(65536, 16384)) {}
    return decoder.take();
  } finally {
    decoder.dispose();
  }
};

interface InputTile extends TerrainTileRequest {
  readonly samples: ElevationSamples | null;
}
const createTiles = (
  core: CoordinateCore,
  previous: number,
  inputs: readonly InputTile[],
  scheme: number,
  location: number,
  size: number
): number => {
  const storage = core.allocate(Math.max(8, inputs.length * 48));
  const xyz = storage,
    pointers = xyz + inputs.length * 12,
    bounds = pointers + inputs.length * 4;
  try {
    new Uint32Array(core.memory.buffer, xyz, inputs.length * 3).set(
      inputs.flatMap((tile) => [tile.z, tile.x, tile.y])
    );
    new Uint32Array(core.memory.buffer, pointers, inputs.length).set(
      inputs.map((tile) =>
        tile.samples ? elevationSamplesPointer(core, tile.samples) : 0
      )
    );
    core
      .doubles(bounds, inputs.length * 4)
      .set(
        inputs.flatMap((tile) => [
          tile.bounds.west,
          tile.bounds.north,
          tile.bounds.east,
          tile.bounds.south,
        ])
      );
    const result = core.api.gm_elevation_tiles_create(
      previous,
      size,
      size,
      scheme,
      location,
      xyz,
      bounds,
      pointers,
      inputs.length
    );
    new Uint8Array(
      core.memory.buffer,
      storage,
      Math.max(8, inputs.length * 48)
    ).fill(0);
    return result;
  } finally {
    core.api.free(storage);
  }
};
const finishTiles = (
  core: CoordinateCore,
  owner: number,
  budget: number
): void => {
  let status = 0;
  while (status === 0) {
    const before = core
      .doubles(core.api.gm_elevation_tiles_info(owner), 20)
      .slice();
    status = core.api.gm_elevation_tiles_step(owner, budget);
    const after = core.doubles(core.api.gm_elevation_tiles_info(owner), 20);
    expect(after[15] + after[16] - before[15] - before[16]).toBeLessThanOrEqual(
      budget
    );
    expect(after[13] - before[13]).toBeLessThanOrEqual(1);
    if (!status)
      expect(after[5] + after[15] + after[16]).toBeGreaterThan(
        before[5] + before[15] + before[16]
      );
  }
  expect(status).toBe(1);
};
const readTile = (core: CoordinateCore, owner: number, index: number) => {
  const sample = core.api.gm_elevation_tiles_samples(owner, index);
  expect(sample).toBeGreaterThan(0);
  const info = core
    .doubles(core.api.gm_elevation_samples_info(sample), 8)
    .slice();
  const bits = new Uint32Array(
    core.memory.buffer,
    core.api.gm_elevation_samples_values(sample),
    info[2]
  ).slice();
  const mask = new Uint8Array(
    core.memory.buffer,
    core.api.gm_elevation_samples_mask(sample),
    info[2]
  ).slice();
  return { sample, bits, mask, info };
};
const tile = (
  z: number,
  x: number,
  y: number,
  samples: ElevationSamples | null
): InputTile => ({
  z,
  x,
  y,
  samples,
  bounds: {
    west: (x * 180) / 2 ** z - 180,
    east: ((x + 1) * 180) / 2 ** z - 180,
    north: 90 - (y * 180) / 2 ** z,
    south: 90 - ((y + 1) * 180) / 2 ** z,
  },
});

it.each(['scalar', 'simd'] as const)(
  'matches independent JavaScript halos through native neighbor selection and reuses unchanged tile snapshots in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_tiles_create).toBeTypeOf('function');
    const cases = [
      { scheme: 'equirectangular', z: 2, x: 3, y: 1, absent: [], missing: [] },
      {
        scheme: 'equirectangular',
        z: 2,
        x: 3,
        y: 1,
        absent: [0, 2, 6, 8],
        missing: [],
      },
      {
        scheme: 'equirectangular',
        z: 2,
        x: 3,
        y: 1,
        absent: [0, 2, 3, 5, 6, 8],
        missing: [],
      },
      {
        scheme: 'equirectangular',
        z: 2,
        x: 3,
        y: 1,
        absent: [0, 1, 2, 3, 5, 6, 7, 8],
        missing: [],
      },
      {
        scheme: 'equirectangular',
        z: 2,
        x: 3,
        y: 1,
        absent: [],
        missing: [0, 5],
      },
      { scheme: 'equirectangular', z: 1, x: 0, y: 0, absent: [], missing: [] },
      { scheme: 'equirectangular', z: 1, x: 3, y: 1, absent: [], missing: [4] },
      { scheme: 'equirectangular', z: 0, x: 0, y: 0, absent: [], missing: [] },
      { scheme: 'web-mercator', z: 0, x: 0, y: 0, absent: [], missing: [] },
    ] as const;
    for (const observing of [false, true])
      for (const fixture of cases) {
        core.setElevationObservation(observing);
        const rows = 2 ** fixture.z,
          columns = rows * (fixture.scheme === 'equirectangular' ? 2 : 1);
        const requests = new Map<string, TerrainTileRequest>();
        const bodies = new Map<string, string>();
        const latitude = (y: number) =>
          fixture.scheme === 'equirectangular'
            ? 90 - (y * 180) / rows
            : (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / rows))) * 180) /
              Math.PI;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const y = fixture.y + dy,
              x = (fixture.x + dx + columns) % columns;
            const slot = (dy + 1) * 3 + dx + 1;
            if (y < 0 || y >= rows) {
              continue;
            }
            const key = `${fixture.z}/${x}/${y}`;
            requests.set(key, {
              z: fixture.z,
              x,
              y,
              bounds: {
                west: -180 + (x * 360) / columns,
                east: -180 + ((x + 1) * 360) / columns,
                north: latitude(y),
                south: latitude(y + 1),
              },
            });
            if ((fixture.absent as readonly number[]).includes(slot)) {
              continue;
            }
            const base = y * 100 + x * 10;
            bodies.set(
              key,
              (fixture.missing as readonly number[]).includes(slot)
                ? 'e,e\ne,e'
                : `${base + 1},${base + 2}\n${base + 3},${base + 4}`
            );
          }
        // Build expected interiors from the fixture's known integers, not native
        // TXT output. The halo reference does not use the source being migrated.
        const reference = new Map<string, JavaScriptHaloTile>();
        for (const [id, tile] of requests) {
          const body = bodies.get(id),
            base = tile.y * 100 + tile.x * 10;
          reference.set(id, {
            tile,
            grid:
              body === undefined
                ? null
                : {
                    sourceId: 'oracle',
                    id,
                    revision: 'input',
                    unit: 'meters',
                    verticalReference: 'sphere',
                    width: 2,
                    height: 2,
                    tilingScheme: fixture.scheme,
                    sampleLocation: 'cell-centers',
                    halo: 0,
                    bounds: tile.bounds,
                    values:
                      body === 'e,e\ne,e'
                        ? new Float32Array(4)
                        : new Float32Array([
                            base + 1,
                            base + 2,
                            base + 3,
                            base + 4,
                          ]),
                    validity: new Uint8Array(4).fill(
                      body === 'e,e\ne,e' ? 0 : 1
                    ),
                  },
          });
        }
        const inputs = new Map<string, ElevationSamples>();
        let job = 0,
          reused = 0;
        try {
          const expected = new Map(
            [...reference].map(([id, tile]) => [
              id,
              javaScriptNeighborHalo(tile, reference, 'halo'),
            ])
          );
          for (const [key, body] of bodies)
            inputs.set(key, decoded(core, body, 2, 2));
          const rows: InputTile[] = [...requests.entries()].map(
            ([key, value]) => ({ ...value, samples: inputs.get(key) ?? null })
          );
          job = createTiles(
            core,
            0,
            rows,
            fixture.scheme === 'web-mercator' ? 0 : 1,
            1,
            2
          );
          expect(job).toBeGreaterThan(0);
          expect(api.gm_elevation_tiles_step(job, 0)).toBe(-4);
          expect(api.gm_elevation_tiles_samples(job, 0)).toBe(0);
          finishTiles(core, job, 5);
          for (let i = 0; i < rows.length; i++) {
            const target = expected.get(
              `${rows[i].z}/${rows[i].x}/${rows[i].y}`
            );
            if (!target) {
              expect(api.gm_elevation_tiles_samples(job, i)).toBe(0);
              continue;
            }
            const actual = readTile(core, job, i);
            expect(actual.bits).toEqual(
              new Uint32Array(
                target.values.buffer,
                target.values.byteOffset,
                target.values.length
              )
            );
            expect(actual.mask).toEqual(target.validity);
          }
          const output = rows.map((_, i) =>
            api.gm_elevation_tiles_samples(job, i)
          );
          reused = createTiles(
            core,
            job,
            [...rows].reverse(),
            fixture.scheme === 'web-mercator' ? 0 : 1,
            1,
            2
          );
          expect(reused).toBeGreaterThan(0);
          for (const sample of inputs.values()) sample.dispose();
          api.gm_elevation_tiles_destroy(job);
          job = 0;
          core.memory.grow(1);
          finishTiles(core, reused, 1);
          const reuseInfo = core.doubles(
            api.gm_elevation_tiles_info(reused),
            20
          );
          expect(reuseInfo[12]).toBe(bodies.size);
          expect([...reuseInfo.slice(13, 17)]).toEqual([0, 0, 0, 0]);
          expect(
            rows.map((_, i) => api.gm_elevation_tiles_samples(reused, i))
          ).toEqual([...output].reverse());
        } finally {
          for (const sample of inputs.values()) sample.dispose();
          api.gm_elevation_tiles_destroy(job);
          api.gm_elevation_tiles_destroy(reused);
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
        expect(core.getHeightGridMemory().descriptors).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rebuilds only neighboring outputs and preserves concurrent snapshots in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_tiles_create).toBeTypeOf('function');
    const samples: ElevationSamples[] = [];
    const rows: InputTile[] = [];
    for (let y = 2; y <= 4; y++)
      for (let x = 2; x <= 4; x++) {
        const sample = decoded(
          core,
          `${x + y * 10},${x + y * 10 + 1}\n${x + y * 10 + 2},e`,
          2,
          2
        );
        samples.push(sample);
        rows.push(tile(3, x, y, sample));
      }
    const remote = decoded(core, '1,2\n3,4', 2, 2);
    samples.push(remote);
    rows.push(tile(3, 12, 6, remote));
    const update = decoded(core, '-0,80\n90,e', 2, 2);
    samples.push(update);
    let original = 0,
      same = 0,
      changed = 0,
      cancelled = 0;
    try {
      original = createTiles(core, 0, rows, 1, 1, 2);
      expect(original).toBeGreaterThan(0);
      finishTiles(core, original, 7);
      const outputs = rows.map((_, i) => readTile(core, original, i));
      same = createTiles(core, original, rows, 1, 1, 2);
      expect(same).toBeGreaterThan(0);
      const next = rows.map((row, i) =>
        i === 0 ? { ...row, samples: update } : row
      );
      changed = createTiles(core, original, next, 1, 1, 2);
      expect(changed).toBeGreaterThan(0);
      cancelled = createTiles(core, original, next, 1, 1, 2);
      expect(cancelled).toBeGreaterThan(0);
      expect(api.gm_elevation_tiles_step(cancelled, 1)).toBe(0);
      api.gm_elevation_tiles_destroy(cancelled);
      cancelled = 0;
      for (const sample of samples) sample.dispose();
      api.gm_elevation_tiles_destroy(original);
      original = 0;
      finishTiles(core, same, 1);
      finishTiles(core, changed, 3);
      expect([
        ...core.doubles(api.gm_elevation_tiles_info(same), 20).slice(12, 17),
      ]).toEqual([10, 0, 0, 0, 0]);
      expect([
        ...core.doubles(api.gm_elevation_tiles_info(changed), 20).slice(12, 17),
      ]).toEqual([6, 4, 4, 16, 128]);
      for (let i = 0; i < rows.length; i++) {
        expect(readTile(core, same, i).sample).toBe(outputs[i].sample);
        const rebuilt = [0, 1, 3, 4].includes(i);
        expect(readTile(core, changed, i).sample === outputs[i].sample).toBe(
          !rebuilt
        );
      }
      const first = readTile(core, changed, 0);
      expect(first.bits[14]).toBe(0x80000000);
      expect(first.mask[21]).toBe(0);
      expect(first.bits[21]).toBe(0);
    } finally {
      for (const sample of samples) sample.dispose();
      for (const job of [original, same, changed, cancelled])
        api.gm_elevation_tiles_destroy(job);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
it.each(['scalar', 'simd'] as const)(
  'shares node interiors, finds missing parents and keeps terrain clones alive independently in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_tiles_create).toBeTypeOf('function');
    const sample = decoded(core, '-0,2\ne,4', 2, 2),
      raw = elevationSamplesPointer(core, sample);
    const rows = [
      tile(2, 1, 1, sample),
      tile(0, 0, 0, null),
      tile(1, 0, 0, sample),
    ];
    const terrain = api.gm_terrain_create(),
      position = core.allocate(16),
      result = core.allocate(16);
    let set = 0,
      clone = 0,
      next = 0;
    try {
      set = createTiles(core, 0, rows, 1, 0, 2);
      expect(set).toBeGreaterThan(0);
      expect(api.gm_elevation_tiles_clone_grid(set, 0)).toBe(0);
      expect(api.gm_elevation_tiles_step(set, 1)).toBe(0);
      expect(api.gm_elevation_tiles_samples(set, 0)).toBe(0);
      core.memory.grow(1);
      finishTiles(core, set, 1);
      const info = core.doubles(api.gm_elevation_tiles_info(set), 20).slice();
      expect(info[7]).toBe(1);
      expect(info[8]).toBe(2);
      expect(info[9]).toBe(6);
      expect([...info.slice(12, 17)]).toEqual([0, 2, 0, 0, 0]);
      expect(
        rows.map(
          (_, i) =>
            core.doubles(api.gm_elevation_tiles_tile_info(set, i), 20)[3]
        )
      ).toEqual([2, -1, 1]);
      expect(api.gm_elevation_tiles_samples(set, 0)).toBe(raw);
      expect(api.gm_elevation_tiles_samples(set, 1)).toBe(0);
      expect(api.gm_elevation_tiles_samples(set, 2)).toBe(raw);
      expect([...readTile(core, set, 0).bits]).toEqual([
        0x80000000, 0x40000000, 0, 0x40800000,
      ]);
      next = createTiles(core, set, rows, 1, 0, 2);
      expect(next).toBeGreaterThan(0);
      sample.dispose();
      api.gm_elevation_tiles_destroy(set);
      set = 0;
      finishTiles(core, next, 1);
      clone = api.gm_elevation_tiles_clone_grid(next, 0);
      expect(clone).toBeGreaterThan(0);
      expect(api.gm_terrain_replace(terrain, clone)).toBe(1);
      clone = 0;
      api.gm_elevation_tiles_destroy(next);
      next = 0;
      core.doubles(position, 2).set([-90, 45]);
      api.gm_terrain_sample_many(terrain, position, 1, result, result + 8);
      expect(core.doubles(result, 1)[0]).toBe(2);
      expect(new Uint8Array(core.memory.buffer, result + 8, 1)[0]).toBe(1);
    } finally {
      sample.dispose();
      api.gm_height_grid_destroy(clone);
      api.gm_elevation_tiles_destroy(set);
      api.gm_elevation_tiles_destroy(next);
      api.gm_terrain_destroy(terrain);
      api.free(position);
      api.free(result);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
it.each(['scalar', 'simd'] as const)(
  'keeps metadata admission budgets and bounds-bit invalidation in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_tiles_create).toBeTypeOf('function');
    const rows = Array.from({ length: 65 }, (_, i) => tile(6, i, 0, null));
    const owners: number[] = [];
    const sample = decoded(core, '1,2\n3,4', 2, 2);
    try {
      expect(createTiles(core, 0, rows, 1, 1, 2)).toBe(0);
      expect(createTiles(core, 0, rows.slice(0, 5), 1, 1, 1024)).toBe(0);
      expect(createTiles(core, 0, [rows[0], rows[0]], 1, 1, 2)).toBe(0);
      expect(createTiles(core, 0, [{ ...rows[0], z: 23 }], 1, 1, 2)).toBe(0);
      for (const [size, count] of [
        [2, 64],
        [1024, 4],
        [2, 0],
      ]) {
        const owner = createTiles(core, 0, rows.slice(0, count), 1, 1, size);
        owners.push(owner);
        expect(owner).toBeGreaterThan(0);
        finishTiles(core, owner, 1);
        const info = core.doubles(api.gm_elevation_tiles_info(owner), 20);
        expect(info[7]).toBe(count);
        expect(info[17]).toBe(count * (size + 4) ** 2 * 5);
        expect(api.gm_elevation_tiles_tile_info(owner, count)).toBe(0);
        expect(api.gm_elevation_tiles_clone_grid(owner, count)).toBe(0);
      }
      const entry = tile(1, 2, 0, sample);
      const old = createTiles(core, 0, [entry], 1, 1, 2);
      owners.push(old);
      expect(old).toBeGreaterThan(0);
      finishTiles(core, old, 7);
      const next = createTiles(
        core,
        old,
        [{ ...entry, bounds: { ...entry.bounds, west: -0 } }],
        1,
        1,
        2
      );
      owners.push(next);
      expect(next).toBeGreaterThan(0);
      finishTiles(core, next, 7);
      expect(core.doubles(api.gm_elevation_tiles_info(next), 20)[12]).toBe(0);
      expect(core.doubles(api.gm_elevation_tiles_info(next), 20)[13]).toBe(1);
      expect(
        Object.is(
          core.doubles(api.gm_elevation_tiles_tile_info(next, 0), 20)[4],
          -0
        )
      ).toBe(true);
      expect(readTile(core, next, 0).bits).toEqual(readTile(core, old, 0).bits);
      expect(createTiles(core, old, [entry], 1, 1, 3)).toBe(0);
      const rejected = createTiles(
        core,
        old,
        [
          {
            ...entry,
            bounds: { west: 0, north: 1, east: Number.MIN_VALUE, south: 0 },
          },
        ],
        1,
        0,
        2
      );
      owners.push(rejected);
      expect(rejected).toBeGreaterThan(0);
      expect(api.gm_elevation_tiles_step(rejected, 1)).toBe(-3);
      const failed = core
        .doubles(api.gm_elevation_tiles_info(rejected), 20)
        .slice();
      expect(api.gm_elevation_tiles_step(rejected, 1)).toBe(-3);
      expect(api.gm_elevation_tiles_step(rejected, 0)).toBe(-4);
      expect(core.doubles(api.gm_elevation_tiles_info(rejected), 20)).toEqual(
        failed
      );
      expect(api.gm_elevation_tiles_samples(rejected, 0)).toBe(0);
      expect(api.gm_elevation_tiles_clone_grid(rejected, 0)).toBe(0);
      expect(createTiles(core, rejected, [entry], 1, 1, 2)).toBe(0);
      expect(readTile(core, next, 0).bits).toEqual(readTile(core, old, 0).bits);
    } finally {
      for (const owner of owners) api.gm_elevation_tiles_destroy(owner);
      sample.dispose();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
