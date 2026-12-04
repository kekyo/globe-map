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

it.each(['scalar', 'simd'] as const)(
  'matches independent JavaScript neighbor halos, fallback, poles and wrapping in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_halo_create).toBeTypeOf('function');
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
        const slots: (string | null)[] = [];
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
              slots.push(null);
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
              slots.push(null);
              continue;
            }
            slots.push(key);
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
        const storage = core.allocate(36);
        let job = 0,
          result = 0;
        try {
          const expected = javaScriptNeighborHalo(
            reference.get(`${fixture.z}/${fixture.x}/${fixture.y}`)!,
            reference,
            'halo'
          )!;
          expect(expected.halo).toBe(2);
          for (const [key, body] of bodies)
            inputs.set(key, decoded(core, body, 2, 2));
          new Uint32Array(core.memory.buffer, storage, 9).set(
            slots.map((key) =>
              key === null ? 0 : elevationSamplesPointer(core, inputs.get(key)!)
            )
          );
          const before = core.getElevationStatistics();
          job = api.gm_elevation_halo_create(storage);
          expect(job).toBeGreaterThan(0);
          // Creation owns its slot snapshot; the caller can reuse the pointer table.
          new Uint32Array(core.memory.buffer, storage, 9).fill(0);
          for (const samples of inputs.values()) samples.dispose();
          let status = 0;
          while (!status) {
            const previous = core
              .doubles(api.gm_elevation_halo_info(job), 9)
              .slice();
            status = api.gm_elevation_halo_step(job, 5);
            const next = core.doubles(api.gm_elevation_halo_info(job), 9);
            expect(
              next[5] + next[6] - previous[5] - previous[6]
            ).toBeLessThanOrEqual(5);
            expect(next[5] + next[6]).toBeGreaterThan(
              previous[5] + previous[6]
            );
          }
          expect(status).toBe(1);
          expect([...core.doubles(api.gm_elevation_halo_info(job), 9)]).toEqual(
            [2, 2, 6, 6, 36, 4, 32, 1, 0]
          );
          result = api.gm_elevation_halo_take(job);
          const values = new Float32Array(
            core.memory.buffer,
            api.gm_elevation_samples_values(result),
            36
          );
          const mask = new Uint8Array(
            core.memory.buffer,
            api.gm_elevation_samples_mask(result),
            36
          );
          expect(
            new Uint32Array(values.buffer, values.byteOffset, values.length)
          ).toEqual(
            new Uint32Array(
              expected.values.buffer,
              expected.values.byteOffset,
              expected.values.length
            )
          );
          expect(mask).toEqual(expected.validity);
          expect(core.getElevationStatistics().decodedSamples).toBe(
            before.decodedSamples
          );
          expect(core.getElevationMemory()).toMatchObject({
            sampleBlocks: 1,
            sampleReferences: 1,
            sampleBytes: 180,
          });
        } finally {
          for (const samples of inputs.values()) samples.dispose();
          api.gm_elevation_samples_release(result);
          api.gm_elevation_halo_destroy(job);
          api.free(storage);
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
        expect(core.getHeightGridMemory().descriptors).toBe(0);
      }
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves signed zero, missing samples and input ownership through growth and cancellation in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_halo_create).toBeTypeOf('function');
    const storage = core.allocate(36);
    const input = decoded(core, '-0,2\ne,4', 2, 2);
    const pointer = elevationSamplesPointer(core, input);
    let job = 0,
      result = 0;
    try {
      new Uint32Array(core.memory.buffer, storage, 9).fill(pointer);
      job = api.gm_elevation_halo_create(storage);
      expect(job).toBeGreaterThan(0);
      expect(core.doubles(api.gm_elevation_samples_info(pointer), 8)[7]).toBe(
        10
      );
      const initial = core.doubles(api.gm_elevation_halo_info(job), 9).slice();
      expect(api.gm_elevation_halo_step(job, 0)).toBe(-4);
      expect(api.gm_elevation_halo_take(job)).toBe(0);
      expect(core.doubles(api.gm_elevation_halo_info(job), 9)).toEqual(initial);
      expect(api.gm_elevation_halo_step(job, 1)).toBe(0);
      core.memory.grow(1);
      api.gm_elevation_halo_destroy(job);
      job = 0;
      expect(input.read()).toEqual({
        values: new Float32Array([-0, 2, 0, 4]),
        validity: new Uint8Array([1, 1, 0, 1]),
      });
      expect(core.doubles(api.gm_elevation_samples_info(pointer), 8)[7]).toBe(
        1
      );
      job = api.gm_elevation_halo_create(storage);
      input.dispose();
      let status = 0;
      while (!status) status = api.gm_elevation_halo_step(job, 1);
      expect(status).toBe(1);
      result = api.gm_elevation_halo_take(job);
      expect(result).toBeGreaterThan(0);
      expect(api.gm_elevation_halo_step(job, 1)).toBe(-4);
      expect(api.gm_elevation_halo_take(job)).toBe(0);
      api.gm_elevation_halo_destroy(job);
      job = 0;
      const values = new Float32Array(
        core.memory.buffer,
        api.gm_elevation_samples_values(result),
        36
      );
      const mask = new Uint8Array(
        core.memory.buffer,
        api.gm_elevation_samples_mask(result),
        36
      );
      for (let y = 0; y < 6; y++)
        for (let x = 0; x < 6; x++) {
          const from = (y % 2) * 2 + (x % 2),
            index = y * 6 + x;
          expect(Object.is(values[index], [-0, 2, 0, 4][from])).toBe(true);
          expect(mask[index]).toBe([1, 1, 0, 1][from]);
        }
    } finally {
      input.dispose();
      api.gm_elevation_samples_release(result);
      api.gm_elevation_halo_destroy(job);
      api.free(storage);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'shares a maximum halo with terrain while preserving decoder and normalization limits in %s',
  async (variant) => {
    const core = await createCore(variant),
      api = core.api;
    expect(api.gm_elevation_halo_create).toBeTypeOf('function');
    const row = new Array(1024).fill('1').join(','),
      text = new Array(1024).fill(row).join('\n');
    const input = decoded(core, text, 1024, 1024);
    const storage = core.allocate(128),
      terrain = api.gm_terrain_create();
    let job = 0,
      result = 0,
      grid = 0;
    try {
      new Uint32Array(core.memory.buffer, storage, 9).fill(0);
      new Uint32Array(core.memory.buffer, storage, 9)[4] =
        elevationSamplesPointer(core, input);
      job = api.gm_elevation_halo_create(storage);
      expect(job).toBeGreaterThan(0);
      input.dispose();
      let status = 0;
      while (!status) status = api.gm_elevation_halo_step(job, 16381);
      expect(status).toBe(1);
      expect([...core.doubles(api.gm_elevation_halo_info(job), 9)]).toEqual([
        1024, 1024, 1028, 1028, 1056784, 1048576, 8208, 1, 0,
      ]);
      result = api.gm_elevation_halo_take(job);
      api.gm_elevation_halo_destroy(job);
      job = 0;
      expect(core.getElevationMemory().sampleBytes).toBe(5283920);
      expect(api.gm_elevation_txt_create(1028, 1028, 1)).toBe(0);
      expect(api.gm_elevation_normalize_create(result, 1, 1)).toBe(0);
      core.doubles(storage + 40, 4).set([-180, 90, 180, -90]);
      grid = api.gm_height_grid_from_samples(
        result,
        1024,
        1024,
        1,
        1,
        2,
        storage + 40
      );
      expect(grid).toBeGreaterThan(0);
      expect(core.getHeightGridMemory()).toMatchObject({
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 5283920,
      });
      expect(api.gm_terrain_replace(terrain, grid)).toBe(1);
      grid = 0;
      api.gm_elevation_samples_release(result);
      result = 0;
      core.doubles(storage + 72, 2).set([0, 0]);
      expect(
        api.gm_terrain_sample_many(
          terrain,
          storage + 72,
          1,
          storage + 88,
          storage + 96
        )
      ).toBe(1);
      expect(core.doubles(storage + 88, 1)[0]).toBe(1);
      expect(new Uint8Array(core.memory.buffer, storage + 96, 1)[0]).toBe(1);
    } finally {
      input.dispose();
      api.gm_height_grid_destroy(grid);
      api.gm_terrain_destroy(terrain);
      api.gm_elevation_samples_release(result);
      api.gm_elevation_halo_destroy(job);
      api.free(storage);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(core.getHeightGridMemory().descriptors).toBe(0);
  }
);
