// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';

it.each(['scalar', 'simd'] as const)(
  'keeps two views’ selected roads readable independently after either selects again (%s)',
  async (variant) => {
    const core = await createCore(variant);
    const roads = createVectorStore(core);
    roads.commit(
      roads.prepare({
        features: [
          { id: 'west', properties: {} },
          { id: 'east', properties: {} },
        ],
        coordinates: Float64Array.of(
          1,
          1,
          NaN,
          2,
          1,
          NaN,
          11,
          1,
          NaN,
          12,
          1,
          NaN
        ),
        paths: [
          { feature: 0, kind: 'line', start: 0, count: 2 },
          { feature: 1, kind: 'line', start: 2, count: 2 },
        ],
      })
    );
    const west = core.api.gm_vector_output_create();
    const east = core.api.gm_vector_output_create();
    try {
      expect(
        core.api.gm_vector_select(roads.pointer(), west, 0, 5, 5, 0, 0)
      ).toBe(1);
      expect(
        core.api.gm_vector_select(roads.pointer(), east, 10, 5, 5, 0, 0)
      ).toBe(1);
      const feature = (output: number) =>
        core.floats(core.api.gm_vector_packet(output), 16)[10];
      expect(feature(west)).toBe(0);
      expect(feature(east)).toBe(1);
      expect(
        core.api.gm_vector_select(roads.pointer(), west, 25, 5, 5, 0, 0)
      ).toBe(0);
      expect(feature(east)).toBe(1);
    } finally {
      core.api.gm_vector_output_destroy(west);
      core.api.gm_vector_output_destroy(east);
      roads.dispose();
    }
    expect(core.doubles(core.api.gm_vector_observe(0), 5)[0]).toBe(0);
  }
);
it.each(['scalar', 'simd'] as const)(
  'selects projected tile coordinates and suppresses only declared cut edges (%s)',
  async (variant) => {
    const core = await createCore(variant),
      store = createVectorStore(core);
    const output = core.api.gm_vector_output_create();
    const id = 18446744073709551615n;
    const data = {
      features: [{ id, properties: { population: 9223372036854775807n } }],
      paths: [{ feature: 0, kind: 'outer' as const, start: 0, count: 5 }],
      coordinates: new Float64Array([
        -4,
        100,
        NaN,
        300,
        100,
        NaN,
        300,
        500,
        NaN,
        -4,
        500,
        NaN,
        -4,
        100,
        NaN,
      ]),
      space: {
        projection: 'web-mercator' as const,
        z: 4,
        x: 8,
        y: 6,
        extent: 1024,
      },
      edgeFlags: Uint8Array.of(1, 1, 1, 0, 0),
    };
    try {
      store.commit(store.prepare(data));
      const feature = store.feature(id)!;
      expect(feature.properties.population).toBe(9223372036854775807n);
      expect(feature.paths[0].coordinates[0]).toEqual([-4, 100]);
      expect(
        core.api.gm_vector_select(store.pointer(), output, 0, 45, 22.5, 0, 1)
      ).toBe(3);
      expect(
        core.api.gm_vector_select(store.pointer(), output, 0, 45, 22.5, 0, 3)
      ).toBeGreaterThan(0);
      expect(
        core.api.gm_vector_select(store.pointer(), output, 90, 45, 22.5, 0, 3)
      ).toBe(0);
      expect(() =>
        store.prepare({ ...data, space: { ...data.space, extent: 0 } })
      ).toThrow();
      expect(() =>
        store.prepare({ ...data, coordinates: new Float64Array([0.5, 0, 0]) })
      ).toThrow();
    } finally {
      core.api.gm_vector_output_destroy(output);
      store.dispose();
    }
  }
);

it('checks the projected tile on the native host with address and undefined behavior sanitizers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'step21-vector-'));
  try {
    const binary = join(directory, 'driver'),
      run = promisify(execFile);
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'vector',
      'OUT=' + binary,
      'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
    ]);
    await run(binary, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
